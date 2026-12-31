use std::{
    io::Read,
    process::{Command, Stdio},
    sync::{Arc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

use crate::local_service_settings::DEV_AGENT_LABEL;

use super::NativeError;

type StartResult = Result<(), NativeError>;
type Attempt = Arc<OnceLock<StartResult>>;

#[derive(Default)]
pub struct Starts(Mutex<Option<Attempt>>);

impl Starts {
    fn begin(&self) -> Attempt {
        self.0
            .lock()
            .unwrap()
            .get_or_insert_with(Attempt::default)
            .clone()
    }

    fn finish(&self, attempt: &Attempt) {
        let mut current = self.0.lock().unwrap();
        if current
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, attempt))
        {
            *current = None;
        }
    }

    pub fn run(&self, do_start: impl FnOnce() -> StartResult) -> StartResult {
        let attempt = self.begin();
        let result = *attempt.get_or_init(do_start);
        self.finish(&attempt);
        result
    }
}

#[derive(Debug)]
struct Reply {
    success: bool,
    stderr: Vec<u8>,
    stdout: Vec<u8>,
}

trait Launchctl {
    fn call(&self, args: &[&str], deadline: Instant) -> Result<Reply, NativeError>;
}

fn start(launchctl: &impl Launchctl, uid: libc::uid_t) -> StartResult {
    let deadline = Instant::now() + Duration::from_secs(3);
    let domain = format!("gui/{uid}");
    let target = format!("{domain}/{DEV_AGENT_LABEL}");

    if launchctl.call(&["kickstart", &target], deadline)?.success {
        return Ok(());
    }
    // A failed kickstart alone is ambiguous. Require launchctl to report
    // that the exact service is absent in an accessible GUI domain.
    let service = launchctl.call(&["print", &target], deadline)?;
    let missing = format!("Could not find service \"{DEV_AGENT_LABEL}\" in domain");
    if !service.success
        && String::from_utf8_lossy(&service.stderr)
            .lines()
            .any(|line| line.starts_with(&missing))
        && launchctl.call(&["print", &domain], deadline)?.success
    {
        return Err(NativeError::NotInstalled);
    }
    Err(NativeError::SupervisorUnavailable)
}

pub(super) fn start_dev(uid: libc::uid_t) -> StartResult {
    start(&SystemLaunchctl, uid)
}
#[cfg(target_os = "macos")]
pub(super) fn launchctl(
    args: &[&str],
    deadline: Instant,
) -> Result<(bool, Vec<u8>, Vec<u8>), NativeError> {
    let Reply {
        success,
        stdout,
        stderr,
    } = SystemLaunchctl.call(args, deadline)?;
    Ok((success, stdout, stderr))
}

#[cfg(target_os = "macos")]
pub(super) fn lsof(args: &[&str], deadline: Instant) -> Result<Vec<u8>, NativeError> {
    let reply = system_call("/usr/sbin/lsof", args, deadline)?;
    if reply.success {
        Ok(reply.stdout)
    } else {
        Err(NativeError::SupervisorUnavailable)
    }
}

#[cfg(target_os = "macos")]
pub(super) fn fixed_call(
    program: &str,
    args: &[&str],
    deadline: Instant,
) -> Result<(bool, Vec<u8>, Vec<u8>), NativeError> {
    let reply = system_call(program, args, deadline)?;
    Ok((reply.success, reply.stdout, reply.stderr))
}

struct SystemLaunchctl;

impl Launchctl for SystemLaunchctl {
    fn call(&self, args: &[&str], deadline: Instant) -> Result<Reply, NativeError> {
        system_call("/bin/launchctl", args, deadline)
    }
}

fn system_call(program: &str, args: &[&str], deadline: Instant) -> Result<Reply, NativeError> {
    if Instant::now() >= deadline {
        return Err(NativeError::SupervisorDeadline);
    }
    let mut child = Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| NativeError::SupervisorUnavailable)?;
    fn collect(output: impl Read + Send + 'static) -> thread::JoinHandle<std::io::Result<Vec<u8>>> {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            output.take(4 * 1024 * 1024).read_to_end(&mut bytes)?;
            Ok(bytes)
        })
    }
    let stdout = collect(child.stdout.take().expect("launchctl stdout is piped"));
    let stderr = collect(child.stderr.take().expect("launchctl stderr is piped"));
    let result = loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break Err(NativeError::SupervisorDeadline);
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status.success()),
            Ok(None) => thread::sleep(Duration::from_millis(10).min(remaining)),
            Err(_) => break Err(NativeError::SupervisorUnavailable),
        }
    };
    if result.is_err() {
        // Kill and reap only the launchctl subprocess, never the service.
        let _ = child.kill();
        let _ = child.wait();
    }
    fn collected(
        reader: thread::JoinHandle<std::io::Result<Vec<u8>>>,
    ) -> Result<Vec<u8>, NativeError> {
        reader
            .join()
            .map_err(|_| NativeError::SupervisorUnavailable)?
            .map_err(|_| NativeError::SupervisorUnavailable)
    }
    Ok(Reply {
        success: result?,
        stderr: collected(stderr)?,
        stdout: collected(stdout)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, collections::VecDeque};

    type Call = (&'static [&'static str], Result<Reply, NativeError>);
    struct FakeLaunchctl(RefCell<VecDeque<Call>>);

    impl Launchctl for FakeLaunchctl {
        fn call(&self, args: &[&str], _deadline: Instant) -> Result<Reply, NativeError> {
            let (expected, result) = self.0.borrow_mut().pop_front().unwrap();
            assert_eq!(args, expected);
            result
        }
    }

    fn reply(success: bool, stderr: &str) -> Result<Reply, NativeError> {
        Ok(Reply {
            success,
            stderr: stderr.as_bytes().to_vec(),
            stdout: Vec::new(),
        })
    }

    const TARGET: &str = "gui/501/com.accomplice.service.dev";
    const START: &[&str] = &["kickstart", TARGET];
    const PRINT: &[&str] = &["print", TARGET];
    const DOMAIN: &[&str] = &["print", "gui/501"];
    const MISSING: &str =
        "Bad request.\nCould not find service \"com.accomplice.service.dev\" in domain gui";

    fn check(calls: Vec<Call>, result: StartResult) {
        let launchctl = FakeLaunchctl(RefCell::new(calls.into()));
        assert_eq!(start(&launchctl, 501), result);
        assert!(launchctl.0.borrow().is_empty());
    }

    #[test]
    fn kickstart_without_forcing_a_restart() {
        check(vec![(START, reply(true, ""))], Ok(()));
    }

    #[test]
    fn distinguishes_missing_registration_from_other_failures() {
        for (answer, result) in [
            (reply(true, ""), NativeError::NotInstalled),
            (
                reply(false, "Unable to inspect domain"),
                NativeError::SupervisorUnavailable,
            ),
        ] {
            check(
                vec![
                    (START, reply(false, MISSING)),
                    (PRINT, reply(false, MISSING)),
                    (DOMAIN, answer),
                ],
                Err(result),
            );
        }
        check(
            vec![(START, reply(false, MISSING)), (PRINT, reply(true, ""))],
            Err(NativeError::SupervisorUnavailable),
        );
        check(
            vec![(START, Err(NativeError::SupervisorDeadline))],
            Err(NativeError::SupervisorDeadline),
        );
    }

    #[test]
    fn overlapping_requests_share_an_attempt_but_retry_does_not() {
        let starts = Starts::default();
        let first = starts.begin();
        let second = starts.begin();
        assert!(Arc::ptr_eq(&first, &second));
        first.set(Err(NativeError::SupervisorDeadline)).unwrap();
        assert_eq!(second.get(), Some(&Err(NativeError::SupervisorDeadline)));
        starts.finish(&first);
        let retry = starts.begin();
        starts.finish(&second);
        assert!(Arc::ptr_eq(&starts.begin(), &retry));
        assert!(retry.get().is_none());
    }
}
