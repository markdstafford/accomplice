//! Numbered post-exchange start. All effects run under the Terminal and
//! native control locks; only observations cross the coordinator boundary.
use std::{
    ffi::CString,
    fs::OpenOptions,
    io::Write,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::mpsc,
};

use super::*;
use crate::connection::{
    installed_health,
    maintenance::{self, Transaction},
    supervisor::fixed_call,
};

mod effects;
use effects::{Effects, Native};

const RECORD: &str = "start-repair.json";
const APP: &str = "/Applications/Accomplice.app";
const NODE: &str = "/Applications/Accomplice.app/Contents/Resources/service/bin/node";
const WINDOW_MS: u64 = 30_000;

fn invalid() -> NativeError {
    NativeError::InvalidMaintenanceCommand
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Stage {
    Observing,
    Removing,
    Registering,
    Repaired,
    Retiring,
}

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    id: String,
    command: String,
    release: String,
    old: String,
    target: String,
    source: String,
    live: String,
    displaced: String,
}

impl From<&Transaction> for Binding {
    fn from(tx: &Transaction) -> Self {
        Self {
            id: tx.id.clone(),
            command: tx.command.clone(),
            release: tx.version.clone(),
            old: tx.old_hash.clone(),
            target: tx.target_hash.clone(),
            source: tx.source.clone(),
            live: tx.live_data.clone(),
            displaced: tx.staged_data.clone(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct JobId {
    session: u64,
    btm_uuid: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Mark {
    id: JobId,
    runs: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Exit {
    Other,
    Signing,
    Config,
}

#[derive(Clone, Debug)]
pub(super) struct Loaded {
    pub(super) job: Job,
    pid: Option<i32>,
    mark: Option<Mark>,
    exit: Exit,
    idle: bool,
}

impl Loaded {
    pub(super) fn writer_pid(&self) -> Result<Option<i32>, NativeError> {
        match self.job {
            Job::Stopped | Job::Running => Ok(self.pid),
            _ => Err(NativeError::SupervisorUnavailable),
        }
    }

    fn idle_mark(&self) -> Option<&Mark> {
        self.mark
            .as_ref()
            .filter(|_| self.idle && self.job == Job::Stopped && self.pid.is_none())
    }

    fn refusal_mark(&self) -> Option<&Mark> {
        self.mark.as_ref().filter(|seen| {
            self.job == Job::Stopped
                && self.pid.is_none()
                && matches!(self.exit, Exit::Signing | Exit::Config)
                && seen.runs > 0
        })
    }
}

fn parse(out: &[u8]) -> Result<Loaded, NativeError> {
    let bad = NativeError::SupervisorUnavailable;
    let text = std::str::from_utf8(out).map_err(|_| bad)?;
    let field = |key: &str| -> Result<Option<&str>, NativeError> {
        let mut values = text
            .lines()
            .filter_map(|line| line.strip_prefix('\t')?.strip_prefix(key));
        let first = values.next();
        if values.next().is_some() {
            return Err(bad);
        }
        Ok(first)
    };
    let pid = field("pid = ")?
        .map(|value| value.parse::<i32>().ok().filter(|&pid| pid > 1).ok_or(bad))
        .transpose()?;
    let state = field("state = ")?;
    let detail = field("job state = ")?;
    let code = field("last exit code = ")?;
    let reason = field("last exit reason = ")?;
    let spawn_failed = detail == Some("spawn failed");
    let exit = if pid.is_some() || !spawn_failed {
        Exit::Other
    } else if code == Some("78: EX_CONFIG") {
        // launchd can retain the earlier termination reason alongside the
        // current spawn failure. Classify the current failure by job state.
        Exit::Config
    } else if reason.is_some_and(|value| {
        value
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .any(|word| word == "OS_REASON_CODESIGNING")
    }) {
        Exit::Signing
    } else {
        Exit::Other
    };
    // macOS 27.2 submits this job through ServiceManagement. The printed
    // path names the submitting smd process, not the plist on disk.
    let mark = if field("managed_by = ")? == Some("com.apple.xpc.ServiceManagement")
        && field("program identifier = ")? == Some("Contents/Resources/service/bin/node (mode: 2)")
        && field("parent bundle identifier = ")? == Some("com.accomplice.mac")
    {
        match (field("BTM uuid = ")?, field("asid = ")?, field("runs = ")?) {
            (Some(uuid), Some(session), Some(runs)) if valid_id(uuid) => Some(Mark {
                id: JobId {
                    session: session.parse().map_err(|_| bad)?,
                    btm_uuid: uuid.to_ascii_lowercase(),
                },
                runs: runs.parse().map_err(|_| bad)?,
            }),
            _ => None,
        }
    } else {
        None
    };
    let job = match (pid, state) {
        (Some(_), _) => Job::Running,
        (None, Some("not running" | "waiting")) => Job::Stopped,
        // KeepAlive schedules another spawn after a refusal even though no
        // writer exists. This is a positive stop, not an idle job to kick on
        // resume. An ordinary scheduled restart still counts as transitioning.
        (None, Some("spawn scheduled")) if spawn_failed && mark.is_some() => Job::Stopped,
        (None, Some(_)) => Job::Transitioning,
        (None, None) => return Err(bad),
    };
    Ok(Loaded {
        job,
        pid,
        mark,
        exit,
        idle: state == Some("not running")
            && matches!(detail, None | Some("not running" | "exited")),
    })
}

pub(super) fn loaded(agent: &Agent, deadline: Instant) -> Result<Option<Loaded>, NativeError> {
    let Some(out) = agent.print_job(LABEL, deadline)? else {
        return Ok(None);
    };
    let target = agent.target(LABEL) + " = {";
    if out.split(|&b| b == b'\n').next() != Some(target.as_bytes()) {
        return Err(NativeError::SupervisorUnavailable);
    }
    parse(&out).map(Some)
}

fn bounded<T: Send + 'static>(
    deadline: Instant,
    call: impl FnOnce() -> Result<T, NativeError> + Send + 'static,
) -> Result<T, NativeError> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(NativeError::SupervisorDeadline);
    }
    let (send, receive) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let _ = send.send(call());
    });
    // On timeout the CLI exits. Do not issue another call in this process;
    // the next invocation reconciles the durable intent and supervisor state.
    receive
        .recv_timeout(remaining)
        .map_err(|_| NativeError::SupervisorDeadline)?
}

fn registration(uid: u32, deadline: Instant) -> Result<Registration, NativeError> {
    bounded(deadline, move || Agent { uid }.registration())
}

fn change(uid: u32, register: bool, deadline: Instant) -> Result<(), NativeError> {
    bounded(deadline, move || {
        Agent { uid }.change_registration(register)
    })
    .map(|_| ())
}

fn identity() -> Result<(String, u64), NativeError> {
    let mut uuid = [0u8; 37];
    let mut size = uuid.len();
    let key = CString::new("kern.bootsessionuuid").map_err(|_| invalid())?;
    // SAFETY: sysctl writes at most size bytes into uuid.
    if unsafe {
        libc::sysctlbyname(
            key.as_ptr(),
            uuid.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    } != 0
        || size != uuid.len()
        || uuid[36] != 0
    {
        return Err(invalid());
    }
    let boot = std::str::from_utf8(&uuid[..36]).map_err(|_| invalid())?;
    if !valid_id(boot) {
        return Err(invalid());
    }
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: time is a writable timespec for the duration of the call.
    if unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut time) } != 0 {
        return Err(invalid());
    }
    let millis = (time.tv_sec as u64) * 1000 + (time.tv_nsec as u64) / 1_000_000;
    Ok((boot.to_owned(), millis))
}

fn valid_id(id: &str) -> bool {
    id.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    binding: Binding,
    boot: String,
    started: u64,
    deadline: u64,
    stage: Stage,
    baseline: Option<Mark>,
    signing: Option<Mark>,
    authorized: Option<Mark>,
    start_requested: bool,
    post_start_requested: bool,
    retirement: Option<Retirement>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Retirement {
    reason: String,
    restart_boot: Option<String>,
}

impl Record {
    fn new(tx: &Transaction, boot: String, now: u64) -> Self {
        Self {
            binding: tx.into(),
            boot,
            started: now,
            deadline: now + WINDOW_MS,
            stage: Stage::Observing,
            baseline: None,
            signing: None,
            authorized: None,
            start_requested: false,
            post_start_requested: false,
            retirement: None,
        }
    }

    // Keep an authorized cycle only while replay can reconcile it. Absence
    // survives reboot; launch counters and proof to remove a present job do not.
    fn resume_window(
        &mut self,
        tx: &Transaction,
        boot: &str,
        now: u64,
        reg: Registration,
        job: Option<&Loaded>,
    ) -> bool {
        let rebooted = self.boot != boot;
        let mutation = matches!(self.stage, Stage::Registering | Stage::Repaired)
            || (self.stage == Stage::Removing && (!rebooted || reg == Registration::Absent));
        let same_failure = !rebooted
            && self.signing.as_ref().is_some_and(|first| {
                job.and_then(|j| j.mark.as_ref())
                    .is_some_and(|seen| seen.id == first.id && seen.runs >= first.runs)
            });
        let needs_baseline = rebooted || self.baseline.is_none();
        let still_waiting =
            !needs_baseline && job.is_some_and(|j| !j.idle && self.fresh_refusal(j, boot));
        if mutation || same_failure || still_waiting {
            if rebooted {
                self.baseline = None;
                self.signing = None;
                self.authorized = None;
            }
            self.boot = boot.to_owned();
            self.started = now;
            self.deadline = now + WINDOW_MS;
            true
        } else {
            *self = Self::new(tx, boot.to_owned(), now);
            // RunAtLoad may have reproduced a refusal before the first
            // baseline was saved or after a reboot. Watch without kickstart.
            // Keep the boot-local baseline for retirement, but do not give a
            // lone exit 78 any of the authority of a signing observation.
            if needs_baseline && reg == Registration::Enabled {
                if let Some(j) = job {
                    if let Some(first) = j.refusal_mark() {
                        self.baseline = Some(Mark {
                            id: first.id.clone(),
                            runs: 0,
                        });
                        self.signing = (j.exit == Exit::Signing).then(|| first.clone());
                        self.start_requested = true;
                    }
                }
            }
            false
        }
    }

    fn observing(&mut self, loaded: &Loaded) -> bool {
        let (Some(base), Some(seen)) = (&self.baseline, &loaded.mark) else {
            return false;
        };
        if loaded.pid.is_some() || seen.id != base.id || seen.runs <= base.runs {
            return false;
        }
        match loaded.exit {
            Exit::Signing => {
                if self.signing.is_none() {
                    self.signing = Some(Mark {
                        id: seen.id.clone(),
                        runs: seen.runs,
                    });
                }
            }
            Exit::Config
                if self
                    .signing
                    .as_ref()
                    .is_some_and(|first| seen.id == first.id && seen.runs > first.runs)
                    && loaded.job == Job::Stopped =>
            {
                return true
            }
            _ => {}
        }
        false
    }

    fn stale_stopped(&self, job: &Loaded) -> bool {
        job.job == Job::Stopped
            && job.exit == Exit::Config
            && job
                .mark
                .as_ref()
                .zip(self.authorized.as_ref())
                .is_some_and(|(seen, proof)| seen.id == proof.id && seen.runs >= proof.runs)
    }

    fn fresh_refusal(&self, job: &Loaded, boot: &str) -> bool {
        job.refusal_mark().is_some_and(|seen| {
            self.baseline
                .as_ref()
                .filter(|_| self.boot == boot)
                // Without a comparable baseline, a current refusal can
                // guard recovery. Removal still requires ordered evidence.
                .is_none_or(|base| seen.id == base.id && seen.runs > base.runs)
        })
    }

    fn restart_required(&self, boot: impl FnOnce() -> Result<(String, u64), NativeError>) -> bool {
        self.retirement
            .as_ref()
            .and_then(|r| r.restart_boot.as_deref())
            .is_some_and(|failure| boot().map_or(true, |(current, _)| failure == current))
    }
}

fn private_dir(path: &Path, uid: u32) -> Result<(), NativeError> {
    let meta = path.symlink_metadata().map_err(|_| invalid())?;
    if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
        return Err(invalid());
    }
    Ok(())
}

fn directory(account: &Account, tx: &Transaction) -> Result<PathBuf, NativeError> {
    if !valid_id(&tx.id) || tx.phase != "start" || tx.version != release_version() {
        return Err(invalid());
    }
    let fixed = account.maintenance_dir();
    private_dir(&fixed, account.uid)?;
    let transactions = fixed.join("transactions");
    private_dir(&transactions, account.uid)?;
    let dir = transactions.join(&tx.id);
    private_dir(&dir, account.uid)?;
    Ok(dir)
}

fn read(account: &Account, tx: &Transaction, dir: &Path) -> Result<Option<Record>, NativeError> {
    let record: Option<Record> = maintenance::read(&dir.join(RECORD), account.uid)?;
    if record.as_ref().is_some_and(|r| {
        r.binding != Binding::from(tx)
            || !valid_id(&r.boot)
            || r.deadline
                .checked_sub(r.started)
                .is_none_or(|span| span > 2 * WINDOW_MS)
            || (r.stage == Stage::Retiring) != r.retirement.is_some()
            || r.retirement.as_ref().is_some_and(|retirement| {
                !matches!(
                    retirement.reason.as_str(),
                    "repair_failed"
                        | "migration_failed"
                        | "backup_failed"
                        | "downgrade_blocked"
                        | "storage_floor_invalid"
                        | "startup_failed"
                ) || retirement
                    .restart_boot
                    .as_ref()
                    .is_some_and(|boot| !valid_id(boot) || retirement.reason != "repair_failed")
            })
    }) {
        return Err(invalid());
    }
    Ok(record)
}

fn verify_bundle(path: &str, hash: &str) -> Result<(), NativeError> {
    if hash.len() != 40
        || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        || Path::new(path).canonicalize().ok().as_deref() != Some(Path::new(path))
    {
        return Err(invalid());
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    if !fixed_call(
        "/usr/bin/codesign",
        &["--verify", "--deep", "--strict", path],
        deadline,
    )?
    .0
    {
        return Err(invalid());
    }
    let (ok, _, stderr) = fixed_call(
        "/usr/bin/codesign",
        &["--display", "--verbose=4", path],
        deadline,
    )?;
    let display = std::str::from_utf8(&stderr).map_err(|_| invalid())?;
    if !ok
        || !display
            .lines()
            .filter_map(|l| l.strip_prefix("CDHash="))
            .eq([hash])
    {
        return Err(invalid());
    }
    Ok(())
}

fn pair(account: &Account, tx: &Transaction) -> Result<(), NativeError> {
    verify_bundle(APP, &tx.target_hash)?;
    verify_bundle(
        &format!("/Applications/.accomplice-{}/bundle", tx.id),
        &tx.old_hash,
    )?;
    let live = maintenance::directory_identity(account.data_dir())?;
    let matches = if tx.command == "update" {
        live == tx.live_data
    } else {
        live == tx.staged_data
            && maintenance::directory_identity(
                &account
                    .data_dir()
                    .with_file_name(format!("Accomplice-displaced-{}", tx.id)),
            )? == tx.live_data
    };
    if !matches {
        return Err(invalid());
    }
    Ok(())
}

fn quiescent(deadline: Instant) -> Result<(), NativeError> {
    if !fixed_call(NODE, &[
        "--no-global-search-paths",
        "/Applications/Accomplice.app/Contents/Resources/service/app/dist/prepare-browse-routing.js",
        "verify-ownership",
    ], deadline)?.0 {
        return Err(NativeError::BackgroundStateUnavailable);
    }
    Ok(())
}

fn kickstart(agent: &Agent, deadline: Instant) -> Result<(), NativeError> {
    // A negative reply is not OS state. Leave the baseline on disk and observe.
    let _ = launchctl(&["kickstart", &agent.target(LABEL)], deadline)?;
    Ok(())
}

fn stage_log(account: &Account, tx: &Transaction, stage: Stage) {
    let code = match stage {
        Stage::Observing => "observing",
        Stage::Removing => "removing",
        Stage::Registering => "registering",
        Stage::Repaired => "repaired",
        Stage::Retiring => "retiring",
    };
    eprintln!("numbered_start stage={code}");
    if !crate::connection::update::resumable(account, tx) {
        return;
    }
    let path = account
        .maintenance_dir()
        .join("in-app-update/coordinator.log");
    let Ok(mut log) = OpenOptions::new()
        .append(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    else {
        return;
    };
    if log
        .metadata()
        .is_ok_and(|m| m.is_file() && m.uid() == account.uid && m.mode() & 0o077 == 0)
    {
        let _ = writeln!(log, "numbered_start stage={code}");
    }
}

pub(super) fn start(
    account: &Account,
    control: &Control<'_>,
    agent: &Agent,
    tx: &Transaction,
    resume: bool,
    observe: bool,
) -> Result<(), NativeError> {
    let mut io = Native::new(account, Some(control), agent, tx)?;
    println!("{}", run_start(&mut io, tx, resume, observe)?);
    Ok(())
}

fn approve(
    io: &mut impl Effects,
    tx: &Transaction,
    pid: i32,
    deadline: Instant,
) -> Result<bool, NativeError> {
    let started = match io.writer_identity(deadline) {
        Ok((observed, started)) if observed == pid => started,
        Ok(_) | Err(NativeError::SupervisorUnavailable | NativeError::SupervisorDeadline) => {
            return Ok(false)
        }
        Err(error) => return Err(error),
    };
    if io.agent_pid(deadline)? != Some(pid) || io.process_start(pid)? != started {
        return Ok(false);
    }
    let start_ms = started.0 * 1000 + started.1 / 1000;
    let started = format!("{}:{}", started.0, started.1);
    if io.approval()?.is_some_and(|grant| {
        grant.transaction == tx.id
            && grant.release == tx.version
            && grant.pid == pid
            && grant.started == started
    }) {
        return Ok(true);
    }
    if io
        .wall_ms()?
        .checked_sub(start_ms)
        .is_none_or(|age| age >= 5000)
    {
        return Ok(false);
    }
    io.approve(pid, started)?;
    Ok(true)
}

fn turn(io: &mut impl Effects) -> Result<(), NativeError> {
    match io.intent()? {
        Intent::MaintenanceHold => io.write_intent(Intent::Enabled),
        Intent::Enabled => Ok(()),
        _ => Err(NativeError::BackgroundServiceOff),
    }
}

fn run_start(
    io: &mut impl Effects,
    tx: &Transaction,
    resume: bool,
    observe: bool,
) -> Result<String, NativeError> {
    let prior = io.record()?;
    let mut persisted = prior.is_some();
    if prior.as_ref().is_some_and(|r| r.stage == Stage::Retiring) {
        return Ok("retiring".into());
    }
    if observe && prior.as_ref().is_none_or(|r| r.stage != Stage::Observing) {
        return Err(invalid());
    }
    let mut verified_pair = !observe;
    if verified_pair {
        io.verify_pair()?;
    }
    let (boot, now) = io.identity()?;
    let mut r = prior.unwrap_or_else(|| Record::new(tx, boot.clone(), now));
    let mut first = true;
    let mut resume_repaired = false;
    let mut removed = false;
    let mut registered = false;
    let ordinary_end = io.instant() + LAUNCHCTL_BUDGET;
    loop {
        let (_, now) = io.identity()?;
        let previous_boot = r.boot != boot;
        let expired = previous_boot || now >= r.deadline;
        // Initial process proof and every individual OS call use the native
        // 3s bound. An expired replay may still inspect an existing process.
        let remaining = if expired {
            3000
        } else {
            (r.deadline - now).min(3000)
        };
        let ordinary = !expired && r.stage == Stage::Observing && r.signing.is_none();
        if ordinary && io.instant() >= ordinary_end {
            return Ok("observing".into());
        }
        let mut deadline = io.instant() + Duration::from_millis(remaining);
        if ordinary {
            deadline = deadline.min(ordinary_end);
        }
        let reg = io.registration(deadline)?;
        if first {
            // Adopt a registration whose reply was lost. A registration made
            // by this invocation gets its ordinary RunAtLoad/retry window.
            resume_repaired = resume
                && (r.stage == Stage::Repaired
                    || (r.stage == Stage::Registering && reg == Registration::Enabled));
        }
        if r.stage == Stage::Registering && reg != Registration::Absent {
            r.stage = Stage::Repaired;
            io.persist(&r)?;
            io.log(Stage::Repaired);
        }
        if reg == Registration::RequiresApproval {
            return Ok("approval_required".into());
        }
        let job = io.loaded(deadline)?;
        if let Some(reason) = io.startup_failure()? {
            return Ok(reason);
        }
        if reg == Registration::Enabled {
            if let Some(pid) = job.as_ref().and_then(|j| j.pid) {
                if io.intent()? == Intent::Enabled && approve(io, tx, pid, deadline)? {
                    return Ok("approved".into());
                }
            }
        }
        let control_held = match io.intent()? {
            Intent::MaintenanceHold => true,
            Intent::Enabled => false,
            _ => return Err(NativeError::BackgroundServiceOff),
        };
        let resume_observing =
            resume && first && r.stage == Stage::Observing && reg == Registration::Enabled;
        let adopt_retry = resume_observing
            && r.baseline.is_none()
            && job.as_ref().and_then(Loaded::refusal_mark).is_some();
        if resume_observing && job.as_ref().and_then(Loaded::idle_mark).is_some() {
            // A retry may have launched and exited without approval. A
            // verified idle job needs a new baseline, not old refusal proof.
            r = Record::new(tx, boot.clone(), now);
        } else if expired || adopt_retry {
            if !resume || !first {
                return Ok("repair_expired".into());
            }
            r.resume_window(tx, &boot, now, reg, job.as_ref());
            io.persist(&r)?;
            persisted = true;
        }
        if resume_observing
            && r.signing.is_none()
            && control_held
            && job.as_ref().is_some_and(|j| j.idle && j.mark.is_none())
        {
            // A synced intent does not prove kickstart was delivered.
            r.start_requested = false;
        }
        first = false;
        match r.stage {
            Stage::Observing => {
                if reg != Registration::Enabled {
                    return Ok("resume_required".into());
                }
                if !r.start_requested {
                    if let Some(j) = job
                        .as_ref()
                        .filter(|j| j.job == Job::Stopped && (!resume || j.idle))
                    {
                        // An observation can see a previously transitioning
                        // job stop. Re-enter via explicit resume before any
                        // new attempt if this process has not checked the pair.
                        if !verified_pair {
                            return Ok("resume_required".into());
                        }
                        io.quiescent(deadline)?;
                        io.invalidate()?;
                        r.baseline = j.mark.clone();
                        r.start_requested = true;
                        io.persist(&r)?;
                        persisted = true;
                        io.log(Stage::Observing);
                        turn(io)?;
                        if io.loaded(deadline)?.is_some_and(|after| {
                            after.job == Job::Stopped
                                && (!resume || after.idle)
                                && after.mark == j.mark
                        }) {
                            io.kickstart(deadline)?;
                        }
                    } else if !persisted {
                        io.persist(&r)?;
                        persisted = true;
                    }
                } else if let Some(j) = job.as_ref() {
                    // The baseline is durable, but a resumed retry may
                    // still be on hold. Let it launch without kickstart.
                    if resume && control_held && r.baseline.is_some() {
                        io.invalidate()?;
                        turn(io)?;
                    }
                    let had_first = r.signing.is_some();
                    if r.observing(j) {
                        if !verified_pair {
                            io.verify_pair()?;
                            verified_pair = true;
                        }
                        r.authorized = j.mark.as_ref().map(|m| Mark {
                            id: m.id.clone(),
                            runs: m.runs,
                        });
                        r.stage = Stage::Removing;
                        // Do not shorten the registration window if proof
                        // arrives early; it starts when mutation is authorized.
                        r.deadline = now + WINDOW_MS;
                        io.persist(&r)?;
                        io.log(Stage::Removing);
                    } else if !had_first && r.signing.is_some() {
                        io.persist(&r)?;
                    }
                }
            }
            Stage::Removing => {
                if reg == Registration::Absent {
                    if job.is_none() {
                        r.stage = Stage::Registering;
                        io.persist(&r)?;
                        io.log(Stage::Registering);
                    }
                } else if !removed && job.as_ref().is_some_and(|j| r.stale_stopped(j)) {
                    io.quiescent(deadline)?;
                    io.invalidate()?;
                    if io.registration(deadline)? == Registration::Enabled
                        && io.loaded(deadline)?.is_some_and(|j| r.stale_stopped(&j))
                        && io.startup_failure()?.is_none()
                    {
                        removed = true;
                        io.change(false, deadline)?;
                        // Even if SMAppService said success, confirm absence
                        // and unload before publishing Registering.
                    }
                } else if !removed {
                    return Ok("resume_required".into());
                }
            }
            Stage::Registering => {
                // A present registration was adopted above. Absence alone
                // isn't enough; the original job must also be unloaded.
                if job.is_none() && !registered {
                    io.quiescent(deadline)?;
                    io.invalidate()?;
                    turn(io)?;
                    if io.registration(deadline)? == Registration::Absent
                        && io.loaded(deadline)?.is_none()
                    {
                        registered = true;
                        io.change(true, deadline)?;
                    }
                }
            }
            Stage::Repaired => {
                if reg != Registration::Enabled {
                    return Ok("resume_required".into());
                }
                if let Some(base) = job
                    .as_ref()
                    .and_then(Loaded::idle_mark)
                    .filter(|m| resume_repaired || (!r.post_start_requested && m.runs == 0))
                {
                    // A job may have run and exited without approval while no
                    // coordinator was present. Only explicit resume can start
                    // it. Recheck the baseline so a concurrent RunAtLoad wins.
                    io.quiescent(deadline)?;
                    io.invalidate()?;
                    r.baseline = Some(base.clone());
                    r.post_start_requested = true;
                    if resume_repaired {
                        r.started = now;
                        r.deadline = now + WINDOW_MS;
                        resume_repaired = false;
                    }
                    io.persist(&r)?;
                    turn(io)?;
                    if io.registration(deadline)? == Registration::Enabled
                        && io.loaded(deadline)?.as_ref().and_then(Loaded::idle_mark) == Some(base)
                    {
                        io.kickstart(deadline)?;
                    }
                }
            }
            Stage::Retiring => return Err(invalid()),
        }
        io.poll();
    }
}

pub(super) fn pending_status(
    account: &Account,
    tx: &Transaction,
) -> Result<PendingStart, NativeError> {
    let dir = directory(account, tx)?;
    if read(account, tx, &dir)?.is_some_and(|r| r.stage == Stage::Retiring) {
        return Ok(PendingStart::Retiring);
    }
    Ok(
        match registration(account.uid, Instant::now() + LAUNCHCTL_BUDGET)? {
            Registration::RequiresApproval => PendingStart::Approval,
            _ => PendingStart::Continue,
        },
    )
}

pub(super) fn probe(
    account: &Account,
    agent: &Agent,
    tx: &Transaction,
) -> Result<Option<String>, NativeError> {
    run_probe(&mut Native::new(account, None, agent, tx)?)
}

fn run_probe(io: &mut impl Effects) -> Result<Option<String>, NativeError> {
    let record = io.record()?;
    if record.as_ref().is_some_and(|r| r.stage == Stage::Retiring) {
        return Ok(Some("retiring".into()));
    }
    let end = io.instant() + LAUNCHCTL_BUDGET;
    match io.registration(end)? {
        Registration::RequiresApproval => return Ok(Some("approval_required".into())),
        Registration::Absent => return Ok(Some("resume_required".into())),
        Registration::Enabled => {}
    }
    if let Some(reason) = io.startup_failure()? {
        return Ok(Some(reason));
    }
    if let Some(job) = io.loaded(end)? {
        match job.job {
            Job::Running => return Ok(None),
            Job::Transitioning => return Ok(Some("transitioning".into())),
            _ => {}
        }
    }
    Ok(if let Some(r) = record {
        let (boot, now) = io.identity()?;
        (boot != r.boot || now >= r.deadline).then_some("repair_expired".into())
    } else {
        None
    })
}

pub(super) fn retire() -> Result<(), NativeError> {
    installed_health::require_canonical()?;
    let account = Account::current()?;
    maintenance::terminal_lock_inherited(&account)?;
    let control = account.lock()?;
    let tx = maintenance::transaction(&account)?.ok_or_else(invalid)?;
    let agent = Agent { uid: account.uid };
    agent.no_dev_agent()?;
    let mut io = Native::new(&account, Some(&control), &agent, &tx)?;
    println!("{}", run_retire(&mut io, &tx)?);
    Ok(())
}

fn run_retire(io: &mut impl Effects, tx: &Transaction) -> Result<String, NativeError> {
    io.verify_pair()?;
    let (boot, now) = io.identity()?;
    let end = io.instant() + LAUNCHCTL_BUDGET;
    enabled_registration(io.registration(end)?)?;
    if !io.loaded(end)?.is_some_and(|j| j.job == Job::Stopped) {
        return Err(invalid());
    }
    let typed = io
        .startup_failure()?
        .filter(|reason| reason != "repair_failed");
    let mut r = match io.record()? {
        Some(r) => r,
        None if typed.is_some() => Record::new(tx, boot.clone(), now),
        None => return Err(invalid()),
    };
    if r.stage != Stage::Retiring {
        if typed.is_none() && (now < r.deadline && r.boot == boot || r.stage == Stage::Registering)
        {
            return Err(invalid());
        }
        // Intent blocks even a RunAtLoad arriving during archival. A checked
        // restore takes this held folder as displaced data, not as a backup.
        if !matches!(io.intent()?, Intent::Enabled | Intent::MaintenanceHold) {
            return Err(invalid());
        }
        io.quiescent(end)?;
        enabled_registration(io.registration(end)?)?;
        let stopped = io
            .loaded(end)?
            .filter(|j| j.job == Job::Stopped)
            .ok_or_else(invalid)?;
        let guard = typed.is_none()
            && matches!(r.stage, Stage::Observing | Stage::Removing)
            && r.fresh_refusal(&stopped, &boot);
        r.retirement = Some(Retirement {
            reason: typed.unwrap_or_else(|| "repair_failed".into()),
            restart_boot: guard.then_some(boot),
        });
        r.stage = Stage::Retiring;
        io.persist(&r)?;
        io.log(Stage::Retiring);
    }
    io.write_intent(Intent::MaintenanceHold)?;
    io.invalidate()?;
    let end = io.instant() + LAUNCHCTL_BUDGET;
    io.quiescent(end)?;
    enabled_registration(io.registration(end)?)?;
    if !io.loaded(end)?.is_some_and(|j| j.job == Job::Stopped) {
        return Err(invalid());
    }
    let reason = &r.retirement.as_ref().ok_or_else(invalid)?.reason;
    if reason == "repair_failed" {
        io.remember_repair_failure()?;
    }
    Ok(reason.clone())
}

pub(crate) struct Recovery {
    pub source: String,
    pub allow_undo: bool,
    pub restart: bool,
    pub restored: bool,
}

pub(crate) fn recovery(account: &Account) -> Result<Option<Recovery>, NativeError> {
    let fixed = account.maintenance_dir();
    let id = |marker: &str| -> Result<Option<String>, NativeError> {
        maintenance::read_pointer(&fixed.join(marker), account.uid)
    };
    let failed = id("failed-recovery")?;
    let Some(source) = id("latest-update")? else {
        return Ok(None);
    };
    let tx_id = failed.as_ref().unwrap_or(&source);
    if !valid_id(tx_id) || !valid_id(&source) {
        return Err(invalid());
    }
    let path = fixed.join("transactions").join(tx_id);
    private_dir(&path, account.uid)?;
    let Some(tx) = maintenance::read::<Transaction>(&path.join("finished.json"), account.uid)?
    else {
        return Ok(None);
    };
    if tx.id != *tx_id
        || tx.phase != "start"
        || tx.version != release_version()
        || (tx.command != "update" && tx.source != source)
    {
        return Ok(None);
    }
    let dir = directory(account, &tx)?;
    let Some(r) = read(account, &tx, &dir)?.filter(|r| r.stage == Stage::Retiring) else {
        return Ok(None);
    };
    verify_bundle(APP, &tx.target_hash)?;
    let live = maintenance::directory_identity(account.data_dir())?;
    let expected = if tx.command == "update" {
        &tx.live_data
    } else {
        &tx.staged_data
    };
    if &live != expected {
        return Err(invalid());
    }
    checked_recovery(account, &tx, &r, source).map(Some)
}

pub(crate) fn pending_recovery(
    account: &Account,
    tx: &Transaction,
) -> Result<Option<Recovery>, NativeError> {
    let dir = directory(account, tx)?;
    let Some(r) = read(account, tx, &dir)?.filter(|r| r.stage == Stage::Retiring) else {
        return Ok(None);
    };
    pair(account, tx)?;
    let source = if tx.command == "update" {
        &tx.id
    } else {
        &tx.source
    };
    checked_recovery(account, tx, &r, source.clone()).map(Some)
}

fn checked_recovery(
    account: &Account,
    tx: &Transaction,
    r: &Record,
    source: String,
) -> Result<Recovery, NativeError> {
    let fixed = account.maintenance_dir();
    if !valid_id(&source) {
        return Err(invalid());
    }
    let restart = r.restart_required(identity);
    let saved = format!("/Applications/.accomplice-{source}/bundle");
    let source_dir = fixed.join("transactions").join(&source);
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Saved {
        old_hash: String,
    }
    private_dir(&source_dir, account.uid)?;
    let saved_manifest: Saved =
        maintenance::read(&source_dir.join("verified.json"), account.uid)?.ok_or_else(invalid)?;
    verify_bundle(&saved, &saved_manifest.old_hash)?;
    private_dir(&source_dir.join("data"), account.uid)?;
    let (ok, version, _) = fixed_call(
        "/usr/bin/plutil",
        &[
            "-extract",
            "CFBundleShortVersionString",
            "raw",
            &format!("{saved}/Contents/Info.plist"),
        ],
        Instant::now() + LAUNCHCTL_BUDGET,
    )?;
    if !ok {
        return Err(invalid());
    }
    let version = std::str::from_utf8(&version).map_err(|_| invalid())?.trim();
    if accomplice_release_feed::stable(version).is_none() {
        return Err(invalid());
    }
    Ok(Recovery {
        source,
        allow_undo: tx.command == "update" && version != "1.0.0",
        restart,
        restored: tx.command != "update",
    })
}

pub(super) fn recovery_boot() -> Result<(), NativeError> {
    installed_health::require_canonical()?;
    let account = Account::current()?;
    if let Some(tx) = maintenance::transaction(&account)?.filter(|tx| tx.phase == "start") {
        let dir = directory(&account, &tx)?;
        if let Some(record) = read(&account, &tx, &dir)?.filter(|r| r.stage == Stage::Retiring) {
            pair(&account, &tx)?;
            let required = record.restart_required(identity);
            println!("{}", if required { "restart" } else { "clear" });
            return Ok(());
        }
    }
    if let Some(guard) = recovery(&account)? {
        println!("{}", if guard.restart { "restart" } else { "clear" });
    } else {
        println!("clear");
    }
    Ok(())
}

#[cfg(test)]
mod tests;
