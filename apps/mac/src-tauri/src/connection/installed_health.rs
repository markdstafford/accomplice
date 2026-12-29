use std::{
    os::unix::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use super::{
    installed::{agent_pid, release_version},
    supervisor::lsof,
    NativeError,
};
use crate::local_service_settings::DEFAULT_PORT;

const APP: &str = "/Applications/Accomplice.app";
const MAIN: &str = "/Applications/Accomplice.app/Contents/MacOS/accomplice-mac";
const NODE: &str = "/Applications/Accomplice.app/Contents/Resources/service/bin/node";

pub(super) fn require_canonical() -> Result<(), NativeError> {
    if std::env::current_exe().is_ok_and(|path| path == Path::new(MAIN)) {
        Ok(())
    } else {
        Err(NativeError::WrongCopy)
    }
}

#[derive(Debug, PartialEq, Eq)]
struct ProcessIdentity {
    pid: i32,
    started: (u64, u64),
    device: u64,
    inode: u64,
}

fn text_identity(out: &str, path: &str) -> Option<(u64, u64)> {
    // Field output groups each mapping by its file descriptor.
    out.split("\nftxt\n").skip(1).find_map(|record| {
        let record = record.lines().take_while(|line| !line.starts_with('f'));
        let mut device = None;
        let mut inode = None;
        let mut matches = false;
        for field in record {
            if let Some(value) = field.strip_prefix("D0x") {
                device = u64::from_str_radix(value, 16).ok();
            } else if let Some(value) = field.strip_prefix('i') {
                inode = value.parse().ok();
            } else if let Some(value) = field.strip_prefix('n') {
                matches = value == path;
            }
        }
        if matches {
            Some((device?, inode?))
        } else {
            None
        }
    })
}

fn process_path(pid: i32) -> Result<PathBuf, NativeError> {
    let mut path = [0_u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: proc_pidpath gets a writable buffer of the given size.
    let length = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
    if length <= 0 {
        return Err(NativeError::SupervisorUnavailable);
    }
    let end = path
        .iter()
        .position(|&byte| byte == 0)
        .ok_or(NativeError::SupervisorUnavailable)?;
    Ok(PathBuf::from(std::ffi::OsStr::from_bytes(&path[..end])))
}

fn identity(uid: libc::uid_t, deadline: Instant) -> Result<ProcessIdentity, NativeError> {
    let pid = agent_pid(uid, deadline)?.ok_or(NativeError::SupervisorUnavailable)?;
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: the kernel fills exactly a proc_bsdinfo when it returns this size.
    let written = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if written != size {
        return Err(NativeError::SupervisorUnavailable);
    }
    let info = unsafe { info.assume_init() };
    if info.pbi_uid != uid || info.pbi_pid != pid as u32 {
        return Err(NativeError::SupervisorUnavailable);
    }
    let path = process_path(pid)?;
    if path != Path::new(NODE) {
        return if path.ends_with("Contents/Resources/service/bin/node") {
            Err(NativeError::WrongCopy)
        } else {
            Err(NativeError::SupervisorUnavailable)
        };
    }
    let canonical = Path::new(NODE)
        .canonicalize()
        .map_err(|_| NativeError::SupervisorUnavailable)?;
    if canonical != Path::new(NODE) {
        return Err(NativeError::SupervisorUnavailable);
    }
    let metadata = canonical
        .metadata()
        .map_err(|_| NativeError::SupervisorUnavailable)?;
    let exe = lsof(
        &["-nP", "-a", "-p", &pid.to_string(), "-d", "txt", "-FDin"],
        deadline,
    )?;
    let file = text_identity(
        std::str::from_utf8(&exe).map_err(|_| NativeError::SupervisorUnavailable)?,
        NODE,
    );
    if file != Some((metadata.dev(), metadata.ino())) {
        return Err(NativeError::WrongCopy);
    }
    let sockets = lsof(
        &[
            "-nP",
            &format!("-iTCP:{DEFAULT_PORT}"),
            "-sTCP:LISTEN",
            "-Fp",
        ],
        deadline,
    )?;
    let owner = format!("p{pid}");
    if std::str::from_utf8(&sockets)
        .map_err(|_| NativeError::SupervisorUnavailable)?
        .lines()
        .ne([owner.as_str()])
    {
        return Err(NativeError::SupervisorUnavailable);
    }
    Ok(ProcessIdentity {
        pid,
        started: (info.pbi_start_tvsec, info.pbi_start_tvusec),
        device: metadata.dev(),
        inode: metadata.ino(),
    })
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VerifiedHealth {
    contract_version: u32,
    version: String,
    status: String,
    database: String,
    #[serde(
        default,
        deserialize_with = "read_reason",
        skip_serializing_if = "Option::is_none"
    )]
    reason: Option<String>,
}

fn read_reason<'de, D: serde::Deserializer<'de>>(decoder: D) -> Result<Option<String>, D::Error> {
    String::deserialize(decoder).map(Some)
}

impl VerifiedHealth {
    pub(super) fn state(&self) -> &str {
        self.reason.as_deref().unwrap_or(&self.status)
    }
}

fn decode(status: u16, body: &[u8], version: &str) -> Result<VerifiedHealth, NativeError> {
    let health: VerifiedHealth =
        serde_json::from_slice(body).map_err(|_| NativeError::IncompatibleHealth)?;
    let valid = health.version == version
        && health.contract_version == 1
        && match (
            status,
            health.status.as_str(),
            health.database.as_str(),
            health.reason.as_deref(),
        ) {
            (200, "ready", "ok", None) => true,
            (503, "starting" | "updating", "unavailable", None) => true,
            (
                503,
                "error",
                "unavailable",
                Some(
                    "backup_failed"
                    | "migration_failed"
                    | "downgrade_blocked"
                    | "storage_floor_invalid"
                    | "startup_failed",
                ),
            ) => true,
            _ => false,
        };
    if valid {
        Ok(health)
    } else {
        Err(NativeError::IncompatibleHealth)
    }
}

pub(super) async fn probe(uid: libc::uid_t) -> Result<VerifiedHealth, NativeError> {
    require_canonical()?;
    let deadline = Instant::now() + Duration::from_secs(3);
    let before = identity(uid, deadline)?;
    let secret = super::keychain::local_access_secret()?.ok_or(NativeError::InvalidCredential)?;
    let client = tauri_plugin_http::reqwest::Client::builder()
        .no_proxy()
        .redirect(tauri_plugin_http::reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(1))
        .build()
        .map_err(|_| NativeError::Internal)?;
    let mut response = client
        .get(format!("{}/health", super::installed::origin()))
        .bearer_auth(secret)
        .send()
        .await
        .map_err(|_| NativeError::SupervisorUnavailable)?;
    let status = response.status().as_u16();
    if status == 401 || status == 403 {
        return Err(NativeError::InvalidCredential);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| NativeError::SupervisorUnavailable)?
    {
        if body.len() + chunk.len() > 1024 {
            return Err(NativeError::IncompatibleHealth);
        }
        body.extend_from_slice(&chunk);
    }
    let health = decode(status, &body, release_version())?;
    if before != identity(uid, deadline)? {
        return Err(NativeError::SupervisorUnavailable);
    }
    Ok(health)
}

pub(super) fn show_in_applications() -> Result<(), NativeError> {
    let result = std::process::Command::new("/usr/bin/open")
        .args(["-R", APP])
        .status()
        .map_err(|_| NativeError::Internal)?;
    if result.success() {
        Ok(())
    } else {
        Err(NativeError::Internal)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versioned_health_checks_http_and_exact_release() {
        let ready = br#"{"contractVersion":1,"status":"ready","database":"ok","version":"1.2.3"}"#;
        assert!(decode(200, ready, "1.2.3").is_ok());
        assert!(decode(503, ready, "1.2.3").is_err());
        assert!(decode(200, ready, "1.2.4").is_err());
        let legacy = br#"{"status":"ready","database":"ok","version":"1.2.3"}"#;
        assert!(decode(200, legacy, "1.2.3").is_err());
    }

    #[test]
    fn executable_identity_can_only_come_from_the_matching_text_mapping() {
        let mappings =
            "p88\nftxt\nD0x1000010\ni4444\nn/lib/dyld\nftxt\nD0x1000010\ni901\nn/app/bin/node\n";
        assert_eq!(
            text_identity(mappings, "/app/bin/node"),
            Some((0x1000010, 901))
        );
        assert_eq!(text_identity(mappings, "/other/bin/node"), None);
    }
}
