//! What each source last said about a title.
//!
//! A source's answer is kept so the next search can show it at once, and so a source that is down
//! does not empty the list. Only torrent releases are kept, and of each only what is needed to
//! judge it again. Links are never kept: an add-on's link, an indexer's download address and a
//! private tracker's magnet can each carry the user's own key.

use crate::info_hash;
use serde_json::{json, Map, Value};

/// How long a kept answer may be shown or stand in for a source that did not answer.
pub const KEEP_MS: i64 = 14 * 86_400_000;
/// More than this from one source for one title is noise, and it bounds what is stored.
pub const MAX_RELEASES: usize = 200;
const MAX_TEXT: usize = 2_000;

fn text(value: &Value) -> Option<Value> {
    let text = value.as_str()?;
    (!text.trim().is_empty()).then(|| json!(text.chars().take(MAX_TEXT).collect::<String>()))
}

/// The part of an add-on's stream worth keeping, or nothing when it is not a torrent release.
pub fn keep_stream(raw: &Value) -> Option<Value> {
    let mut kept = Map::new();
    kept.insert(
        "infoHash".into(),
        json!(info_hash(raw["infoHash"].as_str()?)?),
    );
    for key in ["name", "title", "description"] {
        if let Some(value) = text(&raw[key]) {
            kept.insert(key.into(), value);
        }
    }
    if let Some(index) = raw["fileIdx"].as_i64() {
        kept.insert("fileIdx".into(), json!(index));
    }
    let mut hints = Map::new();
    if let Some(name) = text(&raw["behaviorHints"]["filename"]) {
        hints.insert("filename".into(), name);
    }
    if let Some(size) = raw["behaviorHints"]["videoSize"].as_u64() {
        hints.insert("videoSize".into(), json!(size));
    }
    if !hints.is_empty() {
        kept.insert("behaviorHints".into(), Value::Object(hints));
    }
    Some(Value::Object(kept))
}

/// The part of an indexer's release worth keeping, or nothing while its hash is not known.
pub fn keep_release(release: &Value) -> Option<Value> {
    let mut kept = Map::new();
    kept.insert("hash".into(), json!(info_hash(release["hash"].as_str()?)?));
    kept.insert("title".into(), text(&release["title"])?);
    for key in ["size", "seeders"] {
        if let Some(number) = release[key].as_u64() {
            kept.insert(key.into(), json!(number));
        }
    }
    if let Some(root) = text(&release["torrentRoot"]) {
        kept.insert("torrentRoot".into(), root);
    }
    let languages: Vec<&str> = release["languages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .take(20)
        .collect();
    if !languages.is_empty() {
        kept.insert("languages".into(), json!(languages));
    }
    let ids: Map<String, Value> = ["imdb", "tmdb", "tvdb"]
        .into_iter()
        .filter_map(|key| Some((key.to_string(), json!(release["ids"][key].as_str()?))))
        .collect();
    if !ids.is_empty() {
        kept.insert("ids".into(), Value::Object(ids));
    }
    Some(Value::Object(kept))
}

/// Where one source's answer for one movie, season or episode is kept.
pub fn key(origin: &str, resource: &str) -> String {
    format!("{origin}|{resource}")
}

/// One source's answer, ready to store. `keep` is [`keep_stream`] or [`keep_release`].
pub fn answer<'a>(
    rows: impl IntoIterator<Item = &'a Value>,
    keep: fn(&Value) -> Option<Value>,
    now: i64,
) -> Value {
    let releases: Vec<Value> = rows
        .into_iter()
        .filter_map(keep)
        .take(MAX_RELEASES)
        .collect();
    json!({"at": now, "releases": releases})
}

/// The kept releases and when the source gave them, while they are recent enough to use.
pub fn usable(answer: &Value, now: i64) -> Option<(&[Value], i64)> {
    let at = answer["at"].as_i64()?;
    let releases = answer["releases"].as_array()?;
    (!releases.is_empty() && now - at <= KEEP_MS && at <= now).then_some((releases, at))
}

/// How long ago a kept answer was given, for the note beside a source that did not answer.
pub fn age(at: i64, now: i64) -> String {
    let minutes = (now - at).max(0) / 60_000;
    let (count, unit) = match minutes {
        0 => return "a moment ago".into(),
        1..=59 => (minutes, "minute"),
        60..=1_439 => (minutes / 60, "hour"),
        _ => (minutes / 1_440, "day"),
    };
    format!("{count} {unit}{} ago", if count == 1 { "" } else { "s" })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";

    #[test]
    fn a_kept_stream_has_what_judging_needs_and_no_link() {
        let kept = keep_stream(&json!({
            "infoHash": HASH,
            "fileIdx": 3,
            "name": "Add-on\n1080p",
            "title": "Dark.S01E04.1080p.WEB-DL.DDP5.1.H.264-GROUP\n👤 120 💾 2.1 GB",
            "url": "https://debrid.example/resolve/ACCOUNT-KEY/file.mkv",
            "externalUrl": "https://tracker.example/t/1?passkey=SECRET",
            "sources": ["tracker:https://private.example/announce/PASSKEY"],
            "behaviorHints": {
                "filename": "Dark.S01E04.mkv",
                "videoSize": 2_100_000_000u64,
                "proxyHeaders": {"request": {"Authorization": "Bearer KEY"}}
            }
        }))
        .unwrap();
        assert_eq!(kept["infoHash"], HASH.to_lowercase());
        assert_eq!(kept["fileIdx"], 3);
        assert_eq!(kept["behaviorHints"]["filename"], "Dark.S01E04.mkv");
        let stored = kept.to_string();
        for secret in ["ACCOUNT-KEY", "SECRET", "PASSKEY", "Bearer", "http"] {
            assert!(!stored.contains(secret), "{secret} was kept");
        }
    }

    #[test]
    fn a_direct_link_or_a_broken_hash_is_not_kept() {
        assert!(
            keep_stream(&json!({"url": "https://host.example/film.mkv", "title": "Film"}))
                .is_none()
        );
        assert!(keep_stream(&json!({"infoHash": "abc", "title": "Film"})).is_none());
        assert!(keep_release(&json!({"title": "Film.2020.1080p", "hash": ""})).is_none());
        assert!(keep_release(&json!({"hash": HASH})).is_none());
    }

    #[test]
    fn a_kept_release_drops_the_addresses_that_can_carry_a_key() {
        let kept = keep_release(&json!({
            "title": "Arrival.2016.2160p.UHD.BluRay.x265-GROUP",
            "hash": HASH,
            "size": 61_000_000_000u64,
            "seeders": 14,
            "languages": ["English", "French"],
            "ids": {"imdb": "tt2543164", "other": "x"},
            "magnet": "magnet:?xt=urn:btih:abc&tr=https://private.example/announce/PASSKEY",
            "torrentUrl": "https://indexer.example/dl/9?apikey=SECRET",
            "torrentRoot": "Arrival.2016"
        }))
        .unwrap();
        assert_eq!(kept["hash"], HASH.to_lowercase());
        assert_eq!(kept["seeders"], 14);
        assert_eq!(kept["ids"], json!({"imdb": "tt2543164"}));
        assert_eq!(kept["languages"], json!(["English", "French"]));
        let stored = kept.to_string();
        assert!(
            !stored.contains("PASSKEY") && !stored.contains("SECRET") && !stored.contains("magnet")
        );
    }

    #[test]
    fn an_answer_is_bounded_and_used_only_while_recent() {
        let rows: Vec<Value> = (0..MAX_RELEASES + 50)
            .map(|n| json!({"infoHash": format!("{n:040x}"), "title": format!("Film {n}")}))
            .chain([json!({"url": "https://host.example/a.mkv"})])
            .collect();
        let kept = answer(&rows, keep_stream, 1_000);
        assert_eq!(kept["releases"].as_array().unwrap().len(), MAX_RELEASES);
        let (releases, at) = usable(&kept, 1_000 + KEEP_MS).unwrap();
        assert_eq!((releases.len(), at), (MAX_RELEASES, 1_000));
        assert!(usable(&kept, 1_001 + KEEP_MS).is_none());
        // A clock that went backwards must not make an answer look fresh for ever.
        assert!(usable(&kept, 999).is_none());
        assert!(usable(&answer(&[], keep_stream, 1_000), 1_000).is_none());
        assert_eq!(key("addon-1", "tt123:1:4"), "addon-1|tt123:1:4");
    }

    #[test]
    fn an_age_reads_like_a_person_would_say_it() {
        let now = 10 * 86_400_000;
        assert_eq!(age(now - 20_000, now), "a moment ago");
        assert_eq!(age(now - 60_000, now), "1 minute ago");
        assert_eq!(age(now - 59 * 60_000, now), "59 minutes ago");
        assert_eq!(age(now - 2 * 3_600_000, now), "2 hours ago");
        assert_eq!(age(now - 86_400_000, now), "1 day ago");
        assert_eq!(age(now - 3 * 86_400_000, now), "3 days ago");
        assert_eq!(age(now + 5_000, now), "a moment ago");
    }
}
