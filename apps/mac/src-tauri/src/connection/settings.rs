use std::{
    ffi::{CStr, OsStr},
    fs::OpenOptions,
    io::ErrorKind,
    mem::MaybeUninit,
    os::unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
    ptr,
};

use crate::local_service_settings::{DEFAULT_PORT, DEV_AGENT_LABEL, LOOPBACK};

use super::NativeError;

const PORT_ENV: &str = "ACCOMPLICE_PORT";

trait SettingsSource {
    fn explicit(&self) -> Result<Option<String>, NativeError>;
    fn installed(&self) -> Result<Option<u16>, NativeError>;
}

fn parse_port(value: &str) -> Result<u16, NativeError> {
    if value.bytes().all(|byte| byte.is_ascii_digit()) {
        if let Ok(port @ 1..) = value.parse::<u16>() {
            return Ok(port);
        }
    }
    Err(NativeError::InvalidPort)
}

fn read_origin(source: &impl SettingsSource) -> Result<String, NativeError> {
    let explicit = source.explicit()?.as_deref().map(parse_port).transpose()?;
    let installed = source.installed()?;
    if matches!((explicit, installed), (Some(a), Some(b)) if a != b) {
        return Err(NativeError::ConflictingPort);
    }
    let port = installed.or(explicit).unwrap_or(DEFAULT_PORT);
    Ok(format!("http://{LOOPBACK}:{port}"))
}

pub fn system_origin(uid: libc::uid_t) -> Result<String, NativeError> {
    read_origin(&SystemSettings { uid })
}

struct SystemSettings {
    uid: libc::uid_t,
}

impl SettingsSource for SystemSettings {
    fn explicit(&self) -> Result<Option<String>, NativeError> {
        std::env::var_os(PORT_ENV)
            .map(|value| value.into_string().map_err(|_| NativeError::InvalidPort))
            .transpose()
    }

    fn installed(&self) -> Result<Option<u16>, NativeError> {
        let path = account_home(self.uid)?
            .join("Library/LaunchAgents")
            .join(format!("{DEV_AGENT_LABEL}.plist"));
        // The installer writes a regular file. Do not follow symlinks or block
        // opening a FIFO in its place, before the window can appear.
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
        {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(NativeError::InvalidAgentSettings),
        };
        if !file
            .metadata()
            .map_err(|_| NativeError::InvalidAgentSettings)?
            .is_file()
        {
            return Err(NativeError::InvalidAgentSettings);
        }
        let value =
            plist::Value::from_reader(file).map_err(|_| NativeError::InvalidAgentSettings)?;
        read_installed_port(&value).map(Some)
    }
}

fn read_installed_port(value: &plist::Value) -> Result<u16, NativeError> {
    let agent = value
        .as_dictionary()
        .ok_or(NativeError::InvalidAgentSettings)?;
    if agent.get("Label").and_then(plist::Value::as_string) != Some(DEV_AGENT_LABEL) {
        return Err(NativeError::InvalidAgentSettings);
    }
    let Some(environment) = agent.get("EnvironmentVariables") else {
        return Ok(DEFAULT_PORT);
    };
    let environment = environment
        .as_dictionary()
        .ok_or(NativeError::InvalidAgentSettings)?;
    match environment.get(PORT_ENV) {
        Some(port) => parse_port(port.as_string().ok_or(NativeError::InvalidPort)?),
        None => Ok(DEFAULT_PORT),
    }
}

// Match the installer's os.userInfo().homedir, not an overridden HOME.
pub(super) fn account_home(uid: libc::uid_t) -> Result<PathBuf, NativeError> {
    let mut result = ptr::null_mut();
    let mut record = MaybeUninit::<libc::passwd>::uninit();
    let mut buffer = [0u8; 16_384];
    // SAFETY: getpwuid_r writes the record and strings into these valid buffers.
    let status = unsafe {
        libc::getpwuid_r(
            uid,
            record.as_mut_ptr(),
            buffer.as_mut_ptr().cast(),
            buffer.len(),
            &mut result,
        )
    };
    if status != 0 || result.is_null() {
        return Err(NativeError::InvalidAgentSettings);
    }
    // SAFETY: a successful lookup returned an initialized record with a home string.
    let home = unsafe { CStr::from_ptr(record.assume_init().pw_dir) };
    let path = Path::new(OsStr::from_bytes(home.to_bytes()));
    if !path.is_absolute() {
        return Err(NativeError::InvalidAgentSettings);
    }
    Ok(path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeSettings(Option<&'static str>, Option<u16>);

    impl SettingsSource for FakeSettings {
        fn explicit(&self) -> Result<Option<String>, NativeError> {
            Ok(self.0.map(str::to_owned))
        }
        fn installed(&self) -> Result<Option<u16>, NativeError> {
            Ok(self.1)
        }
    }

    #[test]
    fn default_override_and_agreement() {
        for (source, expected) in [
            (FakeSettings(None, None), DEFAULT_PORT),
            (FakeSettings(Some("65535"), None), 65535),
            (FakeSettings(None, Some(32768)), 32768),
            (FakeSettings(Some("00032768"), Some(32768)), 32768),
        ] {
            assert_eq!(
                read_origin(&source),
                Ok(format!("http://{LOOPBACK}:{expected}"))
            );
        }
        assert_eq!(
            read_origin(&FakeSettings(Some("32768"), Some(DEFAULT_PORT))),
            Err(NativeError::ConflictingPort)
        );
        for value in ["", "0", "65536", "-1", "+1", "0x1234", "1\n", " 1", "１"] {
            assert_eq!(
                read_origin(&FakeSettings(Some(value), Some(DEFAULT_PORT))),
                Err(NativeError::InvalidPort)
            );
        }
    }

    #[test]
    fn reads_the_installed_launch_agents_captured_value() {
        let mut agent = plist::Dictionary::new();
        agent.insert("Label".into(), DEV_AGENT_LABEL.into());
        assert_eq!(read_installed_port(&agent.clone().into()), Ok(DEFAULT_PORT));
        let mut env = plist::Dictionary::new();
        env.insert(PORT_ENV.into(), "41234".into());
        agent.insert("EnvironmentVariables".into(), env.clone().into());
        assert_eq!(read_installed_port(&agent.clone().into()), Ok(41234));
        env.insert(PORT_ENV.into(), plist::Value::Boolean(true));
        agent.insert("EnvironmentVariables".into(), env.into());
        assert_eq!(
            read_installed_port(&agent.into()),
            Err(NativeError::InvalidPort)
        );
    }
}
