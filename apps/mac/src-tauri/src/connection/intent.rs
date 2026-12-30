use std::{
    ffi::OsStr,
    fs::{File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{
            ffi::OsStrExt,
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
        },
    },
    path::PathBuf,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use super::NativeError;

const RECORD: &str = "background-service.json";
const LIMIT: u64 = 512;
const PREPARATION: &str = "browse-preparation.json";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Intent {
    Enabled,
    MaintenanceHold,
    RemovalPending,
    Removed,
    SetupPending,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: f64,
    intent: Intent,
}

pub struct Account {
    pub uid: libc::uid_t,
    directory: PathBuf,
}

impl Account {
    #[cfg(test)]
    pub fn fixture(directory: PathBuf) -> Self {
        Self {
            uid: unsafe { libc::geteuid() },
            directory,
        }
    }

    #[cfg(test)]
    pub fn latch_preparation_for_test(&self) {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(self.directory.join(PREPARATION))
            .unwrap()
            .write_all(br#"{"version":1,"code":"preparation_required"}"#)
            .unwrap();
    }

    pub fn current() -> Result<Self, NativeError> {
        let uid = unsafe { libc::geteuid() };
        if uid == 0 || uid != unsafe { libc::getuid() } {
            return Err(NativeError::InvalidAccount);
        }
        Ok(Self {
            uid,
            directory: super::settings::account_home(uid)?
                .join("Library/Application Support/Accomplice"),
        })
    }

    fn check_directory(&self) -> Result<bool, NativeError> {
        match self.directory.symlink_metadata() {
            Ok(meta) if meta.is_dir() && self.private(&meta) => Ok(true),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
            _ => Err(NativeError::InvalidBackgroundIntent),
        }
    }

    fn private(&self, meta: &std::fs::Metadata) -> bool {
        meta.uid() == self.uid && meta.mode() & 0o077 == 0
    }

    fn check_file(&self, file: &File) -> Result<(), NativeError> {
        let meta = file
            .metadata()
            .map_err(|_| NativeError::InvalidBackgroundIntent)?;
        if !meta.is_file() || !self.private(&meta) {
            return Err(NativeError::InvalidBackgroundIntent);
        }
        Ok(())
    }

    pub fn read(&self) -> Result<Intent, NativeError> {
        if !self.check_directory()? {
            return Ok(Intent::Enabled);
        }
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.directory.join(RECORD))
        {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Intent::Enabled),
            Err(_) => return Err(NativeError::InvalidBackgroundIntent),
        };
        self.check_file(&file)?;
        let mut contents = Vec::new();
        file.take(LIMIT + 1)
            .read_to_end(&mut contents)
            .map_err(|_| NativeError::InvalidBackgroundIntent)?;
        decode(&contents)
    }

    pub(super) fn data_dir(&self) -> &std::path::Path {
        &self.directory
    }

    pub(super) fn maintenance_dir(&self) -> PathBuf {
        self.directory.with_file_name("Accomplice-maintenance")
    }

    pub fn update_pending(&self) -> Result<bool, NativeError> {
        let home = super::settings::account_home(self.uid)?;
        let markers = [
            self.directory
                .with_file_name("Accomplice-maintenance")
                .join("pending.json"),
            home.join("accomplice-installed/updating"),
        ];
        for marker in markers {
            match marker.symlink_metadata() {
                // Even an unreadable or malformed record is a stop sign.
                Ok(_) => return Ok(true),
                Err(error) if error.kind() == ErrorKind::NotFound => (),
                Err(_) => return Err(NativeError::InvalidBackgroundIntent),
            }
        }
        Ok(false)
    }

    pub fn preparation_required(&self) -> Result<bool, NativeError> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Preparation {
            version: u32,
            code: String,
        }
        if !self.check_directory()? {
            return Ok(false);
        }
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.directory.join(PREPARATION))
        {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(NativeError::InvalidBackgroundIntent),
        };
        self.check_file(&file)?;
        let mut bytes = Vec::new();
        file.take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| NativeError::InvalidBackgroundIntent)?;
        if bytes.len() as u64 > LIMIT {
            return Err(NativeError::InvalidBackgroundIntent);
        }
        let record: Preparation =
            serde_json::from_slice(&bytes).map_err(|_| NativeError::InvalidBackgroundIntent)?;
        if record.version != 1 || record.code != "preparation_required" {
            return Err(NativeError::InvalidBackgroundIntent);
        }
        Ok(true)
    }

    pub fn lock(&self) -> Result<Control<'_>, NativeError> {
        // Do not chmod an existing directory or repair an invalid record.
        if !self.check_directory()? {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&self.directory)
                .map_err(|_| NativeError::BackgroundStateUnavailable)?;
        }
        if !self.check_directory()? {
            return Err(NativeError::BackgroundStateUnavailable);
        }
        let lock_directory = if super::release_version() == "0.0.0" {
            self.directory.clone()
        } else {
            let fixed = self.directory.with_file_name("Accomplice-maintenance");
            match std::fs::DirBuilder::new().mode(0o700).create(&fixed) {
                Ok(()) => (),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => (),
                Err(_) => return Err(NativeError::BackgroundStateUnavailable),
            }
            let meta = fixed
                .symlink_metadata()
                .map_err(|_| NativeError::BackgroundStateUnavailable)?;
            if !meta.is_dir() || !self.private(&meta) {
                return Err(NativeError::BackgroundStateUnavailable);
            }
            fixed
        };
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(lock_directory.join("background-service.lock"))
            .map_err(|_| NativeError::BackgroundStateUnavailable)?;
        self.check_file(&file)?;
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                return Ok(Control {
                    account: self,
                    _guard: file,
                });
            }
            let error = std::io::Error::last_os_error();
            if !matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted)
                || Instant::now() >= deadline
            {
                return Err(NativeError::BackgroundStateUnavailable);
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}

pub struct Control<'a> {
    account: &'a Account,
    _guard: File,
}

impl Control<'_> {
    pub fn read(&self) -> Result<Intent, NativeError> {
        self.account.read()
    }

    /// The offline CLI replaces itself with the bundled runtime so a
    /// signal sent to its PID reaches SQLite maintenance directly. Keep
    /// native control serialized until that process exits.
    pub fn inherit_for_exec(&self) -> Result<(), NativeError> {
        let fd = self._guard.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
        if flags == -1 || unsafe { libc::fcntl(fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) } == -1
        {
            return Err(NativeError::BackgroundStateUnavailable);
        }
        Ok(())
    }

    pub fn write(&self, intent: Intent) -> Result<(), NativeError> {
        let bytes = serde_json::to_vec(&serde_json::json!({"version": 1, "intent": intent}))
            .map_err(|_| NativeError::BackgroundStateUnavailable)?;
        let directory = &self.account.directory;
        let mut template = directory
            .join(".background-service.XXXXXX")
            .as_os_str()
            .as_bytes()
            .to_vec();
        template.push(0);
        // mkstemp creates an exclusive 0600 file and replaces XXXXXX in place.
        let fd = unsafe { libc::mkstemp(template.as_mut_ptr().cast()) };
        if fd < 0 {
            return Err(NativeError::BackgroundStateUnavailable);
        }
        let mut file = unsafe { File::from_raw_fd(fd) };
        let path = PathBuf::from(OsStr::from_bytes(&template[..template.len() - 1]));
        let result = (|| {
            file.write_all(&bytes)?;
            file.sync_all()?;
            std::fs::rename(&path, directory.join(RECORD))?;
            File::open(directory)?.sync_all()?;
            Ok::<_, std::io::Error>(())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(path);
        }
        result.map_err(|_| NativeError::BackgroundStateUnavailable)
    }
}

fn decode(contents: &[u8]) -> Result<Intent, NativeError> {
    if contents.len() as u64 <= LIMIT {
        if let Ok(Record {
            version: 1.0,
            intent,
        }) = serde_json::from_slice(contents)
        {
            return Ok(intent);
        }
    }
    Err(NativeError::InvalidBackgroundIntent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn understands_only_the_private_v1_contract() {
        for intent in [
            Intent::Enabled,
            Intent::MaintenanceHold,
            Intent::RemovalPending,
            Intent::Removed,
            Intent::SetupPending,
        ] {
            let saved =
                serde_json::to_vec(&serde_json::json!({"version": 1, "intent": intent})).unwrap();
            assert_eq!(decode(&saved), Ok(intent));
        }
        for bad in [
            r#"{"version":2,"intent":"enabled"}"#,
            r#"{"version":1,"intent":"paused"}"#,
            r#"{"version":1,"intent":"enabled","extra":true}"#,
            r#"{"version":1,"intent":"enabled","intent":"removed"}"#,
            r#"{}"#,
        ] {
            assert_eq!(
                decode(bad.as_bytes()),
                Err(NativeError::InvalidBackgroundIntent)
            );
        }
    }
}
