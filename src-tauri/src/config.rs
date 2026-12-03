//! Desktop configuration, AppData directory layout, loopback port selection,
//! and single-use launch token generation (see docs/desktop-spec/02-LLD.md).

use serde::{Deserialize, Serialize};
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};

/// Preferred loopback TCP port for Dossier Desktop (ADR-007).
/// Falls back to an OS-assigned ephemeral port if 34821 is already busy.
pub const PREFERRED_APP_PORT: u16 = 34821;

/// Optional user overrides persisted in `<AppData>/me.aien.dossier/config.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DesktopConfig {
    /// Optional external PostgreSQL URL (e.g. Neon or self-hosted Postgres).
    /// When omitted, Dossier Desktop manages an embedded PostgreSQL 16 instance.
    pub database_url: Option<String>,
    /// Optional fixed localhost port override for the Next.js sidecar.
    pub port: Option<u16>,
    /// Optional custom path to Chrome/Edge executable for PDF export (ADR-004).
    pub chrome_executable: Option<String>,
}

/// Concrete paths & ephemeral boot parameters for one Dossier Desktop run.
#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub data_dir: PathBuf,
    pub pg_data_dir: PathBuf,
    pub pg_install_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub config: DesktopConfig,
    pub app_port: u16,
    pub launch_token: String,
}

/// Strips Windows extended-length verbatim path prefixes (`\\?\C:\...` -> `C:\...`,
/// `\\?\UNC\host\share` -> `\\host\share`). Tauri's `resource_dir()` uses
/// `std::fs::canonicalize()` on Windows, which prepends `\\?\` and causes Node.js
/// `fs.realpathSync` to fail with `EISDIR: illegal operation on a directory, lstat 'C:'`.
pub fn normalize_host_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(stripped) = path.to_str().and_then(strip_windows_verbatim_str) {
            return PathBuf::from(stripped);
        }
    }
    path
}

#[cfg(any(windows, test))]
fn strip_windows_verbatim_str(s: &str) -> Option<String> {
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return Some(format!(r"\\{rest}"));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return Some(rest.to_string());
    }
    None
}

/// Ensures AppData subdirectories exist, reads optional `config.json`, chooses a
/// free loopback port, and mints a fresh 256-bit launch token.
pub fn init_runtime_paths(data_dir: PathBuf) -> Result<RuntimePaths, String> {
    let data_dir = normalize_host_path(data_dir);
    let pg_data_dir = data_dir.join("pgdata");
    let pg_install_dir = data_dir.join("pg-bin");
    let logs_dir = data_dir.join("logs");

    for dir in [&data_dir, &pg_data_dir, &pg_install_dir, &logs_dir] {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Failed to create directory {}: {e}", dir.display()))?;
    }

    let config = load_config(&data_dir)?;
    let preferred = config.port.unwrap_or(PREFERRED_APP_PORT);
    let app_port = pick_loopback_port(preferred)?;
    let launch_token = generate_launch_token()?;

    Ok(RuntimePaths {
        data_dir,
        pg_data_dir,
        pg_install_dir,
        logs_dir,
        config,
        app_port,
        launch_token,
    })
}

fn load_config(data_dir: &Path) -> Result<DesktopConfig, String> {
    let path = data_dir.join("config.json");
    if !path.exists() {
        return Ok(DesktopConfig::default());
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))
}

/// Tries to bind `127.0.0.1:<preferred>`, falling back to an OS-assigned free
/// loopback port (`127.0.0.1:0`) if the preferred port is occupied.
pub fn pick_loopback_port(preferred: u16) -> Result<u16, String> {
    if let Ok(listener) = TcpListener::bind(("127.0.0.1", preferred)) {
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        drop(listener);
        return Ok(port);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Could not allocate a free loopback port: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    drop(listener);
    Ok(port)
}

/// Generates a 32-byte (64 hex char) cryptographically random single-use nonce
/// using the OS CSPRNG (`getrandom`) for `/api/desktop/session` (ADR-005).
pub fn generate_launch_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes)
        .map_err(|e| format!("OS CSPRNG failed while creating launch token: {e}"))?;
    let mut hex = String::with_capacity(64);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_token_is_64_lowercase_hex_chars_and_unique() {
        let a = generate_launch_token().expect("token a");
        let b = generate_launch_token().expect("token b");
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn pick_loopback_port_returns_nonzero_port() {
        let port = pick_loopback_port(0).expect("free port");
        assert!(port > 0);
    }

    #[test]
    fn strips_windows_verbatim_and_unc_prefixes() {
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\C:\Users\dev\dossier\resources\sidecar"),
            Some(r"C:\Users\dev\dossier\resources\sidecar".to_string())
        );
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\UNC\fileserver\share\dossier"),
            Some(r"\\fileserver\share\dossier".to_string())
        );
        assert_eq!(strip_windows_verbatim_str(r"C:\Users\dev\dossier"), None);
        assert_eq!(strip_windows_verbatim_str("/Applications/Dossier.app"), None);
    }
}
