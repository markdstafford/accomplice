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
    sync::Mutex,
    time::{Duration, SystemTime},
};
use tauri::{async_runtime::spawn_blocking, Runtime, WebviewWindow};
use tauri_plugin_http::reqwest::Url;

const APP: &str = "/Applications/Accomplice.app";
const SCRIPT: &str = "/Applications/Accomplice.app/Contents/Resources/service/maintenance/tools/reingestion/installed.sh";
const HELPER: &str = "Contents/Resources/service/bin/keychain-helper";
const TRUST: &[u8] = include_bytes!("../../../../../tools/mac/release-trust.json");
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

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
    checked: Option<SystemTime>,
    offer: Option<Offer>,
    failure: Option<ResultRecord>,
    reconciled: Option<String>,
}

#[derive(Default)]
pub struct Updater(Mutex<Inner>);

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

fn request(url: &Url, limit: u64, headers: &Path, body: &mut dyn Write) -> Result<(), Reason> {
    let mut url = url.clone();
    let timeout = if limit <= ENVELOPE_LIMIT as u64 {
        "15"
    } else {
        "240"
    };
    for _ in 0..5 {
        if !trusted_url(&url) {
            return Err(Reason::Download);
        }
        // No curlrc, proxy environment, credentials, redirects, or compression.
        let mut child = command("/usr/bin/curl")
            .args([
                "-q",
                "--silent",
                "--proto",
                "=https",
                "--connect-timeout",
                "10",
                "--max-time",
                timeout,
                "--max-filesize",
                &limit.to_string(),
                "--dump-header",
            ])
            .arg(headers)
            .args(["--url", url.as_str()])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| Reason::Download)?;
        let mut stdout = child.stdout.take().ok_or(Reason::Download)?;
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
            Some(next) => url = next,
            None if status.success() => return Ok(()),
            None => return Err(Reason::Download),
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

fn lock(path: &Path, uid: u32) -> Option<Lease> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
        return None;
    }
    // The detached child inherits this open description across exec.
    (unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0).then(|| Lease {
        file,
        transferred: false,
    })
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

fn feed(host: &impl UpdateHost, trust: &Trust, dir: &Path, hash: &str) -> Result<Offer, Reason> {
    let mut bytes = Vec::new();
    host.request(
        &Url::parse(&format!("{REPOSITORY}/latest/download/update.json")).unwrap(),
        ENVELOPE_LIMIT as u64,
        &dir.join("headers"),
        &mut bytes,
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
) -> Result<String, Reason> {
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
        &mut file,
    )?;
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
    host.inspect_image(dir, offer, trust)
}

fn inspect_image(dir: &Path, offer: &Offer, trust: &Trust) -> Result<String, Reason> {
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
    let hash = verify_bundle(&mount.join("Accomplice.app"), offer, trust);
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
    hash.ok_or(Reason::Verification)
}

fn detached(home: &Path, dir: &Path, attempt: &Attempt, lease: &File) -> io::Result<Child> {
    let mut log = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(dir.join("coordinator.log"))?;
    writeln!(log, "version={} phase=handoff", attempt.version)?;
    let mut child = command("/bin/bash");
    child
        .env("HOME", home)
        .env("TMPDIR", dir)
        .env("ACCOMPLICE_UPDATE_ATTEMPT", &attempt.attempt_id)
        .env("ACCOMPLICE_UPDATE_VERSION", &attempt.version)
        .env("ACCOMPLICE_UPDATE_OLD", &attempt.installed_hash)
        .env("ACCOMPLICE_UPDATE_TARGET", &attempt.candidate_hash)
        .arg(SCRIPT)
        .arg("update")
        .arg(dir.join(IMAGE))
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    isolate_coordinator(&mut child, lease);
    child.spawn()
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
    let _ = fs::remove_dir(dir.join("mount"));
}

fn newer(candidate: &str, old: &str) -> bool {
    matches!((stable(candidate), stable(old)), (Some(a), Some(b)) if a > b)
}

fn due(last: Option<SystemTime>, now: SystemTime) -> bool {
    last.is_none_or(|checked| {
        now.duration_since(checked)
            .map_or(true, |elapsed| elapsed >= CHECK_INTERVAL)
    })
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
                notes: offer
                    .manifest
                    .notes
                    .iter()
                    .filter(|n| newer(&n.version, installed))
                    .cloned()
                    .collect(),
                missing_history: offer
                    .manifest
                    .omitted_through
                    .as_ref()
                    .is_some_and(|v| newer(v, installed)),
            },
            _ => Display::None,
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
    ) -> Result<(), Reason>;
    fn os_supported(&self) -> bool;
    fn pending(&self) -> Option<bool>;
    fn terminal_active(&self) -> bool;
    fn transaction(&self) -> Option<maintenance::Transaction>;
    fn installed_hash(&self) -> Option<String>;
    fn verify_installed(&self, trust: &Trust) -> bool;
    fn ready(&self) -> bool;
    fn inspect_image(&self, dir: &Path, offer: &Offer, trust: &Trust) -> Result<String, Reason>;
    fn handoff(&self, dir: &Path, attempt: &Attempt, lease: &mut Lease) -> Result<(), Reason>;
    fn late_check(&self);
}

impl UpdateHost for Account {
    fn request(
        &self,
        url: &Url,
        limit: u64,
        headers: &Path,
        body: &mut dyn Write,
    ) -> Result<(), Reason> {
        request(url, limit, headers, body)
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

    fn inspect_image(&self, dir: &Path, offer: &Offer, trust: &Trust) -> Result<String, Reason> {
        inspect_image(dir, offer, trust)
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

    fn late_check(&self) {
        if let Ok(home) = settings::account_home(self.uid) {
            let _ = command("/bin/bash")
                .env("HOME", home)
                .args([SCRIPT, "check"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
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
    state: &Updater,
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
    let mut state = if consent.is_some() {
        state.0.lock().ok()?
    } else {
        match state.0.try_lock() {
            Ok(state) => state,
            Err(_) => return Some(Display::Busy),
        }
    };
    let dir = base.join("in-app-update");
    let pending = host.pending()?;
    if pending {
        if let Some(attempt) = read::<Attempt>(&dir, "attempt.json", uid).filter(Attempt::valid) {
            if state.reconciled.as_ref() != Some(&attempt.attempt_id)
                && attempt.version == installed
                && !host.terminal_active()
                && host.transaction().is_some_and(|tx| {
                    tx.command == "update"
                        && tx.phase == "start"
                        && tx.id == attempt.attempt_id
                        && tx.version == attempt.version
                })
                && host.installed_hash().as_ref() == Some(&attempt.candidate_hash)
                && host.ready()
                && host.verify_installed(trust)
            {
                state.reconciled = Some(attempt.attempt_id);
                host.late_check();
            }
        }
        return Some(Display::HandedOff);
    }
    private_dir(base, uid)?;
    private_dir(&dir, uid)?;
    let Some(mut lease) = lock(&dir.join("lease"), uid) else {
        return Some(Display::HandedOff);
    };
    let mut restored = None;
    if dir.join("attempt.json").symlink_metadata().is_ok() {
        let Some(attempt) = read::<Attempt>(&dir, "attempt.json", uid).filter(Attempt::valid)
        else {
            return Some(Display::HandedOff);
        };
        let result = read::<ResultRecord>(&dir, "result.json", uid);
        if attempt.version == installed && host.installed_hash()? == attempt.candidate_hash {
            // A successful late check may have retired the journal without a result record.
            if !host.ready() {
                return Some(Display::HandedOff);
            }
            cleanup(&dir);
            state.offer = None;
            state.failure = None;
            state.checked = None;
        } else if let Some(result) = result.filter(|r| {
            r.attempt_id == attempt.attempt_id
                && r.version == attempt.version
                && r.unchanged_and_usable
                && !matches!(r.reason, Reason::Ready)
        }) {
            if host.installed_hash()? != attempt.installed_hash || !host.ready() {
                state.failure = None;
                return Some(Display::HandedOff);
            }
            let _ = fs::remove_file(dir.join(IMAGE));
            let _ = fs::remove_file(dir.join("headers"));
            restored = Some((attempt, result));
        } else {
            // An owner can finish an interrupted abort from Terminal. A retired
            // abort plus the original ready identity permits a fresh offer, but
            // does not fabricate an in-app refusal record.
            let transaction = base.join("transactions").join(&attempt.attempt_id);
            let aborted = read::<maintenance::Transaction>(&transaction, "finished.json", uid)
                .is_some_and(|tx| {
                    tx.command == "update"
                        && tx.phase == "abort"
                        && tx.id == attempt.attempt_id
                        && tx.version == attempt.version
                });
            if aborted && host.installed_hash()? == attempt.installed_hash && host.ready() {
                cleanup(&dir);
            } else {
                return Some(Display::HandedOff);
            }
        }
    } else {
        // The previous window may have quit before it could start the
        // coordinator. With the lease held and no receipt, this is only a
        // parked download; it cannot authorize an update.
        cleanup(&dir);
    }
    if let Some(id) = consent {
        let Some(offer) = state.offer.clone().filter(|offer| offer.id == id) else {
            return Some(state.render(installed));
        };
        if !host.ready() || host.terminal_active() || host.installed_hash()? != offer.installed_hash
        {
            return Some(Display::HandedOff);
        }
        cleanup(&dir);
        state.failure = None;
        let attempt_id = uuid();
        let attempt_result = (|| {
            let current = feed(host, trust, &dir, &offer.installed_hash)?;
            if current.id != offer.id {
                if newer(&current.manifest.version, &offer.manifest.version) {
                    state.adopt(current, installed);
                    return Ok(false);
                }
                return Err(Reason::Verification);
            }
            let hash = candidate(host, &dir, &offer, trust)?;
            if host.pending() != Some(false)
                || host.installed_hash().as_ref() != Some(&offer.installed_hash)
                || !host.verify_installed(trust)
            {
                return Ok(true);
            }
            let attempt = Attempt {
                attempt_id: attempt_id.clone(),
                version: offer.manifest.version.clone(),
                offer_id: offer.id.clone(),
                installed_hash: offer.installed_hash.clone(),
                candidate_hash: hash,
            };
            if !attempt.valid() {
                return Err(Reason::Refused);
            }
            record(&dir, "attempt.json", &attempt).ok_or(Reason::Refused)?;
            host.handoff(&dir, &attempt, &mut lease)?;
            Ok(true)
        })();
        match attempt_result {
            Ok(true) => return Some(Display::HandedOff),
            Ok(false) => cleanup(&dir),
            Err(reason) => {
                cleanup(&dir);
                if host.ready()
                    && host.pending() == Some(false)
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
            state.checked = Some(now);
            let hash = host.installed_hash()?;
            if let Ok(offer) = feed(host, trust, &dir, &hash) {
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
        assert!(!due(Some(launch), launch + Duration::from_secs(3600)));
        let wake = launch + CHECK_INTERVAL;
        assert!(due(Some(launch), wake));
        assert!(!due(Some(wake), wake));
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
