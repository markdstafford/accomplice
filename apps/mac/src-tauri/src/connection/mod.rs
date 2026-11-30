mod keychain;
mod settings;
mod supervisor;

use std::sync::Arc;

use serde::Serialize;
use tauri::{async_runtime::spawn_blocking, State};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NativeError {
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
}

impl Connection {
    pub fn discover() -> Self {
        // SAFETY: geteuid takes no arguments and has no safety preconditions.
        let uid = unsafe { libc::geteuid() };
        Self::new(settings::system_origin(uid), uid)
    }

    pub(crate) fn new(base_url: Result<String, NativeError>, uid: libc::uid_t) -> Self {
        Self {
            base_url,
            starts: Arc::default(),
            uid,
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
pub async fn connection_info(
    connection: State<'_, Connection>,
) -> Result<ConnectionInfo, NativeError> {
    let base_url = connection.origin()?.to_owned();
    spawn_blocking(move || {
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
    spawn_blocking(move || starts.kickstart(uid))
        .await
        .map_err(|_| NativeError::Internal)?
}
