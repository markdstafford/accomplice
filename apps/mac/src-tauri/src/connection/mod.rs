mod installed;
#[cfg(any(feature = "installed", test))]
mod installed_bearer;
mod installed_health;
mod intent;
mod keychain;
mod maintenance;

pub fn maintenance_cli(args: &[std::ffi::OsString]) -> Option<Result<(), NativeError>> {
    maintenance::cli(args).or_else(|| installed::cli(args))
}
pub use installed::release_version;
mod settings;
mod supervisor;

use std::sync::Arc;

use serde::Serialize;
use tauri::{async_runtime::spawn_blocking, State};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NativeError {
    ApprovalRequired,
    BackgroundServiceOff,
    BackgroundStateUnavailable,
    DevAgentPresent,
    InvalidAccount,
    InvalidBackgroundIntent,
    InvalidMaintenanceCommand,
    PreparationRequired,
    PreparationFailed,
    NotMainWindow,
    ReadinessDeadline,
    RegistrationFailed,
    InvalidPort,
    ConflictingPort,
    InvalidAgentSettings,
    KeychainUnavailable,
    InvalidCredential,
    NotInstalled,
    SupervisorUnavailable,
    SupervisorDeadline,
    WrongCopy,
    IncompatibleHealth,
    Internal,
}

pub struct Connection {
    base_url: Result<String, NativeError>,
    starts: Arc<supervisor::Starts>,
    uid: libc::uid_t,
    installed: bool,
}

impl Connection {
    pub fn discover() -> Self {
        // SAFETY: geteuid takes no arguments and has no safety preconditions.
        let uid = unsafe { libc::geteuid() };
        if cfg!(feature = "installed") {
            let mut connection = Self::new(Ok(installed::origin()), uid);
            connection.installed = true;
            connection
        } else {
            Self::new(settings::system_origin(uid), uid)
        }
    }

    pub(crate) fn new(base_url: Result<String, NativeError>, uid: libc::uid_t) -> Self {
        Self {
            base_url,
            starts: Arc::default(),
            uid,
            installed: false,
        }
    }

    pub(crate) fn origin(&self) -> Result<&str, NativeError> {
        self.base_url.as_deref().map_err(|error| *error)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    base_url: String,
    secret: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    installed_release: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replacement_pending: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovered_update: Option<bool>,
}

#[tauri::command]
pub async fn connection_info<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    connection: State<'_, Connection>,
) -> Result<ConnectionInfo, NativeError> {
    main_window(&window)?;
    let base_url = connection.origin()?.to_owned();
    let installed = connection.installed;
    spawn_blocking(move || {
        let mut replacement_pending = None;
        let mut recovered_update = None;
        if installed {
            let account = intent::Account::current()?;
            if account.read()? != intent::Intent::Enabled {
                return Err(NativeError::BackgroundServiceOff);
            }
            if release_version() == "0.0.0" && account.preparation_required()? {
                return Err(NativeError::PreparationRequired);
            }
            if release_version() != "0.0.0" {
                replacement_pending = Some(account.update_pending()?);
                recovered_update = Some(account.data_dir().join("recovered-update.json").is_file());
            }
        }
        Ok(ConnectionInfo {
            base_url,
            secret: keychain::local_access_secret()?,
            installed_release: replacement_pending.map(|_| release_version()),
            replacement_pending,
            recovered_update,
        })
    })
    .await
    .map_err(|_| NativeError::Internal)?
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReplacementDisplay {
    saving_version: Option<String>,
    backup_verified: bool,
}

#[tauri::command]
pub async fn replacement_display<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    connection: State<'_, Connection>,
) -> Result<ReplacementDisplay, NativeError> {
    main_window(&window)?;
    if !connection.installed {
        return Ok(ReplacementDisplay::default());
    }
    spawn_blocking(|| {
        let account = intent::Account::current()?;
        let pending = maintenance::transaction(&account)?;
        let mut display = ReplacementDisplay::default();
        if let Some(tx) = pending {
            let verified = account
                .maintenance_dir()
                .join("transactions")
                .join(&tx.id)
                .join("verified.json");
            display.backup_verified = tx.phase == "start" && verified.is_file();
            if tx.phase == "drain"
                && tx.command == "update"
                && account.read()? == intent::Intent::MaintenanceHold
                && maintenance::terminal_active(&account)
            {
                display.saving_version = Some(tx.version);
            }
        } else {
            // After a typed failure Terminal retires the pending journal but
            // preserves the checked recovery record for this canonical target.
            let fixed = account.maintenance_dir();
            if let Ok(id) = std::fs::read_to_string(fixed.join("latest-update")) {
                let id = id.trim();
                if id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
                    let saved = fixed.join("transactions").join(id);
                    if let Ok(Some(tx)) = maintenance::read::<maintenance::Transaction>(
                        &saved.join("finished.json"),
                        account.uid,
                    ) {
                        display.backup_verified = tx.phase == "start"
                            && tx.version == release_version()
                            && saved.join("verified.json").is_file();
                    }
                }
            }
            if !display.backup_verified {
                let home = settings::account_home(account.uid)?;
                if let Ok(path) =
                    std::fs::read_to_string(home.join("accomplice-installed/updating"))
                {
                    let path = std::path::Path::new(path.trim());
                    display.backup_verified = path.parent()
                        == Some(&home.join("accomplice-installed"))
                        && path.join("data").is_dir()
                        && path.join("old-app").is_dir()
                        && path.join("start-requested").is_file();
                }
            }
        }
        Ok(display)
    })
    .await
    .map_err(|_| NativeError::Internal)?
}

#[tauri::command]
pub async fn start_service(connection: State<'_, Connection>) -> Result<(), NativeError> {
    connection.origin()?;
    let uid = connection.uid;
    let starts = connection.starts.clone();
    let installed = connection.installed;
    spawn_blocking(move || {
        starts.run(|| {
            if installed {
                installed::start()
            } else {
                supervisor::start_dev(uid)
            }
        })
    })
    .await
    .map_err(|_| NativeError::Internal)?
}

#[tauri::command]
pub async fn installed_health<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    connection: State<'_, Connection>,
) -> Result<Option<installed_health::VerifiedHealth>, NativeError> {
    main_window(&window)?;
    if !connection.installed || release_version() == "0.0.0" {
        return Ok(None);
    }
    let uid = connection.uid;
    spawn_blocking(move || tauri::async_runtime::block_on(installed_health::probe(uid)).map(Some))
        .await
        .map_err(|_| NativeError::Internal)?
}

#[tauri::command]
pub async fn show_in_applications<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<(), NativeError> {
    main_window(&window)?;
    spawn_blocking(installed_health::show_in_applications)
        .await
        .map_err(|_| NativeError::Internal)?
}

fn main_window<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) -> Result<(), NativeError> {
    if window.label() != "main" {
        return Err(NativeError::NotMainWindow);
    }
    Ok(())
}

#[tauri::command]
pub async fn background_status(
    window: tauri::WebviewWindow,
    connection: State<'_, Connection>,
) -> Result<installed::Lifecycle, NativeError> {
    main_window(&window)?;
    if !connection.installed {
        return Ok(installed::Lifecycle::Development);
    }
    spawn_blocking(installed::status)
        .await
        .map_err(|_| NativeError::Internal)?
}

#[tauri::command]
pub async fn remove_background_service(
    window: tauri::WebviewWindow,
    connection: State<'_, Connection>,
) -> Result<(), NativeError> {
    main_window(&window)?;
    if !connection.installed {
        return Err(NativeError::NotInstalled);
    }
    spawn_blocking(installed::remove)
        .await
        .map_err(|_| NativeError::Internal)?
}

#[tauri::command]
pub async fn setup_background_service(
    window: tauri::WebviewWindow,
    connection: State<'_, Connection>,
) -> Result<(), NativeError> {
    main_window(&window)?;
    if !connection.installed {
        return Err(NativeError::NotInstalled);
    }
    spawn_blocking(installed::setup)
        .await
        .map_err(|_| NativeError::Internal)?
}

#[tauri::command]
pub fn open_login_items(
    window: tauri::WebviewWindow,
    connection: State<'_, Connection>,
) -> Result<(), NativeError> {
    main_window(&window)?;
    if !connection.installed {
        return Err(NativeError::NotInstalled);
    }
    window
        .run_on_main_thread(|| unsafe {
            let _: () = objc2::msg_send![objc2::class!(SMAppService), openSystemSettingsLoginItems];
        })
        .map_err(|_| NativeError::Internal)
}

#[tauri::command]
pub fn copy_start_command(
    window: tauri::WebviewWindow,
    connection: State<'_, Connection>,
) -> Result<(), NativeError> {
    main_window(&window)?;
    if !connection.installed {
        return Err(NativeError::NotInstalled);
    }
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    const COMMAND: &str = r#""/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service start-after-replacement"#;
    let mut copy = Command::new("/usr/bin/pbcopy")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| NativeError::Internal)?;
    let wrote = copy
        .stdin
        .take()
        .ok_or(NativeError::Internal)?
        .write_all(COMMAND.as_bytes());
    let status = copy.wait().map_err(|_| NativeError::Internal)?;
    if wrote.is_ok() && status.success() {
        Ok(())
    } else {
        Err(NativeError::Internal)
    }
}
