use base64::{engine::general_purpose::STANDARD, Engine as _};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{self, Cursor, Read, Seek, SeekFrom};

pub const REPOSITORY: &str = "https://github.com/markdstafford/accomplice/releases";
pub const IMAGE: &str = "Accomplice.dmg";
pub const ENVELOPE_LIMIT: usize = 96 * 1024;
pub const IMAGE_LIMIT: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Trust {
    pub updater_public_key: String,
    pub signing_leaf: String,
    pub helper_url: String,
    pub helper_sha256: String,
    pub helper_generation: u32,
    pub node_cdhash: Option<String>,
}

impl Trust {
    pub fn parse(bytes: &[u8]) -> Option<Self> {
        let trust: Self = serde_json::from_slice(bytes).ok()?;
        (hex(&trust.signing_leaf, 40)
            && hex(&trust.helper_sha256, 64)
            && trust.node_cdhash.as_deref().is_none_or(|pin| hex(pin, 40))
            && trust.helper_generation > 0
            && trust.helper_url.starts_with("https://")
            && public_key(&trust.updater_public_key).is_some())
        .then_some(trust)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Image {
    pub name: String,
    pub length: u64,
    pub sha256: String,
    pub signature: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Notes {
    pub version: String,
    pub date: String,
    pub bullets: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Manifest {
    pub format: u8,
    pub version: String,
    pub tag: String,
    pub commit: String,
    pub target: String,
    pub minimum_os: String,
    pub helper_sha256: String,
    pub image: Image,
    pub notes: Vec<Notes>,
    #[serde(deserialize_with = "optional_boundary")]
    pub omitted_through: Option<String>,
}

fn optional_boundary<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    Option::deserialize(deserializer)
}

pub fn hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

pub fn stable(text: &str) -> Option<Version> {
    let version = Version::parse(text).ok()?;
    (version.build.is_empty() && version.pre.is_empty() && version.to_string() == text)
        .then_some(version)
}

fn date(text: &str) -> bool {
    if text.len() != 10 || !text.is_ascii() || &text[4..5] != "-" || &text[7..8] != "-" {
        return false;
    }
    let (Ok(y), Ok(m), Ok(d)) = (
        text[0..4].parse::<u32>(),
        text[5..7].parse::<u32>(),
        text[8..].parse::<u32>(),
    ) else {
        return false;
    };
    if y == 0 || m == 0 || m > 12 {
        return false;
    }
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let last = match m {
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 31,
    };
    text.bytes()
        .enumerate()
        .all(|(i, b)| matches!(i, 4 | 7) || b.is_ascii_digit())
        && (1..=last).contains(&d)
}

fn public_key(encoded: &str) -> Option<minisign::PublicKey> {
    let decoded = String::from_utf8(STANDARD.decode(encoded.trim()).ok()?).ok()?;
    minisign::PublicKeyBox::from_string(&decoded)
        .ok()?
        .into_public_key()
        .ok()
}

fn detached_signature(signature: &str) -> Option<minisign::SignatureBox> {
    let decoded = String::from_utf8(STANDARD.decode(signature).ok()?).ok()?;
    let signature = minisign::SignatureBox::from_string(&decoded).ok()?;
    signature.is_prehashed().then_some(signature)
}

pub fn signature(file: impl Read + Seek, signature: &str, key: &str) -> Option<()> {
    let key = public_key(key)?;
    let signature = detached_signature(signature)?;
    minisign::verify(&key, &signature, file, true, false, false).ok()
}

pub fn digest(mut bytes: impl Read) -> io::Result<String> {
    let mut hash = Sha256::new();
    let mut buffer = [0; 32 * 1024];
    loop {
        let n = bytes.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(&mut hex, "{byte:02x}").expect("write into a string");
    }
    Ok(hex)
}

impl Image {
    pub fn matches(&self, mut file: &std::fs::File, key: &str) -> Option<()> {
        if file.metadata().ok()?.len() != self.length || digest(&mut file).ok()? != self.sha256 {
            return None;
        }
        file.seek(SeekFrom::Start(0)).ok()?;
        signature(file, &self.signature, key)
    }
}

pub fn verify(bytes: &[u8], trust: &Trust) -> Option<(Manifest, String)> {
    if bytes.len() > ENVELOPE_LIMIT {
        return None;
    }
    let envelope: Envelope = serde_json::from_slice(bytes).ok()?;
    let payload = STANDARD.decode(envelope.payload).ok()?;
    if payload.len() > 64 * 1024 {
        return None;
    }
    signature(
        Cursor::new(&payload),
        &envelope.signature,
        &trust.updater_public_key,
    )?;
    let m: Manifest = serde_json::from_slice(&payload).ok()?;
    let version = stable(&m.version)?;
    let mut previous = None;
    if m.format != 1
        || m.tag != format!("v{version}")
        || version.major == 0
        || !hex(&m.commit, 40)
        || m.target != "darwin-arm64"
        || m.minimum_os != "14.0"
        || m.helper_sha256 != trust.helper_sha256
        || m.image.name != IMAGE
        || m.image.length == 0
        || m.image.length > IMAGE_LIMIT
        || !hex(&m.image.sha256, 64)
        || m.image.signature.len() > 2048
        || m.image.signature.is_empty()
        || m.notes.is_empty()
        || m.notes.len() > 20
        || m.notes[0].version != m.version
    {
        return None;
    }
    detached_signature(&m.image.signature)?;
    for section in &m.notes {
        let current = stable(&section.version)?;
        if current.major == 0
            || previous.is_some_and(|v| current >= v)
            || !date(&section.date)
            || section.bullets.is_empty()
            || section
                .bullets
                .iter()
                .any(|b| b.is_empty() || b.trim() != b || b.chars().any(char::is_control))
            || 22
                + section.version.len()
                + section.bullets.iter().map(|b| b.len() + 3).sum::<usize>()
                > 4096
        {
            return None;
        }
        previous = Some(current);
    }
    if let Some(omitted) = &m.omitted_through {
        let omitted = stable(omitted)?;
        if omitted.major == 0 || Some(omitted) >= previous {
            return None;
        }
    }
    Some((m, digest(payload.as_slice()).ok()?))
}

#[cfg(test)]
mod tests;
