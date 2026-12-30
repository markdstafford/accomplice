pub(super) mod repair;

use std::{
    ffi::OsString,
    os::unix::process::CommandExt,
    thread,
    time::{Duration, Instant},
};

use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
use objc2_foundation::NSString;
use serde::{Deserialize, Serialize};

use super::{
    intent::{Account, Control, Intent},
    keychain,
    supervisor::launchctl,
    NativeError,
};
use crate::local_service_settings::{DEFAULT_PORT, DEV_AGENT_LABEL, LOOPBACK};

const LABEL: &str = "com.accomplice.service.installed";
const PLIST: &str = "com.accomplice.service.installed.plist";
const LAUNCHCTL_BUDGET: Duration = Duration::from_secs(3);
const STOP_BUDGET: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Lifecycle {
    Development,
    NeedsRegistration,
    Enabled,
    ApprovalRequired,
    MaintenanceHold,
    PreparationRequired,
    RemovalPending,
    Removed,
    SetupPending,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Registration {
    Absent,
    Enabled,
    RequiresApproval,
}

fn registration_status(status: isize) -> Result<Registration, NativeError> {
    match status {
        0 | 3 => Ok(Registration::Absent),
        1 => Ok(Registration::Enabled),
        2 => Ok(Registration::RequiresApproval),
        _ => Err(NativeError::RegistrationFailed),
    }
}

fn reconcile_registration(
    status: impl Fn() -> Result<Registration, NativeError>,
    register: impl FnOnce() -> Result<bool, NativeError>,
) -> Result<Registration, NativeError> {
    let previous = status()?;
    if previous != Registration::Absent {
        return Ok(previous);
    }
    // A negative OS reply can lose a race. A missing/invalid service object
    // is a separate failure and is not allowed to pass as a race.
    register()?;
    match status()? {
        Registration::Absent => Err(NativeError::RegistrationFailed),
        observed => Ok(observed),
    }
}

fn enabled_registration(registration: Registration) -> Result<(), NativeError> {
    match registration {
        Registration::Enabled => Ok(()),
        Registration::RequiresApproval => Err(NativeError::ApprovalRequired),
        Registration::Absent => Err(NativeError::RegistrationFailed),
    }
}

struct Agent {
    uid: libc::uid_t,
}

impl Agent {
    fn call_sm<T>(action: impl FnOnce(&AnyObject) -> T) -> Result<T, NativeError> {
        objc2::rc::autoreleasepool(|_| {
            // Availability is enforced by the app's macOS deployment target.
            // The plist is a constant in the same signed app.
            let name = NSString::from_str(PLIST);
            let service: Option<Retained<AnyObject>> =
                unsafe { msg_send![class!(SMAppService), agentServiceWithPlistName: &*name] };
            let service = service.ok_or(NativeError::RegistrationFailed)?;
            Ok(action(&service))
        })
    }

    fn registration(&self) -> Result<Registration, NativeError> {
        let status: isize = Self::call_sm(|service| unsafe { msg_send![service, status] })?;
        registration_status(status)
    }

    fn change_registration(&self, register: bool) -> Result<bool, NativeError> {
        Self::call_sm(|service| unsafe {
            if register {
                msg_send![service, registerAndReturnError: std::ptr::null_mut::<*mut AnyObject>()]
            } else {
                msg_send![service, unregisterAndReturnError: std::ptr::null_mut::<*mut AnyObject>()]
            }
        })
    }

    fn domain(&self) -> String {
        format!("gui/{}", self.uid)
    }

    fn target(&self, label: &str) -> String {
        format!("{}/{label}", self.domain())
    }

    fn register_if_absent(&self) -> Result<Registration, NativeError> {
        reconcile_registration(|| self.registration(), || self.change_registration(true))
    }

    fn own_domain(&self) -> Result<(), NativeError> {
        let (ok, _, _) = launchctl(
            &["print", &self.domain()],
            Instant::now() + LAUNCHCTL_BUDGET,
        )?;
        if ok {
            Ok(())
        } else {
            Err(NativeError::InvalidAccount)
        }
    }

    fn job(&self, label: &str, deadline: Instant) -> Result<Job, NativeError> {
        let (ok, out, error) = launchctl(&["print", &self.target(label)], deadline)?;
        if ok {
            inspect_job(&out)
        } else {
            let missing = format!("Could not find service \"{label}\" in domain");
            if String::from_utf8_lossy(&error)
                .lines()
                .any(|line| line.starts_with(&missing))
                && launchctl(&["print", &self.domain()], deadline)?.0
            {
                Ok(Job::Unloaded)
            } else {
                Err(NativeError::SupervisorUnavailable)
            }
        }
    }

    fn no_dev_agent(&self) -> Result<(), NativeError> {
        if self.job(DEV_AGENT_LABEL, Instant::now() + LAUNCHCTL_BUDGET)? != Job::Unloaded {
            return Err(NativeError::DevAgentPresent);
        }
        Ok(())
    }

    fn start(&self) -> Result<(), NativeError> {
        match self.registration()? {
            Registration::Enabled => {
                let (ok, _, _) = launchctl(
                    &["kickstart", &self.target(LABEL)],
                    Instant::now() + LAUNCHCTL_BUDGET,
                )?;
                if ok {
                    Ok(())
                } else {
                    Err(NativeError::SupervisorUnavailable)
                }
            }
            Registration::RequiresApproval => Err(NativeError::ApprovalRequired),
            _ => Err(NativeError::RegistrationFailed),
        }
    }

    fn stop_for_replacement(&self) -> Result<(), NativeError> {
        let deadline = Instant::now() + STOP_BUDGET;
        if self.job(LABEL, deadline)? == Job::Running {
            // A nonzero kill is possible if the job exits between print and kill.
            // Verified stop, not the signal command's exit status, decides success.
            let _ = launchctl(&["kill", "SIGTERM", &self.target(LABEL)], deadline)?;
        }
        self.wait_for_job(deadline, |job| matches!(job, Job::Stopped | Job::Unloaded))
    }

    fn wait_for_job(
        &self,
        deadline: Instant,
        done: impl Fn(Job) -> bool,
    ) -> Result<(), NativeError> {
        loop {
            if done(self.job(LABEL, deadline.min(Instant::now() + LAUNCHCTL_BUDGET))?) {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(NativeError::SupervisorDeadline);
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

pub(super) fn agent_pid(uid: libc::uid_t, deadline: Instant) -> Result<Option<i32>, NativeError> {
    let agent = Agent { uid };
    let (ok, out, _) = launchctl(&["print", &agent.target(LABEL)], deadline)?;
    if !ok {
        return Err(NativeError::SupervisorUnavailable);
    }
    match inspect_job(&out)? {
        Job::Stopped => Ok(None),
        Job::Running => {
            let text = std::str::from_utf8(&out).map_err(|_| NativeError::SupervisorUnavailable)?;
            let mut fields = text
                .lines()
                .filter_map(|line| line.strip_prefix("\tpid = "));
            let pid = fields
                .next()
                .and_then(|value| value.parse::<i32>().ok())
                .filter(|&pid| pid > 1);
            if pid.is_none() || fields.next().is_some() {
                return Err(NativeError::SupervisorUnavailable);
            }
            Ok(pid)
        }
        _ => Err(NativeError::SupervisorUnavailable),
    }
}

#[link(name = "ServiceManagement", kind = "framework")]
extern "C" {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Job {
    Unloaded,
    Stopped,
    Running,
    Transitioning,
}

fn inspect_job(out: &[u8]) -> Result<Job, NativeError> {
    let text = String::from_utf8_lossy(out);
    // Only top-level fields, not nested dictionaries or environment strings.
    let field = |key: &str| {
        text.lines()
            .filter_map(|line| {
                let line = line.strip_prefix('\t')?;
                line.strip_prefix(key)
            })
            .next()
    };
    if field("pid = ").is_some() {
        return Ok(Job::Running);
    }
    match field("state = ") {
        Some("not running" | "waiting") => Ok(Job::Stopped),
        Some(_) => Ok(Job::Transitioning),
        None => Err(NativeError::SupervisorUnavailable),
    }
}

fn view(intent: Intent) -> Option<Lifecycle> {
    match intent {
        Intent::Enabled => None,
        Intent::MaintenanceHold => Some(Lifecycle::MaintenanceHold),
        Intent::RemovalPending => Some(Lifecycle::RemovalPending),
        Intent::Removed => Some(Lifecycle::Removed),
        Intent::SetupPending => Some(Lifecycle::SetupPending),
    }
}

pub fn status() -> Result<Lifecycle, NativeError> {
    let account = Account::current()?;
    let agent = Agent { uid: account.uid };
    status_with(&account, || agent.no_dev_agent(), || agent.registration())
}

fn status_with(
    account: &Account,
    no_dev: impl FnOnce() -> Result<(), NativeError>,
    registration: impl FnOnce() -> Result<Registration, NativeError>,
) -> Result<Lifecycle, NativeError> {
    let intent = account.read()?;
    if release_version() != "0.0.0"
        && super::maintenance::transaction(account)?.is_some_and(|tx| tx.phase == "start")
    {
        // The replacement display owns approval and recovery instructions.
        // Do not turn an absent registration into a Setup/Start action.
        return Ok(Lifecycle::Enabled);
    }
    if let Some(off) = view(intent) {
        if intent == Intent::MaintenanceHold
            && !account.update_pending()?
            && account.preparation_required()?
        {
            if registration()? == Registration::RequiresApproval {
                return Ok(Lifecycle::ApprovalRequired);
            }
            return Ok(Lifecycle::PreparationRequired);
        }
        return Ok(off);
    }
    // A numbered pending handoff has only a Terminal start route.
    if release_version() != "0.0.0" && account.update_pending()? {
        return Ok(Lifecycle::Enabled);
    }
    // Check before an HTTP probe can mistake a ready dev agent for this job.
    no_dev()?;
    match registration()? {
        Registration::RequiresApproval => Ok(Lifecycle::ApprovalRequired),
        _ if release_version() == "0.0.0" && account.preparation_required()? => {
            Ok(Lifecycle::PreparationRequired)
        }
        Registration::Absent => Ok(Lifecycle::NeedsRegistration),
        Registration::Enabled => Ok(Lifecycle::Enabled),
    }
}

fn require_enabled(control: &Control<'_>) -> Result<(), NativeError> {
    if control.read()? == Intent::Enabled {
        Ok(())
    } else {
        Err(NativeError::BackgroundServiceOff)
    }
}

fn check_preparation(account: &Account) -> Result<(), NativeError> {
    if account.preparation_required()? {
        Err(NativeError::PreparationRequired)
    } else {
        Ok(())
    }
}

pub fn start() -> Result<(), NativeError> {
    let account = Account::current()?;
    let control = account.lock()?;
    if release_version() != "0.0.0" {
        super::installed_health::require_canonical()?;
        if account.update_pending()? {
            return Err(NativeError::BackgroundServiceOff);
        }
        if super::maintenance::startup_failure(&account)?.is_some() {
            return Err(NativeError::PreparationRequired);
        }
    }
    let agent = Agent { uid: account.uid };
    start_control(
        &account,
        &control,
        || {
            agent.no_dev_agent()?;
            agent.registration()
        },
        || {
            enabled_registration(agent.register_if_absent()?)?;
            agent.start()
        },
    )
}

fn start_control(
    account: &Account,
    control: &Control<'_>,
    registration: impl FnOnce() -> Result<Registration, NativeError>,
    issue: impl FnOnce() -> Result<(), NativeError>,
) -> Result<(), NativeError> {
    if control.read()? == Intent::MaintenanceHold {
        check_preparation(account)?;
    }
    require_enabled(control)?;
    if registration()? == Registration::RequiresApproval {
        return Err(NativeError::ApprovalRequired);
    }
    check_preparation(account)?;
    issue()
}

pub fn remove() -> Result<(), NativeError> {
    let account = Account::current()?;
    let control = account.lock()?;
    if release_version() != "0.0.0" && account.update_pending()? {
        return Err(NativeError::BackgroundServiceOff);
    }
    let agent = Agent { uid: account.uid };
    agent.own_domain()?;
    remove_control(
        &control,
        || agent.registration(),
        || agent.change_registration(false),
        || agent.wait_for_job(Instant::now() + STOP_BUDGET, |job| job == Job::Unloaded),
    )
}

fn remove_control(
    control: &Control<'_>,
    registration: impl Fn() -> Result<Registration, NativeError>,
    unregister: impl FnOnce() -> Result<bool, NativeError>,
    verify_unloaded: impl FnOnce() -> Result<(), NativeError>,
) -> Result<(), NativeError> {
    if control.read()? == Intent::MaintenanceHold {
        return Err(NativeError::BackgroundServiceOff);
    }
    control.write(Intent::RemovalPending)?;
    match registration()? {
        Registration::Absent => {}
        Registration::Enabled | Registration::RequiresApproval => {
            if !unregister()? && registration()? != Registration::Absent {
                return Err(NativeError::RegistrationFailed);
            }
        }
    }
    verify_unloaded()?;
    if registration()? != Registration::Absent {
        return Err(NativeError::RegistrationFailed);
    }
    control.write(Intent::Removed)
}

pub fn setup() -> Result<(), NativeError> {
    let account = Account::current()?;
    let control = account.lock()?;
    if release_version() != "0.0.0" && account.update_pending()? {
        return Err(NativeError::BackgroundServiceOff);
    }
    let agent = Agent { uid: account.uid };
    agent.own_domain()?;
    setup_control(
        &control,
        || {
            agent.no_dev_agent()?;
            agent.register_if_absent()
        },
        || agent.start(),
    )
}

fn setup_control(
    control: &Control<'_>,
    reconcile: impl FnOnce() -> Result<Registration, NativeError>,
    start: impl FnOnce() -> Result<(), NativeError>,
) -> Result<(), NativeError> {
    if !matches!(control.read()?, Intent::Removed | Intent::SetupPending) {
        return Err(NativeError::BackgroundServiceOff);
    }
    control.write(Intent::SetupPending)?;
    let registration = reconcile()?;
    if !matches!(
        registration,
        Registration::Enabled | Registration::RequiresApproval
    ) {
        return Err(NativeError::RegistrationFailed);
    }
    control.write(Intent::Enabled)?;
    if registration == Registration::Enabled {
        start()?;
    }
    Ok(())
}

pub fn origin() -> String {
    format!("http://{LOOPBACK}:{DEFAULT_PORT}")
}

pub fn cli(args: &[OsString]) -> Option<Result<(), NativeError>> {
    if args.first().and_then(|arg| arg.to_str()) != Some("background-service") {
        return None;
    }
    if !cfg!(feature = "installed") || args.len() != 2 {
        return Some(Err(NativeError::InvalidMaintenanceCommand));
    }
    Some(match args[1].to_str() {
        Some("stop-for-replacement") => maintain(false, false),
        Some("stop-for-restore") if release_version() != "0.0.0" => maintain(false, true),
        Some("start-after-replacement") => maintain(true, false),
        Some("request-start-after-replacement") => request_start(false, false),
        Some("resume-start-after-replacement") => request_start(true, false),
        Some("observe-start-after-replacement") => request_start(false, true),
        Some("retire-replacement") => repair::retire(),
        Some("recovery-boot") => repair::recovery_boot(),
        Some("probe-replacement") => probe_replacement(),
        Some("prepare-browse-routing") => prepare_browse_routing(false),
        Some("restore-browse-routing-backup") => prepare_browse_routing(true),
        _ => Err(NativeError::InvalidMaintenanceCommand),
    })
}

pub fn release_version() -> &'static str {
    option_env!("ACCOMPLICE_RELEASE_VERSION").unwrap_or("0.0.0")
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum PendingStart {
    Continue,
    Approval,
    Retiring,
}

pub(super) fn pending_start_status(
    account: &Account,
    tx: &super::maintenance::Transaction,
) -> Result<PendingStart, NativeError> {
    repair::pending_status(account, tx)
}

fn probe_replacement() -> Result<(), NativeError> {
    if release_version() == "0.0.0" {
        return Err(NativeError::InvalidMaintenanceCommand);
    }
    super::installed_health::require_canonical()?;
    let account = Account::current()?;
    let agent = Agent { uid: account.uid };
    agent.no_dev_agent()?;
    if let Some(tx) = super::maintenance::transaction(&account)?.filter(|tx| tx.phase == "start") {
        if let Some(state) = repair::probe(&account, &agent, &tx)? {
            println!("{state}");
            return Ok(());
        }
    }
    enabled_registration(agent.registration()?)?;
    if agent_pid(account.uid, Instant::now() + LAUNCHCTL_BUDGET)?.is_none() {
        println!(
            "{}",
            super::maintenance::startup_failure(&account)?
                .as_deref()
                .unwrap_or("stopped")
        );
        return Ok(());
    }
    let result = tauri::async_runtime::block_on(super::installed_health::probe(account.uid));
    match result {
        Ok(health) => println!("{}", health.state()),
        Err(NativeError::WrongCopy) => println!("wrong_copy"),
        Err(NativeError::IncompatibleHealth) => println!("incompatible"),
        Err(NativeError::SupervisorUnavailable | NativeError::SupervisorDeadline) => {
            println!("uncertain")
        }
        Err(error) => return Err(error),
    }
    Ok(())
}

fn request_start(resume: bool, observe: bool) -> Result<(), NativeError> {
    if release_version() == "0.0.0" {
        return Err(NativeError::InvalidMaintenanceCommand);
    }
    super::installed_health::require_canonical()?;
    let account = Account::current()?;
    super::maintenance::terminal_lock_inherited(&account)?;
    let control = account.lock()?;
    if !account.update_pending()? {
        return Err(NativeError::InvalidMaintenanceCommand);
    }
    let agent = Agent { uid: account.uid };
    agent.no_dev_agent()?;
    if let Some(tx) = super::maintenance::transaction(&account)?.filter(|tx| tx.phase == "start") {
        return repair::start(&account, &control, &agent, &tx, resume, observe);
    }
    if resume || observe {
        return Err(NativeError::InvalidMaintenanceCommand);
    }
    enabled_registration(agent.registration()?)?;
    if agent_pid(account.uid, Instant::now() + LAUNCHCTL_BUDGET)?.is_some() {
        return Err(NativeError::SupervisorUnavailable);
    }
    if let Some(transaction) = super::maintenance::transaction(&account)? {
        if transaction.phase != "abort"
            && (transaction.phase != "start" || transaction.version != release_version())
        {
            return Err(NativeError::InvalidMaintenanceCommand);
        }
    }
    if super::maintenance::startup_failure(&account)?.is_some() {
        return Err(NativeError::PreparationRequired);
    }
    verify_ownership()?;
    if agent_pid(account.uid, Instant::now() + LAUNCHCTL_BUDGET)?.is_some() {
        return Err(NativeError::SupervisorUnavailable);
    }
    super::maintenance::invalidate(&account.maintenance_dir())?;
    match control.read()? {
        Intent::MaintenanceHold => control.write(Intent::Enabled)?,
        Intent::Enabled => (),
        _ => return Err(NativeError::BackgroundServiceOff),
    }
    if agent_pid(account.uid, Instant::now() + LAUNCHCTL_BUDGET)?.is_some() {
        return Err(NativeError::SupervisorUnavailable);
    }
    agent.start()?;
    let directory = account.maintenance_dir();
    let transaction = super::maintenance::pending_start_identity(&account)?;
    // The worker waits for this specific registered instance, not just the
    // release of the v1 hold. RunAtLoad cannot substitute for this request.
    let deadline = Instant::now() + LAUNCHCTL_BUDGET;
    loop {
        if let Ok(Some(pid)) = agent_pid(account.uid, deadline) {
            let started = super::maintenance::process_start(pid, account.uid)?;
            return super::maintenance::approve_start(
                &directory,
                super::maintenance::ApprovedStart {
                    transaction: &transaction,
                    release: release_version(),
                    pid,
                    started: format!("{}:{}", started.0, started.1),
                },
            );
        }
        if Instant::now() >= deadline {
            return Err(NativeError::SupervisorDeadline);
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn verify_ownership() -> Result<(), NativeError> {
    let status = std::process::Command::new(
        "/Applications/Accomplice.app/Contents/Resources/service/bin/node",
    )
    .env_clear()
    .arg("--no-global-search-paths")
    .arg("/Applications/Accomplice.app/Contents/Resources/service/app/dist/prepare-browse-routing.js")
    .arg("verify-ownership")
    .status()
    .map_err(|_| NativeError::BackgroundStateUnavailable)?;
    if !status.success() {
        return Err(NativeError::BackgroundStateUnavailable);
    }
    Ok(())
}

fn stop_numbered(
    account: &Account,
    control: &Control<'_>,
    agent: &Agent,
    preserve_live_folder: bool,
) -> Result<(), NativeError> {
    use super::{installed_health::writer_identity, maintenance};
    maintenance::terminal_lock_inherited(account)?;
    let deadline = Instant::now() + STOP_BUDGET;
    agent.no_dev_agent()?;
    enabled_registration(agent.registration()?)?;
    if !matches!(control.read()?, Intent::Enabled | Intent::MaintenanceHold) {
        return Err(NativeError::BackgroundServiceOff);
    }
    let transaction = maintenance::transaction(account)?.map_or_else(|| "legacy".into(), |t| t.id);
    let directory = account.maintenance_dir();
    let result = (|| {
        if agent_pid(account.uid, deadline)?.is_none() {
            if preserve_live_folder {
                // Restore never snapshots a stopped live database. Preserve
                // the complete folder (including WAL) and use the checked copy.
                control.write(Intent::MaintenanceHold)?;
                verify_ownership()?;
                if agent_pid(account.uid, deadline)?.is_none() {
                    return Ok(());
                }
                return Err(NativeError::SupervisorUnavailable);
            }
            if control.read()? == Intent::MaintenanceHold
                && maintenance::receipt_matches(account, &transaction, None)?
            {
                return verify_ownership();
            }
            return Err(NativeError::BackgroundStateUnavailable);
        }
        let before = writer_identity(account.uid, deadline)?;
        let request = maintenance::publish_request(
            &directory,
            transaction.clone(),
            before.pid,
            before.started,
            deadline.saturating_duration_since(Instant::now()),
        )?;
        control.write(Intent::MaintenanceHold)?;
        if Instant::now() >= deadline || before != writer_identity(account.uid, deadline)? {
            return Err(NativeError::SupervisorDeadline);
        }
        // Signal only the registered instance whose start identity was just checked.
        if unsafe { libc::kill(before.pid, libc::SIGTERM) } != 0 {
            return Err(NativeError::SupervisorUnavailable);
        }
        agent.wait_for_job(deadline, |job| job == Job::Stopped)?;
        if Instant::now() >= deadline
            || !maintenance::receipt_matches(account, &transaction, Some(&request))?
        {
            return Err(NativeError::SupervisorDeadline);
        }
        verify_ownership()?;
        if Instant::now() >= deadline {
            return Err(NativeError::SupervisorDeadline);
        }
        Ok(())
    })();
    if result.is_err() {
        maintenance::invalidate(&directory)?;
    }
    result
}

fn prepare_browse_routing(restore: bool) -> Result<(), NativeError> {
    if release_version() != "0.0.0" {
        super::installed_health::require_canonical()?;
    }
    let account = Account::current()?;
    let control = account.lock()?;
    if control.read()? != Intent::MaintenanceHold {
        return Err(NativeError::BackgroundServiceOff);
    }
    let agent = Agent { uid: account.uid };
    agent.own_domain()?;
    agent.no_dev_agent()?;
    if !matches!(
        agent.job(LABEL, Instant::now() + LAUNCHCTL_BUDGET)?,
        Job::Stopped | Job::Unloaded
    ) {
        return Err(NativeError::SupervisorUnavailable);
    }
    // Only the bundled candidate runtime; never PATH or a user-supplied app.
    let executable = std::env::current_exe().map_err(|_| NativeError::Internal)?;
    let contents = executable
        .parent()
        .and_then(|directory| directory.parent())
        .ok_or(NativeError::Internal)?;
    let service = contents.join("Resources/service");
    let mut command = std::process::Command::new(service.join("bin/node"));
    command
        .env_clear()
        .arg("--no-global-search-paths")
        .arg(service.join("app/dist/prepare-browse-routing.js"));
    if restore {
        command.arg("restore");
    }
    control.inherit_for_exec()?;
    // exec only returns on failure. A successful preparation never starts
    // the installed helper and cannot leave a signal-swallowing parent.
    let _ = command.exec();
    Err(NativeError::PreparationFailed)
}

fn maintain(resume: bool, preserve_live_folder: bool) -> Result<(), NativeError> {
    if release_version() != "0.0.0" {
        super::installed_health::require_canonical()?;
        if resume {
            return Err(NativeError::InvalidMaintenanceCommand);
        }
    }
    let account = Account::current()?;
    let control = account.lock()?;
    let agent = Agent { uid: account.uid };
    agent.own_domain()?;
    if release_version() != "0.0.0" {
        return stop_numbered(&account, &control, &agent, preserve_live_folder);
    }
    maintenance_control(
        &control,
        resume,
        || {
            if resume {
                agent.register_if_absent()
            } else {
                agent.registration()
            }
        },
        || {
            if resume {
                check_preparation(&account)?;
                agent.no_dev_agent()?;
            }
            Ok(())
        },
        || {
            if resume {
                agent.start()
            } else {
                agent.stop_for_replacement()
            }
        },
    )?;
    if resume {
        // Let status reads and other operations proceed while this command
        // waits for readiness. No subsequent supervisor mutation is made.
        drop(control);
        tauri::async_runtime::block_on(wait_for_ready(&account))?;
    }
    Ok(())
}

fn maintenance_control(
    control: &Control<'_>,
    resume: bool,
    registration: impl FnOnce() -> Result<Registration, NativeError>,
    preflight: impl FnOnce() -> Result<(), NativeError>,
    issue: impl FnOnce() -> Result<(), NativeError>,
) -> Result<(), NativeError> {
    let intent = control.read()?;
    let next = match (resume, intent) {
        (false, Intent::Enabled | Intent::MaintenanceHold) => Intent::MaintenanceHold,
        (true, Intent::MaintenanceHold) => Intent::Enabled,
        _ => return Err(NativeError::BackgroundServiceOff),
    };
    preflight()?;
    let observed = registration()?;
    if resume {
        enabled_registration(observed)?;
    } else if observed != Registration::Enabled {
        return Err(NativeError::RegistrationFailed);
    }
    control.write(next)?;
    issue()
}

async fn wait_for_ready(account: &Account) -> Result<(), NativeError> {
    #[derive(Deserialize)]
    struct Health {
        status: String,
        database: String,
    }
    let client = tauri_plugin_http::reqwest::Client::builder()
        .no_proxy()
        .redirect(tauri_plugin_http::reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(1))
        .build()
        .map_err(|_| NativeError::Internal)?;
    let url = format!("{}/health", origin());
    wait_for_ready_with(account, || async {
        if let Some(secret) = keychain::local_access_secret()? {
            if let Ok(response) = client.get(&url).bearer_auth(secret).send().await {
                if response.status().is_success() {
                    if let Ok(body) = response.text().await {
                        if let Ok(health) = serde_json::from_str::<Health>(&body) {
                            return Ok(health.status == "ready" && health.database == "ok");
                        }
                    }
                } else if response.status() == 401 || response.status() == 403 {
                    return Err(NativeError::InvalidCredential);
                }
            }
        }
        Ok(false)
    })
    .await
}

async fn wait_for_ready_with<F>(
    account: &Account,
    mut probe: impl FnMut() -> F,
) -> Result<(), NativeError>
where
    F: std::future::Future<Output = Result<bool, NativeError>>,
{
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if account.read()? != Intent::Enabled {
            return Err(NativeError::BackgroundServiceOff);
        }
        check_preparation(account)?;
        let result = probe().await;
        // A refusal produced during the probe is terminal even at the deadline.
        check_preparation(account)?;
        if result? && account.read()? == Intent::Enabled {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(NativeError::ReadinessDeadline);
        }
        thread::sleep(Duration::from_millis(200));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reconciles_both_unregistered_statuses_without_hiding_failures() {
        for raw in [0, 3] {
            account_test(|account, control| {
                let observed = std::cell::Cell::new(raw);
                let status = || registration_status(observed.get());
                let no_dev = || Ok(());
                assert_eq!(
                    status_with(account, no_dev, status),
                    Ok(Lifecycle::NeedsRegistration)
                );
                assert_eq!(
                    status_with(account, || Err(NativeError::DevAgentPresent), status),
                    Err(NativeError::DevAgentPresent)
                );
                assert_eq!(
                    reconcile_registration(status, || Ok(true)),
                    Err(NativeError::RegistrationFailed)
                );

                start_control(account, control, status, || {
                    enabled_registration(reconcile_registration(status, || {
                        observed.set(1);
                        Ok(false) // verified concurrent registration
                    })?)
                })
                .unwrap();

                observed.set(raw);
                remove_control(control, status, || panic!("unregistered"), || Ok(())).unwrap();
                setup_control(
                    control,
                    || {
                        reconcile_registration(status, || {
                            observed.set(2);
                            Ok(true)
                        })
                    },
                    || panic!("pending approval"),
                )
                .unwrap();
                assert_eq!(
                    status_with(account, no_dev, status),
                    Ok(Lifecycle::ApprovalRequired)
                );
                remove_control(
                    control,
                    status,
                    || {
                        observed.set(raw);
                        Ok(false)
                    },
                    || Ok(()),
                )
                .unwrap();

                control.write(Intent::MaintenanceHold).unwrap();
                for (after, error) in [
                    (raw, NativeError::RegistrationFailed),
                    (2, NativeError::ApprovalRequired),
                ] {
                    observed.set(raw);
                    assert_eq!(
                        maintenance_control(
                            control,
                            true,
                            || reconcile_registration(status, || {
                                assert_eq!(account.read(), Ok(Intent::MaintenanceHold));
                                observed.set(after);
                                Ok(true)
                            }),
                            no_dev,
                            || panic!("not enabled")
                        ),
                        Err(error)
                    );
                    assert_eq!(account.read(), Ok(Intent::MaintenanceHold));
                }
                observed.set(raw);
                assert_eq!(
                    maintenance_control(
                        control,
                        true,
                        || reconcile_registration(status, || {
                            assert_eq!(account.read(), Ok(Intent::MaintenanceHold));
                            observed.set(1);
                            Ok(true)
                        }),
                        no_dev,
                        || {
                            assert_eq!(account.read(), Ok(Intent::Enabled));
                            Err(NativeError::SupervisorUnavailable)
                        }
                    ),
                    Err(NativeError::SupervisorUnavailable)
                );
                assert_eq!(account.read(), Ok(Intent::Enabled));
                observed.set(4);
                assert_eq!(
                    status_with(account, no_dev, status),
                    Err(NativeError::RegistrationFailed)
                );
            });
        }
    }

    #[test]
    fn verifies_launchd_transition_and_ignores_nested_pid_fields() {
        assert_eq!(
            inspect_job(b"\tstate = running\n\tpid = 24601\n"),
            Ok(Job::Running)
        );
        assert_eq!(
            inspect_job(b"\tstate = not running\n\t\tpid = 24601\n"),
            Ok(Job::Stopped)
        );
        assert_eq!(
            inspect_job(b"\tstate = spawn scheduled\n"),
            Ok(Job::Transitioning)
        );
        assert_eq!(inspect_job(b""), Err(NativeError::SupervisorUnavailable));
    }

    fn account_test(run: impl FnOnce(&Account, &Control<'_>)) {
        // Tests run in parallel in one process, and the macOS clock ticks in
        // microseconds: a timestamp alone gave two tests the same folder, and
        // the first to finish deleted it under the other.
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let name = format!(
            "accomplice-lifecycle-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        let folder = std::env::temp_dir().join(name);
        let account = Account::fixture(folder.clone());
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(folder);
        let control = account.lock().unwrap();
        run(&account, &control);
    }

    #[test]
    fn installed_start_and_replacement_refuse_before_issuing_a_supervisor_command() {
        account_test(|account, control| {
            account.latch_preparation_for_test();
            for intent in [Intent::Enabled, Intent::MaintenanceHold] {
                control.write(intent).unwrap();
                assert_eq!(
                    start_control(
                        account,
                        control,
                        || Ok(Registration::Enabled),
                        || panic!("latched start must not kickstart")
                    ),
                    Err(NativeError::PreparationRequired)
                );
            }
            assert_eq!(
                maintenance_control(
                    control,
                    true,
                    || Ok(Registration::Enabled),
                    || check_preparation(account),
                    || panic!("latched replacement must not kickstart"),
                ),
                Err(NativeError::PreparationRequired)
            );
            assert_eq!(account.read(), Ok(Intent::MaintenanceHold));
        });
    }

    #[test]
    fn readiness_returns_typed_refusal_on_the_poll_that_observes_the_blocker() {
        account_test(|account, control| {
            control.write(Intent::Enabled).unwrap();
            let probes = std::cell::Cell::new(0);
            assert_eq!(
                tauri::async_runtime::block_on(wait_for_ready_with(account, || {
                    probes.set(probes.get() + 1);
                    assert_eq!(probes.get(), 1);
                    account.latch_preparation_for_test();
                    std::future::ready(Ok(false))
                })),
                Err(NativeError::PreparationRequired)
            );
            assert_eq!(probes.get(), 1);
        });
    }

    #[test]
    fn off_intent_precedes_removal_and_success_requires_unload_and_absence() {
        account_test(|account, control| {
            let status = std::cell::Cell::new(Registration::Enabled);
            assert_eq!(
                remove_control(
                    control,
                    || Ok(status.get()),
                    || {
                        assert_eq!(account.read(), Ok(Intent::RemovalPending));
                        status.set(Registration::Absent);
                        Ok(true)
                    },
                    || Err(NativeError::SupervisorDeadline)
                ),
                Err(NativeError::SupervisorDeadline)
            );
            assert_eq!(account.read(), Ok(Intent::RemovalPending));
            assert!(require_enabled(control).is_err());
            remove_control(
                control,
                || Ok(status.get()),
                || panic!("already unregistered"),
                || Ok(()),
            )
            .unwrap();
            assert_eq!(account.read(), Ok(Intent::Removed));
        });
    }

    #[test]
    fn failed_setup_remains_off_until_explicit_retry_and_approval_waits() {
        account_test(|account, control| {
            control.write(Intent::Removed).unwrap();
            assert_eq!(
                setup_control(
                    control,
                    || {
                        assert_eq!(account.read(), Ok(Intent::SetupPending));
                        Err(NativeError::RegistrationFailed)
                    },
                    || panic!("registration failed")
                ),
                Err(NativeError::RegistrationFailed)
            );
            assert_eq!(account.read(), Ok(Intent::SetupPending));
            assert!(require_enabled(control).is_err());
            setup_control(
                control,
                || Ok(Registration::RequiresApproval),
                || panic!("approval required"),
            )
            .unwrap();
            assert_eq!(account.read(), Ok(Intent::Enabled));
        });
    }

    #[test]
    fn maintenance_keeps_a_failed_stop_held_and_cannot_clear_an_opt_out() {
        account_test(|account, control| {
            assert_eq!(
                maintenance_control(
                    control,
                    false,
                    || Ok(Registration::Enabled),
                    || Ok(()),
                    || {
                        assert_eq!(account.read(), Ok(Intent::MaintenanceHold));
                        Err(NativeError::SupervisorDeadline)
                    }
                ),
                Err(NativeError::SupervisorDeadline)
            );
            assert!(require_enabled(control).is_err());
            assert_eq!(
                maintenance_control(
                    control,
                    true,
                    || Ok(Registration::Absent),
                    || Ok(()),
                    || panic!("missing registration")
                ),
                Err(NativeError::RegistrationFailed)
            );
            assert_eq!(account.read(), Ok(Intent::MaintenanceHold));
            maintenance_control(
                control,
                true,
                || Ok(Registration::Enabled),
                || Ok(()),
                || {
                    assert_eq!(account.read(), Ok(Intent::Enabled));
                    Ok(())
                },
            )
            .unwrap();
            for intent in [
                Intent::RemovalPending,
                Intent::Removed,
                Intent::SetupPending,
            ] {
                control.write(intent).unwrap();
                for resume in [false, true] {
                    assert_eq!(
                        maintenance_control(
                            control,
                            resume,
                            || Ok(Registration::Enabled),
                            || panic!("off intent"),
                            || panic!("off intent")
                        ),
                        Err(NativeError::BackgroundServiceOff)
                    );
                    assert_eq!(account.read(), Ok(intent));
                }
            }
        });
    }
}
