//! Dossier Desktop — Tauri v2 Native Supervisor (Option C).
//!
//! Full architecture spec: `docs/desktop-spec/README.md`
//!   - 01-HLD.md: System context, process topology, security boundaries
//!   - 02-LLD.md: Boot/shutdown state machines & exact module contracts
//!   - 03-ADRs.md: Rationale for Tauri v2, Next.js sidecar, Embedded PG, CDP PDFs
//!
//! Keep 100% of Dossier business logic in TypeScript (`src/`). This crate ONLY
//! supervises native desktop lifecycle: single-instance lock, system tray,
//! embedded PostgreSQL, Next.js sidecar, and external OAuth/link handoff.

mod config;
mod db;
mod sidecar;
mod tray;

use crate::config::init_runtime_paths;
use crate::db::ManagedDatabase;
use crate::sidecar::{resolve_sidecar_root, run_migrations_and_seed, ManagedSidecar};
use crate::tray::{setup_tray, show_main_window};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

/// Shared handle to managed background processes for ordered shutdown.
struct ManagedRuntime {
    sidecar: Option<ManagedSidecar>,
    database: Option<ManagedDatabase>,
    app_port: u16,
}

/// Entry point invoked by `main.rs`.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let runtime = Arc::new(Mutex::new(ManagedRuntime {
        sidecar: None,
        database: None,
        app_port: config::PREFERRED_APP_PORT,
    }));
    let shutting_down = Arc::new(AtomicBool::new(false));

    tauri::Builder::default()
        // Enforce single instance so two Dossier processes never fight over pgdata/.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve OS AppData dir: {e}"))?;

            let paths = init_runtime_paths(data_dir)?;
            let app_port = paths.app_port;

            // Recreate or attach navigation interceptor to main window so external
            // URLs (Google OAuth consent, GitHub OAuth, job postings) always open
            // in the user's system browser (RFC 8252 / ADR-007).
            if let Some(existing) = app.get_webview_window("main") {
                let _ = existing.close();
            }
            let nav_handle = app_handle.clone();
            let main_window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Dossier")
                .inner_size(1340.0, 860.0)
                .min_inner_size(960.0, 640.0)
                .center()
                .on_navigation(move |url| handle_navigation(&nav_handle, url, app_port))
                .build()?;

            // Hide to tray when user clicks [X] unless we are actively quitting (ADR-006).
            let close_flag = Arc::clone(&shutting_down);
            let win_for_close = main_window.clone();
            main_window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if !close_flag.load(Ordering::SeqCst) {
                        api.prevent_close();
                        let _ = win_for_close.hide();
                    }
                }
            });

            // Register System Tray icon & menu.
            let quit_runtime = Arc::clone(&runtime);
            let quit_flag = Arc::clone(&shutting_down);
            setup_tray(&app_handle, paths.data_dir.clone(), move |handle| {
                trigger_clean_shutdown(handle, Arc::clone(&quit_runtime), Arc::clone(&quit_flag));
            })?;

            // Boot Embedded PostgreSQL -> Migrations -> Next.js sidecar off the UI thread.
            let boot_handle = app_handle.clone();
            let boot_runtime = Arc::clone(&runtime);
            tauri::async_runtime::spawn(async move {
                if let Err(err) = boot_sequence(&boot_handle, boot_runtime, paths).await {
                    report_splash_error(&boot_handle, &err);
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Dossier Desktop");
}

/// Asynchronous boot pipeline (see 02-LLD.md §3.1).
async fn boot_sequence<R: Runtime>(
    app: &AppHandle<R>,
    runtime: Arc<Mutex<ManagedRuntime>>,
    paths: config::RuntimePaths,
) -> Result<(), String> {
    update_splash_status(app, "Starting local PostgreSQL database…");
    let database = ManagedDatabase::start_or_connect(&paths).await?;
    let database_url = database.connection_url.clone();

    {
        let mut guard = runtime.lock().await;
        guard.database = Some(database);
        guard.app_port = paths.app_port;
    }

    let resource_dir = app.path().resource_dir().ok();
    let sidecar_root = resolve_sidecar_root(resource_dir)?;

    update_splash_status(app, "Applying database migrations…");
    let root_for_migrate = sidecar_root.clone();
    let db_url_for_migrate = database_url.clone();
    tokio::task::spawn_blocking(move || run_migrations_and_seed(&root_for_migrate, &db_url_for_migrate))
        .await
        .map_err(|e| format!("Migration task panicked: {e}"))??;

    update_splash_status(app, "Starting Dossier workspace server…");
    let mut sidecar = ManagedSidecar::spawn(&sidecar_root, &paths, &database_url)?;
    sidecar.wait_until_healthy(paths.app_port).await?;

    {
        let mut guard = runtime.lock().await;
        guard.sidecar = Some(sidecar);
    }

    // Exchange the single-use launch token for an HttpOnly JWE cookie (ADR-005).
    let target = format!(
        "http://127.0.0.1:{}/api/desktop/session?token={}",
        paths.app_port, paths.launch_token
    );
    let url = Url::parse(&target).map_err(|e| format!("Invalid launch URL: {e}"))?;
    if let Some(window) = app.get_webview_window("main") {
        window
            .navigate(url)
            .map_err(|e| format!("Failed to navigate WebView to Dossier: {e}"))?;
    }

    Ok(())
}

/// Ordered graceful shutdown: stop Next.js sidecar first, then flush PostgreSQL WAL.
fn trigger_clean_shutdown<R: Runtime>(
    app: AppHandle<R>,
    runtime: Arc<Mutex<ManagedRuntime>>,
    shutting_down: Arc<AtomicBool>,
) {
    if shutting_down.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut guard = runtime.lock().await;
        if let Some(mut sidecar) = guard.sidecar.take() {
            sidecar.stop();
        }
        if let Some(mut db) = guard.database.take() {
            db.stop().await;
        }
        drop(guard);
        app.exit(0);
    });
}

/// Allows splash assets and our own loopback port inside WebView; routes every
/// external http(s) URL (OAuth consent, job postings) to the OS system browser.
fn handle_navigation<R: Runtime>(app: &AppHandle<R>, url: &Url, app_port: u16) -> bool {
    let scheme = url.scheme();
    if scheme == "tauri" || scheme == "about" {
        return true;
    }
    if scheme == "http" {
        let host = url.host_str().unwrap_or_default();
        if (host == "127.0.0.1" || host == "localhost") && url.port_or_known_default() == Some(app_port) {
            return true;
        }
        if host == "tauri.localhost" {
            return true;
        }
    }
    if scheme == "https" || scheme == "http" {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
        return false;
    }
    false
}

fn update_splash_status<R: Runtime>(app: &AppHandle<R>, message: &str) {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(json) = serde_json::to_string(message) {
            let _ = window.eval(&format!(
                "window.__DOSSIER_SET_STATUS__ && window.__DOSSIER_SET_STATUS__({json});"
            ));
        }
    }
}

fn report_splash_error<R: Runtime>(app: &AppHandle<R>, error: &str) {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(json) = serde_json::to_string(error) {
            let _ = window.eval(&format!(
                "window.__DOSSIER_SET_ERROR__ && window.__DOSSIER_SET_ERROR__({json});"
            ));
        }
    }
}
