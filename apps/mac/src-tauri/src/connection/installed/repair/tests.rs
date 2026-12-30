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
    assert_eq!(r.baseline.as_ref().unwrap().runs, 0);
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
    assert!(r.restart_required(|| Ok((r.boot.clone(), 0))));
    assert!(!r.restart_required(|| Ok(("bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc".into(), 0))));
}

const BOOT: &str = "eeeeeeee-aaaa-aaaa-aaaa-cccccccccccc";
const NEXT_BOOT: &str = "bbbbbbbb-aaaa-aaaa-aaaa-cccccccccccc";
const PID: i32 = 123;
const CUT: NativeError = NativeError::BackgroundStateUnavailable;

fn signing(runs: u64) -> Loaded {
    job(runs, "exited", "last exit reason = OS_REASON_CODESIGNING")
}

fn config(runs: u64) -> Loaded {
    job(runs, "spawn failed", "last exit code = 78: EX_CONFIG")
}

fn idle(runs: u64) -> Loaded {
    job(runs, "exited", "last exit code = 0")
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

    fn launch(&mut self, runs: u64) {
        self.job = Some(job(runs, "running", "pid = 123"));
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
            self.launch(self.runs() + 1);
        }
        if self.job.as_ref().and_then(|j| j.pid).is_some() {
            if self.intent == Intent::Enabled && self.matching_approval() {
                self.ready = true;
            } else if 100_000 + self.now - self.process_ms >= 5000 {
                // Boot exits successfully when the approval window closes;
                // launchd does not restart a successful exit.
                self.job = Some(idle(self.runs()));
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
                    RunAtLoad::Idle => Some(idle(0)),
                    RunAtLoad::Retry => {
                        f.auto_start_at = Some(f.now + 10_000);
                        Some(config(1))
                    }
                    RunAtLoad::ConfigOnly => Some(config(1)),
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
            assert!(f.job.as_ref().unwrap().idle);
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
            (f.job.as_ref().unwrap().pid.unwrap(), f.start_identity())
        })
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
    // App bundle hashes still differ; the fixture changes only launchd's
    // response, not the destination runtime or its signing fingerprint.
    assert_eq!(f.start(false).unwrap(), "approved");
    assert_eq!(f.runs(), 2);
    assert_eq!((f.kicks, f.unregistered, f.registered), (1, 1, 1));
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
