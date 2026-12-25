mod installed;
#[cfg(any(feature = "installed", test))]
mod installed_bearer;
mod intent;
mod keychain;

pub use installed::cli as maintenance_cli;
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
        if installed {
            let account = intent::Account::current()?;
            if account.read()? != intent::Intent::Enabled {
                return Err(NativeError::BackgroundServiceOff);
            }
            if account.preparation_required()? {
                return Err(NativeError::PreparationRequired);
            }
        }
        Ok(ConnectionInfo {
            base_url,
            secret: keychain::local_access_secret()?,
        })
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
