use super::*;
use accomplice_release_feed::Image;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
};

const OLD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NEW: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const BYTES: &[u8] = b"disposable image";
const FIRST: &str = "1.0.1";

type Hook<'a> = RefCell<Option<Box<dyn FnOnce() + 'a>>>;

struct FakeMac<'a> {
    base: PathBuf,
    uid: u32,
    trust: Trust,
    key: minisign::KeyPair,
    feed: RefCell<Vec<u8>>,
    feed_available: Cell<bool>,
    bytes: Cell<&'static [u8]>,
    now: Cell<SystemTime>,
    version: Cell<&'static str>,
    identity: Cell<&'static str>,
    ready: Cell<bool>,
    trusted_app: Cell<bool>,
    pending: Cell<bool>,
    terminal: Cell<bool>,
    journal: RefCell<Option<maintenance::Transaction>>,
    feeds: Cell<usize>,
    downloads: Cell<usize>,
    inspected: Cell<usize>,
    handoffs: Cell<usize>,
    late_checks: Cell<usize>,
    on_feed: Hook<'a>,
    /// Half the image has been written.
    on_download: Hook<'a>,
    on_inspect: Hook<'a>,
    /// The last question before the attempt is committed.
    on_verify: Hook<'a>,
    on_handoff: Hook<'a>,
    /// A downloaded attempt has failed, and the old app is being checked.
    on_failure: Hook<'a>,
}

impl FakeMac<'_> {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("accomplice-update-test-{}", uuid()));
        let uid = unsafe { libc::geteuid() };
        assert!(private_dir(&base, uid).is_some());
        let key = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
        let trust = Trust {
            updater_public_key: STANDARD.encode(key.pk.to_box().unwrap().to_string()),
            signing_leaf: OLD.into(),
            helper_url: "https://example.invalid/helper".into(),
            helper_sha256: "c".repeat(64),
            helper_generation: 1,
            node_cdhash: None,
        };
        let mac = Self {
            base,
            uid,
            trust,
            key,
            feed: RefCell::default(),
            feed_available: Cell::new(true),
            bytes: Cell::new(BYTES),
            now: Cell::new(SystemTime::UNIX_EPOCH),
            version: Cell::new("1.0.0"),
            identity: Cell::new(OLD),
            ready: Cell::new(true),
            trusted_app: Cell::new(true),
            pending: Cell::new(false),
            terminal: Cell::new(false),
            journal: RefCell::default(),
            feeds: Cell::default(),
            downloads: Cell::default(),
            inspected: Cell::default(),
            handoffs: Cell::default(),
            late_checks: Cell::default(),
            on_feed: RefCell::default(),
            on_download: RefCell::default(),
            on_inspect: RefCell::default(),
            on_verify: RefCell::default(),
            on_handoff: RefCell::default(),
            on_failure: RefCell::default(),
        };
        mac.offer(FIRST, BYTES, BYTES);
        mac
    }

    fn sign(&self, bytes: &[u8]) -> String {
        STANDARD.encode(
            minisign::sign(Some(&self.key.pk), &self.key.sk, bytes, None, None)
                .unwrap()
                .to_string(),
        )
    }

    fn offer(&self, version: &str, image: &[u8], signed_image: &[u8]) {
        let manifest = Manifest {
            format: 1,
            version: version.into(),
            tag: format!("v{version}"),
            commit: "d".repeat(40),
            target: "darwin-arm64".into(),
            minimum_os: "14.0".into(),
            helper_sha256: self.trust.helper_sha256.clone(),
            image: Image {
                name: IMAGE.into(),
                length: image.len() as u64,
                sha256: digest(image).unwrap(),
                signature: self.sign(signed_image),
            },
            notes: vec![Notes {
                version: version.into(),
                date: "2000-01-03".into(),
                bullets: vec!["Made-up release notes.".into()],
            }],
            omitted_through: None,
        };
        let payload = serde_json::to_vec(&manifest).unwrap();
        self.feed.replace(
            serde_json::to_vec(&serde_json::json!({
                "payload": STANDARD.encode(&payload),
                "signature": self.sign(&payload),
            }))
            .unwrap(),
        );
    }

    fn poll(&self, state: &Updater, consent: Option<&str>) -> Display {
        poll_with(
            state,
            consent,
            self,
            &self.trust,
            Installation {
                base: &self.base,
                uid: self.uid,
                version: self.version.get(),
            },
            || self.now.get(),
        )
        .expect("fixture can check for updates")
    }

    fn dir(&self) -> PathBuf {
        self.base.join("in-app-update")
    }

    fn discover(&self, state: &Updater, target: &str) -> String {
        let display = self.poll(state, None);
        let Display::Available { id, version, .. } = display else {
            panic!("expected an offer for {target}, got {display:?}");
        };
        assert_eq!(version, target);
        id
    }

    fn attempt(&self) -> Attempt {
        read(&self.dir(), "attempt.json", self.uid).unwrap()
    }
}

fn fire(hook: &Hook<'_>) {
    if let Some(run) = hook.take() {
        run();
    }
}

impl Drop for FakeMac<'_> {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.base).unwrap();
    }
}

impl UpdateHost for FakeMac<'_> {
    fn request(
        &self,
        url: &Url,
        limit: u64,
        _: &Path,
        body: &mut dyn Write,
        flight: &Flight,
    ) -> Result<(), Reason> {
        assert!(trusted_url(url));
        if url.path().ends_with("/latest/download/update.json") {
            self.feeds.set(self.feeds.get() + 1);
            fire(&self.on_feed);
            if flight.canceled() || !self.feed_available.get() {
                return Err(Reason::Download);
            }
            copy_bounded(self.feed.borrow().as_slice(), body, limit)?;
        } else {
            assert!(url.path().ends_with(&format!("/{IMAGE}")));
            self.downloads.set(self.downloads.get() + 1);
            let (first, rest) = self.bytes.get().split_at(self.bytes.get().len() / 2);
            let copied = copy_bounded(first, body, limit)?;
            fire(&self.on_download);
            copy_bounded(rest, body, limit - copied)?;
        }
        Ok(())
    }
    fn os_supported(&self) -> bool {
        true
    }
    fn pending(&self) -> Option<bool> {
        Some(self.pending.get())
    }
    fn terminal_active(&self) -> bool {
        self.terminal.get()
    }
    fn transaction(&self) -> Option<maintenance::Transaction> {
        self.journal.borrow().clone()
    }
    fn installed_hash(&self) -> Option<String> {
        Some(self.identity.get().into())
    }
    fn verify_installed(&self, _: &Trust) -> bool {
        fire(&self.on_verify);
        self.trusted_app.get()
    }
    fn ready(&self) -> bool {
        if self.downloads.get() > 0 {
            fire(&self.on_failure);
        }
        self.ready.get()
    }
    fn inspect_image(&self, dir: &Path, _: &Offer, _: &Trust, _: &Flight) -> Result<String, Stop> {
        self.inspected.set(self.inspected.get() + 1);
        fire(&self.on_inspect);
        assert_eq!(fs::read(dir.join(IMAGE)).unwrap(), BYTES);
        Ok(NEW.into())
    }
    fn handoff(&self, dir: &Path, attempt: &Attempt, _: &mut Lease) -> Result<(), Reason> {
        self.handoffs.set(self.handoffs.get() + 1);
        fire(&self.on_handoff);
        assert_eq!(dir, self.dir());
        assert_eq!(fs::read(dir.join(IMAGE)).unwrap(), BYTES);
        assert_eq!(attempt.installed_hash, OLD);
        assert_eq!(attempt.candidate_hash, NEW);
        assert_eq!(self.attempt().attempt_id, attempt.attempt_id);
        Ok(())
    }
    fn late_check(&self, dir: &Path, _: &Attempt, _: &Lease) {
        assert!(lock(&dir.join("lease"), self.uid).unwrap().is_none());
        self.late_checks.set(self.late_checks.get() + 1);
    }
}

#[test]
fn dropping_an_untransferred_lease_unlocks_even_with_an_inherited_descriptor() {
    let mac = FakeMac::new();
    let path = mac.base.join("lease");
    let lease = lock(&path, mac.uid).unwrap().unwrap();
    let inherited = lease.file.try_clone().unwrap();
    assert!(lock(&path, mac.uid).unwrap().is_none());
    drop(lease);
    assert!(lock(&path, mac.uid).unwrap().is_some());
    drop(inherited);
}

#[test]
fn overlapping_background_check_is_busy_without_another_feed_request() {
    let updater = Updater::default();
    let second = FakeMac::new();
    let mac = FakeMac::new();
    mac.on_feed.replace(Some(Box::new(|| {
        assert!(matches!(second.poll(&updater, None), Display::Busy));
    })));
    mac.discover(&updater, FIRST);
    mac.discover(&updater, FIRST);
    assert_eq!(mac.feeds.get(), 1);
    assert_eq!(second.feeds.get(), 0);
    mac.now.set(mac.now.get() + CHECK_INTERVAL);
    mac.discover(&updater, FIRST);
    assert_eq!(mac.feeds.get(), 2);
}

#[test]
fn network_failure_retries_in_fifteen_minutes_without_losing_an_offer() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    mac.feed_available.set(false);
    assert!(matches!(mac.poll(&updater, None), Display::None));
    let tick = Duration::from_secs(1);
    mac.now.set(mac.now.get() + CHECK_RETRY - tick);
    assert!(matches!(mac.poll(&updater, None), Display::None));
    assert_eq!(mac.feeds.get(), 1);
    mac.now.set(mac.now.get() + tick);
    mac.feed_available.set(true);
    let offer = mac.discover(&updater, FIRST);
    assert_eq!(mac.feeds.get(), 2);

    mac.feed_available.set(false);
    mac.now.set(mac.now.get() + CHECK_INTERVAL - tick);
    assert_eq!(mac.discover(&updater, FIRST), offer);
    assert_eq!(mac.feeds.get(), 2);
    mac.now.set(mac.now.get() + tick);
    assert_eq!(mac.discover(&updater, FIRST), offer);
    assert_eq!(mac.feeds.get(), 3);
    mac.now.set(mac.now.get() + CHECK_RETRY);
    mac.feed_available.set(true);
    mac.offer("1.0.2", BYTES, BYTES);
    mac.discover(&updater, "1.0.2");
    assert_eq!(mac.feeds.get(), 4);
}

#[test]
fn equal_versions_and_invalid_feed_signatures_do_not_create_offers() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    mac.offer(mac.version.get(), BYTES, BYTES);
    assert!(matches!(mac.poll(&updater, None), Display::None));
    mac.now.set(mac.now.get() + CHECK_INTERVAL);
    mac.offer(FIRST, BYTES, BYTES);
    let mut envelope: serde_json::Value = serde_json::from_slice(&mac.feed.borrow()).unwrap();
    envelope["signature"] = mac.sign(b"not this manifest").into();
    let signed = mac.feed.replace(serde_json::to_vec(&envelope).unwrap());
    assert!(matches!(mac.poll(&updater, None), Display::None));
    mac.now.set(mac.now.get() + CHECK_RETRY);
    let invalid = mac.feed.replace(signed);
    let id = mac.discover(&updater, FIRST);
    mac.now.set(mac.now.get() + CHECK_INTERVAL);
    mac.feed.replace(invalid);
    assert_eq!(mac.discover(&updater, FIRST), id);
    assert_eq!(mac.downloads.get(), 0);
}

#[test]
fn bad_download_and_bad_image_signature_do_not_reach_the_mac() {
    for (downloaded, signed, reason) in [
        (b"oversized fake image".as_slice(), BYTES, Reason::Download),
        (
            b"wrong signature".as_slice(),
            b"different".as_slice(),
            Reason::Verification,
        ),
    ] {
        let updater = Updater::default();
        let mac = FakeMac::new();
        if matches!(reason, Reason::Verification) {
            mac.offer(FIRST, downloaded, signed);
        }
        mac.bytes.set(downloaded);
        let id = mac.discover(&updater, FIRST);
        assert!(matches!(
            mac.poll(&updater, Some(&id)),
            Display::Failed { reason: found, .. } if found == reason
        ));
        assert_eq!(mac.downloads.get(), 1);
        assert_eq!(mac.inspected.get(), 0);
        assert_eq!(mac.handoffs.get(), 0);
        assert!(!mac.dir().join(IMAGE).exists());
    }
}

#[test]
fn consent_refuses_changed_asset_and_requires_new_choice_for_new_version() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let first = mac.discover(&updater, FIRST);
    mac.offer(FIRST, b"different image", b"different image");
    assert!(matches!(
        mac.poll(&updater, Some(&first)),
        Display::Failed {
            reason: Reason::Verification,
            ..
        }
    ));
    assert_eq!(mac.downloads.get(), 0);

    mac.offer("1.0.2", BYTES, BYTES);
    let Display::Available {
        id: newer, version, ..
    } = mac.poll(&updater, Some(&first))
    else {
        panic!("the new release must wait for consent");
    };
    assert_eq!(version, "1.0.2");
    assert_ne!(first, newer);
    assert!(matches!(
        mac.poll(&updater, Some(&first)),
        Display::Available { .. }
    ));
    assert_eq!(mac.downloads.get(), 0);
    assert_eq!(mac.handoffs.get(), 0);

    assert!(matches!(
        mac.poll(&updater, Some(&newer)),
        Display::Preparing { .. }
    ));
    let _coordinator = lock(&mac.dir().join("lease"), mac.uid).unwrap().unwrap();
    assert!(matches!(
        mac.poll(&updater, Some(&newer)),
        Display::Preparing { .. }
    ));
    assert_eq!(mac.downloads.get(), 1);
    assert_eq!(mac.inspected.get(), 1);
    assert_eq!(mac.handoffs.get(), 1);
    assert_eq!(mac.attempt().offer_id, newer);
}

#[test]
fn saved_failure_requires_the_exact_offer_and_ready_original_app() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    mac.bytes.set(b"tampered");
    let Display::Failed { attempt_id, .. } = mac.poll(&updater, Some(&id)) else {
        panic!("expected the failed download to be recorded");
    };
    assert!(matches!(
        mac.poll(&Updater::default(), None),
        Display::Failed { id: shown_id, attempt_id: shown_attempt, .. }
            if shown_id == id && shown_attempt == attempt_id
    ));
    mac.ready.set(false);
    assert!(matches!(
        mac.poll(&Updater::default(), None),
        Display::HandedOff
    ));
    mac.ready.set(true);
    mac.offer(FIRST, b"different image", b"different image");
    assert!(matches!(mac.poll(&Updater::default(), None), Display::None));
    mac.offer("1.0.2", BYTES, BYTES);
    mac.discover(&Updater::default(), "1.0.2");
    assert!(!mac.dir().join("result.json").exists());
}

#[test]
fn missing_result_remains_unknown_but_a_ready_pair_can_discover_again() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Preparing { .. }
    ));
    assert!(!mac.dir().join("result.json").exists());
    // No result or journal: the coordinator quit before it could report.
    mac.offer("1.0.2", BYTES, BYTES);
    mac.ready.set(false);
    assert!(matches!(mac.poll(&updater, None), Display::HandedOff));
    mac.ready.set(true);
    mac.terminal.set(true);
    assert!(matches!(mac.poll(&updater, None), Display::HandedOff));
    assert_eq!(mac.feeds.get(), 2);
    mac.terminal.set(false);
    mac.discover(&updater, "1.0.2");
    assert!(!mac.dir().join("attempt.json").exists());
}

#[test]
fn a_terminal_install_supersedes_a_saved_download_failure() {
    for version in [FIRST, "1.0.2"] {
        let mac = FakeMac::new();
        let updater = Updater::default();
        let id = mac.discover(&updater, FIRST);
        mac.bytes.set(b"tampered");
        assert!(matches!(
            mac.poll(&updater, Some(&id)),
            Display::Failed { .. }
        ));
        assert!(mac.attempt().candidate_hash.is_empty());
        mac.version.set(version);
        mac.identity.set(NEW);
        mac.offer("1.0.3", BYTES, BYTES);
        mac.discover(&updater, "1.0.3");
        assert!(!mac.dir().join("attempt.json").exists());
        assert!(!mac.dir().join("result.json").exists());
    }
}

#[test]
fn a_finished_start_that_was_undone_does_not_keep_the_old_pair_blocked() {
    let mac = FakeMac::new();
    let updater = Updater::default();
    let id = mac.discover(&updater, FIRST);
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Preparing { .. }
    ));
    let finished = mac.base.join("transactions").join(mac.attempt().attempt_id);
    fs::create_dir_all(&finished).unwrap();
    record(
        &finished,
        "finished.json",
        &serde_json::json!({
            "id": mac.attempt().attempt_id,
            "command": "update",
            "phase": "start",
            "version": FIRST,
        }),
    )
    .unwrap();
    mac.offer("1.0.2", BYTES, BYTES);
    mac.discover(&Updater::default(), "1.0.2");
    assert!(!mac.dir().join("attempt.json").exists());
}

#[test]
fn unreadable_attempt_is_retired_without_claiming_an_outcome() {
    for directory in [false, true] {
        let mac = FakeMac::new();
        let updater = Updater::default();
        mac.discover(&updater, FIRST);
        let path = mac.dir().join("attempt.json");
        if directory {
            fs::create_dir(&path).unwrap();
            fs::write(path.join("unexpected"), b"not a receipt").unwrap();
        } else {
            fs::write(&path, b"not a receipt").unwrap();
        }
        mac.offer("1.0.2", BYTES, BYTES);
        mac.discover(&updater, "1.0.2");
        assert!(!path.exists());
    }
}

#[test]
fn only_a_leased_attempt_reports_progress_after_a_window_reload() {
    let second = FakeMac::new();
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    let window = Updater::default();
    mac.on_feed.replace(Some(Box::new(|| {
        assert!(matches!(
            second.poll(&updater, None),
            Display::Preparing { .. }
        ));
        assert!(matches!(
            second.poll(&updater, Some("second-consent")),
            Display::Preparing { .. }
        ));
    })));
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Preparing { .. }
    ));
    let attempt = mac.attempt();
    let lease = lock(&mac.dir().join("lease"), mac.uid).unwrap().unwrap();
    assert!(matches!(mac.poll(&window, None), Display::Preparing { .. }));
    mac.pending.set(true);
    mac.journal.replace(Some(maintenance::Transaction {
        id: attempt.attempt_id,
        command: "update".into(),
        phase: "drain".into(),
        version: FIRST.into(),
        old_hash: OLD.into(),
        target_hash: NEW.into(),
        source: "-".into(),
        live_data: "folder".into(),
        staged_data: "-".into(),
    }));
    assert!(matches!(mac.poll(&window, None), Display::Preparing { .. }));
    drop(lease);
    assert!(matches!(mac.poll(&window, None), Display::HandedOff));
    assert_eq!(mac.handoffs.get(), 1);
}

#[test]
fn a_late_check_runs_once_only_for_the_matching_healthy_new_version() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Preparing { .. }
    ));
    let attempt = mac.attempt();
    mac.pending.set(true);
    let journal = |id: &str, phase: &str| maintenance::Transaction {
        id: id.into(),
        command: "update".into(),
        phase: phase.into(),
        version: FIRST.into(),
        old_hash: OLD.into(),
        target_hash: NEW.into(),
        source: "-".into(),
        live_data: "folder".into(),
        staged_data: "-".into(),
    };
    mac.journal
        .replace(Some(journal(&attempt.attempt_id, "start")));
    let pending = || assert!(matches!(mac.poll(&updater, None), Display::HandedOff));
    pending(); // still running the old version
    mac.version.set(FIRST);
    pending(); // the canonical hash is still old
    mac.identity.set(NEW);
    mac.ready.set(false);
    pending();
    mac.ready.set(true);
    mac.terminal.set(true);
    pending();
    mac.terminal.set(false);
    mac.journal.replace(Some(journal("unrelated", "start")));
    pending();
    mac.journal
        .replace(Some(journal(&attempt.attempt_id, "exchange")));
    pending();
    mac.journal
        .replace(Some(journal(&attempt.attempt_id, "start")));
    mac.trusted_app.set(false);
    pending();
    assert_eq!(mac.late_checks.get(), 0);
    mac.trusted_app.set(true);
    pending();
    pending();
    assert_eq!(mac.late_checks.get(), 1);
    mac.pending.set(false);
    mac.offer("1.0.2", BYTES, BYTES);
    mac.discover(&updater, "1.0.2");
    assert!(!mac.dir().join("attempt.json").exists());
}

#[test]
fn a_late_abort_checks_only_the_matching_ready_old_pair_without_a_coordinator() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Preparing { .. }
    ));
    mac.pending.set(true);
    mac.journal.replace(Some(maintenance::Transaction {
        id: mac.attempt().attempt_id,
        command: "update".into(),
        phase: "abort".into(),
        version: FIRST.into(),
        old_hash: OLD.into(),
        target_hash: NEW.into(),
        source: "-".into(),
        live_data: "folder".into(),
        staged_data: "-".into(),
    }));
    let lease = lock(&mac.dir().join("lease"), mac.uid).unwrap().unwrap();
    assert!(matches!(
        mac.poll(&updater, None),
        Display::Preparing { .. }
    ));
    drop(lease);
    let pending = || assert!(matches!(mac.poll(&updater, None), Display::HandedOff));
    mac.ready.set(false);
    pending();
    mac.ready.set(true);
    mac.identity.set(NEW);
    pending();
    assert_eq!(mac.late_checks.get(), 0);
    mac.identity.set(OLD);
    pending();
    pending();
    assert_eq!(mac.late_checks.get(), 1);
    assert_eq!(mac.handoffs.get(), 1);
}

fn progress(display: Display) -> (Step, u64, Option<u64>) {
    let Display::Preparing {
        step,
        version,
        received,
        total,
        notes,
        ..
    } = display
    else {
        panic!("expected progress, got {display:?}");
    };
    // Everything a reloaded window needs to draw the box again.
    assert_eq!(version.as_deref(), Some(FIRST));
    assert_eq!(notes.len(), 1);
    (step, received, total)
}

fn nothing_left(mac: &FakeMac<'_>) {
    let left: Vec<_> = fs::read_dir(mac.dir())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(left, ["lease"]);
    // The file stays, but nobody holds it.
    assert!(lock(&mac.dir().join("lease"), mac.uid).unwrap().is_some());
}

#[test]
fn a_running_update_reports_its_step_and_bytes_to_any_window() {
    let window = FakeMac::new();
    let updater = Updater::default();
    let seen = RefCell::new(Vec::new());
    let look = || {
        seen.borrow_mut()
            .push(progress(window.poll(&updater, None)))
    };
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    let size = BYTES.len() as u64;
    mac.on_feed.replace(Some(Box::new(look)));
    mac.on_download.replace(Some(Box::new(look)));
    mac.on_inspect.replace(Some(Box::new(look)));
    mac.on_handoff.replace(Some(Box::new(look)));
    let last = progress(mac.poll(&updater, Some(&id)));
    let total = Some(size);
    assert_eq!(
        *seen.borrow(),
        [
            (Step::Downloading, 0, total),
            (Step::Downloading, size / 2, total),
            (Step::Checking, size, total),
            (Step::Installing, size, total),
        ]
    );
    assert_eq!(last, (Step::Installing, size, total));

    // The installer has it now. A reload and a reopened app both say so.
    let _coordinator = lock(&mac.dir().join("lease"), mac.uid).unwrap().unwrap();
    assert_eq!(
        progress(mac.poll(&updater, None)),
        (Step::Installing, size, total)
    );
    assert!(matches!(
        mac.poll(&Updater::default(), None),
        Display::Preparing { step: Step::Installing, version: Some(version), total: None, .. }
            if version == FIRST
    ));
}

#[test]
fn canceling_leaves_nothing_behind_and_the_update_can_start_again() {
    for stage in ["feed", "download", "check", "last moment"] {
        let window = FakeMac::new();
        let updater = Updater::default();
        let mac = FakeMac::new();
        let id = mac.discover(&updater, FIRST);
        let hook = match stage {
            "feed" => &mac.on_feed,
            "download" => &mac.on_download,
            "check" => &mac.on_inspect,
            _ => &mac.on_verify,
        };
        hook.replace(Some(Box::new(|| {
            assert!(updater.flight.cancel(), "{stage}");
            assert!(updater.flight.cancel(), "a second click still says yes");
            assert_eq!(
                progress(window.poll(&updater, None)).0,
                Step::Canceling,
                "{stage}"
            );
        })));
        let after = mac.poll(&updater, Some(&id));
        assert!(
            matches!(&after, Display::Available { id: again, .. } if *again == id),
            "{stage}: {after:?}"
        );
        assert_eq!(mac.handoffs.get(), 0, "{stage}");
        nothing_left(&mac);
        // Nothing is running, so there is nothing to cancel.
        assert!(!updater.flight.cancel());
        // Neither this window nor a restarted app calls it a failure.
        mac.discover(&updater, FIRST);
        mac.discover(&Updater::default(), FIRST);

        assert_eq!(
            progress(mac.poll(&updater, Some(&id))).0,
            Step::Installing,
            "{stage}"
        );
        assert_eq!(mac.handoffs.get(), 1, "{stage}");
        assert_eq!(mac.attempt().candidate_hash, NEW);
    }
}

#[test]
fn canceling_a_retry_does_not_bring_back_the_earlier_failure() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    mac.bytes.set(b"tampered");
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Failed { .. }
    ));
    // The transfer also fails. Cancel still decides what to say.
    mac.on_download.replace(Some(Box::new(|| {
        assert!(updater.flight.cancel());
    })));
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Available { .. }
    ));
    nothing_left(&mac);
    mac.discover(&Updater::default(), FIRST);
}

#[test]
fn cancel_is_refused_once_the_installer_has_the_update() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    mac.on_handoff.replace(Some(Box::new(|| {
        assert!(!updater.flight.cancel());
    })));
    assert_eq!(progress(mac.poll(&updater, Some(&id))).0, Step::Installing);
    assert!(!updater.flight.cancel());
    assert_eq!(mac.handoffs.get(), 1);
    assert_eq!(mac.attempt().candidate_hash, NEW);
    assert!(mac.dir().join(IMAGE).exists());
}

#[test]
fn cancel_and_handoff_at_the_same_moment_have_exactly_one_winner() {
    let flight = Flight::default();
    let start = std::sync::Barrier::new(2);
    let rounds = 5_000;
    let wins = std::thread::scope(|scope| {
        let cancel = scope.spawn(|| {
            (0..rounds)
                .map(|_| {
                    start.wait();
                    let won = flight.cancel();
                    start.wait();
                    won
                })
                .collect::<Vec<_>>()
        });
        let handoff: Vec<_> = (0..rounds)
            .map(|_| {
                flight.phase.store(CHECKING, Ordering::SeqCst);
                start.wait();
                let won = flight.advance(CHECKING, COMMITTED).is_ok();
                start.wait();
                assert_eq!(flight.canceled(), !won);
                won
            })
            .collect();
        cancel
            .join()
            .unwrap()
            .into_iter()
            .zip(handoff)
            .collect::<Vec<_>>()
    });
    assert!(wins.iter().all(|(cancel, handoff)| cancel != handoff));
}

#[test]
fn cancel_is_refused_once_the_update_has_failed() {
    let updater = Updater::default();
    let asked = Cell::new(false);
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    mac.bytes.set(b"tampered");
    mac.on_failure.replace(Some(Box::new(|| {
        asked.set(true);
        assert!(!updater.flight.cancel());
    })));
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Failed { .. }
    ));
    assert!(asked.get());
}

#[test]
fn an_accepted_cancel_wins_over_a_last_check_that_also_fails() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    let id = mac.discover(&updater, FIRST);
    mac.trusted_app.set(false);
    mac.on_verify.replace(Some(Box::new(|| {
        assert!(updater.flight.cancel());
    })));
    assert!(matches!(
        mac.poll(&updater, Some(&id)),
        Display::Available { .. }
    ));
    nothing_left(&mac);
}

#[test]
fn cancel_also_stops_the_background_check_that_consent_waits_for() {
    let updater = Updater::default();
    let mac = FakeMac::new();
    mac.on_feed.replace(Some(Box::new(|| {
        updater.flight.begin();
        assert!(updater.flight.cancel());
    })));
    assert!(matches!(mac.poll(&updater, None), Display::None));
}
