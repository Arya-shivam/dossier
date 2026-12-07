//! OS System Tray icon & menu (ADR-006).
//!
//! Closing the main window hides Dossier to the tray so the 6 background
//! schedulers (Gmail sync, nightly backups, job agent, briefings) stay alive.
//! Clicking "Quit Dossier" runs ordered teardown (Node sidecar -> PostgreSQL).

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Runtime,
};
use tauri_plugin_opener::OpenerExt;

pub const TRAY_ID: &str = "dossier-tray";
pub const MENU_OPEN: &str = "tray_open";
pub const MENU_DATA_DIR: &str = "tray_data_dir";
pub const MENU_CHECK_UPDATES: &str = "tray_check_updates";
pub const MENU_QUIT: &str = "tray_quit";

/// Brings the main Dossier window back from the system tray and focuses it.
pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Updates the system tray tooltip when a newer Almanac release is discovered.
pub fn set_tray_update_available<R: Runtime>(app: &AppHandle<R>, version: Option<&str>) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tip = match version {
            Some(ver) => format!("Almanac — Update available (v{})", ver.trim_start_matches('v')),
            None => "Almanac — Running locally".to_string(),
        };
        let _ = tray.set_tooltip(Some(tip));
    }
}

/// Registers the OS system tray icon and menu handlers.
pub fn setup_tray<R: Runtime, FQuit, FUpdate>(
    app: &AppHandle<R>,
    data_dir: std::path::PathBuf,
    on_check_updates: FUpdate,
    on_quit: FQuit,
) -> tauri::Result<()>
where
    FQuit: Fn(AppHandle<R>) + Send + Sync + 'static,
    FUpdate: Fn(AppHandle<R>) + Send + Sync + 'static,
{
    let open_item = MenuItem::with_id(app, MENU_OPEN, "Open Almanac", true, None::<&str>)?;
    let data_item = MenuItem::with_id(app, MENU_DATA_DIR, "Open Data Folder", true, None::<&str>)?;
    let update_item = MenuItem::with_id(
        app,
        MENU_CHECK_UPDATES,
        "Check for Updates…",
        true,
        None::<&str>,
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "Quit Almanac", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&open_item, &data_item, &update_item, &sep, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Almanac — Running locally")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            MENU_OPEN => show_main_window(app_handle),
            MENU_DATA_DIR => {
                let _ = app_handle
                    .opener()
                    .open_path(data_dir.to_string_lossy().to_string(), None::<&str>);
            }
            MENU_CHECK_UPDATES => on_check_updates(app_handle.clone()),
            MENU_QUIT => on_quit(app_handle.clone()),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}
