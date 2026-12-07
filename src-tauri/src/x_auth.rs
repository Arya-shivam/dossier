//! Native WebView2 X (Twitter) session capture for zero-config Bookmark Sync (ADR-020).
//!
//! On Windows, Chrome 127+ holds an exclusive lock on `Network\Cookies` while running
//! and encrypts cookies with v20 App-Bound Encryption, blocking external CLI extractors.
//! Instead of asking users to copy `ct0` / `auth_token` out of DevTools, Almanac opens a
//! native Tauri WebView2 login window to `https://x.com/i/flow/login`, watches for both
//! authenticated cookies via `WebviewWindow::cookies_for_url` (which reads `HttpOnly`
//! cookies natively), hands them once over the 256-bit-authenticated loopback control
//! bridge to Next.js for AES-256-GCM storage, and closes the login window automatically.

use crate::tray::show_main_window;
use serde::Serialize;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::sync::Mutex;

const X_CONNECT_LABEL: &str = "x-connect";
const X_LOGIN_URL: &str = "https://x.com/i/flow/login";
const X_COOKIE_URL: &str = "https://x.com";
const TWITTER_COOKIE_URL: &str = "https://twitter.com";

const INITIAL_SETTLE_DELAY: Duration = Duration::from_millis(1_200);
const POLL_INTERVAL: Duration = Duration::from_millis(750);
const MAX_CONNECT_WAIT: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum XAuthStatus {
    Idle,
    Waiting,
    Captured,
    Cancelled,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XAuthStatusPayload {
    pub status: XAuthStatus,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XAuthConsumePayload {
    pub status: XAuthStatus,
    pub ct0: Option<String>,
    pub auth_token: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XAuthCookiesPayload {
    pub ct0: Option<String>,
    pub auth_token: Option<String>,
}

#[derive(Debug)]
struct InnerState {
    status: XAuthStatus,
    ct0: Option<String>,
    auth_token: Option<String>,
    error: Option<String>,
    session_id: u64,
}

/// Manages the native X login WebView window and one-time handoff of captured cookies.
pub struct XAuthManager {
    inner: Arc<Mutex<InnerState>>,
}

impl XAuthManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(InnerState {
                status: XAuthStatus::Idle,
                ct0: None,
                auth_token: None,
                error: None,
                session_id: 0,
            })),
        }
    }

    /// Returns the current login flow status without exposing cookies.
    pub async fn status_snapshot(&self) -> XAuthStatusPayload {
        let guard = self.inner.lock().await;
        XAuthStatusPayload {
            status: guard.status,
            error: guard.error.clone(),
        }
    }

    /// Consumes captured `(ct0, auth_token)` once and clears them from Rust memory.
    pub async fn consume_captured(&self) -> XAuthConsumePayload {
        let mut guard = self.inner.lock().await;
        if guard.status == XAuthStatus::Captured {
            let ct0 = guard.ct0.take();
            let auth_token = guard.auth_token.take();
            guard.status = XAuthStatus::Idle;
            guard.error = None;
            return XAuthConsumePayload {
                status: XAuthStatus::Captured,
                ct0,
                auth_token,
                error: None,
            };
        }
        XAuthConsumePayload {
            status: guard.status,
            ct0: None,
            auth_token: None,
            error: guard.error.clone(),
        }
    }

    /// Opens (or focuses) the native X sign-in window and polls until authenticated cookies appear.
    pub async fn start_connect<R: Runtime>(&self, app: AppHandle<R>) -> XAuthStatusPayload {
        let session_id = {
            let mut guard = self.inner.lock().await;
            guard.session_id = guard.session_id.saturating_add(1);
            guard.status = XAuthStatus::Waiting;
            guard.ct0 = None;
            guard.auth_token = None;
            guard.error = None;
            guard.session_id
        };

        let open_result = open_or_focus_x_window(&app, Arc::clone(&self.inner), session_id);
        if let Err(err) = open_result {
            let mut guard = self.inner.lock().await;
            if guard.session_id == session_id {
                guard.status = XAuthStatus::Error;
                guard.error = Some(err.clone());
            }
            return XAuthStatusPayload {
                status: XAuthStatus::Error,
                error: Some(err),
            };
        }

        let inner = Arc::clone(&self.inner);
        tauri::async_runtime::spawn(async move {
            poll_for_x_session(app, inner, session_id).await;
        });

        XAuthStatusPayload {
            status: XAuthStatus::Waiting,
            error: None,
        }
    }

    /// Silently reads persisted X cookies (`ct0`, `auth_token`) from Almanac's shared WebView2
    /// cookie store via the `main` window — zero popup needed after the first sign-in.
    pub async fn read_existing_cookies<R: Runtime>(&self, app: &AppHandle<R>) -> XAuthCookiesPayload {
        let Some(window) = app
            .get_webview_window(X_CONNECT_LABEL)
            .or_else(|| app.get_webview_window("main"))
        else {
            return XAuthCookiesPayload {
                ct0: None,
                auth_token: None,
            };
        };

        match tokio::task::spawn_blocking(move || read_x_cookies_blocking(&window)).await {
            Ok(Some((ct0, auth_token))) => XAuthCookiesPayload {
                ct0: Some(ct0),
                auth_token: Some(auth_token),
            },
            _ => XAuthCookiesPayload {
                ct0: None,
                auth_token: None,
            },
        }
    }

    /// Closes any open X sign-in window and removes X session cookies from WebView2 so the
    /// user can cleanly disconnect or switch X accounts.
    pub async fn disconnect<R: Runtime>(&self, app: &AppHandle<R>) -> XAuthStatusPayload {
        {
            let mut guard = self.inner.lock().await;
            guard.session_id = guard.session_id.saturating_add(1);
            guard.status = XAuthStatus::Idle;
            guard.ct0 = None;
            guard.auth_token = None;
            guard.error = None;
        }

        if let Some(connect_win) = app.get_webview_window(X_CONNECT_LABEL) {
            let _ = connect_win.close();
        }

        if let Some(main_win) = app.get_webview_window("main") {
            let _ = tokio::task::spawn_blocking(move || clear_x_cookies_blocking(&main_win)).await;
        }

        XAuthStatusPayload {
            status: XAuthStatus::Idle,
            error: None,
        }
    }
}

fn open_or_focus_x_window<R: Runtime>(
    app: &AppHandle<R>,
    inner: Arc<Mutex<InnerState>>,
    session_id: u64,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(X_CONNECT_LABEL) {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }

    let login_url = Url::parse(X_LOGIN_URL).map_err(|e| format!("Invalid X login URL: {e}"))?;
    let window = WebviewWindowBuilder::new(app, X_CONNECT_LABEL, WebviewUrl::External(login_url))
        .title("Connect X — Almanac")
        .inner_size(520.0, 740.0)
        .min_inner_size(420.0, 560.0)
        .center()
        .build()
        .map_err(|e| format!("Could not open X sign-in window: {e}"))?;

    let _ = window.set_focus();

    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let inner = Arc::clone(&inner);
            tauri::async_runtime::spawn(async move {
                let mut guard = inner.lock().await;
                if guard.session_id == session_id && guard.status == XAuthStatus::Waiting {
                    guard.status = XAuthStatus::Cancelled;
                }
            });
        }
    });

    Ok(())
}

async fn poll_for_x_session<R: Runtime>(
    app: AppHandle<R>,
    inner: Arc<Mutex<InnerState>>,
    session_id: u64,
) {
    tokio::time::sleep(INITIAL_SETTLE_DELAY).await;
    let started = Instant::now();

    loop {
        if started.elapsed() > MAX_CONNECT_WAIT {
            let mut guard = inner.lock().await;
            if guard.session_id == session_id && guard.status == XAuthStatus::Waiting {
                guard.status = XAuthStatus::Error;
                guard.error = Some("X sign-in timed out. Click Connect X to try again.".to_string());
            }
            if let Some(win) = app.get_webview_window(X_CONNECT_LABEL) {
                let _ = win.close();
            }
            return;
        }

        {
            let guard = inner.lock().await;
            if guard.session_id != session_id || guard.status != XAuthStatus::Waiting {
                return;
            }
        }

        let Some(window) = app.get_webview_window(X_CONNECT_LABEL) else {
            let mut guard = inner.lock().await;
            if guard.session_id == session_id && guard.status == XAuthStatus::Waiting {
                guard.status = XAuthStatus::Cancelled;
            }
            return;
        };

        let win_for_probe = window.clone();
        let probe = tokio::task::spawn_blocking(move || {
            let current_url = win_for_probe.url().ok();
            let cookies = read_x_cookies_blocking(&win_for_probe);
            (current_url, cookies)
        })
        .await;

        if let Ok((current_url, Some((ct0, auth_token)))) = probe {
            let still_on_login = current_url.as_ref().is_some_and(is_login_flow_url);
            if !still_on_login {
                {
                    let mut guard = inner.lock().await;
                    if guard.session_id != session_id || guard.status != XAuthStatus::Waiting {
                        return;
                    }
                    guard.ct0 = Some(ct0);
                    guard.auth_token = Some(auth_token);
                    guard.status = XAuthStatus::Captured;
                    guard.error = None;
                }
                let _ = window.close();
                show_main_window(&app);
                return;
            }
        }

        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

fn read_x_cookies_blocking<R: Runtime>(window: &WebviewWindow<R>) -> Option<(String, String)> {
    let mut pairs = Vec::new();
    for raw_url in [X_COOKIE_URL, TWITTER_COOKIE_URL] {
        let Ok(url) = Url::parse(raw_url) else {
            continue;
        };
        if let Ok(cookies) = window.cookies_for_url(url) {
            for cookie in cookies {
                pairs.push((cookie.name().to_string(), cookie.value().to_string()));
            }
        }
    }
    extract_x_cookies_from_pairs(&pairs)
}

fn clear_x_cookies_blocking<R: Runtime>(window: &WebviewWindow<R>) {
    for raw_url in [X_COOKIE_URL, TWITTER_COOKIE_URL] {
        let Ok(url) = Url::parse(raw_url) else {
            continue;
        };
        if let Ok(cookies) = window.cookies_for_url(url) {
            for cookie in cookies {
                if matches!(cookie.name(), "ct0" | "auth_token") {
                    let _ = window.delete_cookie(cookie);
                }
            }
        }
    }
}

fn extract_x_cookies_from_pairs(pairs: &[(String, String)]) -> Option<(String, String)> {
    let mut ct0: Option<String> = None;
    let mut auth_token: Option<String> = None;

    for (name, value) in pairs {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        if name == "ct0" && ct0.is_none() {
            ct0 = Some(trimmed.to_string());
        } else if name == "auth_token" && auth_token.is_none() {
            auth_token = Some(trimmed.to_string());
        }
    }

    match (ct0, auth_token) {
        (Some(c), Some(a)) => Some((c, a)),
        _ => None,
    }
}

/// Returns true while the sign-in window is still on an authentication / OAuth handoff page,
/// ensuring we wait until X redirects to an authenticated page (e.g. `/home`) before closing.
fn is_login_flow_url(url: &Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host.contains("google.com") || host.contains("apple.com") || host.contains("arkoselabs") {
        return true;
    }
    let path = url.path().to_ascii_lowercase();
    path.starts_with("/i/flow/login")
        || path.starts_with("/i/flow/signup")
        || path.starts_with("/login")
        || path.starts_with("/logout")
        || path.starts_with("/account/access")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_both_ct0_and_auth_token_when_present() {
        let pairs = vec![
            ("guest_id".to_string(), "v1%3A123".to_string()),
            ("ct0".to_string(), "csrf_abc123".to_string()),
            ("auth_token".to_string(), "auth_xyz789".to_string()),
        ];
        assert_eq!(
            extract_x_cookies_from_pairs(&pairs),
            Some(("csrf_abc123".to_string(), "auth_xyz789".to_string()))
        );
    }

    #[test]
    fn returns_none_when_auth_token_is_missing_or_blank() {
        let pairs = vec![
            ("ct0".to_string(), "csrf_abc123".to_string()),
            ("auth_token".to_string(), "   ".to_string()),
        ];
        assert_eq!(extract_x_cookies_from_pairs(&pairs), None);
    }

    #[test]
    fn detects_login_and_sso_urls_versus_authenticated_home() {
        assert!(is_login_flow_url(&Url::parse("https://x.com/i/flow/login").unwrap()));
        assert!(is_login_flow_url(&Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap()));
        assert!(!is_login_flow_url(&Url::parse("https://x.com/home").unwrap()));
        assert!(!is_login_flow_url(&Url::parse("https://x.com/i/bookmarks").unwrap()));
    }
}
