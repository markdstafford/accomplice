// Read-only verifier used by qualification, publishing and the owner's bootstrap.
use accomplice_release_feed::{verify, Trust, ENVELOPE_LIMIT, IMAGE};
use std::{fs::File, io::Read, path::Path};

fn run() -> Option<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.len() != 3 && args.len() != 4 {
        return None;
    }
    let trust = Trust::parse(&std::fs::read(&args[0]).ok()?)?;
    let mut bytes = Vec::new();
    File::open(&args[1])
        .ok()?
        .take(ENVELOPE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    let (manifest, _) = verify(&bytes, &trust)?;
    if args[2] != "-" && args[2] != manifest.tag.as_str() {
        return None;
    }
    if let Some(image) = args.get(3) {
        if Path::new(image).file_name()? != IMAGE {
            return None;
        }
        manifest
            .image
            .matches(&File::open(image).ok()?, &trust.updater_public_key)?;
    }
    println!("{}", serde_json::to_string(&manifest).ok()?);
    Some(())
}

fn main() {
    if run().is_none() {
        eprintln!(
            "Release verification refused: check the trust pins, signature, version and image."
        );
        std::process::exit(1);
    }
}
