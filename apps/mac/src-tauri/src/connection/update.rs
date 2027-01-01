use super::{installed_health, intent::Account, maintenance, settings};
use accomplice_release_feed::{
    digest, hex, stable, verify, Manifest, Notes, Trust, ENVELOPE_LIMIT, IMAGE, REPOSITORY,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
            process::CommandExt,
        },
    },
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime},
};
use tauri::{async_runtime::spawn_blocking, Runtime, WebviewWindow};
use tauri_plugin_http::reqwest::Url;

const APP: &str = "/Applications/Accomplice.app";
const SCRIPT: &str = "/Applications/Accomplice.app/Contents/Resources/service/maintenance/tools/reingestion/installed.sh";
const HELPER: &str = "Contents/Resources/service/bin/keychain-helper";
const TRUST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/release-trust.json"));
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const CHECK_RETRY: Duration = Duration::from_secs(15 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Download,
    Verification,
    Space,
    Refused,
    Backup,
    Stop,
    Window,
    Exchange,
    RepairFailed,
    Ready,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ResultRecord {
    attempt_id: String,
    version: String,
    reason: Reason,
    unchanged_and_usable: bool,
    required_free_bytes: Option<u64>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Attempt {
    attempt_id: String,
    version: String,
    offer_id: String,
    installed_hash: String,
    candidate_hash: String,
}
#[derive(Clone)]
struct Offer {
    manifest: Manifest,
    id: String,
    installed_hash: String,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Downloading,
    Checking,
    Canceling,
    Installing,
}
#[derive(Clone, Debug, Default, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Display {
    #[default]
    None,
    Available {
        id: String,
        version: String,
        installed_version: String,
        notes: Vec<Notes>,
        missing_history: bool,
    },
    Preparing {
        step: Step,
        version: Option<String>,
        received: u64,
        total: Option<u64>,
        notes: Vec<Notes>,
        missing_history: bool,
    },
    HandedOff,
    Busy,
    Failed {
        id: String,
        attempt_id: String,
        installed_version: String,
        reason: Reason,
        required_free_bytes: Option<u64>,
    },
}

impl Attempt {
    fn valid(&self) -> bool {
        self.attempt_id.len() == 36
            && self
                .attempt_id
                .split('-')
                .map(str::len)
                .eq([8, 4, 4, 4, 12])
            && self
                .attempt_id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() || b == b'-')
            && stable(&self.version).is_some()
            && hex(&self.offer_id, 64)
            && hex(&self.installed_hash, 40)
            && (self.candidate_hash.is_empty() || hex(&self.candidate_hash, 40))
    }
}

#[derive(Default)]
struct Inner {
    checked: Option<(SystemTime, Duration)>,
    offer: Option<Offer>,
    failure: Option<ResultRecord>,
    reconciled: Option<String>,
}

#[derive(Default)]
pub struct Updater {
    inner: Mutex<Inner>,
    preparing: AtomicBool,
    flight: Flight,
}

const IDLE: u8 = 0;
const DOWNLOADING: u8 = 1;
const CHECKING: u8 = 2;
const CANCELED: u8 = 3;
const COMMITTED: u8 = 4;
const FAILED: u8 = 5;

/// The one consented attempt. Readers never wait for the lock it holds.
///
/// `phase` alone decides how an attempt ends. Cancel, the installer and a
/// failure all leave DOWNLOADING or CHECKING by compare-and-swap, so exactly
/// one can win, and no ending can become another.
#[derive(Default)]
struct Flight {
    phase: AtomicU8,
    received: AtomicU64,
    offered: Mutex<Option<Offered>>,
}

#[derive(Clone)]
struct Offered {
    version: String,
    total: u64,
    notes: Vec<Notes>,
    missing_history: bool,
}

impl Flight {
    fn begin(&self) {
        self.received.store(0, Ordering::SeqCst);
        self.describe(None);
        self.phase.store(DOWNLOADING, Ordering::SeqCst);
    }

    fn describe(&self, offered: Option<Offered>) {
        if let Ok(mut current) = self.offered.lock() {
            *current = offered;
        }
    }

    fn canceled(&self) -> bool {
        self.phase.load(Ordering::SeqCst) == CANCELED
    }

    fn cancel(&self) -> bool {
        // The phase only moves forward, so trying each step in order cannot
        // miss an attempt that moves on in between.
        self.advance(DOWNLOADING, CANCELED).is_ok()
            || self.advance(CHECKING, CANCELED).is_ok()
            || self.canceled()
    }

    fn advance(&self, from: u8, to: u8) -> Result<(), Stop> {
        self.phase
            .compare_exchange(from, to, Ordering::SeqCst, Ordering::SeqCst)
            .map(|_| ())
            .map_err(|_| Stop::Canceled)
    }

    /// Settle an attempt that has stopped. True if Cancel won. Otherwise a
    /// later Cancel is refused, so it can't be answered with a failure.
    fn end(&self) -> bool {
        let _ = self
            .advance(DOWNLOADING, FAILED)
            .or_else(|_| self.advance(CHECKING, FAILED));
        self.canceled()
    }

    fn check(&self) -> Result<(), Stop> {
        if self.canceled() {
            Err(Stop::Canceled)
        } else {
            Ok(())
        }
    }

    fn display(&self) -> Display {
        let step = match self.phase.load(Ordering::SeqCst) {
            // The attempt is over, or has not begun. There is nothing to show yet.
            IDLE => return Display::Busy,
            CHECKING | FAILED => Step::Checking,
            CANCELED => Step::Canceling,
            COMMITTED => Step::Installing,
            _ => Step::Downloading,
        };
        let offered = self.offered.lock().ok().and_then(|offered| offered.clone());
        Display::preparing(step, self.received.load(Ordering::SeqCst), offered)
    }
}

impl Display {
    fn preparing(step: Step, received: u64, offered: Option<Offered>) -> Self {
        Self::Preparing {
            step,
            received,
            version: offered.as_ref().map(|o| o.version.clone()),
            total: offered.as_ref().map(|o| o.total),
            missing_history: offered.as_ref().is_some_and(|o| o.missing_history),
            notes: offered.map(|o| o.notes).unwrap_or_default(),
        }
    }
}

/// Why an attempt ended before the handoff. Canceling is not a failure, so it
/// has no `Reason` and is never recorded.
#[derive(Debug)]
enum Stop {
    Canceled,
    Failed(Reason),
}

impl From<Reason> for Stop {
    fn from(reason: Reason) -> Self {
        Self::Failed(reason)
    }
}

/// Counts image bytes as they reach the disk, and refuses more after Cancel.
struct Counted<'a> {
    file: &'a mut File,
    flight: &'a Flight,
}

impl Write for Counted<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.flight.canceled() {
            return Err(io::Error::other("canceled"));
        }
        let written = self.file.write(bytes)?;
        self.flight
            .received
            .fetch_add(written as u64, Ordering::SeqCst);
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

struct Preparing<'a>(&'a Updater);

impl Drop for Preparing<'_> {
    fn drop(&mut self) {
        self.0.flight.phase.store(IDLE, Ordering::SeqCst);
        self.0.flight.describe(None);
        self.0.preparing.store(false, Ordering::SeqCst);
    }
}

fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    command
        .env_clear()
        .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
        .stdin(Stdio::null());
    command
}

fn output(command: &mut Command) -> Option<String> {
    let result = command.output().ok()?;
    result
        .status
        .success()
        .then(|| String::from_utf8_lossy(&result.stdout).trim().to_owned())
}

fn bundle_hash(app: &Path) -> Option<String> {
    let codesign = command("/usr/bin/codesign")
        .args(["--display", "--arch", "arm64", "--verbose=4"])
        .arg(app)
        .output()
        .ok()?;
    if !codesign.status.success() {
        return None;
    }
    let text = std::str::from_utf8(&codesign.stderr).ok()?;
    let hash = text.lines().find_map(|line| line.strip_prefix("CDHash="))?;
    hex(hash, 40).then(|| hash.to_owned())
}

fn ready(account: &Account) -> bool {
    tauri::async_runtime::block_on(installed_health::probe(account.uid))
        .is_ok_and(|health| health.state() == "ready")
}

fn trusted_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.fragment().is_none()
        && match url.host_str() {
            Some("github.com") => url
                .path()
                .starts_with("/markdstafford/accomplice/releases/"),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com") => true,
            _ => false,
        }
}

fn transfer_command(feed: bool, limit: u64, headers: &Path) -> Command {
    // No curlrc, proxy environment, credentials, redirects, or compression.
    let mut child = command("/usr/bin/curl");
    child.args([
        "-q",
        "--silent",
        "--proto",
        "=https",
        "--connect-timeout",
        "10",
    ]);
    if feed {
        child.args(["--max-time", "15"]);
    } else {
        // Stop a stalled transfer without imposing a normal broadband speed.
        child.args([
            "--speed-limit",
            "1024",
            "--speed-time",
            "60",
            "--max-time",
            "21600",
        ]);
    }
    child
        .args(["--max-filesize", &limit.to_string(), "--dump-header"])
        .arg(headers);
    child
}

/// Reads from curl without outwaiting Cancel. A stalled server sends nothing,
/// so a plain read could block for the whole stall limit.
struct Interruptible<'a, R> {
    input: R,
    flight: &'a Flight,
}

impl<R: Read + AsRawFd> Read for Interruptible<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.flight.canceled() {
                return Err(io::Error::other("canceled"));
            }
            let mut ready = libc::pollfd {
                fd: self.input.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: one valid descriptor, owned by `input` for this call.
            match unsafe { libc::poll(&mut ready, 1, 100) } {
                0 => continue,
                n if n < 0 => {
                    let error = io::Error::last_os_error();
                    if error.kind() != io::ErrorKind::Interrupted {
                        return Err(error);
                    }
                }
                // Data, end of file and errors all make the read return.
                _ => return self.input.read(buffer),
            }
        }
    }
}

/// Copies one response, or returns where it redirects. The child never
/// outlives this call.
fn transfer(
    mut child: Child,
    url: &Url,
    limit: u64,
    headers: &Path,
    body: &mut dyn Write,
    flight: &Flight,
) -> Result<Option<Url>, Reason> {
    let mut stdout = Interruptible {
        input: child.stdout.take().ok_or(Reason::Download)?,
        flight,
    };
    // Headers precede the first body byte. Peek once so a redirect body is never staged.
    let mut first = [0];
    let copied = (|| {
        let len = stdout.read(&mut first).map_err(|_| Reason::Download)?;
        let text = fs::read_to_string(headers).map_err(|_| Reason::Download)?;
        let status = text
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1));
        match status {
            Some("200") => {
                let n = if len == 0 {
                    0
                } else {
                    body.write_all(&first).map_err(write_failure)?;
                    1 + copy_bounded(&mut stdout, body, limit.saturating_sub(1))?
                };
                if n <= limit {
                    Ok(None)
                } else {
                    Err(Reason::Download)
                }
            }
            Some("301" | "302" | "303" | "307" | "308") => {
                let location = text
                    .lines()
                    .find_map(|line| {
                        let (key, value) = line.split_once(':')?;
                        key.eq_ignore_ascii_case("location").then(|| value.trim())
                    })
                    .ok_or(Reason::Download)?;
                Ok(Some(url.join(location).map_err(|_| Reason::Download)?))
            }
            _ => Err(Reason::Download),
        }
    })();
    drop(stdout);
    if !matches!(copied, Ok(None)) {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|_| Reason::Download)?;
    match copied? {
        None if !status.success() => Err(Reason::Download),
        next => Ok(next),
    }
}

fn request(
    url: &Url,
    limit: u64,
    headers: &Path,
    body: &mut dyn Write,
    flight: &Flight,
) -> Result<(), Reason> {
    let feed = url.path().ends_with("/update.json");
    let mut url = url.clone();
    for _ in 0..5 {
        if !trusted_url(&url) {
            return Err(Reason::Download);
        }
        let child = transfer_command(feed, limit, headers)
            .args(["--url", url.as_str()])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| Reason::Download)?;
        match transfer(child, &url, limit, headers, body, flight)? {
            Some(next) => url = next,
            None => return Ok(()),
        }
    }
    Err(Reason::Download)
}

fn write_failure(error: io::Error) -> Reason {
    if error.raw_os_error() == Some(libc::ENOSPC) {
        Reason::Space
    } else {
        Reason::Download
    }
}

fn copy_bounded(input: impl Read, output: &mut dyn Write, limit: u64) -> Result<u64, Reason> {
    let mut input = input.take(limit + 1);
    let mut buffer = [0; 32 * 1024];
    let mut total = 0;
    loop {
        let n = input.read(&mut buffer).map_err(|_| Reason::Download)?;
        if n == 0 {
            return Ok(total);
        }
        total += n as u64;
        if total > limit {
            return Err(Reason::Download);
        }
        output.write_all(&buffer[..n]).map_err(write_failure)?;
    }
}

fn private_dir(path: &Path, uid: u32) -> Option<()> {
    match DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(_) => return None,
    }
    let meta = path.symlink_metadata().ok()?;
    (meta.is_dir() && meta.uid() == uid && meta.mode() & 0o777 == 0o700).then_some(())
}

struct Lease {
    file: File,
    transferred: bool,
}

impl Drop for Lease {
    fn drop(&mut self) {
        // Do not wait for a concurrently forked child to exec and close its
        // CLOEXEC copy. Once handed off, only the coordinator may release it.
        if !self.transferred {
            unsafe { libc::flock(self.file.as_raw_fd(), libc::LOCK_UN) };
        }
    }
}

fn lock(path: &Path, uid: u32) -> io::Result<Option<Lease>> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
        return Err(io::Error::from(io::ErrorKind::PermissionDenied));
    }
    // The detached child inherits this open description across exec.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(Some(Lease {
            file,
            transferred: false,
        }));
    }
    let error = io::Error::last_os_error();
    if error.kind() == io::ErrorKind::WouldBlock {
        Ok(None)
    } else {
        Err(error)
    }
}

fn record<T: Serialize>(dir: &Path, name: &str, value: &T) -> Option<()> {
    let temp = dir.join("record.partial");
    let mut file = OpenOptions::new()
        .mode(0o600)
        .create_new(true)
        .write(true)
        .open(&temp)
        .ok()?;
    let result = (|| {
        serde_json::to_writer(&mut file, value).ok()?;
        file.sync_all().ok()?;
        fs::rename(&temp, dir.join(name)).ok()?;
        File::open(dir).ok()?.sync_all().ok()
    })();
    let _ = fs::remove_file(temp);
    result
}

fn read<T: serde::de::DeserializeOwned>(dir: &Path, name: &str, uid: u32) -> Option<T> {
    maintenance::read(&dir.join(name), uid).ok().flatten()
}

fn uuid() -> String {
    output(&mut command("/usr/bin/uuidgen"))
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn installed_os_supported() -> bool {
    output(command("/usr/bin/sw_vers").arg("-productVersion"))
        .and_then(|v| v.split('.').next()?.parse::<u32>().ok())
        .is_some_and(|major| major >= 14)
}

fn feed(
    host: &impl UpdateHost,
    trust: &Trust,
    dir: &Path,
    hash: &str,
    flight: &Flight,
) -> Result<Offer, Reason> {
    let mut bytes = Vec::new();
    host.request(
        &Url::parse(&format!("{REPOSITORY}/latest/download/update.json")).unwrap(),
        ENVELOPE_LIMIT as u64,
        &dir.join("headers"),
        &mut bytes,
        flight,
    )?;
    let (manifest, id) = verify(&bytes, trust).ok_or(Reason::Verification)?;
    if !host.os_supported() {
        return Err(Reason::Verification);
    }
    Ok(Offer {
        manifest,
        id,
        installed_hash: hash.to_owned(),
    })
}

fn plist_value(app: &Path, key: &str) -> Option<String> {
    output(
        command("/usr/bin/plutil")
            .args(["-extract", key, "raw"])
            .arg(app.join("Contents/Info.plist")),
    )
}

fn arm64(path: &Path) -> bool {
    // Read the thin Mach-O header without invoking an Xcode command-line tool shim.
    let mut header = [0; 8];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok()
        && header == [0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 0x01]
}

fn contained_bundle(root: &Path, directory: &Path) -> Option<()> {
    for entry in fs::read_dir(directory).ok()? {
        let entry = entry.ok()?;
        let kind = entry.file_type().ok()?;
        let path = entry.path();
        if kind.is_symlink() {
            if fs::read_link(&path).ok()?.is_absolute()
                || !path.canonicalize().ok()?.starts_with(root)
            {
                return None;
            }
        } else if kind.is_dir() {
            contained_bundle(root, &path)?;
        } else if !kind.is_file() {
            return None;
        }
    }
    Some(())
}

fn verify_signing(app: &Path, trust: &Trust) -> bool {
    command("/usr/bin/codesign")
        .args([
            "--verify",
            "--strict",
            "-R",
            &format!(
                "=identifier \"com.accomplice.mac\" and certificate leaf = H\"{}\"",
                trust.signing_leaf
            ),
        ])
        .arg(app)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
        && command("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(app)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
}

fn verify_bundle(app: &Path, offer: &Offer, trust: &Trust) -> Option<String> {
    if app.canonicalize().ok()? != app
        || plist_value(app, "CFBundleShortVersionString")? != offer.manifest.version
        || plist_value(app, "CFBundleExecutable")? != "accomplice-mac"
        || !verify_signing(app, trust)
    {
        return None;
    }
    contained_bundle(app, app)?;
    let helper = app.join(HELPER);
    if helper.canonicalize().ok()? != helper
        || digest(File::open(helper).ok()?).ok()? != trust.helper_sha256
        || digest(File::open(Path::new(APP).join(HELPER)).ok()?).ok()? != trust.helper_sha256
    {
        return None;
    }
    let main = app.join("Contents/MacOS/accomplice-mac");
    let service = app.join("Contents/Resources/service");
    for bin in [main, service.join("bin/node")] {
        if !arm64(&bin) {
            return None;
        }
    }
    let version: serde_json::Value =
        serde_json::from_reader(File::open(service.join("app/package.json")).ok()?).ok()?;
    if version.get("version")?.as_str()? != offer.manifest.version
        || !service
            .join("maintenance/tools/reingestion/installed.sh")
            .is_file()
        || !service.join("app/dist/prepare-browse-routing.js").is_file()
    {
        return None;
    }
    bundle_hash(app)
}

fn candidate(
    host: &impl UpdateHost,
    dir: &Path,
    offer: &Offer,
    trust: &Trust,
    flight: &Flight,
) -> Result<String, Stop> {
    let image = dir.join(IMAGE);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&image)
        .map_err(write_failure)?;
    let url = format!("{REPOSITORY}/download/{}/{}", offer.manifest.tag, IMAGE);
    host.request(
        &Url::parse(&url).unwrap(),
        offer.manifest.image.length,
        &dir.join("headers"),
        &mut Counted {
            file: &mut file,
            flight,
        },
        flight,
    )?;
    flight.advance(DOWNLOADING, CHECKING)?;
    file.sync_all().map_err(write_failure)?;
    drop(file);
    offer
        .manifest
        .image
        .matches(
            &File::open(&image).map_err(|_| Reason::Verification)?,
            &trust.updater_public_key,
        )
        .ok_or(Reason::Verification)?;
    flight.check()?;
    host.inspect_image(dir, offer, trust, flight)
}

fn inspect_image(
    dir: &Path,
    offer: &Offer,
    trust: &Trust,
    flight: &Flight,
) -> Result<String, Stop> {
    let mount = dir.join("mount");
    fs::create_dir(&mount).map_err(write_failure)?;
    output(
        command("/usr/bin/hdiutil")
            .args([
                "attach",
                "-nobrowse",
                "-readonly",
                "-noautoopen",
                "-mountpoint",
            ])
            .arg(&mount)
            .arg(dir.join(IMAGE)),
    )
    .ok_or(Reason::Verification)?;
    // Always detach below, even when canceled.
    let hash = flight
        .check()
        .map(|()| verify_bundle(&mount.join("Accomplice.app"), offer, trust));
    output(command("/usr/bin/hdiutil").arg("detach").arg(&mount))
        .or_else(|| {
            output(
                command("/usr/bin/hdiutil")
                    .args(["detach", "-force"])
                    .arg(&mount),
            )
        })
        .ok_or(Reason::Verification)?;
    let _ = fs::remove_dir(mount);
    Ok(hash?.ok_or(Reason::Verification)?)
}

fn coordinator(home: &Path, dir: &Path, attempt: &Attempt, lease: &File) -> Command {
    let mut child = command("/bin/bash");
    child
        .env("HOME", home)
        .env("TMPDIR", dir)
        .env("ACCOMPLICE_UPDATE_ATTEMPT", &attempt.attempt_id)
        .env("ACCOMPLICE_UPDATE_VERSION", &attempt.version)
        .env("ACCOMPLICE_UPDATE_OLD", &attempt.installed_hash)
        .env("ACCOMPLICE_UPDATE_TARGET", &attempt.candidate_hash)
        .arg(SCRIPT)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    isolate_coordinator(&mut child, lease);
    child
}

fn detached(home: &Path, dir: &Path, attempt: &Attempt, lease: &File) -> io::Result<Child> {
    let mut log = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(dir.join("coordinator.log"))?;
    writeln!(log, "version={} phase=handoff", attempt.version)?;
    coordinator(home, dir, attempt, lease)
        .arg("update")
        .arg(dir.join(IMAGE))
        .spawn()
}

fn isolate_coordinator(child: &mut Command, lease: &File) {
    let fd = lease.as_raw_fd();
    // SAFETY: only async-signal-safe system calls before exec.
    unsafe {
        child.pre_exec(move || {
            if libc::setsid() < 0 || libc::dup2(fd, 8) < 0 || libc::fcntl(8, libc::F_SETFD, 0) < 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
    }
}

fn cleanup(dir: &Path) {
    // Never recursively remove a directory that could contain an attached image.
    for name in [
        IMAGE,
        "headers",
        "coordinator.log",
        "attempt.json",
        "result.json",
        "record.partial",
    ] {
        let _ = fs::remove_file(dir.join(name));
    }
    // Quitting during the check can leave the image attached here. It would
    // block every later attempt, and only this directory's owner mounts here.
    let mount = dir.join("mount");
    if fs::remove_dir(&mount).is_err() && mount.is_dir() {
        output(
            command("/usr/bin/hdiutil")
                .args(["detach", "-force"])
                .arg(&mount),
        );
        let _ = fs::remove_dir(mount);
    }
}

fn retire_attempt(dir: &Path) -> io::Result<()> {
    let path = dir.join("attempt.json");
    match fs::remove_file(&path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(_) if path.symlink_metadata().is_ok_and(|meta| meta.is_dir()) => {
            // Do not walk an unexpected directory. Make room for a new receipt.
            fs::rename(&path, dir.join(format!("discarded-{}", uuid())))?;
        }
        Err(e) => return Err(e),
    }
    cleanup(dir);
    Ok(())
}

fn newer(candidate: &str, old: &str) -> bool {
    matches!((stable(candidate), stable(old)), (Some(a), Some(b)) if a > b)
}

fn due(last: Option<(SystemTime, Duration)>, now: SystemTime) -> bool {
    last.is_none_or(|(checked, interval)| {
        now.duration_since(checked)
            .map_or(true, |elapsed| elapsed >= interval)
    })
}

impl Offer {
    fn notes(&self, installed: &str) -> Vec<Notes> {
        self.manifest
            .notes
            .iter()
            .filter(|n| newer(&n.version, installed))
            .cloned()
            .collect()
    }
    fn missing_history(&self, installed: &str) -> bool {
        self.manifest
            .omitted_through
            .as_ref()
            .is_some_and(|v| newer(v, installed))
    }
    fn offered(&self, installed: &str) -> Offered {
        Offered {
            version: self.manifest.version.clone(),
            total: self.manifest.image.length,
            notes: self.notes(installed),
            missing_history: self.missing_history(installed),
        }
    }
}

impl Inner {
    fn render(&self, installed: &str) -> Display {
        match (&self.offer, &self.failure) {
            (Some(offer), Some(failure)) => Display::Failed {
                id: offer.id.clone(),
                attempt_id: failure.attempt_id.clone(),
                installed_version: installed.to_owned(),
                reason: failure.reason,
                required_free_bytes: failure.required_free_bytes,
            },
            (Some(offer), None) => Display::Available {
                id: offer.id.clone(),
                version: offer.manifest.version.clone(),
                installed_version: installed.to_owned(),
                notes: offer.notes(installed),
                missing_history: offer.missing_history(installed),
            },
            _ => Display::None,
        }
    }
    fn installing(&self, attempt: &Attempt, installed: &str) -> Display {
        let known = self.offer.as_ref().filter(|o| o.id == attempt.offer_id);
        match known.map(|offer| offer.offered(installed)) {
            Some(offered) => Display::preparing(Step::Installing, offered.total, Some(offered)),
            // A reopened app may not have read the feed yet.
            None => Display::Preparing {
                step: Step::Installing,
                version: Some(attempt.version.clone()),
                received: 0,
                total: None,
                notes: Vec::new(),
                missing_history: false,
            },
        }
    }
    fn adopt(&mut self, offer: Offer, installed: &str) {
        if newer(&offer.manifest.version, installed)
            && self
                .offer
                .as_ref()
                .is_none_or(|prior| newer(&offer.manifest.version, &prior.manifest.version))
        {
            self.offer = Some(offer);
            self.failure = None;
        }
    }
}

// Only the installed host is constructed by the command. Test builds use a
// separate implementation with disposable signed bytes and fake Mac effects.
trait UpdateHost {
    fn request(
        &self,
        url: &Url,
        limit: u64,
        headers: &Path,
        body: &mut dyn Write,
        flight: &Flight,
    ) -> Result<(), Reason>;
    fn os_supported(&self) -> bool;
    fn pending(&self) -> Option<bool>;
    fn terminal_active(&self) -> bool;
    fn transaction(&self) -> Option<maintenance::Transaction>;
    fn installed_hash(&self) -> Option<String>;
    fn verify_installed(&self, trust: &Trust) -> bool;
    fn ready(&self) -> bool;
    fn inspect_image(
        &self,
        dir: &Path,
        offer: &Offer,
        trust: &Trust,
        flight: &Flight,
    ) -> Result<String, Stop>;
    fn handoff(&self, dir: &Path, attempt: &Attempt, lease: &mut Lease) -> Result<(), Reason>;
    fn late_check(&self, dir: &Path, attempt: &Attempt, lease: &Lease);
}

impl UpdateHost for Account {
    fn request(
        &self,
        url: &Url,
        limit: u64,
        headers: &Path,
        body: &mut dyn Write,
        flight: &Flight,
    ) -> Result<(), Reason> {
        request(url, limit, headers, body, flight)
    }

    fn os_supported(&self) -> bool {
        installed_os_supported()
    }

    fn pending(&self) -> Option<bool> {
        self.update_pending().ok()
    }

    fn terminal_active(&self) -> bool {
        maintenance::terminal_active(self)
    }

    fn transaction(&self) -> Option<maintenance::Transaction> {
        maintenance::transaction(self).ok().flatten()
    }

    fn installed_hash(&self) -> Option<String> {
        bundle_hash(Path::new(APP))
    }

    fn verify_installed(&self, trust: &Trust) -> bool {
        verify_signing(Path::new(APP), trust)
    }

    fn ready(&self) -> bool {
        ready(self)
    }

    fn inspect_image(
        &self,
        dir: &Path,
        offer: &Offer,
        trust: &Trust,
        flight: &Flight,
    ) -> Result<String, Stop> {
        inspect_image(dir, offer, trust, flight)
    }

    fn handoff(&self, dir: &Path, attempt: &Attempt, lease: &mut Lease) -> Result<(), Reason> {
        let home = settings::account_home(self.uid).map_err(|_| Reason::Refused)?;
        let mut child = detached(&home, dir, attempt, &lease.file).map_err(|_| Reason::Refused)?;
        lease.transferred = true;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }

    fn late_check(&self, dir: &Path, attempt: &Attempt, lease: &Lease) {
        if let Ok(home) = settings::account_home(self.uid) {
            let _ = coordinator(&home, dir, attempt, &lease.file)
                .arg("__settle-update")
                .status();
        }
    }
}

fn poll(state: &Updater, consent: Option<&str>) -> Option<Display> {
    if !cfg!(all(feature = "installed", target_arch = "aarch64"))
        || super::release_version() == "0.0.0"
    {
        return None;
    }
    let trust = Trust::parse(TRUST)?;
    installed_health::require_canonical().ok()?;
    let account = Account::current().ok()?;
    poll_with(
        state,
        consent,
        &account,
        &trust,
        Installation {
            base: &account.maintenance_dir(),
            uid: account.uid,
            version: super::release_version(),
        },
        SystemTime::now,
    )
}

struct Installation<'a> {
    base: &'a Path,
    uid: u32,
    version: &'a str,
}

fn poll_with(
    updater: &Updater,
    consent: Option<&str>,
    host: &impl UpdateHost,
    trust: &Trust,
    Installation {
        base,
        uid,
        version: installed,
    }: Installation<'_>,
    now: impl FnOnce() -> SystemTime,
) -> Option<Display> {
    let _preparing = if consent.is_some() {
        if updater.preparing.swap(true, Ordering::SeqCst) {
            return Some(updater.flight.display());
        }
        updater.flight.begin();
        Some(Preparing(updater))
    } else {
        None
    };
    let mut state = if consent.is_some() {
        // Honor consent that arrived during a read-only check; never queue a
        // second consent behind an in-flight one.
        updater.inner.lock().ok()?
    } else {
        match updater.inner.try_lock() {
            Ok(state) => state,
            Err(_) if updater.preparing.load(Ordering::SeqCst) => {
                return Some(updater.flight.display());
            }
            Err(_) => return Some(Display::Busy),
        }
    };
    let dir = base.join("in-app-update");
    private_dir(base, uid)?;
    private_dir(&dir, uid)?;
    let mut lease = match lock(&dir.join("lease"), uid) {
        Ok(Some(lease)) => lease,
        Ok(None) => {
            let active = read::<Attempt>(&dir, "attempt.json", uid)
                .filter(|attempt| attempt.valid() && !attempt.candidate_hash.is_empty());
            return Some(active.map_or(Display::HandedOff, |attempt| {
                state.installing(&attempt, installed)
            }));
        }
        Err(_) => return Some(Display::HandedOff),
    };
    let receipt = maintenance::read::<Attempt>(&dir.join("attempt.json"), uid);
    if host.pending()? {
        if let Ok(Some(attempt)) = receipt {
            if state.reconciled.as_ref() != Some(&attempt.attempt_id)
                && attempt.valid()
                && !attempt.candidate_hash.is_empty()
                && !host.terminal_active()
            {
                let expected_hash = host.transaction().and_then(|tx| {
                    if tx.command != "update"
                        || tx.id != attempt.attempt_id
                        || tx.version != attempt.version
                    {
                        return None;
                    }
                    match tx.phase.as_str() {
                        "start" if attempt.version == installed => Some(&attempt.candidate_hash),
                        "abort" if newer(&attempt.version, installed) => {
                            Some(&attempt.installed_hash)
                        }
                        _ => None,
                    }
                });
                if expected_hash.is_some_and(|hash| {
                    host.ready()
                        && host.installed_hash().as_ref() == Some(hash)
                        && host.verify_installed(trust)
                }) {
                    state.reconciled = Some(attempt.attempt_id.clone());
                    host.late_check(&dir, &attempt, &lease);
                }
            }
        }
        return Some(Display::HandedOff);
    }
    if host.terminal_active() {
        return Some(Display::HandedOff);
    }
    let mut retired_hash = None;
    let restored = if matches!(receipt, Ok(None)) {
        // With the lease held and no receipt, this is only a parked download.
        cleanup(&dir);
        None
    } else {
        if !host.ready() {
            return Some(Display::HandedOff);
        }
        let Some(hash) = host.installed_hash() else {
            return Some(Display::HandedOff);
        };
        if host.pending() != Some(false) || host.terminal_active() {
            return Some(Display::HandedOff);
        }
        let restored = receipt
            .ok()
            .flatten()
            .filter(Attempt::valid)
            .and_then(|attempt| {
                let result = read::<ResultRecord>(&dir, "result.json", uid)?;
                (result.attempt_id == attempt.attempt_id
                    && result.version == attempt.version
                    && result.unchanged_and_usable
                    && result.reason != Reason::Ready
                    && newer(&attempt.version, installed)
                    && hash == attempt.installed_hash)
                    .then_some((attempt, result))
            });
        if restored.is_some() {
            let _ = fs::remove_file(dir.join(IMAGE));
            let _ = fs::remove_file(dir.join("headers"));
        } else {
            // Whether this is a matching success or an abandoned receipt, the
            // ready pair can discover updates again. Never infer a failure.
            if retire_attempt(&dir).is_err() {
                return Some(Display::HandedOff);
            }
            state.offer = None;
            state.failure = None;
            state.checked = None;
            retired_hash = Some(hash);
        }
        restored
    };
    if let Some(id) = consent.filter(|_| retired_hash.is_none()) {
        let Some(offer) = state.offer.clone().filter(|offer| offer.id == id) else {
            return Some(state.render(installed));
        };
        if !host.ready() || host.terminal_active() || host.installed_hash()? != offer.installed_hash
        {
            return Some(Display::HandedOff);
        }
        cleanup(&dir);
        state.failure = None;
        let flight = &updater.flight;
        flight.describe(Some(offer.offered(installed)));
        let attempt_id = uuid();
        let attempt_result: Result<_, Stop> = (|| {
            flight.check()?;
            let current = feed(host, trust, &dir, &offer.installed_hash, flight)?;
            if current.id != offer.id {
                if newer(&current.manifest.version, &offer.manifest.version) {
                    state.adopt(current, installed);
                    return Ok(None);
                }
                return Err(Reason::Verification.into());
            }
            let hash = candidate(host, &dir, &offer, trust, flight)?;
            if host.pending() != Some(false)
                || host.terminal_active()
                || host.installed_hash().as_ref() != Some(&offer.installed_hash)
                || !host.verify_installed(trust)
            {
                return Ok(Some(Display::HandedOff));
            }
            let attempt = Attempt {
                attempt_id: attempt_id.clone(),
                version: offer.manifest.version.clone(),
                offer_id: offer.id.clone(),
                installed_hash: offer.installed_hash.clone(),
                candidate_hash: hash,
            };
            if !attempt.valid() {
                return Err(Reason::Refused.into());
            }
            // The last moment to cancel. Nothing the installer reads exists
            // yet, and after this Cancel is refused.
            flight.advance(CHECKING, COMMITTED)?;
            record(&dir, "attempt.json", &attempt).ok_or(Reason::Refused)?;
            host.handoff(&dir, &attempt, &mut lease)?;
            Ok(Some(flight.display()))
        })();
        // A canceled transfer or check also reports its own error, so ask first.
        let canceled = flight.end();
        match attempt_result {
            _ if canceled => cleanup(&dir),
            Ok(Some(display)) => return Some(display),
            Ok(None) => cleanup(&dir),
            // Only Cancel ends an attempt without a reason.
            Err(Stop::Canceled) => cleanup(&dir),
            Err(Stop::Failed(reason)) => {
                cleanup(&dir);
                if host.ready()
                    && host.pending() == Some(false)
                    && !host.terminal_active()
                    && host.installed_hash().as_ref() == Some(&offer.installed_hash)
                {
                    let failure = ResultRecord {
                        attempt_id: attempt_id.clone(),
                        version: offer.manifest.version.clone(),
                        reason,
                        unchanged_and_usable: true,
                        required_free_bytes: None,
                    };
                    let evidence = Attempt {
                        attempt_id,
                        version: offer.manifest.version,
                        offer_id: offer.id,
                        installed_hash: offer.installed_hash,
                        candidate_hash: String::new(),
                    };
                    if record(&dir, "result.json", &failure).is_some() {
                        let _ = record(&dir, "attempt.json", &evidence);
                    }
                    state.failure = Some(failure);
                } else {
                    return Some(Display::HandedOff);
                }
            }
        }
    } else {
        let now = now();
        if due(state.checked, now) {
            // Consent waits for this check, so its Cancel must reach it.
            let checked = retired_hash
                .or_else(|| host.installed_hash())
                .ok_or(Reason::Verification)
                .and_then(|hash| feed(host, trust, &dir, &hash, &updater.flight));
            state.checked = Some((
                now,
                if checked.is_ok() {
                    CHECK_INTERVAL
                } else {
                    CHECK_RETRY
                },
            ));
            if let Ok(offer) = checked {
                if restored.as_ref().is_none_or(|(attempt, _)| {
                    newer(&offer.manifest.version, &attempt.version) || offer.id == attempt.offer_id
                }) {
                    state.adopt(offer, installed);
                }
            }
        }
        if let Some((attempt, result)) = restored {
            if state
                .offer
                .as_ref()
                .is_some_and(|o| o.id == attempt.offer_id)
            {
                state.failure = Some(result);
            } else if state
                .offer
                .as_ref()
                .is_some_and(|o| newer(&o.manifest.version, &attempt.version))
            {
                cleanup(&dir);
            }
        }
    }
    Some(state.render(installed))
}

fn bound_start(account: &Account, tx: &maintenance::Transaction) -> Option<Attempt> {
    if tx.command != "update" || tx.phase != "start" || tx.version != super::release_version() {
        return None;
    }
    let dir = account.maintenance_dir().join("in-app-update");
    let attempt: Attempt = read(&dir, "attempt.json", account.uid)?;
    (attempt.valid()
        && attempt.attempt_id == tx.id
        && attempt.version == tx.version
        && attempt.installed_hash == tx.old_hash
        && attempt.candidate_hash == tx.target_hash)
        .then_some(attempt)
}

pub(super) fn handoff_active(account: &Account, tx: &maintenance::Transaction) -> bool {
    if bound_start(account, tx).is_none() {
        return false;
    }
    let Ok(file) = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(account.maintenance_dir().join("in-app-update/lease"))
    else {
        return false;
    };
    if !file
        .metadata()
        .is_ok_and(|meta| meta.is_file() && meta.uid() == account.uid && meta.mode() & 0o077 == 0)
    {
        return false;
    }
    (unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0)
        && io::Error::last_os_error().kind() == io::ErrorKind::WouldBlock
}

pub(super) fn resumable(account: &Account, tx: &maintenance::Transaction) -> bool {
    bound_start(account, tx).is_some()
}

#[tauri::command]
pub async fn resume_update<R: Runtime>(window: WebviewWindow<R>) -> Result<(), &'static str> {
    if window.label() != "main" || !cfg!(all(feature = "installed", target_arch = "aarch64")) {
        return Err("invalid-update-request");
    }
    spawn_blocking(move || -> Result<(), Reason> {
        installed_health::require_canonical().map_err(|_| Reason::Refused)?;
        let account = Account::current().map_err(|_| Reason::Refused)?;
        let base = account.maintenance_dir();
        let dir = base.join("in-app-update");
        // Do not manufacture a resume receipt or create a new attempt.
        if !dir.is_dir() || dir.canonicalize().ok().as_ref() != Some(&dir) {
            return Err(Reason::Refused);
        }
        let mut lease = lock(&dir.join("lease"), account.uid)
            .map_err(|_| Reason::Refused)?
            .ok_or(Reason::Refused)?;
        let tx = maintenance::transaction(&account)
            .map_err(|_| Reason::Refused)?
            .ok_or(Reason::Refused)?;
        let attempt = bound_start(&account, &tx).ok_or(Reason::Refused)?;
        let trust = Trust::parse(TRUST).ok_or(Reason::Verification)?;
        if maintenance::terminal_active(&account)
            || super::installed::pending_start_status(&account, &tx).map_err(|_| Reason::Refused)?
                != super::installed::PendingStart::Continue
            || !verify_signing(Path::new(APP), &trust)
            || bundle_hash(Path::new(APP)).as_deref() != Some(attempt.candidate_hash.as_str())
        {
            return Err(Reason::Refused);
        }
        let home = settings::account_home(account.uid).map_err(|_| Reason::Refused)?;
        let mut child = coordinator(&home, &dir, &attempt, &lease.file)
            .arg("__resume-update")
            .spawn()
            .map_err(|_| Reason::Refused)?;
        lease.transferred = true;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
    .map_err(|_| "update-unavailable")?
    .map_err(|_| "update-unavailable")
}

#[tauri::command]
pub async fn release_update<R: Runtime>(
    window: WebviewWindow<R>,
    offer_id: Option<String>,
) -> Result<Display, &'static str> {
    if window.label() != "main" || offer_id.as_ref().is_some_and(|id| !hex(id, 64)) {
        return Err("invalid-update-request");
    }
    spawn_blocking(move || {
        use tauri::Manager;
        poll(&window.state::<Updater>(), offer_id.as_deref()).unwrap_or_default()
    })
    .await
    .map_err(|_| "update-unavailable")
}

/// Answers at once: true if this attempt will stop, false if the installer
/// already has it or none is running. Cleanup finishes in `release_update`.
#[tauri::command]
pub fn cancel_update<R: Runtime>(window: WebviewWindow<R>) -> Result<bool, &'static str> {
    use tauri::Manager;
    if window.label() != "main" {
        return Err("not-main-window");
    }
    Ok(window.state::<Updater>().flight.cancel())
}

#[tauri::command]
pub async fn open_release_changelog<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("not-main-window");
    }
    spawn_blocking(|| {
        output(command("/usr/bin/open").arg(REPOSITORY))
            .map(|_| ())
            .ok_or("browser-unavailable")
    })
    .await
    .map_err(|_| "browser-unavailable")?
}

#[cfg(test)]
mod flow_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn throwaway_image() -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("accomplice-mount-{}", uuid()));
        let source = dir.join("source");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("made-up"), "x").unwrap();
        output(
            command("/usr/bin/hdiutil")
                .args(["create", "-quiet", "-fs", "HFS+", "-srcfolder"])
                .arg(&source)
                .arg(dir.join(IMAGE)),
        )
        .expect("create a throwaway image");
        let mount = dir.join("mount");
        (dir, mount)
    }

    #[test]
    fn canceling_a_check_detaches_the_image() {
        let (dir, mount) = throwaway_image();
        let flight = Flight::default();
        flight.begin();
        assert!(flight.cancel());
        let offer = Offer {
            manifest: Manifest {
                format: 1,
                version: "1.0.1".into(),
                tag: "v1.0.1".into(),
                commit: "d".repeat(40),
                target: "darwin-arm64".into(),
                minimum_os: "14.0".into(),
                helper_sha256: "c".repeat(64),
                image: accomplice_release_feed::Image {
                    name: IMAGE.into(),
                    length: 1,
                    sha256: "c".repeat(64),
                    signature: String::new(),
                },
                notes: Vec::new(),
                omitted_through: None,
            },
            id: "e".repeat(64),
            installed_hash: "a".repeat(40),
        };
        let trust = Trust {
            updater_public_key: String::new(),
            signing_leaf: "a".repeat(40),
            helper_url: "https://example.invalid/helper".into(),
            helper_sha256: "c".repeat(64),
            helper_generation: 1,
            node_cdhash: None,
        };
        assert!(matches!(
            inspect_image(&dir, &offer, &trust, &flight),
            Err(Stop::Canceled)
        ));
        assert!(!mount.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cancel_does_not_wait_for_a_stalled_download() {
        struct Started(std::sync::mpsc::Sender<()>);
        impl Write for Started {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                let _ = self.0.send(());
                Ok(bytes.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let headers = std::env::temp_dir().join(format!("accomplice-headers-{}", uuid()));
        fs::write(&headers, "HTTP/2 200\r\n").unwrap();
        // One byte, then nothing. Waiting it out would end as a good download.
        let child = command("/bin/sh")
            .args(["-c", "printf x; exec sleep 20"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let pid = child.id() as i32;
        let flight = Flight::default();
        flight.begin();
        let (started, first_byte) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let copy = scope.spawn(|| {
                let url = Url::parse("https://example.invalid").unwrap();
                transfer(child, &url, 8, &headers, &mut Started(started), &flight)
            });
            first_byte.recv().unwrap();
            assert!(flight.cancel());
            assert!(copy.join().unwrap().is_err());
        });
        // SAFETY: signal 0 only asks whether the process still exists.
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        fs::remove_file(headers).unwrap();
    }

    #[test]
    fn cleanup_detaches_an_image_left_by_an_interrupted_check() {
        let (dir, mount) = throwaway_image();
        fs::create_dir(&mount).unwrap();
        output(
            command("/usr/bin/hdiutil")
                .args(["attach", "-readonly", "-nobrowse", "-mountpoint"])
                .arg(&mount)
                .arg(dir.join(IMAGE)),
        )
        .expect("attach the throwaway image");
        assert!(mount.join("made-up").exists());
        cleanup(&dir);
        assert!(!mount.exists() && !dir.join(IMAGE).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn accepts_only_the_fixed_repo_and_asset_redirect_hosts() {
        for path in [
            "https://github.com/markdstafford/accomplice/releases/latest/download/update.json",
            "https://release-assets.githubusercontent.com/asset?download=1",
        ] {
            assert!(trusted_url(&Url::parse(path).unwrap()));
        }
        for path in [
            "http://github.com/markdstafford/accomplice/releases/latest",
            "https://github.com/other/project/releases/latest",
            "https://github.com.example.invalid/markdstafford/accomplice/releases/latest",
            "https://user@release-assets.githubusercontent.com/asset",
            "https://release-assets.githubusercontent.com:8443/asset",
        ] {
            assert!(!trusted_url(&Url::parse(path).unwrap()));
        }
    }

    #[test]
    fn oversized_download_does_not_write_past_the_limit() {
        let mut output = Vec::new();
        assert!(copy_bounded(&b"example"[..], &mut output, 6).is_err());
        assert!(output.len() <= 6);
        assert_eq!(copy_bounded(&b"example"[..], &mut output, 7).unwrap(), 7);
        assert_eq!(output, b"example");
    }

    #[test]
    fn wake_runs_only_an_overdue_check() {
        let launch = SystemTime::UNIX_EPOCH + Duration::from_secs(1);
        assert!(due(None, launch));
        assert!(!due(
            Some((launch, CHECK_INTERVAL)),
            launch + Duration::from_secs(3600)
        ));
        let wake = launch + CHECK_INTERVAL;
        assert!(due(Some((launch, CHECK_INTERVAL)), wake));
        assert!(!due(Some((wake, CHECK_INTERVAL)), wake));
    }

    #[test]
    fn disk_images_use_a_stall_limit_even_when_small() {
        let args = |feed| {
            transfer_command(feed, 256, Path::new("fixture-headers"))
                .get_args()
                .map(|arg| arg.to_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        let image = args(false);
        let feed = args(true);
        for pair in [
            ["--speed-limit", "1024"],
            ["--speed-time", "60"],
            ["--max-time", "21600"],
            ["--max-filesize", "256"],
        ] {
            assert!(image.windows(2).any(|window| window == pair));
        }
        assert!(feed.windows(2).any(|window| window == ["--max-time", "15"]));
        assert!(!feed.iter().any(|arg| arg == "--speed-limit"));
    }

    #[test]
    fn in_app_child_outlives_launcher() {
        const FIXTURE: &str = "ACCOMPLICE_UPDATE_DETACH_TEST";
        if std::env::var_os(FIXTURE).is_some() {
            use std::os::fd::FromRawFd;
            let mut fds = [0; 2];
            // SAFETY: pipe fills this pair of descriptors on success.
            assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
            let read = unsafe { File::from_raw_fd(fds[0]) };
            let write = unsafe { File::from_raw_fd(fds[1]) };
            assert_eq!(
                unsafe { libc::fcntl(write.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) },
                0
            );
            let file = File::open("/dev/null").unwrap();
            let mut child = command("/bin/bash");
            child.stdin(read).args([
                "-c",
                "if ! read -r ignored && [[ -e /dev/fd/8 ]]; then echo coordinator-survived; fi",
            ]);
            isolate_coordinator(&mut child, &file);
            child.spawn().unwrap();
            // The child cannot print until this process closes its write end.
            std::process::exit(0);
        }
        let result = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "connection::update::tests::in_app_child_outlives_launcher",
            ])
            .env(FIXTURE, "1")
            .output()
            .unwrap();
        assert!(result.status.success());
        assert!(String::from_utf8_lossy(&result.stdout).contains("coordinator-survived"));
    }
}
