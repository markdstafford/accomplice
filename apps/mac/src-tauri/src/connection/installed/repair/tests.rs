use super::*;

const ORIGINAL_BTM: &str = "8E8E0B45-2791-4F0E-A081-BF859FD0CA98";
const REPAIRED_BTM: &str = "8F8E0B45-2791-4F0E-A081-BF859FD0CA98";

// Top-level layout captured from an SMAppService stand-in on macOS 27.2.
fn printed(runs: u64, state: &str, detail: &str, exit: &str) -> String {
    format!(
        "gui/501/{LABEL} = {{\n\
         \tpath = (submitted by smd.92)\n\
         \ttype = Submitted\n\
         \tmanaged_by = com.apple.xpc.ServiceManagement\n\
         \tstate = {state}\n\
         \tprogram identifier = Contents/Resources/service/bin/node (mode: 2)\n\
         \tparent bundle identifier = com.accomplice.mac\n\
         \tBTM uuid = {ORIGINAL_BTM}\n\
         \tasid = 100002\n\
         \truns = {runs}\n\
         \t{exit}\n\
         \tjob state = {detail}\n\
         \tproperties = partial import | runatload | resolve program | needs LWCR update | has LWCR\n}}"
    )
}

fn job(runs: u64, state: &str, detail: &str, exit: &str) -> Loaded {
    parse(printed(runs, state, detail, exit).as_bytes()).unwrap()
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
    r.baseline = idle(1).mark;
    r.start_requested = true;
    r
}

#[test]
fn needs_a_new_signing_refusal_and_a_later_config_failure() {
    let mut r = record();
    let code = "last exit code = 78: EX_CONFIG";
    assert!(!r.observing(&config(2)));
    assert!(!r.observing(&signing(1)));
    assert!(r.signing.is_none());
    assert!(!r.observing(&signing(2)));
    assert!(r.signing.is_some());
    assert!(!r.observing(&config(2)));
    assert!(!r.observing(&job(3, "spawn scheduled", "exited", code)));
    assert!(!r.observing(&job(
        3,
        "spawn scheduled",
        "spawn failed",
        &format!("{code}\n\tpid = 123"),
    )));
    let config_output = printed(3, "spawn scheduled", "spawn failed", code);
    for new_job in [
        config_output.replace(ORIGINAL_BTM, REPAIRED_BTM),
        config_output.replace("asid = 100002", "asid = 100003"),
    ] {
        let new_job = parse(new_job.as_bytes()).unwrap();
        assert!(!r.observing(&new_job));
        r.authorized = config(3).mark;
        assert!(!r.stale_stopped(&new_job));
    }
    let changed_submitter = config_output.replace("smd.92", "smd.312");
    assert!(r.observing(&parse(changed_submitter.as_bytes()).unwrap()));
    assert!(r.stale_stopped(&config(4)));
}

#[test]
fn only_complete_submitted_job_identity_proves_a_scheduled_refusal() {
    let mut r = record();
    assert!(!r.observing(&signing(2)));
    r.authorized = config(3).mark;
    let output = printed(
        3,
        "spawn scheduled",
        "spawn failed",
        "last exit code = 78: EX_CONFIG",
    );
    for field in [
        "managed_by",
        "program identifier",
        "parent bundle identifier",
        "BTM uuid",
        "asid",
        "runs",
    ] {
        let missing = output
            .lines()
            .filter(|line| !line.starts_with(&format!("\t{field} = ")))
            .collect::<Vec<_>>()
            .join("\n");
        let unproven = parse(missing.as_bytes()).unwrap();
        assert!(unproven.mark.is_none(), "{field}");
        assert!(!r.observing(&unproven), "{field}");
        assert!(!r.stale_stopped(&unproven), "{field}");
        assert_eq!(
            unproven.writer_pid(),
            Err(NativeError::SupervisorUnavailable),
            "{field}"
        );
    }
    for (expected, other) in [
        ("com.apple.xpc.ServiceManagement", "com.example.other"),
        (
            "Contents/Resources/service/bin/node (mode: 2)",
            "Contents/Resources/service/bin/shell (mode: 2)",
        ),
        (
            "parent bundle identifier = com.accomplice.mac",
            "parent bundle identifier = com.example.other",
        ),
        (ORIGINAL_BTM, "not-a-uuid"),
    ] {
        let wrong = parse(output.replace(expected, other).as_bytes()).unwrap();
        assert!(wrong.mark.is_none(), "{expected}");
        assert!(!r.stale_stopped(&wrong), "{expected}");
    }
    let old_layout = b"\tpath = /Applications/Accomplice.app/Contents/Library/LaunchAgents/com.accomplice.service.installed.plist\n\tprogram = /Applications/Accomplice.app/Contents/Resources/service/bin/node\n\tstate = not running\n\tasid = 100002\n\truns = 3";
    assert!(parse(old_layout).unwrap().mark.is_none());
}

#[test]
fn distinguishes_the_measured_refusals_from_a_pending_launch() {
    for (loaded, state, pid, exit, idle) in [
        (idle(1), Job::Stopped, Ok(None), Exit::Other, true),
        (signing(2), Job::Stopped, Ok(None), Exit::Signing, false),
        (config(3), Job::Stopped, Ok(None), Exit::Config, false),
        (
            job(
                1,
                "xpcproxy",
                "uninitialized",
                "pid = 123\n\tlast exit code = (never exited)",
            ),
            Job::Running,
            Ok(Some(PID)),
            Exit::Other,
            false,
        ),
        (
            job(
                1,
                "running",
                "running",
                "pid = 123\n\tlast exit code = (never exited)",
            ),
            Job::Running,
            Ok(Some(PID)),
            Exit::Other,
            false,
        ),
        (
            job(2, "spawn scheduled", "exited", "last exit code = 1"),
            Job::Transitioning,
            Err(NativeError::SupervisorUnavailable),
            Exit::Other,
            false,
        ),
    ] {
        assert_eq!(loaded.job, state);
        assert_eq!(loaded.writer_pid(), pid);
        assert_eq!(loaded.exit, exit);
        assert_eq!(loaded.idle_mark().is_some(), idle);
    }
}

#[test]
fn same_boot_resume_uses_a_proven_first_failure_but_reboot_discards_it() {
    let mut r = record();
    let boot = r.boot.clone();
    let next_boot = "bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc";
    let sign = signing(15);
    let later = config(16);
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
    assert_eq!(r.baseline.as_ref().unwrap().runs, 0);
    assert!(r.signing.is_none());
    assert!(!r.observing(&later));
}

#[test]
fn a_reboot_between_mutations_preserves_registration_intent_not_launch_proof() {
    let mut r = record();
    r.stage = Stage::Removing;
    let old = config(16);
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
    assert!(r.restart_required(|| Ok((r.boot.clone(), 0))));
    assert!(!r.restart_required(|| Ok(("bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc".into(), 0))));
}

const BOOT: &str = "eeeeeeee-aaaa-aaaa-aaaa-cccccccccccc";
const NEXT_BOOT: &str = "bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc";
const PID: i32 = 123;
const CUT: NativeError = NativeError::BackgroundStateUnavailable;

fn signing(runs: u64) -> Loaded {
    job(
        runs,
        "spawn scheduled",
        "spawn failed",
        "last exit reason = OS_REASON_CODESIGNING",
    )
}

fn config(runs: u64) -> Loaded {
    job(
        runs,
        "spawn scheduled",
        "spawn failed",
        "last exit code = 78: EX_CONFIG",
    )
}

fn idle(runs: u64) -> Loaded {
    job(runs, "not running", "exited", "last exit code = 0")
}

#[derive(Clone, Copy)]
enum RunAtLoad {
    Idle,
    Retry,
    ConfigOnly,
    Approval,
}

struct Fake {
    tx: Transaction,
    clock: Instant,
    boot: &'static str,
    now: u64,
    disk: Option<Vec<u8>>,
    reg: Registration,
    job: Option<Loaded>,
    intent: Intent,
    failure: Option<String>,
    approval: Option<maintenance::StartReceipt>,
    process_ms: u64,
    proxy: bool,
    change_process_during_proof: bool,
    original_signing: bool,
    post_register: RunAtLoad,
    config_at: Option<u64>,
    unload_at: Option<u64>,
    auto_start_at: Option<u64>,
    unregistered: usize,
    registered: usize,
    kicks: usize,
    ready: bool,
    trace: Vec<&'static str>,
    cut: Option<(usize, bool)>,
}

impl Fake {
    fn new(post_register: RunAtLoad) -> Self {
        Self {
            tx: transaction(),
            clock: Instant::now(),
            boot: BOOT,
            now: 0,
            disk: None,
            reg: Registration::Enabled,
            job: Some(idle(0)),
            intent: Intent::MaintenanceHold,
            failure: None,
            approval: None,
            process_ms: 0,
            proxy: false,
            change_process_during_proof: false,
            original_signing: true,
            post_register,
            config_at: None,
            unload_at: None,
            auto_start_at: None,
            unregistered: 0,
            registered: 0,
            kicks: 0,
            ready: false,
            trace: vec![],
            cut: None,
        }
    }

    // Drop the native invocation at each boundary, either before the effect
    // or after it commits but before the coordinator receives its reply.
    fn call<T>(
        &mut self,
        name: &'static str,
        effect: impl FnOnce(&mut Self) -> T,
    ) -> Result<T, NativeError> {
        let index = self.trace.len();
        self.trace.push(name);
        if self.cut == Some((index, false)) {
            return Err(CUT);
        }
        let result = effect(self);
        if self.cut == Some((index, true)) {
            return Err(CUT);
        }
        Ok(result)
    }

    fn snapshot(&self, runs: u64, state: &str, detail: &str, exit: &str) -> Loaded {
        let mut out = printed(runs, state, detail, exit);
        if self.registered > 0 {
            out = out.replace(ORIGINAL_BTM, REPAIRED_BTM);
        }
        parse(out.as_bytes()).unwrap()
    }

    fn launch(&mut self, runs: u64) {
        self.proxy = false;
        self.job = Some(self.snapshot(
            runs,
            "running",
            "running",
            "pid = 123\n\tlast exit code = (never exited)",
        ));
        self.process_ms = 100_000 + self.now;
        self.ready = false;
    }

    fn runs(&self) -> u64 {
        self.job.as_ref().unwrap().mark.as_ref().unwrap().runs
    }

    fn start_identity(&self) -> (u64, u64) {
        (self.process_ms / 1000, self.process_ms % 1000 * 1000)
    }

    fn matching_approval(&self) -> bool {
        let (sec, micros) = self.start_identity();
        self.approval.as_ref().is_some_and(|receipt| {
            receipt.pid == PID
                && receipt.started == format!("{sec}:{micros}")
                && receipt.transaction == self.tx.id
                && receipt.release == self.tx.version
        })
    }

    fn advance(&mut self, millis: u64) {
        self.now += millis;
        if self.proxy {
            self.launch(self.runs());
        }
        if self.unload_at.is_some_and(|at| self.now >= at) {
            self.unload_at = None;
            self.job = None;
        }
        if self.config_at.is_some_and(|at| self.now >= at) {
            self.config_at = None;
            self.job = Some(config(self.runs() + 1));
        }
        if self.auto_start_at.is_some_and(|at| self.now >= at) {
            self.auto_start_at = None;
            self.job = Some(self.snapshot(
                self.runs() + 1,
                "xpcproxy",
                "uninitialized",
                "pid = 123\n\tlast exit code = (never exited)",
            ));
            self.proxy = true;
            self.process_ms = 100_000 + self.now;
        }
        if self.job.as_ref().and_then(|j| j.pid).is_some() {
            if self.intent == Intent::Enabled && self.matching_approval() {
                self.ready = true;
            } else if 100_000 + self.now - self.process_ms >= 5000 {
                // Boot exits successfully when the approval window closes;
                // launchd does not restart a successful exit.
                self.job =
                    Some(self.snapshot(self.runs(), "not running", "exited", "last exit code = 0"));
            }
        }
    }

    fn store(&mut self, r: &Record) {
        self.disk = Some(serde_json::to_vec(r).unwrap());
    }

    fn stored(&self) -> Option<Record> {
        self.disk.as_ref().map(|bytes| {
            let record: Record = serde_json::from_slice(bytes).unwrap();
            assert_eq!(record.binding, Binding::from(&self.tx));
            record
        })
    }

    fn start(&mut self, resume: bool) -> Result<String, NativeError> {
        let tx = self.tx.clone();
        let mut result = run_start(self, &tx, resume, false)?;
        while result == "observing" {
            self.advance(1000);
            result = run_start(self, &tx, false, true)?;
        }
        Ok(result)
    }

    fn retire(&mut self) -> Result<String, NativeError> {
        let tx = self.tx.clone();
        run_retire(self, &tx)
    }

    fn assert_ready(&mut self) {
        assert!(self.matching_approval());
        self.advance(100);
        // Read-only native probe yields to the health layer for running
        // jobs; the fixture models health separately from process approval.
        assert_eq!(run_probe(self).unwrap(), None);
        assert!(self.ready);
    }
}

impl Effects for Fake {
    fn identity(&mut self) -> Result<(String, u64), NativeError> {
        self.call("clock", |f| (f.boot.into(), f.now))
    }

    fn instant(&self) -> Instant {
        self.clock + Duration::from_millis(self.now)
    }

    fn wall_ms(&mut self) -> Result<u64, NativeError> {
        self.call("wall", |f| 100_000 + f.now)
    }

    fn poll(&mut self) {
        self.advance(500);
    }

    fn record(&mut self) -> Result<Option<Record>, NativeError> {
        self.call("read", |f| f.stored())
    }

    fn persist(&mut self, r: &Record) -> Result<(), NativeError> {
        let name = match r.stage {
            Stage::Observing if r.signing.is_some() => "signing",
            Stage::Observing => "baseline",
            Stage::Removing => "removing",
            Stage::Registering => "registering",
            Stage::Repaired if r.post_start_requested => "repaired-baseline",
            Stage::Repaired => "repaired",
            Stage::Retiring => "retiring",
        };
        self.call(name, |f| f.store(r))
    }

    fn verify_pair(&mut self) -> Result<(), NativeError> {
        self.call("verify pair", |_| ())
    }

    fn registration(&mut self, _: Instant) -> Result<Registration, NativeError> {
        self.call("registration", |f| f.reg)
    }

    fn loaded(&mut self, _: Instant) -> Result<Option<Loaded>, NativeError> {
        self.call("launchctl print", |f| f.job.clone())
    }

    fn change(&mut self, register: bool, _: Instant) -> Result<(), NativeError> {
        if register {
            self.call("register", |f| {
                assert_eq!(f.stored().unwrap().stage, Stage::Registering);
                assert_eq!(f.reg, Registration::Absent);
                assert!(f.job.is_none());
                assert!(f.approval.is_none());
                f.registered += 1;
                f.reg = Registration::Enabled;
                f.job = match f.post_register {
                    RunAtLoad::Idle => {
                        Some(f.snapshot(0, "not running", "exited", "last exit code = 0"))
                    }
                    RunAtLoad::Retry => {
                        f.auto_start_at = Some(f.now + 10_000);
                        Some(f.snapshot(
                            1,
                            "spawn scheduled",
                            "spawn failed",
                            "last exit code = 78: EX_CONFIG",
                        ))
                    }
                    RunAtLoad::ConfigOnly => Some(f.snapshot(
                        1,
                        "spawn scheduled",
                        "spawn failed",
                        "last exit code = 78: EX_CONFIG",
                    )),
                    RunAtLoad::Approval => {
                        f.reg = Registration::RequiresApproval;
                        None
                    }
                };
            })
        } else {
            self.call("unregister", |f| {
                assert_eq!(f.stored().unwrap().stage, Stage::Removing);
                assert_eq!(f.reg, Registration::Enabled);
                assert!(f
                    .job
                    .as_ref()
                    .is_some_and(|j| f.stored().unwrap().stale_stopped(j)));
                assert!(f.approval.is_none());
                f.unregistered += 1;
                f.reg = Registration::Absent;
                f.unload_at = Some(f.now + 1000);
            })
        }
    }

    fn kickstart(&mut self, _: Instant) -> Result<(), NativeError> {
        self.call("kickstart", |f| {
            assert_eq!(f.reg, Registration::Enabled);
            assert_eq!(f.intent, Intent::Enabled);
            assert!(f.approval.is_none());
            let r = f.stored().unwrap();
            assert_eq!(f.job.as_ref().unwrap().mark, r.baseline);
            let job = f.job.as_ref().unwrap();
            assert_eq!(job.writer_pid(), Ok(None));
            assert!(r.stage == Stage::Observing || job.idle);
            f.kicks += 1;
            let runs = f.runs() + 1;
            if r.stage == Stage::Observing && f.original_signing {
                f.job = Some(signing(runs));
                f.config_at = Some(f.now + 2000);
            } else {
                f.launch(runs);
            }
        })
    }

    fn quiescent(&mut self, _: Instant) -> Result<(), NativeError> {
        self.call("quiescence", |f| {
            assert!(f.job.as_ref().and_then(|j| j.pid).is_none())
        })
    }

    fn intent(&mut self) -> Result<Intent, NativeError> {
        self.call("read intent", |f| f.intent)
    }

    fn write_intent(&mut self, intent: Intent) -> Result<(), NativeError> {
        self.call("write intent", |f| f.intent = intent)
    }

    fn invalidate(&mut self) -> Result<(), NativeError> {
        self.call("invalidate", |f| f.approval = None)
    }

    fn startup_failure(&mut self) -> Result<Option<String>, NativeError> {
        self.call("read failure", |f| f.failure.clone())
    }

    fn remember_repair_failure(&mut self) -> Result<(), NativeError> {
        self.call("write failure", |f| {
            f.failure = Some("repair_failed".into())
        })
    }

    fn writer_identity(&mut self, _: Instant) -> Result<(i32, (u64, u64)), NativeError> {
        self.call("writer proof", |f| {
            if f.proxy {
                return Err(NativeError::SupervisorUnavailable);
            }
            Ok((f.job.as_ref().unwrap().pid.unwrap(), f.start_identity()))
        })?
    }

    fn agent_pid(&mut self, _: Instant) -> Result<Option<i32>, NativeError> {
        self.call("agent pid", |f| f.job.as_ref().and_then(|j| j.pid))
    }

    fn process_start(&mut self, pid: i32) -> Result<(u64, u64), NativeError> {
        self.call("process start", |f| {
            assert_eq!(pid, PID);
            if f.change_process_during_proof {
                // Reuse the same PID between the executable proof and final
                // check. Leave that instance unapproved and outside its window.
                f.process_ms -= 1000;
            }
            f.start_identity()
        })
    }

    fn approval(&mut self) -> Result<Option<maintenance::StartReceipt>, NativeError> {
        self.call("read approval", |f| {
            f.approval.as_ref().map(|r| maintenance::StartReceipt {
                transaction: r.transaction.clone(),
                release: r.release.clone(),
                pid: r.pid,
                started: r.started.clone(),
            })
        })
    }

    fn approve(&mut self, pid: i32, started: String) -> Result<(), NativeError> {
        self.call("write approval", |f| {
            f.approval = Some(maintenance::StartReceipt {
                transaction: f.tx.id.clone(),
                release: f.tx.version.clone(),
                pid,
                started,
            });
            assert!(f.matching_approval());
        })
    }
}

#[test]
fn repair_reconciles_every_start_boundary_before_or_after_delivery() {
    let mut uninterrupted = Fake::new(RunAtLoad::Idle);
    assert_eq!(uninterrupted.start(false).unwrap(), "approved");
    for (index, call) in uninterrupted.trace.iter().enumerate() {
        for after in [false, true] {
            let mut f = Fake::new(RunAtLoad::Idle);
            f.cut = Some((index, after));
            assert_eq!(f.start(false), Err(CUT), "{index} {call} {after}");
            f.cut = None;
            assert_eq!(f.start(true).unwrap(), "approved", "{index} {call} {after}");
            assert_eq!(
                (f.unregistered, f.registered, f.kicks),
                (1, 1, 2),
                "{call} {after}"
            );
            f.assert_ready();
        }
    }
}

#[test]
fn clean_b_to_b_keeps_registration() {
    let mut f = Fake::new(RunAtLoad::Idle);
    f.original_signing = false;
    assert_eq!(f.start(false).unwrap(), "approved");
    f.assert_ready();
    assert_eq!((f.kicks, f.unregistered, f.registered), (1, 0, 0));
}

#[test]
fn b_to_b_restore_waits_for_automatic_retry_after_post_registration_exit_78() {
    let mut f = Fake::new(RunAtLoad::Retry);
    f.tx.command = "restore-update".into();
    f.tx.source = NEXT_BOOT.into();
    f.tx.staged_data = "restored".into();
    // Begin with the original registration still retrying. The same parser
    // lets the restore drain verify no writer and gives startup its baseline.
    f.job = Some(config(3));
    assert_eq!(f.job.as_ref().unwrap().writer_pid(), Ok(None));
    // App bundle hashes still differ; the fixture changes only launchd's
    // response, not the destination runtime or its signing fingerprint.
    assert_eq!(f.start(false).unwrap(), "approved");
    assert_eq!(f.runs(), 2);
    assert_eq!((f.kicks, f.unregistered, f.registered), (1, 1, 1));
    assert_eq!(
        f.job.as_ref().unwrap().mark.as_ref().unwrap().id.btm_uuid,
        REPAIRED_BTM.to_ascii_lowercase()
    );
    f.assert_ready();
}

#[test]
fn exit_78_without_automatic_retry_expires_without_another_cycle() {
    let mut f = Fake::new(RunAtLoad::ConfigOnly);
    assert_eq!(f.start(false).unwrap(), "repair_expired");
    assert_eq!(
        run_probe(&mut f).unwrap().as_deref(),
        Some("repair_expired")
    );
    let end = f.now;
    assert_eq!(f.start(true).unwrap(), "repair_expired");
    assert_eq!(f.now, end + WINDOW_MS);
    assert_eq!((f.kicks, f.unregistered, f.registered), (1, 1, 1));
}

#[test]
fn resume_after_login_items_approval_and_an_unapproved_runatload_exit() {
    let mut f = Fake::new(RunAtLoad::Approval);
    assert_eq!(f.start(false).unwrap(), "approval_required");
    assert_eq!(
        run_probe(&mut f).unwrap().as_deref(),
        Some("approval_required")
    );
    assert!(f.retire().is_err());
    f.advance(WINDOW_MS);
    f.reg = Registration::Enabled;
    f.launch(1);
    f.advance(5000);
    assert_eq!(f.job.as_ref().unwrap().job, Job::Stopped);
    assert_eq!(f.start(true).unwrap(), "approved");
    let r = f.stored().unwrap();
    assert_eq!(r.stage, Stage::Repaired);
    assert_eq!(r.baseline.unwrap().runs, 1);
    assert_eq!((f.kicks, f.unregistered, f.registered), (2, 1, 1));
    f.assert_ready();
}

#[test]
fn resume_an_exited_process_after_interruption_or_reboot() {
    let mut full = Fake::new(RunAtLoad::Idle);
    assert_eq!(full.start(false).unwrap(), "approved");
    let cut = full
        .trace
        .iter()
        .position(|op| *op == "write approval")
        .unwrap();
    for rebooted in [false, true] {
        let mut f = Fake::new(RunAtLoad::Idle);
        f.cut = Some((cut, false));
        assert_eq!(f.start(false), Err(CUT));
        f.cut = None;
        if rebooted {
            f.boot = NEXT_BOOT;
            f.now = 0;
            f.launch(1);
        }
        f.advance(5000);
        assert!(f.stored().unwrap().post_start_requested);
        assert_eq!(f.start(true).unwrap(), "approved");
        assert_eq!((f.kicks, f.unregistered, f.registered), (3, 1, 1));
        assert_eq!(f.stored().unwrap().boot, f.boot);
        f.assert_ready();
    }
}

#[test]
fn resume_adopts_runatload_after_a_completed_repair_reboots() {
    let mut f = Fake::new(RunAtLoad::Idle);
    assert_eq!(f.start(false).unwrap(), "approved");
    f.boot = NEXT_BOOT;
    f.now = 0;
    f.launch(1);
    assert!(!f.matching_approval());
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!((f.kicks, f.unregistered, f.registered), (2, 1, 1));
    f.assert_ready();
}

#[test]
fn expired_replay_handles_each_pre_repair_reboot_outcome() {
    let mut f = Fake::new(RunAtLoad::Idle);
    f.store(&record());
    f.boot = NEXT_BOOT;
    f.job = Some(signing(1));
    f.config_at = Some(1000);
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!((f.kicks, f.unregistered, f.registered), (1, 1, 1));
    f.assert_ready();

    let mut f = Fake::new(RunAtLoad::Idle);
    f.store(&record());
    f.boot = NEXT_BOOT;
    f.intent = Intent::Enabled;
    f.launch(1);
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!((f.kicks, f.unregistered, f.registered), (0, 0, 0));
    f.assert_ready();

    let mut f = Fake::new(RunAtLoad::Idle);
    let mut r = record();
    r.stage = Stage::Removing;
    f.store(&r);
    f.boot = NEXT_BOOT;
    f.reg = Registration::Absent;
    f.job = None;
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!((f.kicks, f.unregistered, f.registered), (1, 0, 1));
    f.assert_ready();
}

#[test]
fn same_boot_expiry_retains_the_first_refusal_for_a_late_config_failure() {
    let mut f = Fake::new(RunAtLoad::Retry);
    f.intent = Intent::Enabled;
    let mut r = record();
    assert!(!r.observing(&signing(15)));
    f.store(&r);
    f.advance(WINDOW_MS);
    f.job = Some(config(16));
    assert_eq!(f.start(false).unwrap(), "repair_expired");
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!((f.kicks, f.unregistered, f.registered), (0, 1, 1));
    f.assert_ready();
}

#[test]
fn resume_watches_a_pending_launch_and_rejects_stale_process_evidence() {
    let mut f = Fake::new(RunAtLoad::Retry);
    let mut r = record();
    r.stage = Stage::Repaired;
    f.store(&r);
    f.intent = Intent::Enabled;
    f.job = Some(config(1));
    f.auto_start_at = Some(10_000);
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!(f.kicks, 0);
    assert_eq!(f.runs(), 2);
    f.assert_ready();

    let previous = f.approval.take().unwrap();
    f.launch(3);
    // Same PID and an old approval don't make the current instance ready.
    f.approval = Some(previous);
    f.change_process_during_proof = true;
    let tx = f.tx.clone();
    assert!(!approve(&mut f, &tx, PID, Instant::now()).unwrap());
    assert!(!f.matching_approval());
    f.change_process_during_proof = false;
    f.advance(5000);
    assert!(!f.ready);
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!((f.kicks, f.unregistered), (1, 0));
    f.assert_ready();
}

fn retirement_fixture(new_boot: bool) -> Fake {
    let mut f = Fake::new(RunAtLoad::Idle);
    f.store(&record());
    f.intent = Intent::Enabled;
    if new_boot {
        f.boot = NEXT_BOOT;
        f.job = Some(config(1));
    } else {
        f.advance(WINDOW_MS);
        f.job = Some(config(15));
    }
    f
}

#[test]
fn retirement_records_current_failure_boot_without_resume_and_replays_each_boundary() {
    let mut uninterrupted = retirement_fixture(true);
    assert_eq!(uninterrupted.retire().unwrap(), "repair_failed");
    for (index, call) in uninterrupted.trace.iter().enumerate() {
        for after in [false, true] {
            let mut f = retirement_fixture(true);
            assert_eq!(
                run_probe(&mut f).unwrap().as_deref(),
                Some("repair_expired")
            );
            f.trace.clear();
            f.cut = Some((index, after));
            assert_eq!(f.retire(), Err(CUT), "{index} {call} {after}");
            f.cut = None;
            assert_eq!(f.retire().unwrap(), "repair_failed");
            assert_eq!(run_probe(&mut f).unwrap().as_deref(), Some("retiring"));
            assert_eq!(f.start(true).unwrap(), "retiring");
            assert_eq!(f.intent, Intent::MaintenanceHold);
            assert_eq!((f.kicks, f.unregistered, f.registered), (0, 0, 0));
            let r = f.stored().unwrap();
            assert_eq!(
                r.retirement.as_ref().unwrap().restart_boot.as_deref(),
                Some(NEXT_BOOT)
            );
            assert!(r.restart_required(|| f.identity()));
            assert!(r.restart_required(|| Err(CUT)));
            f.boot = BOOT;
            assert_eq!(f.retire().unwrap(), "repair_failed");
            let r = f.stored().unwrap();
            assert!(!r.restart_required(|| f.identity()));
        }
    }
}

#[test]
fn retirement_requires_registered_stop_and_does_not_guard_unrelated_failures() {
    let mut f = retirement_fixture(false);
    assert_eq!(f.start(false).unwrap(), "repair_expired");
    assert_eq!(f.retire().unwrap(), "repair_failed");
    assert!(f.stored().unwrap().restart_required(|| f.identity()));
    assert_eq!(f.unregistered, 0);

    let mut f = retirement_fixture(true);
    f.job = Some(signing(1));
    assert_eq!(f.retire().unwrap(), "repair_failed");
    assert!(f.stored().unwrap().restart_required(|| f.identity()));

    for reg in [Registration::Absent, Registration::RequiresApproval] {
        let mut f = retirement_fixture(true);
        f.reg = reg;
        assert!(f.retire().is_err());
        assert_eq!(f.stored().unwrap().stage, Stage::Observing);
    }
    for (stage, typed, observed) in [
        (Stage::Repaired, None, config(1)),
        (Stage::Observing, Some("migration_failed"), config(1)),
        (Stage::Observing, None, idle(1)),
        (Stage::Observing, None, config(0)),
    ] {
        let mut f = retirement_fixture(true);
        let mut r = f.stored().unwrap();
        r.stage = stage;
        f.store(&r);
        f.job = Some(observed);
        f.failure = typed.map(str::to_owned);
        assert_eq!(f.retire().unwrap(), typed.unwrap_or("repair_failed"));
        assert!(!f.stored().unwrap().restart_required(|| f.identity()));
    }
}

#[test]
fn resumed_lone_exit_78_on_new_boot_cannot_repair_but_still_guards_recovery() {
    let mut f = retirement_fixture(true);
    assert_eq!(f.start(true).unwrap(), "repair_expired");
    assert_eq!(f.unregistered, 0);
    assert_eq!(f.retire().unwrap(), "repair_failed");
    assert!(f.stored().unwrap().restart_required(|| f.identity()));
}

#[test]
fn resume_without_record_observes_the_retry_and_repairs_once_without_kickstart() {
    let mut f = Fake::new(RunAtLoad::Retry);
    f.boot = NEXT_BOOT;
    f.job = Some(signing(1));
    f.config_at = Some(10_000);
    assert!(f.stored().is_none());
    assert_eq!(f.start(true).unwrap(), "approved");
    assert_eq!((f.kicks, f.unregistered, f.registered), (0, 1, 1));
    let r = f.stored().unwrap();
    assert_eq!(r.boot, NEXT_BOOT);
    assert_eq!(r.signing.unwrap().runs, 1);
    assert_eq!(r.authorized.unwrap().runs, 2);
    f.assert_ready();
}

#[test]
fn resume_without_record_expires_a_lone_exit_78_and_guards_recovery() {
    let mut f = Fake::new(RunAtLoad::Idle);
    f.job = Some(config(3));
    assert!(f.stored().is_none());
    assert_eq!(f.start(true).unwrap(), "repair_expired");
    let r = f.stored().unwrap();
    assert!(r.baseline.is_some());
    assert!(r.signing.is_none());
    assert_eq!(f.retire().unwrap(), "repair_failed");
    assert_eq!((f.kicks, f.unregistered, f.registered), (0, 0, 0));
    let retired = f.stored().unwrap();
    assert!(retired.restart_required(|| f.identity()));
    f.boot = NEXT_BOOT;
    assert!(!retired.restart_required(|| f.identity()));
}

#[test]
fn expired_record_without_baseline_guards_recovery_with_or_without_resume() {
    for resume in [false, true] {
        let mut f = Fake::new(RunAtLoad::Idle);
        f.store(&Record::new(&f.tx, BOOT.into(), 0));
        f.advance(WINDOW_MS);
        f.job = Some(config(3));
        if resume {
            assert_eq!(f.start(true).unwrap(), "repair_expired");
            assert!(f.stored().unwrap().baseline.is_some());
        }
        assert_eq!(f.retire().unwrap(), "repair_failed");
        assert!(f.stored().unwrap().restart_required(|| f.identity()));
        assert_eq!((f.kicks, f.unregistered, f.registered), (0, 0, 0));
    }
}

#[test]
fn resume_without_record_approves_a_normal_retry_without_kickstart() {
    let mut f = Fake::new(RunAtLoad::Idle);
    f.job = Some(signing(1));
    f.auto_start_at = Some(10_000);
    f.approval = Some(maintenance::StartReceipt {
        transaction: f.tx.id.clone(),
        release: f.tx.version.clone(),
        pid: PID,
        started: "1:0".into(),
    });
    assert!(f.stored().is_none());
    assert_eq!(f.intent, Intent::MaintenanceHold);
    assert_eq!(f.start(true).unwrap(), "approved");
    f.assert_ready();
    assert_eq!((f.kicks, f.unregistered, f.registered), (0, 0, 0));
    let setup: Vec<_> = f
        .trace
        .iter()
        .copied()
        .filter(|op| matches!(*op, "signing" | "invalidate" | "write intent"))
        .collect();
    assert_eq!(setup, ["signing", "invalidate", "write intent"]);
}

#[test]
fn resume_rebaselines_an_idle_job_after_a_saved_signing_refusal() {
    for delay in [5000, WINDOW_MS] {
        let mut f = Fake::new(RunAtLoad::Idle);
        let mut r = record();
        assert!(!r.observing(&signing(2)));
        assert!(r.signing.is_some());
        f.store(&r);
        f.intent = Intent::Enabled;
        f.original_signing = false;
        f.launch(3);
        f.advance(delay);
        assert_eq!(f.job.as_ref().unwrap().idle_mark(), idle(3).mark.as_ref());
        assert_eq!(f.start(true).unwrap(), "approved");
        f.assert_ready();
        let r = f.stored().unwrap();
        assert_eq!(r.baseline, idle(3).mark);
        assert!(r.signing.is_none());
        assert_eq!((f.kicks, f.unregistered, f.registered), (1, 0, 0));
    }
}
