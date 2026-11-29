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

pub const MENU_OPEN: &str = "tray_open";
pub const MENU_DATA_DIR: &str = "tray_data_dir";
pub const MENU_QUIT: &str = "tray_quit";

/// Brings the main Dossier window back from the system tray and focuses it.
pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Registers the OS system tray icon and menu handlers.
pub fn setup_tray<R: Runtime, F>(
    app: &AppHandle<R>,
    data_dir: std::path::PathBuf,
    on_quit: F,
) -> tauri::Result<()>
where
    F: Fn(AppHandle<R>) + Send + Sync + 'static,
{
    let open_item = MenuItem::with_id(app, MENU_OPEN, "Open Dossier", true, None::<&str>)?;
    let data_item = MenuItem::with_id(app, MENU_DATA_DIR, "Open Data Folder", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "Quit Dossier", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&open_item, &data_item, &sep, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("dossier-tray")
        .menu(&menu)
        .tooltip("Dossier — Running locally")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            MENU_OPEN => show_main_window(app_handle),
            MENU_DATA_DIR => {
                let _ = app_handle
                    .opener()
                    .open_path(data_dir.to_string_lossy().to_string(), None::<&str>);
            }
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
