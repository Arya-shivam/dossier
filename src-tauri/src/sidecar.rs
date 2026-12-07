//! Next.js standalone sidecar lifecycle & `/api/health` readiness probe (ADR-002).

use crate::config::{normalize_host_path, RuntimePaths};
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Windows process creation flag that hides the console window for child Node processes.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const HEALTH_TIMEOUT: Duration = Duration::from_secs(60);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(200);

/// Holds the running Node.js Next.js standalone server child process.
pub struct ManagedSidecar {
    child: Option<Child>,
}

/// Locates the staged sidecar directory (`resources/sidecar` in production bundles,
/// or `src-tauri/resources/sidecar` during local `cargo tauri dev`).
pub fn resolve_sidecar_root(resource_dir: Option<PathBuf>) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(res) = resource_dir {
        let res = normalize_host_path(res);
        candidates.push(res.join("sidecar"));
        candidates.push(res.join("resources").join("sidecar"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        let cwd = normalize_host_path(cwd);
        candidates.push(cwd.join("resources").join("sidecar"));
        candidates.push(cwd.join("src-tauri").join("resources").join("sidecar"));
    }

    for candidate in &candidates {
        if candidate.join("server").join("server.js").exists() {
            return Ok(normalize_host_path(candidate.clone()));
        }
    }

    let tried = candidates
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    Err(format!(
        "Staged Next.js sidecar not found (checked: {tried}). Run `npm run desktop:prepare` first."
    ))
}

fn node_binary(sidecar_root: &Path) -> PathBuf {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let bundled = sidecar_root.join("bin").join(name);
    if bundled.exists() {
        bundled
    } else {
        // Fallback to PATH in local development if portable node wasn't copied.
        PathBuf::from(name)
    }
}

/// Applies all pending Prisma migrations and runs the idempotent built-in theme
/// seed before booting the Next.js server (mirrors `docker/start.sh`).
pub fn run_migrations_and_seed(
    sidecar_root: &Path,
    database_url: &str,
) -> Result<(), String> {
    let tools_dir = sidecar_root.join("tools");
    let prisma_cli = tools_dir
        .join("node_modules")
        .join("prisma")
        .join("build")
        .join("index.js");
    let seed_script = tools_dir.join("seed.mjs");
    let node = node_binary(sidecar_root);

    if prisma_cli.exists() {
        let mut cmd = Command::new(&node);
        cmd.current_dir(&tools_dir)
            .arg(&prisma_cli)
            .args(["migrate", "deploy"])
            .env("DATABASE_URL", database_url);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let output = cmd
            .output()
            .map_err(|e| format!("Failed to run prisma migrate deploy: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Database migration failed: {stderr}"));
        }
    }

    if seed_script.exists() {
        let mut cmd = Command::new(&node);
        cmd.current_dir(&tools_dir)
            .arg(&seed_script)
            .env("DATABASE_URL", database_url);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let output = cmd
            .output()
            .map_err(|e| format!("Failed to run database seed: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Database seed failed: {stderr}"));
        }
    }

    Ok(())
}

/// Credentials for the Tauri loopback control server (ADR-019).
#[derive(Debug, Clone)]
pub struct ControlBridgeEnv {
    pub port: u16,
    pub token: String,
}

impl ManagedSidecar {
    /// Spawns `node server.js` strictly bound to `127.0.0.1:<app_port>` with
    /// desktop runtime environment variables (`DOSSIER_DESKTOP=1`).
    pub fn spawn(
        sidecar_root: &Path,
        paths: &RuntimePaths,
        database_url: &str,
        control_bridge: Option<&ControlBridgeEnv>,
    ) -> Result<Self, String> {
        let server_dir = sidecar_root.join("server");
        let server_js = server_dir.join("server.js");
        let node = node_binary(sidecar_root);

        let log_path = paths.logs_dir.join("server.log");
        let stdout_log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("Failed to open {}: {e}", log_path.display()))?;
        let stderr_log = stdout_log
            .try_clone()
            .map_err(|e| format!("Failed to clone server log handle: {e}"))?;

        let mut cmd = Command::new(&node);
        cmd.current_dir(&server_dir)
            .arg(&server_js)
            .env("NODE_ENV", "production")
            .env("NEXT_TELEMETRY_DISABLED", "1")
            .env("HOSTNAME", "127.0.0.1")
            .env("PORT", paths.app_port.to_string())
            .env("DOSSIER_DESKTOP", "1")
            .env("DOSSIER_DATA_DIR", &paths.data_dir)
            .env("DOSSIER_DESKTOP_LAUNCH_TOKEN", &paths.launch_token)
            .env("DATABASE_URL", database_url)
            .stdout(Stdio::from(stdout_log))
            .stderr(Stdio::from(stderr_log));

        if let Some(bridge) = control_bridge {
            cmd.env("DOSSIER_DESKTOP_CONTROL_PORT", bridge.port.to_string())
                .env("DOSSIER_DESKTOP_CONTROL_TOKEN", &bridge.token);
        }

        let bundled_ft_cli = sidecar_root
            .join("tools")
            .join("node_modules")
            .join("fieldtheory")
            .join("bin")
            .join("ft.mjs");
        if bundled_ft_cli.exists() {
            cmd.env("DOSSIER_FIELDTHEORY_CLI", &bundled_ft_cli);
        }

        if let Some(chrome) = &paths.config.chrome_executable {
            if !chrome.trim().is_empty() {
                cmd.env("DOSSIER_CHROME_EXECUTABLE", chrome);
            }
        }

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn Next.js sidecar ({}): {e}", node.display()))?;

        Ok(Self { child: Some(child) })
    }

    /// Polls `GET http://127.0.0.1:<port>/api/health` every 200ms until HTTP 200
    /// is returned or `HEALTH_TIMEOUT` (30s) elapses.
    pub async fn wait_until_healthy(&mut self, port: u16) -> Result<(), String> {
        let deadline = Instant::now() + HEALTH_TIMEOUT;
        loop {
            if let Some(child) = self.child.as_mut() {
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(format!(
                        "Next.js server exited prematurely with status {status}. Check logs/server.log."
                    ));
                }
            }

            let last_probe = match probe_health_once(port) {
                Ok(()) => return Ok(()),
                Err(detail) => detail,
            };

            if Instant::now() >= deadline {
                return Err(format!(
                    "Timed out waiting for Almanac server on 127.0.0.1:{port}/api/health after {}s (last probe: {last_probe}).",
                    HEALTH_TIMEOUT.as_secs()
                ));
            }
            tokio::time::sleep(HEALTH_POLL_INTERVAL).await;
        }
    }

    /// Terminates the managed Next.js child process cleanly on Quit.
    pub fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for ManagedSidecar {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Minimal zero-dependency HTTP/1.1 health probe over `127.0.0.1:<port>` so we
/// don't need to pull `reqwest`/`rustls` into the Rust binary just for localhost.
fn probe_health_once(port: u16) -> Result<(), String> {
    let mut stream = TcpStream::connect_timeout(
        &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_millis(500),
    )
    .map_err(|e| format!("tcp connect: {e}"))?;

    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("tcp write: {e}"))?;

    let mut buf = [0u8; 256];
    let n = stream.read(&mut buf).map_err(|e| format!("tcp read: {e}"))?;
    let head = String::from_utf8_lossy(&buf[..n]);
    let status_line = head.lines().next().unwrap_or("<empty>").trim();
    if status_line.starts_with("HTTP/1.1 200") || status_line.starts_with("HTTP/1.0 200") {
        Ok(())
    } else {
        Err(format!("status={status_line}"))
    }
}
