//! Ephemeral loopback-only HTTP control server for Next.js -> Tauri native commands (ADR-019).
//!
//! Keeps `withGlobalTauri: false` and strict `connect-src 'self'` CSP intact by letting
//! the authenticated Next.js `/api/desktop/update` route talk to the Tauri supervisor over
//! `127.0.0.1:<ephemeral>` guarded by a 256-bit OS-CSPRNG bearer token that only lives in
//! Rust + Next.js sidecar memory.

use crate::updater::UpdaterManager;
use crate::x_auth::XAuthManager;
use std::future::Future;
use std::sync::Arc;
use tauri::{AppHandle, Runtime};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const MAX_HEADER_BYTES: usize = 8192;

/// Spawns the loopback control server on `127.0.0.1:0` and returns the bound ephemeral port.
pub async fn start_control_server<R, F, Fut>(
    app: AppHandle<R>,
    updater: Arc<UpdaterManager>,
    x_auth: Arc<XAuthManager>,
    token: String,
    prepare_shutdown: F,
) -> Result<u16, String>
where
    R: Runtime,
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("Failed to bind desktop control server: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read desktop control server port: {e}"))?
        .port();

    let token = Arc::new(token);
    let prepare_shutdown = Arc::new(prepare_shutdown);

    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _addr)) = listener.accept().await else {
                continue;
            };
            let app = app.clone();
            let updater = Arc::clone(&updater);
            let x_auth = Arc::clone(&x_auth);
            let token = Arc::clone(&token);
            let prepare_shutdown = Arc::clone(&prepare_shutdown);

            tauri::async_runtime::spawn(async move {
                handle_connection(stream, app, updater, x_auth, &token, prepare_shutdown).await;
            });
        }
    });

    Ok(port)
}

async fn handle_connection<R, F, Fut>(
    mut stream: TcpStream,
    app: AppHandle<R>,
    updater: Arc<UpdaterManager>,
    x_auth: Arc<XAuthManager>,
    expected_token: &str,
    prepare_shutdown: Arc<F>,
) where
    R: Runtime,
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let Some(req) = read_http_head(&mut stream).await else {
        let _ = write_json(&mut stream, "400 Bad Request", r#"{"error":"Malformed request"}"#).await;
        return;
    };

    if !is_authorized(&req.authorization, expected_token) {
        let _ = write_json(&mut stream, "401 Unauthorized", r#"{"error":"Unauthorized"}"#).await;
        return;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/update/status") => {
            let snap = updater.snapshot().await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "200 OK", &body).await;
        }
        ("POST", "/update/check") => {
            let snap = updater.check_for_update(&app).await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "200 OK", &body).await;
        }
        ("POST", "/update/install") => {
            let shutdown_fn = Arc::clone(&prepare_shutdown);
            let snap = updater
                .start_install(app, move || (shutdown_fn)())
                .await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "202 Accepted", &body).await;
        }
        ("GET", "/x-auth/status") => {
            let snap = x_auth.status_snapshot().await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "200 OK", &body).await;
        }
        ("POST", "/x-auth/connect") => {
            let snap = x_auth.start_connect(app).await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "200 OK", &body).await;
        }
        ("POST", "/x-auth/consume") => {
            let snap = x_auth.consume_captured().await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "200 OK", &body).await;
        }
        ("GET", "/x-auth/cookies") => {
            let snap = x_auth.read_existing_cookies(&app).await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "200 OK", &body).await;
        }
        ("POST", "/x-auth/disconnect") => {
            let snap = x_auth.disconnect(&app).await;
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            let _ = write_json(&mut stream, "200 OK", &body).await;
        }
        (
            _,
            "/update/status"
            | "/update/check"
            | "/update/install"
            | "/x-auth/status"
            | "/x-auth/connect"
            | "/x-auth/consume"
            | "/x-auth/cookies"
            | "/x-auth/disconnect",
        ) => {
            let _ = write_json(&mut stream, "405 Method Not Allowed", r#"{"error":"Method not allowed"}"#).await;
        }
        _ => {
            let _ = write_json(&mut stream, "404 Not Found", r#"{"error":"Not found"}"#).await;
        }
    }
}

struct ParsedHead {
    method: String,
    path: String,
    authorization: Option<String>,
}

async fn read_http_head(stream: &mut TcpStream) -> Option<ParsedHead> {
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0u8; 1024];

    loop {
        let n = stream.read(&mut tmp).await.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() >= MAX_HEADER_BYTES {
            break;
        }
    }

    parse_http_head(&buf)
}

fn parse_http_head(raw: &[u8]) -> Option<ParsedHead> {
    let text = std::str::from_utf8(raw).ok()?;
    let head = text.split("\r\n\r\n").next().unwrap_or(text);
    let mut lines = head.lines();
    let request_line = lines.next()?.trim();
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let raw_target = parts.next()?;
    let path = raw_target.split('?').next().unwrap_or(raw_target).to_string();

    let mut authorization = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("authorization") {
                authorization = Some(value.trim().to_string());
            }
        }
    }

    Some(ParsedHead {
        method,
        path,
        authorization,
    })
}

fn is_authorized(header: &Option<String>, expected_token: &str) -> bool {
    let Some(value) = header.as_deref() else {
        return false;
    };
    let Some(candidate) = value.strip_prefix("Bearer ") else {
        return false;
    };
    constant_time_eq(candidate.as_bytes(), expected_token.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn write_json(stream: &mut TcpStream, status: &str, body: &str) -> std::io::Result<()> {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_method_path_and_bearer_header() {
        let raw = b"POST /update/check?foo=1 HTTP/1.1\r\nHost: 127.0.0.1:1234\r\nAuthorization: Bearer secret123\r\n\r\n";
        let head = parse_http_head(raw).expect("valid HTTP head");
        assert_eq!(head.method, "POST");
        assert_eq!(head.path, "/update/check");
        assert!(is_authorized(&head.authorization, "secret123"));
        assert!(!is_authorized(&head.authorization, "wrong"));
        assert!(!is_authorized(&None, "secret123"));
    }

    #[test]
    fn constant_time_eq_compares_all_bytes() {
        assert!(constant_time_eq(b"abcdef", b"abcdef"));
        assert!(!constant_time_eq(b"abcdef", b"abcdeg"));
        assert!(!constant_time_eq(b"abcdef", b"abcde"));
    }
}
