//! Embedded PostgreSQL 16 lifecycle supervisor (ADR-003).
//!
//! Dossier uses real PostgreSQL features (`citext`, `SELECT ... FOR UPDATE`,
//! `pg_advisory_xact_lock`, and 35 existing Prisma migrations). Running official
//! PostgreSQL binaries locally on `127.0.0.1` via `postgresql_embedded` keeps
//! 100% SQL parity with zero Docker installation required.

use crate::config::{pick_loopback_port, RuntimePaths};
use postgresql_embedded::{PostgreSQL, Settings, VersionReq};
use std::fs;
use std::path::Path;

const DB_NAME: &str = "dossier";
const PG_PASSWORD_FILE: &str = "pg-password";

/// Owns either an external connection string or a managed embedded PostgreSQL daemon.
pub struct ManagedDatabase {
    pub connection_url: String,
    instance: Option<PostgreSQL>,
}

impl ManagedDatabase {
    /// Connects to a user-configured external `DATABASE_URL` (via `config.json` or
    /// environment variable) or starts an isolated local PostgreSQL 16 cluster.
    pub async fn start_or_connect(paths: &RuntimePaths) -> Result<Self, String> {
        // Power-user / developer escape hatch: honor explicit external DATABASE_URL.
        if let Some(url) = paths
            .config
            .database_url
            .clone()
            .or_else(|| std::env::var("DOSSIER_EXTERNAL_DATABASE_URL").ok())
            .filter(|s| !s.trim().is_empty())
        {
            return Ok(Self {
                connection_url: url,
                instance: None,
            });
        }

        let password = ensure_pg_password(&paths.data_dir)?;
        let pg_port = pick_loopback_port(0)?;

        let mut settings = Settings::default();
        settings.version = VersionReq::parse("=16.6.0")
            .map_err(|e| format!("Invalid PostgreSQL version requirement: {e}"))?;
        settings.installation_dir = paths.pg_install_dir.clone();
        settings.data_dir = paths.pg_data_dir.clone();
        settings.host = "127.0.0.1".to_string();
        settings.port = pg_port;
        settings.username = "postgres".to_string();
        settings.password = password;
        // Persist user data across launches (never wipe pgdata on exit).
        settings.temporary = false;
        // Default 5s is too tight on slower Windows disks / AV scans during initdb.
        settings.timeout = Some(std::time::Duration::from_secs(30));

        let mut pg = PostgreSQL::new(settings);
        pg.setup()
            .await
            .map_err(|e| format!("Embedded PostgreSQL setup failed: {e}"))?;

        // If a previous Dossier process was force-killed (e.g. Ctrl+C or crash),
        // an orphaned postgres.exe may still hold pgdata/postmaster.pid. Stop it
        // cleanly before starting on our fresh loopback port.
        if paths.pg_data_dir.join("postmaster.pid").exists() {
            let _ = pg.stop().await;
        }

        pg.start().await.map_err(|e| {
            let log_hint = read_pg_start_log_tail(&paths.pg_data_dir)
                .map(|tail| format!("\n\nLast PostgreSQL log lines:\n{tail}"))
                .unwrap_or_default();
            format!("Embedded PostgreSQL failed to start: {e}{log_hint}")
        })?;

        let exists = pg
            .database_exists(DB_NAME)
            .await
            .map_err(|e| format!("Failed to check database '{DB_NAME}': {e}"))?;
        if !exists {
            pg.create_database(DB_NAME)
                .await
                .map_err(|e| format!("Failed to create database '{DB_NAME}': {e}"))?;
        }

        let connection_url = pg.settings().url(DB_NAME);
        Ok(Self {
            connection_url,
            instance: Some(pg),
        })
    }

    /// Gracefully stops the embedded PostgreSQL daemon (`pg_ctl stop -m fast`)
    /// so WAL flushes cleanly and `pgdata/` is never corrupted.
    pub async fn stop(&mut self) {
        if let Some(pg) = self.instance.take() {
            let _ = pg.stop().await;
        }
    }
}

/// Reads the last few lines of `pgdata/start.log` so startup errors on Windows
/// (where `pg_ctl` stdout/stderr are suppressed) remain actionable.
fn read_pg_start_log_tail(pg_data_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(pg_data_dir.join("start.log")).ok()?;
    let lines: Vec<&str> = raw.lines().rev().take(8).collect();
    if lines.is_empty() {
        return None;
    }
    Some(lines.into_iter().rev().collect::<Vec<_>>().join("\n"))
}

/// Generates and persists a local random password for the embedded Postgres
/// superuser inside `<AppData>/me.aien.dossier/pg-password`.
fn ensure_pg_password(data_dir: &Path) -> Result<String, String> {
    let path = data_dir.join(PG_PASSWORD_FILE);
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 24 {
            return Ok(trimmed.to_string());
        }
    }

    let mut bytes = [0u8; 24];
    getrandom::getrandom(&mut bytes)
        .map_err(|e| format!("OS CSPRNG failed for Postgres password: {e}"))?;
    let mut password = String::with_capacity(48);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut password, "{b:02x}");
    }

    fs::write(&path, format!("{password}\n"))
        .map_err(|e| format!("Failed to write {}: {e}", path.display()))?;
    Ok(password)
}
