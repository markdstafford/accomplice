//! Fixed installed credential read. Shared with the disposable signing probes.
#[cfg(any(feature = "installed", not(test)))]
use std::{
    io::Read,
    path::Path,
    process::{Command, ExitStatus, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum BearerFailure {
    Unavailable,
    Invalid,
}

#[cfg(any(feature = "installed", not(test)))]
fn child_output(
    command: &mut Command,
    deadline: Instant,
    max_bytes: usize,
) -> Result<(ExitStatus, Vec<u8>), BearerFailure> {
    if Instant::now() >= deadline {
        return Err(BearerFailure::Unavailable);
    }
    let mut child = command
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| BearerFailure::Unavailable)?;
    let stdout = child.stdout.take().expect("child stdout is piped");
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout
            .take(max_bytes as u64 + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes);
        let _ = send.send(result);
    });
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = receive
                    .recv_timeout(remaining)
                    .map_err(|_| BearerFailure::Unavailable)?
                    .map_err(|_| BearerFailure::Unavailable)?;
                return Ok((status, output));
            }
            Ok(None) => thread::sleep(remaining.min(Duration::from_millis(10))),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(BearerFailure::Unavailable)
}

fn bearer_reply(code: Option<i32>, bytes: Vec<u8>) -> Result<Option<String>, BearerFailure> {
    match code {
        Some(3) if bytes.is_empty() => Ok(None),
        Some(4) => Err(BearerFailure::Invalid),
        Some(0) => {
            // Unpadded base64url encoding of exactly 32 bytes. The last
            // character has two unused low bits, which must both be zero.
            if bytes.len() != 43
                || !bytes
                    .iter()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_'))
                || !b"AEIMQUYcgkosw048".contains(&bytes[42])
            {
                return Err(BearerFailure::Invalid);
            }
            String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| BearerFailure::Invalid)
        }
        _ => Err(BearerFailure::Unavailable),
    }
}

#[cfg(any(feature = "installed", not(test)))]
pub(super) fn read_bearer(
    helper: &Path,
    generation: &str,
) -> Result<Option<String>, BearerFailure> {
    let deadline = Instant::now() + Duration::from_secs(4);
    let requirement =
        format!("=identifier \"com.accomplice.service.keychain-helper.v{generation}\"");
    let (signature, _) = child_output(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", "-R", &requirement])
            .arg(helper),
        deadline,
        0,
    )?;
    if !signature.success() {
        return Err(BearerFailure::Unavailable);
    }
    let (status, output) =
        child_output(Command::new(helper).arg("read-local-bearer"), deadline, 43)?;
    bearer_reply(status.code(), output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_only_fixed_bearer_replies() {
        let valid = vec![b'A'; 43];
        assert_eq!(
            bearer_reply(Some(0), valid.clone()),
            Ok(Some("A".repeat(43)))
        );
        assert_eq!(bearer_reply(Some(3), vec![]), Ok(None));
        for code in [None, Some(1), Some(3)] {
            assert_eq!(
                bearer_reply(code, valid.clone()),
                Err(BearerFailure::Unavailable)
            );
        }
        let mut noncanonical = valid;
        noncanonical[42] = b'B';
        assert_eq!(
            bearer_reply(Some(0), noncanonical),
            Err(BearerFailure::Invalid)
        );
        assert_eq!(
            bearer_reply(Some(0), vec![b'A'; 44]),
            Err(BearerFailure::Invalid)
        );
        assert_eq!(bearer_reply(Some(4), vec![]), Err(BearerFailure::Invalid));
    }
}
