//! A phone's update is a package file that MoviBox fetches itself, where a computer leaves the
//! whole job to Tauri's updater. This file reads the feed and checks a package against the
//! release's signature. None of it needs a phone, so its tests run on any system.
use super::configuration;
use base64::Engine;
use serde_json::Value;

/// A newer version the feed offers.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Release {
    pub(super) version: String,
    pub(super) notes: String,
    pub(super) url: url::Url,
    pub(super) signature: String,
}

/// The feed's name for the kind of phone this build runs on.
pub(super) fn platform() -> String {
    format!("android-{}", std::env::consts::ARCH)
}

/// The newer version the feed offers this kind of phone, if it offers one. The feed has the
/// shape of the desktop one, so one script writes both.
pub(super) fn newer(
    feed: &Value,
    platform: &str,
    current: &str,
    key: &str,
) -> Result<Option<Release>, String> {
    const UNREADABLE: &str = "The update feed could not be read";
    let version = feed["version"].as_str().ok_or(UNREADABLE)?;
    let offered =
        semver::Version::parse(version.trim_start_matches('v')).map_err(|_| UNREADABLE)?;
    let running = semver::Version::parse(current).map_err(|_| UNREADABLE)?;
    let package = &feed["platforms"][platform];
    if offered <= running || package.is_null() {
        return Ok(None);
    }
    let signature = package["signature"].as_str().unwrap_or("").trim();
    if signature.is_empty() {
        return Err("The update feed names a package without a signature".into());
    }
    Ok(Some(Release {
        version: offered.to_string(),
        notes: feed["notes"].as_str().unwrap_or("").to_owned(),
        url: configuration(package["url"].as_str().unwrap_or(""), key)?,
        signature: signature.to_owned(),
    }))
}

/// The key and the signature travel as base64 of the text the signing tool writes.
fn text(encoded: &str) -> Option<String> {
    String::from_utf8(
        base64::engine::general_purpose::STANDARD
            .decode(encoded.trim())
            .ok()?,
    )
    .ok()
}

/// Checks a package against the release's signature. It is read piece by piece, so a package of
/// any size is never held in memory.
pub(super) fn verify(
    mut package: impl std::io::Read,
    signature: &str,
    key: &str,
) -> Result<(), String> {
    const REFUSED: &str =
        "The downloaded update does not carry this release's signature. Nothing was installed.";
    let key = text(key)
        .and_then(|key| minisign_verify::PublicKey::decode(&key).ok())
        .ok_or(REFUSED)?;
    let signature = text(signature)
        .and_then(|signature| minisign_verify::Signature::decode(&signature).ok())
        .ok_or(REFUSED)?;
    let mut verifier = key.verify_stream(&signature).map_err(|_| REFUSED)?;
    let mut piece = vec![0u8; 1 << 16];
    loop {
        let read = package.read(&mut piece).map_err(|_| REFUSED)?;
        if read == 0 {
            break;
        }
        verifier.update(&piece[..read]);
    }
    verifier.finalize().map_err(|_| REFUSED.into())
}

/// What the package of a version is called in MoviBox's cache.
pub(super) fn file_name(release: &Release) -> String {
    format!("MoviBox-{}.apk", release.version)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const KEY: &str = include_str!("../../../../tests/fixtures/updater/public-key.txt");
    const SIGNATURE: &str = include_str!("../../../../tests/fixtures/updater/sample.bin.sig");
    const SAMPLE: &[u8] = include_bytes!("../../../../tests/fixtures/updater/sample.bin");

    fn feed(version: &str) -> Value {
        json!({
            "version": version,
            "notes": "Fixes.",
            "platforms": {"android-aarch64": {
                "signature": "c2lnbmF0dXJl",
                "url": format!("https://updates.example/MoviBox_{version}_android-aarch64.apk"),
            }},
        })
    }

    #[test]
    fn only_a_newer_version_for_this_kind_of_phone_is_offered() {
        let offered = newer(&feed("1.0.1"), "android-aarch64", "1.0.0", "key")
            .unwrap()
            .unwrap();
        assert_eq!(offered.version, "1.0.1");
        assert_eq!(offered.notes, "Fixes.");
        assert_eq!(file_name(&offered), "MoviBox-1.0.1.apk");
        assert!(platform().starts_with("android-"));
        assert_eq!(
            newer(&feed("1.0.0"), "android-aarch64", "1.0.0", "key"),
            Ok(None)
        );
        assert_eq!(
            newer(&feed("0.9.9"), "android-aarch64", "1.0.0", "key"),
            Ok(None)
        );
        // The release has no package for this kind of phone.
        assert_eq!(
            newer(&feed("1.0.1"), "android-x86_64", "1.0.0", "key"),
            Ok(None)
        );
    }

    #[test]
    fn a_feed_that_cannot_be_trusted_is_refused() {
        assert!(newer(&json!({}), "android-aarch64", "1.0.0", "key").is_err());
        assert!(newer(&feed("newest"), "android-aarch64", "1.0.0", "key").is_err());
        let mut plain = feed("1.0.1");
        plain["platforms"]["android-aarch64"]["url"] = json!("http://updates.example/MoviBox.apk");
        assert!(newer(&plain, "android-aarch64", "1.0.0", "key").is_err());
        let mut unsigned = feed("1.0.1");
        unsigned["platforms"]["android-aarch64"]["signature"] = json!(" ");
        assert!(newer(&unsigned, "android-aarch64", "1.0.0", "key").is_err());
    }

    #[test]
    fn a_package_is_accepted_only_with_the_releases_signature() {
        assert_eq!(verify(SAMPLE, SIGNATURE, KEY), Ok(()));
        assert!(verify(&b"tampered package"[..], SIGNATURE, KEY).is_err());
        let mut longer = SAMPLE.to_vec();
        longer.push(0);
        assert!(verify(longer.as_slice(), SIGNATURE, KEY).is_err());
        assert!(verify(SAMPLE, "c2lnbmF0dXJl", KEY).is_err());
        assert!(verify(SAMPLE, SIGNATURE, "not a key").is_err());
    }
}
