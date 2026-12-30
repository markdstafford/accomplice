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

const RECORD: &str = "start-repair.json";
const APP: &str = "/Applications/Accomplice.app";
const NODE: &str = "/Applications/Accomplice.app/Contents/Resources/service/bin/node";
const PLIST_PATH: &str = "/Applications/Accomplice.app/Contents/Library/LaunchAgents/com.accomplice.service.installed.plist";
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
    instance: Option<u64>,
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

#[derive(Debug)]
struct Loaded {
    job: Job,
    pid: Option<i32>,
    mark: Option<Mark>,
    exit: Exit,
    idle: bool,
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
    let exit = if pid.is_some() {
        Exit::Other
    } else if detail == Some("spawn failed") && code == Some("78: EX_CONFIG") {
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
    let job = match (pid, state) {
        (Some(_), _) => Job::Running,
        (None, Some("not running" | "waiting")) => Job::Stopped,
        (None, Some(_)) => Job::Transitioning,
        (None, None) => return Err(bad),
    };
    let relative_node = "Contents/Resources/service/bin/node";
    let correct_program = match field("program = ")? {
        Some(program) => program == NODE || program == relative_node,
        None => field("bundle program = ")? == Some(relative_node),
    };
    let mark = if field("path = ")? == Some(PLIST_PATH) && correct_program {
        match (field("asid = ")?, field("runs = ")?) {
            (Some(session), Some(runs)) => Some(Mark {
                id: JobId {
                    session: session.parse().map_err(|_| bad)?,
                    instance: field("job id = ")?
                        .map(|id| id.parse().map_err(|_| bad))
                        .transpose()?,
                },
                runs: runs.parse().map_err(|_| bad)?,
            }),
            _ => None,
        }
    } else {
        None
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

fn loaded(agent: &Agent, deadline: Instant) -> Result<Option<Loaded>, NativeError> {
    let (ok, out, error) = launchctl(&["print", &agent.target(LABEL)], deadline)?;
    if ok {
        let target = agent.target(LABEL) + " = {";
        if out.split(|&b| b == b'\n').next() != Some(target.as_bytes()) {
            return Err(NativeError::SupervisorUnavailable);
        }
        return parse(&out).map(Some);
    }
    let missing = format!("Could not find service \"{LABEL}\" in domain");
    if String::from_utf8_lossy(&error)
        .lines()
        .any(|line| line.starts_with(&missing))
        && launchctl(&["print", &agent.domain()], deadline)?.0
    {
        Ok(None)
    } else {
        Err(NativeError::SupervisorUnavailable)
    }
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
        if mutation || same_failure {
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

    fn fresh_refusal(&self, job: &Loaded) -> bool {
        job.pid.is_none()
            && matches!(job.exit, Exit::Signing | Exit::Config)
            && job
                .mark
                .as_ref()
                .zip(self.baseline.as_ref())
                .is_some_and(|(seen, base)| seen.id == base.id && seen.runs > base.runs)
    }

    fn restart_guard(&self, boot: &str) -> bool {
        self.retirement
            .as_ref()
            .and_then(|r| r.restart_boot.as_deref())
            .is_some_and(|failure| failure == boot)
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

fn turn(intent: &Control<'_>) -> Result<(), NativeError> {
    match intent.read()? {
        Intent::MaintenanceHold => intent.write(Intent::Enabled),
        Intent::Enabled => Ok(()),
        _ => Err(NativeError::BackgroundServiceOff),
    }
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

fn approve(
    account: &Account,
    tx: &Transaction,
    pid: i32,
    deadline: Instant,
) -> Result<bool, NativeError> {
    let proof = match installed_health::writer_identity(account.uid, deadline) {
        Ok(proof) if proof.pid == pid => proof,
        Ok(_) | Err(NativeError::SupervisorUnavailable | NativeError::SupervisorDeadline) => {
            return Ok(false)
        }
        Err(error) => return Err(error),
    };
    if agent_pid(account.uid, deadline)? != Some(pid)
        || maintenance::process_start(pid, account.uid)? != proof.started
    {
        return Ok(false);
    }
    let directory = account.maintenance_dir();
    let started = format!("{}:{}", proof.started.0, proof.started.1);
    if let Some(grant) = maintenance::read::<maintenance::StartReceipt>(
        &directory.join("start-approved.json"),
        account.uid,
    )? {
        if grant.transaction == tx.id
            && grant.release == release_version()
            && grant.pid == pid
            && grant.started == started
        {
            return Ok(true);
        }
    }
    let start_ms = proof.started.0 * 1000 + proof.started.1 / 1000;
    if maintenance::time_ms()?
        .checked_sub(start_ms)
        .is_none_or(|age| age >= 5000)
    {
        return Ok(false);
    }
    maintenance::approve_start(
        &account.maintenance_dir(),
        maintenance::ApprovedStart {
            transaction: &tx.id,
            release: release_version(),
            pid,
            started,
        },
    )?;
    Ok(true)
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
    let dir = directory(account, tx)?;
    let prior = read(account, tx, &dir)?;
    if prior.as_ref().is_some_and(|r| r.stage == Stage::Retiring) {
        println!("retiring");
        return Ok(());
    }
    if observe && prior.as_ref().is_none_or(|r| r.stage != Stage::Observing) {
        return Err(invalid());
    }
    let mut verified_pair = !observe;
    if verified_pair {
        pair(account, tx)?;
    }
    let (boot, now) = identity()?;
    let mut r = prior.unwrap_or_else(|| Record::new(tx, boot.clone(), now));
    let persist = |r: &Record| maintenance::write_record(&dir, RECORD, r);
    let mut reopened = false;
    let mut removed = false;
    let mut registered = false;
    let mut replay_probe = resume;
    let ordinary_end = Instant::now() + LAUNCHCTL_BUDGET;
    loop {
        let (_, now) = identity()?;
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
        if ordinary && Instant::now() >= ordinary_end {
            println!("observing");
            return Ok(());
        }
        let mut deadline = Instant::now() + Duration::from_millis(remaining);
        if ordinary {
            deadline = deadline.min(ordinary_end);
        }
        let reg = registration(account.uid, deadline)?;
        if r.stage == Stage::Registering && reg != Registration::Absent {
            r.stage = Stage::Repaired;
            persist(&r)?;
            stage_log(account, tx, Stage::Repaired);
        }
        if reg == Registration::RequiresApproval {
            println!("approval_required");
            return Ok(());
        }
        let job = loaded(agent, deadline)?;
        if let Some(reason) = maintenance::startup_failure(account)? {
            println!("{reason}");
            return Ok(());
        }
        if reg == Registration::Enabled {
            if let Some(pid) = job.as_ref().and_then(|j| j.pid) {
                if control.read()? == Intent::Enabled && approve(account, tx, pid, deadline)? {
                    println!("approved");
                    return Ok(());
                }
            }
        }
        if !matches!(control.read()?, Intent::Enabled | Intent::MaintenanceHold) {
            return Err(NativeError::BackgroundServiceOff);
        }
        if replay_probe {
            replay_probe = false;
            if r.stage == Stage::Observing
                && !expired
                && r.signing.is_none()
                && job.as_ref().is_some_and(|j| {
                    j.job == Job::Stopped
                        && match (&j.mark, &r.baseline) {
                            (Some(a), Some(b)) => a == b,
                            _ => control.read() == Ok(Intent::MaintenanceHold),
                        }
                })
            {
                // Intent may have been synced but the kickstart reply was lost.
                // An unchanged stopped job has no observed new attempt.
                r.start_requested = false;
            }
        }
        if expired {
            if !resume || reopened {
                println!("repair_expired");
                return Ok(());
            }
            reopened = true;
            r.resume_window(tx, &boot, now, reg, job.as_ref());
            persist(&r)?;
        }
        match r.stage {
            Stage::Observing => {
                if reg != Registration::Enabled {
                    println!("resume_required");
                    return Ok(());
                }
                if !r.start_requested {
                    if let Some(j) = job.as_ref().filter(|j| j.job == Job::Stopped) {
                        // An observation can see a previously transitioning
                        // job stop. Re-enter via explicit resume before any
                        // new attempt if this process has not checked the pair.
                        if !verified_pair {
                            println!("resume_required");
                            return Ok(());
                        }
                        quiescent(deadline)?;
                        maintenance::invalidate(&account.maintenance_dir())?;
                        r.baseline = j.mark.clone();
                        r.start_requested = true;
                        persist(&r)?;
                        stage_log(account, tx, Stage::Observing);
                        turn(control)?;
                        if loaded(agent, deadline)?
                            .is_some_and(|after| after.job == Job::Stopped && after.mark == j.mark)
                        {
                            kickstart(agent, deadline)?;
                        }
                    } else if !dir.join(RECORD).is_file() {
                        persist(&r)?;
                    }
                } else if let Some(j) = job.as_ref() {
                    let had_first = r.signing.is_some();
                    if r.observing(j) {
                        if !verified_pair {
                            pair(account, tx)?;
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
                        persist(&r)?;
                        stage_log(account, tx, Stage::Removing);
                    } else if !had_first && r.signing.is_some() {
                        persist(&r)?;
                    }
                }
            }
            Stage::Removing => {
                if reg == Registration::Absent {
                    if job.is_none() {
                        r.stage = Stage::Registering;
                        persist(&r)?;
                        stage_log(account, tx, Stage::Registering);
                    }
                } else if !removed && job.as_ref().is_some_and(|j| r.stale_stopped(j)) {
                    quiescent(deadline)?;
                    maintenance::invalidate(&account.maintenance_dir())?;
                    if registration(account.uid, deadline)? == Registration::Enabled
                        && loaded(agent, deadline)?.is_some_and(|j| r.stale_stopped(&j))
                        && maintenance::startup_failure(account)?.is_none()
                    {
                        removed = true;
                        change(account.uid, false, deadline)?;
                        // Even if SMAppService said success, confirm absence
                        // and unload before publishing Registering.
                    }
                } else if !removed {
                    println!("resume_required");
                    return Ok(());
                }
            }
            Stage::Registering => {
                if reg == Registration::Absent {
                    if job.is_none() && !registered {
                        quiescent(deadline)?;
                        maintenance::invalidate(&account.maintenance_dir())?;
                        turn(control)?;
                        if registration(account.uid, deadline)? == Registration::Absent
                            && loaded(agent, deadline)?.is_none()
                        {
                            registered = true;
                            change(account.uid, true, deadline)?;
                        }
                    }
                } else {
                    r.stage = Stage::Repaired;
                    persist(&r)?;
                }
            }
            Stage::Repaired => {
                if reg != Registration::Enabled {
                    println!("resume_required");
                    return Ok(());
                }
                if !r.post_start_requested
                    && job.as_ref().is_some_and(|j| {
                        j.idle && j.pid.is_none() && j.mark.as_ref().is_some_and(|m| m.runs == 0)
                    })
                {
                    r.post_start_requested = true;
                    persist(&r)?;
                    if loaded(agent, deadline)?.is_some_and(|j| {
                        j.idle && j.pid.is_none() && j.mark.as_ref().is_some_and(|m| m.runs == 0)
                    }) {
                        kickstart(agent, deadline)?;
                    }
                }
            }
            Stage::Retiring => return Err(invalid()),
        }
        thread::sleep(Duration::from_millis(100));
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
    let dir = directory(account, tx)?;
    let record = read(account, tx, &dir)?;
    if record.as_ref().is_some_and(|r| r.stage == Stage::Retiring) {
        return Ok(Some("retiring".into()));
    }
    let end = Instant::now() + LAUNCHCTL_BUDGET;
    match registration(account.uid, end)? {
        Registration::RequiresApproval => return Ok(Some("approval_required".into())),
        Registration::Absent => return Ok(Some("resume_required".into())),
        Registration::Enabled => {}
    }
    if let Some(reason) = maintenance::startup_failure(account)? {
        return Ok(Some(reason));
    }
    if let Some(job) = loaded(agent, end)? {
        match job.job {
            Job::Running => return Ok(None),
            Job::Transitioning => return Ok(Some("transitioning".into())),
            _ => {}
        }
    }
    Ok(if let Some(r) = record {
        let (boot, now) = identity()?;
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
    let dir = directory(&account, &tx)?;
    pair(&account, &tx)?;
    let (boot, now) = identity()?;
    let agent = Agent { uid: account.uid };
    agent.no_dev_agent()?;
    let end = Instant::now() + LAUNCHCTL_BUDGET;
    enabled_registration(registration(account.uid, end)?)?;
    let stopped = loaded(&agent, end)?
        .filter(|j| j.job == Job::Stopped)
        .ok_or_else(invalid)?;
    let typed = maintenance::startup_failure(&account)?.filter(|reason| reason != "repair_failed");
    let mut r = match read(&account, &tx, &dir)? {
        Some(r) => r,
        None if typed.is_some() => Record::new(&tx, boot.clone(), now),
        None => return Err(invalid()),
    };
    if r.stage != Stage::Retiring {
        if typed.is_none() && (now < r.deadline && r.boot == boot || r.stage == Stage::Registering)
        {
            return Err(invalid());
        }
        // Hold blocks even a RunAtLoad arriving during archival. A checked
        // restore takes this held folder as displaced data, not as a backup.
        let guard =
            typed.is_none()
                && r.boot == boot
                && matches!(r.stage, Stage::Observing | Stage::Removing)
                && (r.fresh_refusal(&stopped)
                    || stopped.mark.as_ref().zip(r.signing.as_ref()).is_some_and(
                        |(seen, first)| seen.id == first.id && seen.runs >= first.runs,
                    ));
        r.retirement = Some(Retirement {
            reason: typed.unwrap_or_else(|| "repair_failed".into()),
            restart_boot: guard.then_some(boot),
        });
        r.stage = Stage::Retiring;
        if !matches!(control.read()?, Intent::Enabled | Intent::MaintenanceHold) {
            return Err(invalid());
        }
        quiescent(end)?;
        if !loaded(&agent, end)?.is_some_and(|j| j.job == Job::Stopped) {
            return Err(invalid());
        }
        maintenance::write_record(&dir, RECORD, &r)?;
        stage_log(&account, &tx, Stage::Retiring);
    }
    control.write(Intent::MaintenanceHold)?;
    maintenance::invalidate(&account.maintenance_dir())?;
    let end = Instant::now() + LAUNCHCTL_BUDGET;
    quiescent(end)?;
    enabled_registration(registration(account.uid, end)?)?;
    if !loaded(&agent, end)?.is_some_and(|j| j.job == Job::Stopped) {
        return Err(invalid());
    }
    let reason = &r.retirement.as_ref().ok_or_else(invalid)?.reason;
    if reason == "repair_failed" {
        maintenance::remember_repair_failure(&account, &tx)?;
    }
    println!("{reason}");
    Ok(())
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
    let restart = r
        .retirement
        .as_ref()
        .is_some_and(|r| r.restart_boot.is_some())
        && identity().map_or(true, |(boot, _)| r.restart_guard(&boot));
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
            let required = record
                .retirement
                .as_ref()
                .is_some_and(|r| r.restart_boot.is_some())
                && identity().map_or(true, |(boot, _)| record.restart_guard(&boot));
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
mod tests {
    use super::*;

    fn job(runs: u64, detail: &str, exit: &str) -> Loaded {
        parse(format!(
            "gui/501/{LABEL} = {{\n\tstate = not running\n\tpath = {PLIST_PATH}\n\tprogram = {NODE}\n\tasid = 23\n\truns = {runs}\n\tjob state = {detail}\n\t{exit}\n}}",
        ).as_bytes()).unwrap()
    }

    fn transaction() -> Transaction {
        Transaction {
            id: "33de39cd-5aaa-1111-bbbb-334455667788".into(),
            command: "update".into(),
            phase: "start".into(),
            version: "1.0.2".into(),
            old_hash: "a".repeat(40),
            target_hash: "b".repeat(40),
            source: "-".into(),
            live_data: "folder".into(),
            staged_data: "-".into(),
        }
    }

    fn record() -> Record {
        let mut r = Record::new(
            &transaction(),
            "eeeeeeee-aaaa-aaaa-aaaa-cccccccccccc".into(),
            0,
        );
        r.baseline = job(14, "exited", "last exit code = 0").mark;
        r.start_requested = true;
        r
    }

    #[test]
    fn needs_a_new_signing_refusal_and_a_later_config_failure() {
        let mut r = record();
        let code = "last exit code = 78: EX_CONFIG";
        let signing = "last exit reason = OS_REASON_CODESIGNING";
        assert!(!r.observing(&job(15, "spawn failed", code)));
        assert!(!r.observing(&job(14, "exited", signing)));
        assert!(r.signing.is_none());
        assert!(!r.observing(&job(15, "exited", signing)));
        assert!(r.signing.is_some());
        assert!(!r.observing(&job(15, "spawn failed", code)));
        assert!(!r.observing(&job(16, "exited", code)));
        assert!(!r.observing(&job(16, "spawn failed", &format!("{code}\n\tpid = 123"))));
        assert!(!r.observing(&job(16, "spawn failed", &format!("{code}\n\tjob id = 49"))));
        assert!(r.observing(&job(16, "spawn failed", code)));
    }

    #[test]
    fn same_boot_resume_uses_a_proven_first_failure_but_reboot_discards_it() {
        let mut r = record();
        let boot = r.boot.clone();
        let next_boot = "bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc";
        let sign = job(15, "exited", "last exit reason = OS_REASON_CODESIGNING");
        let later = job(16, "spawn failed", "last exit code = 78: EX_CONFIG");
        assert!(!r.observing(&sign));
        assert!(r.resume_window(
            &transaction(),
            &boot,
            31_000,
            Registration::Enabled,
            Some(&later)
        ));
        assert_eq!(r.deadline, 61_000);
        assert!(r.observing(&later));
        assert!(!r.resume_window(
            &transaction(),
            next_boot,
            200,
            Registration::Enabled,
            Some(&later)
        ));
        assert!(r.baseline.is_none());
        assert!(r.signing.is_none());
        assert!(!r.observing(&later));
    }

    #[test]
    fn a_reboot_between_mutations_preserves_registration_intent_not_launch_proof() {
        let mut r = record();
        r.stage = Stage::Removing;
        let old = job(16, "spawn failed", "last exit code = 78: EX_CONFIG");
        r.authorized = old.mark.clone();
        let next_boot = "bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc";
        assert!(r.resume_window(&transaction(), next_boot, 200, Registration::Absent, None));
        assert_eq!(r.stage, Stage::Removing);
        assert!(!r.stale_stopped(&old));
        r.stage = Stage::Registering;
        assert!(r.resume_window(
            &transaction(),
            next_boot,
            450,
            Registration::RequiresApproval,
            None
        ));
        assert_eq!(r.stage, Stage::Registering);
        assert!(r.authorized.is_none());
    }

    #[test]
    fn a_restart_guard_only_blocks_the_failure_boot() {
        let mut r = record();
        r.stage = Stage::Retiring;
        r.retirement = Some(Retirement {
            reason: "repair_failed".into(),
            restart_boot: Some(r.boot.clone()),
        });
        assert!(r.restart_guard(&r.boot));
        assert!(!r.restart_guard("bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc"));
    }
}
