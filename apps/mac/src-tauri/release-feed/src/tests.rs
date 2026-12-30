use super::*;

fn fixture() -> (minisign::KeyPair, Trust, Manifest) {
    let key = minisign::KeyPair::generate_unencrypted_keypair().expect("disposable key");
    let trust = Trust {
        updater_public_key: STANDARD.encode(key.pk.to_box().unwrap().to_string()),
        signing_leaf: "a".repeat(40),
        helper_url: "https://example.invalid/helper".to_owned(),
        helper_sha256: "b".repeat(64),
        helper_generation: 1,
        node_cdhash: None,
    };
    let m = Manifest {
        format: 1,
        version: "1.0.2".to_owned(),
        tag: "v1.0.2".to_owned(),
        commit: "c".repeat(40),
        target: "darwin-arm64".to_owned(),
        minimum_os: "14.0".to_owned(),
        helper_sha256: trust.helper_sha256.clone(),
        image: Image {
            name: IMAGE.to_owned(),
            length: 5,
            sha256: digest(b"image".as_slice()).unwrap(),
            signature: signed(&key, b"image"),
        },
        notes: vec![Notes {
            version: "1.0.2".to_owned(),
            date: "2000-02-29".to_owned(),
            bullets: vec!["<script>Just text</script>".to_owned()],
        }],
        omitted_through: Some("1.0.1".to_owned()),
    };
    (key, trust, m)
}

fn signed(key: &minisign::KeyPair, bytes: &[u8]) -> String {
    STANDARD.encode(
        minisign::sign(Some(&key.pk), &key.sk, bytes, None, None)
            .unwrap()
            .to_string(),
    )
}

fn envelope(key: &minisign::KeyPair, metadata: &Manifest) -> Vec<u8> {
    let payload = serde_json::to_vec(metadata).unwrap();
    serde_json::to_vec(&serde_json::json!({
        "payload": STANDARD.encode(&payload),
        "signature": signed(key, &payload),
    }))
    .unwrap()
}

#[test]
fn authenticates_exact_bytes_before_reading_the_manifest() {
    let (key, trust, manifest) = fixture();
    let bytes = envelope(&key, &manifest);
    assert_eq!(verify(&bytes, &trust).unwrap().0, manifest);
    let mut changed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    changed["payload"] = STANDARD.encode(b"{}").into();
    assert!(verify(&serde_json::to_vec(&changed).unwrap(), &trust).is_none());
    let (_, wrong_key, _) = fixture();
    assert!(verify(&bytes, &wrong_key).is_none());
    assert!(Trust::parse(br#"{"updaterPublicKey":null}"#).is_none());
}

#[test]
fn validates_signed_platform_limits_and_history() {
    let (key, trust, m) = fixture();
    for changed in [
        Manifest {
            target: "darwin-x64".into(),
            ..m.clone()
        },
        Manifest {
            minimum_os: "15.0".into(),
            ..m.clone()
        },
        Manifest {
            omitted_through: Some("1.0.2".into()),
            ..m.clone()
        },
        Manifest {
            notes: vec![m.notes[0].clone(); 2],
            ..m.clone()
        },
        Manifest {
            image: Image {
                name: "../../image".into(),
                ..m.image.clone()
            },
            ..m.clone()
        },
    ] {
        assert!(verify(&envelope(&key, &changed), &trust).is_none());
    }
    assert!(signature(
        Cursor::new(b"image"),
        &m.image.signature,
        &trust.updater_public_key
    )
    .is_some());
    assert!(signature(
        Cursor::new(b"other"),
        &m.image.signature,
        &trust.updater_public_key
    )
    .is_none());
}

#[test]
fn accepts_each_months_real_days() {
    let days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for (month, last) in (1..).zip(days) {
        for day in 1..=last {
            assert!(date(&format!("2026-{month:02}-{day:02}")));
        }
        assert!(!date(&format!("2026-{month:02}-00")));
        assert!(!date(&format!("2026-{month:02}-{:02}", last + 1)));
    }
    assert!(date("2028-02-29"));
    assert!(!date("2028-02-30") && !date("2100-02-29"));
    assert!(!date("2026-00-01") && !date("2026-13-01"));
}
