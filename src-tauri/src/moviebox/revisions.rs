//! Lets the webview skip the parts of a snapshot it already holds.
use serde_json::{json, Map, Value};
use std::hash::Hasher;

struct Fingerprint(std::collections::hash_map::DefaultHasher);

impl std::io::Write for Fingerprint {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.write(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn revision(part: &Value) -> String {
    let mut fingerprint = Fingerprint(Default::default());
    // Writing into a hasher cannot fail, and a `Value` always serializes.
    let _ = serde_json::to_writer(&mut fingerprint, part);
    format!("{:016x}", fingerprint.0.finish())
}

/// Keeps the top-level parts whose revision differs from the one the caller already has and
/// reports every current revision, so an idle refresh carries no data at all.
pub(super) fn unknown_parts(snapshot: Value, known: &Value) -> Value {
    let Value::Object(parts) = snapshot else {
        return snapshot;
    };
    let mut revisions = Map::new();
    let mut changed = Map::new();
    for (name, part) in parts {
        let revision = revision(&part);
        if known[name.as_str()].as_str() != Some(revision.as_str()) {
            changed.insert(name.clone(), part);
        }
        revisions.insert(name, json!(revision));
    }
    changed.insert("revisions".into(), Value::Object(revisions));
    Value::Object(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_caller_without_revisions_receives_every_part() {
        let reply = unknown_parts(json!({"jobs":[{"id":"a"}],"rules":[]}), &Value::Null);
        assert_eq!(reply["jobs"], json!([{"id":"a"}]));
        assert_eq!(reply["rules"], json!([]));
        assert_eq!(reply["revisions"].as_object().unwrap().len(), 2);
    }

    #[test]
    fn only_changed_parts_are_sent_again() {
        let first = unknown_parts(
            json!({"jobs":[{"id":"a","receivedBytes":1}],"rules":[{"id":"r"}]}),
            &Value::Null,
        );
        let idle = unknown_parts(
            json!({"jobs":[{"id":"a","receivedBytes":1}],"rules":[{"id":"r"}]}),
            &first["revisions"],
        );
        assert_eq!(idle.as_object().unwrap().len(), 1);
        assert_eq!(idle["revisions"], first["revisions"]);

        let progress = unknown_parts(
            json!({"jobs":[{"id":"a","receivedBytes":2}],"rules":[{"id":"r"}]}),
            &first["revisions"],
        );
        assert_eq!(progress["jobs"], json!([{"id":"a","receivedBytes":2}]));
        assert!(progress.get("rules").is_none());
        assert_ne!(progress["revisions"]["jobs"], first["revisions"]["jobs"]);
        assert_eq!(progress["revisions"]["rules"], first["revisions"]["rules"]);
    }

    #[test]
    fn a_part_that_appears_or_empties_is_reported() {
        let first = unknown_parts(json!({"jobs":[{"id":"a"}]}), &Value::Null);
        let next = unknown_parts(json!({"jobs":[],"logs":[]}), &first["revisions"]);
        assert_eq!(next["jobs"], json!([]));
        assert_eq!(next["logs"], json!([]));
    }
}
