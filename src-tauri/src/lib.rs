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
mod control;
mod db;
mod sidecar;
mod tray;
mod updater;
mod x_auth;

use crate::config::{generate_launch_token, init_runtime_paths};
use crate::control::start_control_server;
use crate::db::ManagedDatabase;
use crate::sidecar::{resolve_sidecar_root, run_migrations_and_seed, ControlBridgeEnv, ManagedSidecar};
use crate::tray::{setup_tray, show_main_window};
use crate::updater::UpdaterManager;
use crate::x_auth::XAuthManager;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

/// Initial delay after boot before running the quiet background update check.
const INITIAL_UPDATE_CHECK_DELAY: Duration = Duration::from_secs(12);
/// Interval between quiet background update checks while running in tray/window.
const PERIODIC_UPDATE_CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);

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
    let boot_ready = Arc::new(AtomicBool::new(false));

    tauri::Builder::default()
        // Enforce single instance so two Dossier processes never fight over pgdata/.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let current_version = app.package_info().version.to_string();
            let updater = Arc::new(UpdaterManager::new(current_version));

            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve OS AppData dir: {e}"))?;

            let paths = init_runtime_paths(data_dir)?;
            let app_port = paths.app_port;

            // Create the main window in setup() so the navigation interceptor is
            // attached from the first frame: external URLs (Google OAuth consent,
            // GitHub OAuth, job postings) always open in the user's system browser
            // (RFC 8252 / ADR-007).
            let nav_handle = app_handle.clone();
            let main_window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Almanac")
                .inner_size(1340.0, 860.0)
                .min_inner_size(960.0, 640.0)
                .center()
                .on_navigation(move |url| handle_navigation(&nav_handle, url, app_port))
                .build()?;

            // Hide to tray when user clicks [X] after boot succeeds (ADR-006).
            // If boot has not completed yet (e.g. showing a startup error), closing
            // the window quits cleanly instead of trapping an error splash in the tray.
            let close_flag = Arc::clone(&shutting_down);
            let close_ready = Arc::clone(&boot_ready);
            let close_runtime = Arc::clone(&runtime);
            let close_handle = app_handle.clone();
            let win_for_close = main_window.clone();
            main_window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if !close_flag.load(Ordering::SeqCst) {
                        api.prevent_close();
                        if close_ready.load(Ordering::SeqCst) {
                            let _ = win_for_close.hide();
                        } else {
                            trigger_clean_shutdown(
                                close_handle.clone(),
                                Arc::clone(&close_runtime),
                                Arc::clone(&close_flag),
                            );
                        }
                    }
                }
            });

            // Register System Tray icon & menu (including "Check for Updates…").
            let tray_updater = Arc::clone(&updater);
            let tray_ready = Arc::clone(&boot_ready);
            let quit_runtime = Arc::clone(&runtime);
            let quit_flag = Arc::clone(&shutting_down);
            setup_tray(
                &app_handle,
                paths.data_dir.clone(),
                move |handle| {
                    show_main_window(&handle);
                    if tray_ready.load(Ordering::SeqCst) {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.eval(
                                "window.dispatchEvent(new CustomEvent('almanac:open-update-dialog'));",
                            );
                        }
                    }
                    let u = Arc::clone(&tray_updater);
                    let h = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = u.check_for_update(&h).await;
                    });
                },
                move |handle| {
                    trigger_clean_shutdown(handle, Arc::clone(&quit_runtime), Arc::clone(&quit_flag));
                },
            )?;

            // Boot Embedded PostgreSQL -> Control Bridge -> Migrations -> Next.js sidecar off the UI thread.
            let boot_handle = app_handle.clone();
            let boot_runtime = Arc::clone(&runtime);
            let boot_shutting_down = Arc::clone(&shutting_down);
            let boot_ready_flag = Arc::clone(&boot_ready);
            let boot_updater = Arc::clone(&updater);
            tauri::async_runtime::spawn(async move {
                match boot_sequence(
                    &boot_handle,
                    Arc::clone(&boot_runtime),
                    Arc::clone(&boot_shutting_down),
                    Arc::clone(&boot_updater),
                    paths,
                )
                .await
                {
                    Ok(()) => {
                        boot_ready_flag.store(true, Ordering::SeqCst);
                        // Spawn quiet periodic update checker so the Sidebar Update button
                        // automatically highlights with a dot whenever a new release is pushed.
                        let bg_handle = boot_handle.clone();
                        let bg_updater = Arc::clone(&boot_updater);
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(INITIAL_UPDATE_CHECK_DELAY).await;
                            loop {
                                let _ = bg_updater.check_for_update(&bg_handle).await;
                                tokio::time::sleep(PERIODIC_UPDATE_CHECK_INTERVAL).await;
                            }
                        });
                    }
                    Err(err) => {
                        report_splash_error(&boot_handle, &err);
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Almanac Desktop");
}

/// Asynchronous boot pipeline (see 02-LLD.md §3.1).
async fn boot_sequence<R: Runtime>(
    app: &AppHandle<R>,
    runtime: Arc<Mutex<ManagedRuntime>>,
    shutting_down: Arc<AtomicBool>,
    updater: Arc<UpdaterManager>,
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

    // Start the authenticated loopback control bridge so Next.js UI can query
    // native updater status and trigger safe pre-install shutdowns (ADR-019).
    let control_token = generate_launch_token()?;
    let x_auth = Arc::new(XAuthManager::new());
    let shutdown_runtime = Arc::clone(&runtime);
    let shutdown_flag = Arc::clone(&shutting_down);
    let control_port = start_control_server(
        app.clone(),
        updater,
        x_auth,
        control_token.clone(),
        move || {
            let rt = Arc::clone(&shutdown_runtime);
            let flag = Arc::clone(&shutdown_flag);
            async move {
                stop_managed_runtime(rt, flag).await;
            }
        },
    )
    .await?;
    let control_bridge = ControlBridgeEnv {
        port: control_port,
        token: control_token,
    };

    let resource_dir = app.path().resource_dir().ok();
    let sidecar_root = resolve_sidecar_root(resource_dir)?;

    update_splash_status(app, "Applying database migrations…");
    let root_for_migrate = sidecar_root.clone();
    let db_url_for_migrate = database_url.clone();
    tokio::task::spawn_blocking(move || run_migrations_and_seed(&root_for_migrate, &db_url_for_migrate))
        .await
        .map_err(|e| format!("Migration task panicked: {e}"))??;

    update_splash_status(app, "Starting Almanac workspace server…");
    let mut sidecar =
        ManagedSidecar::spawn(&sidecar_root, &paths, &database_url, Some(&control_bridge))?;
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
            .map_err(|e| format!("Failed to navigate WebView to Almanac: {e}"))?;
    }

    Ok(())
}

/// Ordered graceful teardown: stops the Next.js sidecar first so bundled binaries
/// are unlocked on Windows, then flushes PostgreSQL WAL (`pg_ctl stop -m fast`).
async fn stop_managed_runtime(
    runtime: Arc<Mutex<ManagedRuntime>>,
    shutting_down: Arc<AtomicBool>,
) {
    shutting_down.store(true, Ordering::SeqCst);
    let mut guard = runtime.lock().await;
    if let Some(mut sidecar) = guard.sidecar.take() {
        sidecar.stop();
    }
    if let Some(mut db) = guard.database.take() {
        db.stop().await;
    }
}

/// Ordered graceful shutdown + app exit invoked by Tray -> Quit or early splash close.
fn trigger_clean_shutdown<R: Runtime>(
    app: AppHandle<R>,
    runtime: Arc<Mutex<ManagedRuntime>>,
    shutting_down: Arc<AtomicBool>,
) {
    if shutting_down.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        stop_managed_runtime(runtime, shutting_down).await;
        app.exit(0);
    });
}

/// Returns true for URLs that should stay inside the Dossier WebView (bundled
/// splash assets, in-app blob/data downloads, and our own loopback server).
fn is_internal_url(url: &Url, app_port: u16) -> bool {
    let scheme = url.scheme();
    if matches!(scheme, "tauri" | "about" | "blob" | "data") {
        return true;
    }
    let host = url.host_str().unwrap_or_default();
    if matches!(scheme, "http" | "https") && host == "tauri.localhost" {
        return true;
    }
    if scheme == "http"
        && matches!(host, "127.0.0.1" | "localhost")
        && url.port_or_known_default() == Some(app_port)
    {
        return true;
    }
    false
}

/// Allows splash assets and our own loopback port inside WebView; routes every
/// external http(s) URL (OAuth consent, job postings) to the OS system browser.
fn handle_navigation<R: Runtime>(app: &AppHandle<R>, url: &Url, app_port: u16) -> bool {
    if is_internal_url(url, app_port) {
        return true;
    }
    if matches!(url.scheme(), "https" | "http") {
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

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn internal_navigation_rules_allow_loopback_and_block_external_oauth() {
        assert!(is_internal_url(&Url::parse("http://tauri.localhost/index.html").unwrap(), 3030));
        assert!(is_internal_url(&Url::parse("https://tauri.localhost/index.html").unwrap(), 3030));
        assert!(is_internal_url(&Url::parse("http://127.0.0.1:3030/dashboard").unwrap(), 3030));
        assert!(is_internal_url(&Url::parse("http://localhost:3030/api/desktop/session").unwrap(), 3030));
        assert!(is_internal_url(&Url::parse("blob:http://127.0.0.1:3030/abc").unwrap(), 3030));
        assert!(!is_internal_url(&Url::parse("http://127.0.0.1:9999/other").unwrap(), 3030));
        assert!(!is_internal_url(&Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap(), 3030));
    }

    #[test]
    fn tauri_conf_leaves_windows_empty_because_setup_creates_main() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid tauri.conf.json");
        let windows = conf["app"]["windows"]
            .as_array()
            .expect("app.windows must be an array");
        assert!(
            windows.is_empty(),
            "app.windows must be empty so setup() creates `main` once with on_navigation attached"
        );
    }

    #[test]
    fn tauri_conf_enables_updater_artifacts_and_pubkey() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid tauri.conf.json");
        assert_eq!(conf["bundle"]["createUpdaterArtifacts"], serde_json::json!(true));
        let pubkey = conf["plugins"]["updater"]["pubkey"]
            .as_str()
            .expect("updater pubkey must be a string");
        assert!(pubkey.len() > 40, "updater pubkey must be populated");
        let endpoints = conf["plugins"]["updater"]["endpoints"]
            .as_array()
            .expect("updater endpoints must be an array");
        assert!(
            endpoints
                .iter()
                .any(|e| e.as_str().unwrap_or_default().contains("Arya-shivam/dossier/releases/latest/download/latest.json")),
            "updater endpoints must point to Arya-shivam/dossier latest.json"
        );
    }
}

#[cfg(test)]
mod e2e_smoke_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;

    fn http_get(port: u16, path: &str, cookie: Option<&str>) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect loopback");
        let cookie_header = cookie.map(|c| format!("Cookie: {c}\r\n")).unwrap_or_default();
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{cookie_header}Connection: close\r\n\r\n"
        );
        stream.write_all(req.as_bytes()).expect("write request");
        let mut response = String::new();
        stream.read_to_string(&mut response).expect("read response");
        response
    }

    /// Full Option C smoke test (requires `npm run build && npm run desktop:prepare` first).
    /// Run via: `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn full_desktop_boot_and_handshake_smoke() {
        let unique = config::generate_launch_token().expect("unique suffix");
        let temp_root = std::env::temp_dir().join(format!("dossier-desktop-smoke-{}", &unique[..12]));
        let paths = init_runtime_paths(temp_root.clone()).expect("init_runtime_paths");

        let sidecar_root = resolve_sidecar_root(None).expect("staged sidecar must exist");

        let mut db = ManagedDatabase::start_or_connect(&paths)
            .await
            .expect("embedded PostgreSQL 16 should start");
        let db_url = db.connection_url.clone();

        run_migrations_and_seed(&sidecar_root, &db_url).expect("migrations + seed should succeed");

        let mut sidecar = ManagedSidecar::spawn(&sidecar_root, &paths, &db_url, None)
            .expect("sidecar should spawn");

        let outcome: Result<(), String> = async {
            sidecar.wait_until_healthy(paths.app_port).await?;

            // 1. Exchange single-use launch token for encrypted HttpOnly session cookie.
            let handshake_path = format!("/api/desktop/session?token={}", paths.launch_token);
            let first = http_get(paths.app_port, &handshake_path, None);
            if !(first.starts_with("HTTP/1.1 307") || first.starts_with("HTTP/1.1 302")) {
                return Err(format!("expected redirect on first launch handshake, got:\n{first}"));
            }
            let expected_loc = format!("location: http://127.0.0.1:{}/", paths.app_port);
            if !first.to_ascii_lowercase().contains(&expected_loc) {
                return Err(format!("expected redirect to stay on 127.0.0.1 ({expected_loc}), got:\n{first}"));
            }
            let cookie_pair = first
                .lines()
                .find_map(|line| {
                    let lower = line.to_ascii_lowercase();
                    if lower.starts_with("set-cookie:") && lower.contains("dossier_session=") {
                        line.split_once(':')
                            .map(|(_, v)| v.trim().split(';').next().unwrap_or("").to_string())
                    } else {
                        None
                    }
                })
                .ok_or_else(|| format!("expected dossier_session cookie, got:\n{first}"))?;

            // 2. Following the redirect to `/` with the issued cookie must render 200 OK (not /login).
            let dashboard = http_get(paths.app_port, "/", Some(&cookie_pair));
            if !dashboard.starts_with("HTTP/1.1 200") {
                return Err(format!(
                    "expected 200 OK on authenticated GET /, got:\n{}",
                    dashboard.lines().take(15).collect::<Vec<_>>().join("\n")
                ));
            }

            // 3. Replaying the same launch token must be rejected with 403.
            let replay = http_get(paths.app_port, &handshake_path, None);
            if !replay.starts_with("HTTP/1.1 403") {
                return Err(format!("expected 403 on launch token replay, got:\n{replay}"));
            }
            Ok(())
        }
        .await;

        // 3. Always execute ordered teardown: stop Next.js sidecar first, then Embedded PostgreSQL.
        sidecar.stop();
        db.stop().await;
        if outcome.is_err() {
            if let Ok(log) = std::fs::read_to_string(paths.logs_dir.join("server.log")) {
                eprintln!("=== smoke test server.log ===\n{log}");
            }
        }
        let _ = std::fs::remove_dir_all(&temp_root);

        outcome.expect("desktop E2E boot & handshake smoke failed");
    }
}
