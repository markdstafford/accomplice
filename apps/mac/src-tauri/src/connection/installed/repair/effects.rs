//! Fixed native effects. The coordinator owns ordering and replay; tests
//! substitute these boundaries without calling launchd or touching an install.
use super::*;

pub(super) trait Effects {
    fn identity(&mut self) -> Result<(String, u64), NativeError>;
    fn instant(&self) -> Instant;
    fn wall_ms(&mut self) -> Result<u64, NativeError>;
    fn poll(&mut self);
    fn record(&mut self) -> Result<Option<Record>, NativeError>;
    fn persist(&mut self, r: &Record) -> Result<(), NativeError>;
    fn verify_pair(&mut self) -> Result<(), NativeError>;
    fn registration(&mut self, end: Instant) -> Result<Registration, NativeError>;
    fn loaded(&mut self, end: Instant) -> Result<Option<Loaded>, NativeError>;
    fn change(&mut self, register: bool, end: Instant) -> Result<(), NativeError>;
    fn kickstart(&mut self, end: Instant) -> Result<(), NativeError>;
    fn quiescent(&mut self, end: Instant) -> Result<(), NativeError>;
    fn intent(&mut self) -> Result<Intent, NativeError>;
    fn write_intent(&mut self, intent: Intent) -> Result<(), NativeError>;
    fn invalidate(&mut self) -> Result<(), NativeError>;
    fn startup_failure(&mut self) -> Result<Option<String>, NativeError>;
    fn remember_repair_failure(&mut self) -> Result<(), NativeError>;
    fn writer_identity(&mut self, end: Instant) -> Result<(i32, (u64, u64)), NativeError>;
    fn agent_pid(&mut self, end: Instant) -> Result<Option<i32>, NativeError>;
    fn process_start(&mut self, pid: i32) -> Result<(u64, u64), NativeError>;
    fn approval(&mut self) -> Result<Option<maintenance::StartReceipt>, NativeError>;
    fn approve(&mut self, pid: i32, started: String) -> Result<(), NativeError>;
    fn log(&self, _stage: Stage) {}
}

pub(super) struct Native<'a> {
    account: &'a Account,
    control: Option<&'a Control<'a>>,
    agent: &'a Agent,
    tx: &'a Transaction,
    dir: PathBuf,
}

impl<'a> Native<'a> {
    pub(super) fn new(
        account: &'a Account,
        control: Option<&'a Control<'a>>,
        agent: &'a Agent,
        tx: &'a Transaction,
    ) -> Result<Self, NativeError> {
        Ok(Self {
            account,
            control,
            agent,
            tx,
            dir: directory(account, tx)?,
        })
    }
}

impl Effects for Native<'_> {
    fn identity(&mut self) -> Result<(String, u64), NativeError> {
        identity()
    }

    fn instant(&self) -> Instant {
        Instant::now()
    }

    fn wall_ms(&mut self) -> Result<u64, NativeError> {
        maintenance::time_ms()
    }

    fn poll(&mut self) {
        thread::sleep(Duration::from_millis(100));
    }

    fn record(&mut self) -> Result<Option<Record>, NativeError> {
        read(self.account, self.tx, &self.dir)
    }

    fn persist(&mut self, r: &Record) -> Result<(), NativeError> {
        maintenance::write_record(&self.dir, RECORD, r)
    }

    fn verify_pair(&mut self) -> Result<(), NativeError> {
        pair(self.account, self.tx)
    }

    fn registration(&mut self, end: Instant) -> Result<Registration, NativeError> {
        registration(self.account.uid, end)
    }

    fn loaded(&mut self, end: Instant) -> Result<Option<Loaded>, NativeError> {
        loaded(self.agent, end)
    }

    fn change(&mut self, register: bool, end: Instant) -> Result<(), NativeError> {
        change(self.account.uid, register, end)
    }

    fn kickstart(&mut self, end: Instant) -> Result<(), NativeError> {
        kickstart(self.agent, end)
    }

    fn quiescent(&mut self, end: Instant) -> Result<(), NativeError> {
        quiescent(end)
    }

    fn intent(&mut self) -> Result<Intent, NativeError> {
        self.control.ok_or_else(invalid)?.read()
    }

    fn write_intent(&mut self, intent: Intent) -> Result<(), NativeError> {
        self.control.ok_or_else(invalid)?.write(intent)
    }

    fn invalidate(&mut self) -> Result<(), NativeError> {
        maintenance::invalidate(&self.account.maintenance_dir())
    }

    fn startup_failure(&mut self) -> Result<Option<String>, NativeError> {
        maintenance::startup_failure(self.account)
    }

    fn remember_repair_failure(&mut self) -> Result<(), NativeError> {
        maintenance::remember_repair_failure(self.account, self.tx)
    }

    fn writer_identity(&mut self, end: Instant) -> Result<(i32, (u64, u64)), NativeError> {
        let proof = installed_health::writer_identity(self.account.uid, end)?;
        Ok((proof.pid, proof.started))
    }

    fn agent_pid(&mut self, end: Instant) -> Result<Option<i32>, NativeError> {
        agent_pid(self.account.uid, end)
    }

    fn process_start(&mut self, pid: i32) -> Result<(u64, u64), NativeError> {
        maintenance::process_start(pid, self.account.uid)
    }

    fn approval(&mut self) -> Result<Option<maintenance::StartReceipt>, NativeError> {
        maintenance::read(
            &self.account.maintenance_dir().join("start-approved.json"),
            self.account.uid,
        )
    }

    fn approve(&mut self, pid: i32, started: String) -> Result<(), NativeError> {
        maintenance::approve_start(
            &self.account.maintenance_dir(),
            maintenance::ApprovedStart {
                transaction: &self.tx.id,
                release: release_version(),
                pid,
                started,
            },
        )
    }

    fn log(&self, stage: Stage) {
        stage_log(self.account, self.tx, stage);
    }
}
