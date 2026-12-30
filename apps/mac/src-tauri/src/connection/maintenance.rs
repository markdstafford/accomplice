//! Private Terminal coordinator primitives. No window invokes these commands.
use std::{
    ffi::{CStr, CString, OsStr, OsString},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::fd::AsRawFd,
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    path::Path,
    process::Command,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
use objc2_foundation::NSString;
use serde::{Deserialize, Serialize};

use super::{intent::Account, NativeError};

fn invalid() -> NativeError {
    NativeError::InvalidMaintenanceCommand
}

#[link(name = "AppKit", kind = "framework")]
extern "C" {}

pub(super) fn cli(args: &[OsString]) -> Option<Result<(), NativeError>> {
    if !cfg!(feature = "installed") || super::release_version() == "0.0.0" {
        return None;
    }
    let command = args.first()?.to_str()?;
    Some(match command {
        "maintenance-replay" if args.len() == 3 => replay(Path::new(&args[1]), &args[2]),
        "maintenance-exchange" if args.len() == 3 => {
            exchange(Path::new(&args[1]), Path::new(&args[2]))
        }
        "maintenance-data-identity" if args.len() == 2 => {
            let report = || {
                let (account, tx) = pinned_account()?;
                let path = Path::new(&args[1]);
                let data = account.data_dir();
                if path != data
                    && (tx.command == "update"
                        || path != data.with_file_name(format!("Accomplice-displaced-{}", tx.id)))
                {
                    return Err(invalid());
                }
                println!("{}", directory_identity(path)?);
                Ok(())
            };
            report()
        }
        "maintenance-quit" if args.len() == 1 => quit(),
        "maintenance-window-closed" if args.len() == 1 => window_closed(),
        "maintenance-process-start" if args.len() == 2 => {
            let report = || {
                super::installed_health::require_canonical()?;
                let account = Account::current()?;
                let pid = args[1]
                    .to_str()
                    .and_then(|s| s.parse().ok())
                    .ok_or_else(invalid)?;
                let started = process_start(pid, account.uid)?;
                println!("{}:{}", started.0, started.1);
                Ok(())
            };
            report()
        }
        _ => return None,
    })
}

fn replay(script: &Path, phase: &OsString) -> Result<(), NativeError> {
    pinned_account()?;
    if !script.is_absolute()
        || script.file_name().is_none_or(|name| name != "installed.sh")
        || (phase != "fresh" && phase != "replay")
    {
        return Err(invalid());
    }
    let main = std::env::current_exe().map_err(|_| invalid())?;
    let contents = main.parent().and_then(Path::parent).ok_or_else(invalid)?;
    let pinned_script =
        contents.join("Resources/service/maintenance/tools/reingestion/installed.sh");
    if !pinned_script.is_file()
        || pinned_script.canonicalize().ok().as_ref() != Some(&pinned_script)
    {
        return Err(invalid());
    }
    let _ = Command::new("/bin/bash")
        .env("ACCOMPLICE_TERMINAL_ENTRY", script)
        .arg(pinned_script)
        .arg("__numbered")
        .arg(phase)
        .exec();
    Err(invalid())
}

fn pinned_account() -> Result<(Account, Transaction), NativeError> {
    let account = Account::current()?;
    let tx = transaction(&account)?.ok_or_else(invalid)?;
    let expected = account
        .maintenance_dir()
        .join("transactions")
        .join(&tx.id)
        .join("maintenance/Contents/MacOS/accomplice-mac");
    terminal_lock_inherited(&account)?;
    if std::env::current_exe().ok().as_ref() != Some(&expected)
        || expected.canonicalize().ok().as_ref() != Some(&expected)
    {
        return Err(invalid());
    }
    Ok((account, tx))
}

pub(super) fn terminal_lock_inherited(account: &Account) -> Result<(), NativeError> {
    // Opening /dev/fd duplicates the descriptor on Darwin, so metadata
    // comes from fstat, not from the fdescfs directory entry.
    let file = File::open("/dev/fd/9").map_err(|_| invalid())?;
    let lock = file.metadata().map_err(|_| invalid())?;
    let fixed = account
        .maintenance_dir()
        .join("terminal.lock")
        .symlink_metadata()
        .map_err(|_| invalid())?;
    if !fixed.is_file()
        || fixed.uid() != account.uid
        || fixed.mode() & 0o077 != 0
        || fixed.dev() != lock.dev()
        || fixed.ino() != lock.ino()
        || unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0
    {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn terminal_active(account: &Account) -> bool {
    let Ok(file) = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(account.maintenance_dir().join("terminal.lock"))
    else {
        return false;
    };
    // The descriptor is immediately dropped; no mutation.
    (unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) != 0 })
        && std::io::Error::last_os_error().kind() == std::io::ErrorKind::WouldBlock
}

fn exchange(a: &Path, b: &Path) -> Result<(), NativeError> {
    let (account, tx) = pinned_account()?;
    let data = account.data_dir();
    let apps = Path::new("/Applications");
    let staged_app = apps.join(format!(".accomplice-{}/bundle", tx.id));
    let staged_data = data.with_file_name(format!("Accomplice-displaced-{}", tx.id));
    if tx.phase != "exchange"
        || !((a == apps.join("Accomplice.app") && b == staged_app)
            || (tx.command != "update" && a == data && b == staged_data))
    {
        return Err(invalid());
    }
    exchange_directories(a, b)
}

/// st_dev identifies a mount for same-volume checks now; APFS volume UUID
/// and inode identify a directory across remounts and exchanges.
pub(super) fn directory_identity(path: &Path) -> Result<String, NativeError> {
    let directory = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(path)
        .map_err(|_| invalid())?;
    let metadata = directory.metadata().map_err(|_| invalid())?;
    let mut mount = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: fstatfs initializes the buffer on success.
    if unsafe { libc::fstatfs(directory.as_raw_fd(), mount.as_mut_ptr()) } != 0 {
        return Err(invalid());
    }
    let mount = unsafe { mount.assume_init() };
    if !mount.f_mntonname.contains(&0) {
        return Err(invalid());
    }
    // SAFETY: the mount point is NUL-terminated within the statfs buffer.
    let point = unsafe { CStr::from_ptr(mount.f_mntonname.as_ptr()) };
    let root = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(OsStr::from_bytes(point.to_bytes()))
        .map_err(|_| invalid())?;
    if root.metadata().map_err(|_| invalid())?.dev() != metadata.dev() {
        return Err(invalid());
    }
    // Darwin documents volume attributes only on the mount root.
    let mut attrs = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    #[repr(C)]
    struct Volume {
        length: u32,
        uuid: [u8; 16],
    }
    let mut volume = Volume {
        length: 0,
        uuid: [0; 16],
    };
    let size = std::mem::size_of::<Volume>();
    // SAFETY: ATTR_VOL_UUID returns a length and 16 UUID bytes into this buffer.
    if unsafe {
        libc::fgetattrlist(
            root.as_raw_fd(),
            (&raw mut attrs).cast(),
            (&raw mut volume).cast(),
            size,
            0,
        )
    } != 0
        || volume.length as usize != size
        || volume.uuid == [0; 16]
    {
        return Err(invalid());
    }
    let uuid: String = volume
        .uuid
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(format!("{uuid}:{}", metadata.ino()))
}

fn exchange_directories(a: &Path, b: &Path) -> Result<(), NativeError> {
    let before_a = a.symlink_metadata().map_err(|_| invalid())?;
    let before_b = b.symlink_metadata().map_err(|_| invalid())?;
    if !before_a.is_dir() || !before_b.is_dir() || before_a.dev() != before_b.dev() {
        return Err(invalid());
    }
    let x = CString::new(a.as_os_str().as_bytes()).map_err(|_| invalid())?;
    let y = CString::new(b.as_os_str().as_bytes()).map_err(|_| invalid())?;
    // SAFETY: both paths are nul-terminated for the duration of the call.
    if unsafe {
        libc::renameatx_np(
            libc::AT_FDCWD,
            x.as_ptr(),
            libc::AT_FDCWD,
            y.as_ptr(),
            libc::RENAME_SWAP,
        )
    } != 0
    {
        return Err(NativeError::BackgroundStateUnavailable);
    }
    for path in [a, b] {
        File::open(path.parent().ok_or_else(invalid)?)
            .and_then(|f| f.sync_all())
            .map_err(|_| NativeError::BackgroundStateUnavailable)?;
    }
    Ok(())
}

fn window_count(terminate: bool) -> Result<usize, NativeError> {
    objc2::rc::autoreleasepool(|_| {
        let id = NSString::from_str("com.accomplice.mac");
        let apps: Option<Retained<AnyObject>> = unsafe {
            msg_send![class!(NSRunningApplication), runningApplicationsWithBundleIdentifier: &*id]
        };
        let apps = apps.ok_or(NativeError::SupervisorUnavailable)?;
        let count: usize = unsafe { msg_send![&*apps, count] };
        let mut alive = 0;
        for index in 0..count {
            let app: Retained<AnyObject> = unsafe { msg_send![&*apps, objectAtIndex: index] };
            let terminated: bool = unsafe { msg_send![&*app, isTerminated] };
            let pid: i32 = unsafe { msg_send![&*app, processIdentifier] };
            if !terminated && pid != std::process::id() as i32 {
                alive += 1;
                if terminate {
                    let _: bool = unsafe { msg_send![&*app, terminate] };
                }
            }
        }
        Ok(alive)
    })
}
fn window_closed() -> Result<(), NativeError> {
    pinned_account()?;
    if window_count(false)? == 0 {
        Ok(())
    } else {
        Err(NativeError::SupervisorUnavailable)
    }
}
fn quit() -> Result<(), NativeError> {
    pinned_account()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    window_count(true)?;
    while window_count(false)? != 0 {
        if Instant::now() >= deadline {
            return Err(NativeError::SupervisorDeadline);
        }
        thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

pub(super) fn process_start(pid: i32, uid: u32) -> Result<(u64, u64), NativeError> {
    if pid <= 1 {
        return Err(NativeError::SupervisorUnavailable);
    }
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: the kernel fills a proc_bsdinfo when it returns this size.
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
    Ok((info.pbi_start_tvsec, info.pbi_start_tvusec))
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Transaction {
    pub id: String,
    pub command: String,
    pub phase: String,
    pub version: String,
    pub old_hash: String,
    pub target_hash: String,
    pub source: String,
    pub live_data: String,
    pub staged_data: String,
}
pub(super) fn transaction(account: &Account) -> Result<Option<Transaction>, NativeError> {
    let transaction: Option<Transaction> =
        read(&account.maintenance_dir().join("pending.json"), account.uid)?;
    if let Some(t) = &transaction {
        if t.id.len() != 36
            || !t.id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
            || !matches!(
                t.command.as_str(),
                "update" | "undo-update" | "restore-update"
            )
            || !matches!(t.phase.as_str(), "drain" | "exchange" | "start" | "abort")
        {
            return Err(invalid());
        }
    }
    Ok(transaction)
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct StopRequest {
    pub transaction: String,
    pub pid: i32,
    pub started: String,
    pub release: String,
    pub nonce: String,
    pub deadline_ms: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct StopReceipt {
    request: StopRequest,
    stopped_at_ms: u64,
    result: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ApprovedStart<'a> {
    pub transaction: &'a str,
    pub release: &'static str,
    pub pid: i32,
    pub started: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct StartReceipt {
    pub transaction: String,
    pub release: String,
    pub pid: i32,
    pub started: String,
}

pub(super) fn approve_start(
    directory: &Path,
    approval: ApprovedStart<'_>,
) -> Result<(), NativeError> {
    write_record(directory, "start-approved.json", &approval)
}

pub(super) fn remember_repair_failure(
    account: &Account,
    tx: &Transaction,
) -> Result<(), NativeError> {
    write_record(
        &account.maintenance_dir(),
        "startup-failure.json",
        &StartupFailure {
            transaction: tx.id.clone(),
            release: tx.version.clone(),
            reason: "repair_failed".into(),
        },
    )
}

pub(super) fn write_record(
    directory: &Path,
    name: &str,
    record: &impl Serialize,
) -> Result<(), NativeError> {
    let bytes = serde_json::to_vec(record).map_err(|_| invalid())?;
    if bytes.len() > 8192 {
        return Err(invalid());
    }
    let temp = directory.join(format!(".start-{}", nonce()?));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)
        .map_err(|_| invalid())?;
    let result = (&file)
        .write_all(&bytes)
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::rename(&temp, directory.join(name)));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
        return Err(invalid());
    }
    sync_directory(directory)
}

pub(super) fn pending_start_identity(account: &Account) -> Result<String, NativeError> {
    if let Some(tx) = transaction(account)? {
        return Ok(tx.id);
    }
    let home = super::settings::account_home(account.uid)?;
    let pointer =
        fs::read_to_string(home.join("accomplice-installed/updating")).map_err(|_| invalid())?;
    let path = Path::new(pointer.trim());
    if path.parent() != Some(&home.join("accomplice-installed")) {
        return Err(invalid());
    }
    path.file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned)
        .ok_or_else(invalid)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[derive(Serialize)]
struct StartupFailure {
    transaction: String,
    release: String,
    reason: String,
}
pub(super) fn startup_failure(account: &Account) -> Result<Option<String>, NativeError> {
    let directory = account.maintenance_dir();
    let Some(failure) =
        read::<StartupFailure>(&directory.join("startup-failure.json"), account.uid)?
    else {
        return Ok(None);
    };
    let aborting = transaction(account)?.is_some_and(|tx| tx.phase == "abort");
    let transaction = if account.update_pending()? && !aborting {
        pending_start_identity(account)?
    } else {
        let marker = if directory.join("failed-recovery").is_file() {
            "failed-recovery"
        } else {
            "latest-update"
        };
        match fs::read_to_string(directory.join(marker)) {
            Ok(id) => id.trim().to_owned(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(invalid()),
        }
    };
    if failure.transaction != transaction || failure.release != super::release_version() {
        return Ok(None);
    }
    if !matches!(
        failure.reason.as_str(),
        "migration_failed"
            | "backup_failed"
            | "downgrade_blocked"
            | "storage_floor_invalid"
            | "startup_failed"
            | "repair_failed"
    ) {
        return Err(invalid());
    }
    Ok(Some(failure.reason))
}

pub(super) fn time_ms() -> Result<u64, NativeError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| d.as_millis().try_into().ok())
        .ok_or_else(invalid)
}
fn nonce() -> Result<String, NativeError> {
    let mut bytes = [0u8; 24];
    File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(|_| invalid())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub(super) fn read_pointer(path: &Path, uid: u32) -> Result<Option<String>, NativeError> {
    let Some(bytes) = record_bytes(path, uid, 128)? else {
        return Ok(None);
    };
    let id = std::str::from_utf8(&bytes).map_err(|_| invalid())?.trim();
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(invalid());
    }
    Ok(Some(id.to_owned()))
}

pub(super) fn read<T: serde::de::DeserializeOwned>(
    path: &Path,
    uid: u32,
) -> Result<Option<T>, NativeError> {
    record_bytes(path, uid, 8192)?
        .map(|bytes| serde_json::from_slice(&bytes).map_err(|_| invalid()))
        .transpose()
}

fn record_bytes(path: &Path, uid: u32, limit: u64) -> Result<Option<Vec<u8>>, NativeError> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(invalid()),
    };
    let meta = file.metadata().map_err(|_| invalid())?;
    if !meta.is_file() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| invalid())?;
    if bytes.len() as u64 > limit {
        return Err(invalid());
    }
    Ok(Some(bytes))
}
fn sync_directory(directory: &Path) -> Result<(), NativeError> {
    File::open(directory)
        .and_then(|f| f.sync_all())
        .map_err(|_| invalid())
}
pub(super) fn invalidate(directory: &Path) -> Result<(), NativeError> {
    for name in [
        "stop-request.json",
        "stop-receipt.json",
        "start-approved.json",
    ] {
        match fs::remove_file(directory.join(name)) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(invalid()),
        }
    }
    sync_directory(directory)
}

pub(super) fn publish_request(
    directory: &Path,
    transaction: String,
    pid: i32,
    started: (u64, u64),
    budget: Duration,
) -> Result<StopRequest, NativeError> {
    invalidate(directory)?;
    let request = StopRequest {
        transaction,
        pid,
        started: format!("{}:{}", started.0, started.1),
        release: super::release_version().to_owned(),
        nonce: nonce()?,
        deadline_ms: time_ms()? + budget.as_millis() as u64,
    };
    let temp = directory.join(format!(".stop-{}", request.nonce));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)
        .map_err(|_| invalid())?;
    let bytes = serde_json::to_vec(&request).map_err(|_| invalid())?;
    (&file)
        .write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| invalid())?;
    fs::rename(&temp, directory.join("stop-request.json")).map_err(|_| invalid())?;
    sync_directory(directory)?;
    Ok(request)
}
pub(super) fn receipt_matches(
    account: &Account,
    transaction: &str,
    exact: Option<&StopRequest>,
) -> Result<bool, NativeError> {
    let directory = account.maintenance_dir();
    let request: Option<StopRequest> = read(&directory.join("stop-request.json"), account.uid)?;
    let receipt: Option<StopReceipt> = read(&directory.join("stop-receipt.json"), account.uid)?;
    Ok(match (request, receipt) {
        (Some(request), Some(receipt)) => {
            request.transaction == transaction
                && request.release == super::release_version()
                && exact.is_none_or(|expected| expected == &request)
                && receipt.request == request
                && receipt.stopped_at_ms <= request.deadline_ms
                && matches!(receipt.result.as_str(), "checkpoint" | "health-only")
        }
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stopped_receipt_is_bound_to_its_transaction_and_deadline() {
        use std::os::unix::fs::DirBuilderExt;

        let root = std::env::temp_dir().join(format!("accomplice-receipt-{}", nonce().unwrap()));
        fs::create_dir(&root).unwrap();
        let account = Account::fixture(root.join("Accomplice"));
        let directory = account.maintenance_dir();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .unwrap();
        let request = publish_request(
            &directory,
            "a".into(),
            42,
            (12, 34),
            Duration::from_secs(30),
        )
        .unwrap();
        let publish = |at| {
            let file = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o600)
                .open(directory.join("stop-receipt.json"))
                .unwrap();
            serde_json::to_writer(
                file,
                &serde_json::json!({
                    "request": &request,
                    "stoppedAtMs": at,
                    "result": "checkpoint",
                }),
            )
            .unwrap();
        };
        publish(request.deadline_ms);
        assert!(receipt_matches(&account, "a", Some(&request)).unwrap());
        assert!(!receipt_matches(&account, "b", Some(&request)).unwrap());
        publish(request.deadline_ms + 1);
        assert!(!receipt_matches(&account, "a", Some(&request)).unwrap());
        invalidate(&directory).unwrap();
        assert!(!receipt_matches(&account, "a", Some(&request)).unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn exchange_keeps_both_complete_directory_inodes() {
        let root = std::env::temp_dir().join(format!("accomplice-exchange-{}", nonce().unwrap()));
        fs::create_dir(&root).unwrap();
        let a = root.join("first");
        let b = root.join("second");
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        fs::write(a.join("first"), "saved").unwrap();
        fs::write(b.join("second"), "live").unwrap();
        let first = a.metadata().unwrap().ino();
        let second = b.metadata().unwrap().ino();
        let first_identity = directory_identity(&a).unwrap();
        let second_identity = directory_identity(&b).unwrap();
        assert_ne!(first_identity, second_identity);
        let result = exchange_directories(&a, &b);
        assert_eq!(directory_identity(&a).unwrap(), second_identity);
        assert_eq!(directory_identity(&b).unwrap(), first_identity);
        let observed = (a.metadata().unwrap().ino(), b.metadata().unwrap().ino());
        let second_file = fs::read_to_string(a.join("second"));
        let first_file = fs::read_to_string(b.join("first"));
        fs::remove_dir_all(root).unwrap();
        assert!(result.is_ok());
        assert_eq!(observed, (second, first));
        assert_eq!(first_file.unwrap(), "saved");
        assert_eq!(second_file.unwrap(), "live");
    }
}
