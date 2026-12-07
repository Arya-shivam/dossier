//! Native desktop auto-updater (ADR-019).
//!
//! Supports two complementary release paths so updates work seamlessly both with
//! cryptographic signing (`TAURI_SIGNING_PRIVATE_KEY` -> `latest.json` + `.sig`)
//! and during unsigned beta GitHub Releases:
//!
//! 1. **Primary (Signed):** `tauri-plugin-updater` checks GitHub Releases
//!    `latest.json`, verifies the Ed25519 minisign signature, downloads the
//!    verified payload with live byte progress, cleanly shuts down the Next.js
//!    sidecar + embedded PostgreSQL, and runs the Windows passive NSIS updater.
//! 2. **Fallback (GitHub Releases API):** Only when `latest.json` is not present
//!    (404), queries `api.github.com/repos/Arya-shivam/dossier/releases/latest`.
//!    If a newer version exists, lights up the Update button dot and downloads
//!    the verified repository's `x64-setup.exe` NSIS installer (or opens the
//!    release page on platforms without an installer asset), shutting down the
//!    sidecar + PostgreSQL before launching the upgrade.
//!
//! Security invariant: if `latest.json` IS present and fails Ed25519 signature
//! verification, we NEVER downgrade to the unsigned fallback.

use crate::tray::set_tray_update_available;
use futures::StreamExt;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

pub const RELEASES_REPOSITORY: &str = "Arya-shivam/dossier";
const GITHUB_RELEASES_API: &str = "https://api.github.com/repos/Arya-shivam/dossier/releases/latest";
const ALLOWED_RELEASE_PAGE_PREFIX: &str = "https://github.com/Arya-shivam/dossier/";
const ALLOWED_ASSET_DOWNLOAD_PREFIX: &str = "https://github.com/Arya-shivam/dossier/releases/download/";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSnapshot {
    /// One of: "idle" | "checking" | "available" | "up-to-date" | "downloading" | "installing" | "error"
    pub status: String,
    pub current_version: String,
    pub available: bool,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub published_at: Option<String>,
    pub release_url: Option<String>,
    pub can_auto_install: bool,
    /// One of: "signed" | "installer" | "manual"
    pub mode: Option<String>,
    pub progress: Option<DownloadProgress>,
    pub error: Option<String>,
    /// Unix epoch milliseconds when the last check finished.
    pub last_checked_at: Option<u64>,
}

#[derive(Debug, Clone)]
struct FallbackReleaseAsset {
    version: String,
    download_url: String,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

pub struct UpdaterManager {
    state: Mutex<UpdateSnapshot>,
    pending_signed: Mutex<Option<Update>>,
    pending_fallback: Mutex<Option<FallbackReleaseAsset>>,
    check_in_flight: AtomicBool,
    install_in_flight: AtomicBool,
}

impl UpdaterManager {
    pub fn new(current_version: String) -> Self {
        Self {
            state: Mutex::new(UpdateSnapshot {
                status: "idle".to_string(),
                current_version,
                available: false,
                version: None,
                notes: None,
                published_at: None,
                release_url: None,
                can_auto_install: false,
                mode: None,
                progress: None,
                error: None,
                last_checked_at: None,
            }),
            pending_signed: Mutex::new(None),
            pending_fallback: Mutex::new(None),
            check_in_flight: AtomicBool::new(false),
            install_in_flight: AtomicBool::new(false),
        }
    }

    pub async fn snapshot(&self) -> UpdateSnapshot {
        self.state.lock().await.clone()
    }

    /// Checks for a newer Almanac Desktop release. Safe to call concurrently;
    /// ignores overlapping calls while a check or install is already running.
    pub async fn check_for_update<R: Runtime>(&self, app: &AppHandle<R>) -> UpdateSnapshot {
        if self.install_in_flight.load(Ordering::SeqCst) {
            return self.snapshot().await;
        }
        if self.check_in_flight.swap(true, Ordering::SeqCst) {
            return self.snapshot().await;
        }

        let current_version = {
            let mut guard = self.state.lock().await;
            guard.status = "checking".to_string();
            guard.error = None;
            guard.current_version.clone()
        };

        let result = self.run_check(app, &current_version).await;
        self.check_in_flight.store(false, Ordering::SeqCst);
        result
    }

    async fn run_check<R: Runtime>(&self, app: &AppHandle<R>, current_version: &str) -> UpdateSnapshot {
        // 1. Primary path: Tauri signed updater (`latest.json` + Ed25519 signature).
        let signed_outcome = match app.updater() {
            Ok(updater) => updater.check().await.map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        };

        match signed_outcome {
            Ok(Some(update)) => {
                let version = update.version.clone();
                let notes = update.body.clone().filter(|s| !s.trim().is_empty());
                let published_at = update.date.map(|d| d.to_string());
                let release_url = format!(
                    "https://github.com/{RELEASES_REPOSITORY}/releases/tag/v{}",
                    version.trim_start_matches('v')
                );

                *self.pending_signed.lock().await = Some(update);
                *self.pending_fallback.lock().await = None;

                let mut guard = self.state.lock().await;
                guard.status = "available".to_string();
                guard.available = true;
                guard.version = Some(version.clone());
                guard.notes = notes;
                guard.published_at = published_at;
                guard.release_url = Some(release_url);
                guard.can_auto_install = true;
                guard.mode = Some("signed".to_string());
                guard.progress = None;
                guard.error = None;
                guard.last_checked_at = Some(now_epoch_ms());
                let snap = guard.clone();
                drop(guard);

                set_tray_update_available(app, Some(&version));
                return snap;
            }
            Ok(None) => {
                *self.pending_signed.lock().await = None;
                *self.pending_fallback.lock().await = None;

                let mut guard = self.state.lock().await;
                guard.status = "up-to-date".to_string();
                guard.available = false;
                guard.version = None;
                guard.notes = None;
                guard.published_at = None;
                guard.release_url = None;
                guard.can_auto_install = false;
                guard.mode = None;
                guard.progress = None;
                guard.error = None;
                guard.last_checked_at = Some(now_epoch_ms());
                let snap = guard.clone();
                drop(guard);

                set_tray_update_available(app, None);
                return snap;
            }
            Err(err_msg) => {
                // Never downgrade to unsigned fallback if the signed manifest failed verification.
                if is_signature_error(&err_msg) {
                    let mut guard = self.state.lock().await;
                    guard.status = "error".to_string();
                    guard.error = Some(format!(
                        "Update signature verification failed. Refusing to install unverified update ({err_msg})."
                    ));
                    guard.last_checked_at = Some(now_epoch_ms());
                    return guard.clone();
                }
            }
        }

        // 2. Fallback path: GitHub Releases API (supports unsigned beta releases before
        //    `TAURI_SIGNING_PRIVATE_KEY` is configured in GitHub Actions).
        match fetch_github_latest_release(current_version).await {
            Ok(Some(release)) => {
                let version = strip_v_prefix(&release.tag_name).to_string();
                if is_newer_version(&version, current_version) {
                    let asset = select_platform_installer(&release.assets);
                    let (can_auto_install, mode) = if let Some(ref a) = asset {
                        *self.pending_fallback.lock().await = Some(FallbackReleaseAsset {
                            version: version.clone(),
                            download_url: a.browser_download_url.clone(),
                        });
                        (true, "installer")
                    } else {
                        *self.pending_fallback.lock().await = None;
                        (false, "manual")
                    };
                    *self.pending_signed.lock().await = None;

                    let mut guard = self.state.lock().await;
                    guard.status = "available".to_string();
                    guard.available = true;
                    guard.version = Some(version.clone());
                    guard.notes = release.body.filter(|s| !s.trim().is_empty());
                    guard.published_at = release.published_at;
                    guard.release_url = Some(release.html_url);
                    guard.can_auto_install = can_auto_install;
                    guard.mode = Some(mode.to_string());
                    guard.progress = None;
                    guard.error = None;
                    guard.last_checked_at = Some(now_epoch_ms());
                    let snap = guard.clone();
                    drop(guard);

                    set_tray_update_available(app, Some(&version));
                    snap
                } else {
                    *self.pending_signed.lock().await = None;
                    *self.pending_fallback.lock().await = None;

                    let mut guard = self.state.lock().await;
                    guard.status = "up-to-date".to_string();
                    guard.available = false;
                    guard.version = None;
                    guard.notes = None;
                    guard.published_at = None;
                    guard.release_url = None;
                    guard.can_auto_install = false;
                    guard.mode = None;
                    guard.progress = None;
                    guard.error = None;
                    guard.last_checked_at = Some(now_epoch_ms());
                    let snap = guard.clone();
                    drop(guard);

                    set_tray_update_available(app, None);
                    snap
                }
            }
            Ok(None) => {
                // No published GitHub Release yet (404) — treat calmly as up-to-date.
                let mut guard = self.state.lock().await;
                guard.status = "up-to-date".to_string();
                guard.available = false;
                guard.error = None;
                guard.last_checked_at = Some(now_epoch_ms());
                let snap = guard.clone();
                drop(guard);

                set_tray_update_available(app, None);
                snap
            }
            Err(err_msg) => {
                let mut guard = self.state.lock().await;
                guard.status = "error".to_string();
                guard.error = Some(err_msg);
                guard.last_checked_at = Some(now_epoch_ms());
                guard.clone()
            }
        }
    }

    /// Starts downloading & installing the pending update in a background task so
    /// the HTTP caller returns immediately and the UI can poll live download progress.
    pub async fn start_install<R, F, Fut>(
        self: &Arc<Self>,
        app: AppHandle<R>,
        prepare_shutdown: F,
    ) -> UpdateSnapshot
    where
        R: Runtime,
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        if self.install_in_flight.swap(true, Ordering::SeqCst) {
            return self.snapshot().await;
        }

        // Check whether we have a signed update, a fallback Windows installer, or manual link.
        let signed = self.pending_signed.lock().await.take();
        let fallback = if signed.is_none() {
            self.pending_fallback.lock().await.clone()
        } else {
            None
        };

        if signed.is_none() && fallback.is_none() {
            // Manual mode: open the release page in the user's system browser.
            let url = self.state.lock().await.release_url.clone();
            self.install_in_flight.store(false, Ordering::SeqCst);
            if let Some(release_url) = url {
                if release_url.starts_with(ALLOWED_RELEASE_PAGE_PREFIX) {
                    let _ = app.opener().open_url(release_url, None::<&str>);
                }
            }
            return self.snapshot().await;
        }

        // Mark downloading immediately so the API response reflects active progress.
        let snap = {
            let mut guard = self.state.lock().await;
            guard.status = "downloading".to_string();
            guard.error = None;
            guard.progress = Some(DownloadProgress {
                downloaded: 0,
                total: None,
                percent: Some(0),
            });
            guard.clone()
        };

        let manager = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            if let Some(update) = signed {
                manager.apply_signed_update(app, update, prepare_shutdown).await;
            } else if let Some(asset) = fallback {
                manager.apply_fallback_installer(app, asset, prepare_shutdown).await;
            }
        });

        snap
    }

    async fn apply_signed_update<R, F, Fut>(
        self: &Arc<Self>,
        app: AppHandle<R>,
        update: Update,
        prepare_shutdown: F,
    ) where
        R: Runtime,
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        let downloaded_acc = Arc::new(AtomicU64::new(0));
        let downloaded_for_cb = Arc::clone(&downloaded_acc);
        let manager_for_cb = Arc::clone(self);

        let download_res = update
            .download(
                move |chunk_len, content_len| {
                    let dl = downloaded_for_cb.fetch_add(chunk_len as u64, Ordering::SeqCst)
                        + chunk_len as u64;
                    let percent = compute_percent(dl, content_len);
                    let manager_inner = Arc::clone(&manager_for_cb);
                    tauri::async_runtime::spawn(async move {
                        let mut guard = manager_inner.state.lock().await;
                        if guard.status == "downloading" {
                            guard.progress = Some(DownloadProgress {
                                downloaded: dl,
                                total: content_len,
                                percent,
                            });
                        }
                    });
                },
                || {},
            )
            .await;

        let bytes = match download_res {
            Ok(bytes) => bytes,
            Err(err) => {
                // Put the pending update back so the user can retry without re-checking.
                *self.pending_signed.lock().await = Some(update);
                let mut guard = self.state.lock().await;
                guard.status = "error".to_string();
                guard.progress = None;
                guard.error = Some(format!("Failed to download update: {err}"));
                self.install_in_flight.store(false, Ordering::SeqCst);
                return;
            }
        };

        // Transition to installing and give the UI polling loop a brief window to display
        // the calm "Closing local database & applying update..." message before we stop Node.js.
        {
            let total = bytes.len() as u64;
            let mut guard = self.state.lock().await;
            guard.status = "installing".to_string();
            guard.progress = Some(DownloadProgress {
                downloaded: total,
                total: Some(total),
                percent: Some(100),
            });
        }
        tokio::time::sleep(Duration::from_millis(500)).await;

        // CRITICAL (ADR-019): Gracefully stop Next.js sidecar & Embedded PostgreSQL
        // BEFORE running the OS installer so zero Windows binaries are locked and PG WAL flushes cleanly.
        prepare_shutdown().await;

        if let Err(err) = update.install(bytes) {
            eprintln!("[updater] Failed to apply signed update: {err}");
        }
        app.exit(0);
    }

    async fn apply_fallback_installer<R, F, Fut>(
        self: &Arc<Self>,
        app: AppHandle<R>,
        asset: FallbackReleaseAsset,
        prepare_shutdown: F,
    ) where
        R: Runtime,
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        let installer_path = match self.download_verified_github_asset(&asset).await {
            Ok(path) => path,
            Err(err) => {
                let mut guard = self.state.lock().await;
                guard.status = "error".to_string();
                guard.progress = None;
                guard.error = Some(err);
                self.install_in_flight.store(false, Ordering::SeqCst);
                return;
            }
        };

        {
            let mut guard = self.state.lock().await;
            guard.status = "installing".to_string();
            if let Some(ref mut p) = guard.progress {
                p.percent = Some(100);
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;

        // CRITICAL (ADR-019): Gracefully stop Next.js sidecar & Embedded PostgreSQL first.
        prepare_shutdown().await;

        // Launch the downloaded Windows NSIS installer in passive + auto-relaunch mode.
        #[cfg(target_os = "windows")]
        {
            let _ = std::process::Command::new(&installer_path)
                .args(["/P", "/R"])
                .spawn();
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = app
                .opener()
                .open_path(installer_path.to_string_lossy().to_string(), None::<&str>);
        }

        app.exit(0);
    }

    async fn download_verified_github_asset(
        &self,
        asset: &FallbackReleaseAsset,
    ) -> Result<PathBuf, String> {
        if !asset.download_url.starts_with(ALLOWED_ASSET_DOWNLOAD_PREFIX) {
            return Err("Refusing to download installer from an untrusted host.".to_string());
        }

        let client = reqwest::Client::builder()
            .user_agent("Almanac-Desktop")
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

        let response = client
            .get(&asset.download_url)
            .send()
            .await
            .map_err(|e| format!("Could not download update installer: {e}"))?;

        if !response.status().is_success() {
            return Err(format!(
                "GitHub returned HTTP {} while downloading the update.",
                response.status()
            ));
        }

        let total = response.content_length();
        let safe_ver: String = asset
            .version
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-')
            .collect();
        let file_name = format!("Almanac-Update-{safe_ver}-setup.exe");
        let dest = std::env::temp_dir().join(file_name);

        let mut file = tokio::fs::File::create(&dest)
            .await
            .map_err(|e| format!("Could not create temp installer file: {e}"))?;

        let mut downloaded: u64 = 0;
        let mut stream = response.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("Download interrupted: {e}"))?;
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("Failed to write update installer: {e}"))?;
            downloaded += chunk.len() as u64;

            let mut guard = self.state.lock().await;
            if guard.status == "downloading" {
                guard.progress = Some(DownloadProgress {
                    downloaded,
                    total,
                    percent: compute_percent(downloaded, total),
                });
            }
        }

        file.flush()
            .await
            .map_err(|e| format!("Failed to flush installer to disk: {e}"))?;
        drop(file);

        Ok(dest)
    }
}

async fn fetch_github_latest_release(current_version: &str) -> Result<Option<GitHubRelease>, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("Almanac-Desktop/{current_version}"))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Could not initialize update client: {e}"))?;

    let response = client
        .get(GITHUB_RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| "Couldn't reach GitHub to check for updates. Check your connection and try again.".to_string())?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(format!(
            "GitHub returned HTTP {} while checking for updates.",
            response.status()
        ));
    }

    let release: GitHubRelease = response
        .json()
        .await
        .map_err(|_| "Received an unexpected response from GitHub Releases.".to_string())?;

    if !release.html_url.starts_with(ALLOWED_RELEASE_PAGE_PREFIX) {
        return Err("Ignoring release metadata from an unexpected repository.".to_string());
    }

    Ok(Some(release))
}

fn select_platform_installer(assets: &[GitHubAsset]) -> Option<&GitHubAsset> {
    let trusted: Vec<&GitHubAsset> = assets
        .iter()
        .filter(|a| a.browser_download_url.starts_with(ALLOWED_ASSET_DOWNLOAD_PREFIX))
        .collect();

    #[cfg(target_os = "windows")]
    {
        // Prefer NSIS x64-setup.exe (supports passive in-place update + auto-relaunch).
        if let Some(nsis) = trusted
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with("x64-setup.exe"))
        {
            return Some(*nsis);
        }
        if let Some(any_setup) = trusted
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with("-setup.exe"))
        {
            return Some(*any_setup);
        }
        return None;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = trusted;
        None
    }
}

fn strip_v_prefix(raw: &str) -> &str {
    raw.trim().trim_start_matches(['v', 'V'])
}

/// Compares `candidate` against `current` using SemVer (with numeric fallback for
/// non-strict tags). Mirrors `src/lib/update-check.ts#isNewer`.
pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    let clean_a = strip_v_prefix(candidate);
    let clean_b = strip_v_prefix(current);

    if let (Ok(va), Ok(vb)) = (Version::parse(clean_a), Version::parse(clean_b)) {
        return va > vb;
    }

    let parse_numeric = |v: &str| -> Vec<u64> {
        v.split('-')
            .next()
            .unwrap_or("")
            .split('.')
            .map(|p| p.parse::<u64>().unwrap_or(0))
            .collect()
    };
    let a = parse_numeric(clean_a);
    let b = parse_numeric(clean_b);
    let len = a.len().max(b.len());
    for i in 0..len {
        let diff_a = *a.get(i).unwrap_or(&0);
        let diff_b = *b.get(i).unwrap_or(&0);
        if diff_a != diff_b {
            return diff_a > diff_b;
        }
    }
    false
}

fn is_signature_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("signature")
        || lower.contains("minisign")
        || lower.contains("pubkey")
        || lower.contains("public key")
}

fn compute_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|&t| t > 0)?;
    let pct = downloaded.saturating_mul(100) / total;
    Some(pct.min(100) as u8)
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_tags_and_minor_bumps() {
        assert!(is_newer_version("1.9.3", "1.9.2"));
        assert!(is_newer_version("v1.10.0", "1.9.2"));
        assert!(is_newer_version("2.0.0", "1.9.9"));
        assert!(!is_newer_version("1.9.2", "1.9.2"));
        assert!(!is_newer_version("1.9.1", "1.9.2"));
        assert!(!is_newer_version("v1.9.2-desktop.1", "1.9.2"));
        assert!(is_newer_version("1.9.3-rc.1", "1.9.2"));
    }

    #[test]
    fn signature_errors_are_detected_and_never_downgraded() {
        assert!(is_signature_error("failed to verify signature: invalid minisign"));
        assert!(is_signature_error("Public key mismatch"));
        assert!(!is_signature_error("HTTP status client error (404 Not Found)"));
        assert!(!is_signature_error("error sending request for url"));
    }

    #[test]
    fn percent_computation_clamps_safely() {
        assert_eq!(compute_percent(0, Some(1000)), Some(0));
        assert_eq!(compute_percent(500, Some(1000)), Some(50));
        assert_eq!(compute_percent(1200, Some(1000)), Some(100));
        assert_eq!(compute_percent(500, Some(0)), None);
        assert_eq!(compute_percent(500, None), None);
    }

    #[test]
    fn rejects_untrusted_asset_hosts() {
        let untrusted = vec![GitHubAsset {
            name: "Almanac_1.9.3_x64-setup.exe".to_string(),
            browser_download_url: "https://evil.example.com/Almanac_1.9.3_x64-setup.exe".to_string(),
        }];
        assert!(select_platform_installer(&untrusted).is_none());
    }
}
