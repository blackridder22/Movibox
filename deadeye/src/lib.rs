//! Deadeye, MoviBox's release engine.
//!
//! Everything here is plain logic over text and JSON values: deciding whether a release is the
//! title that was asked for, judging and ranking it, and deciding what to keep of what a source
//! said. Nothing here opens a file, a database or a connection, and nothing knows about the
//! interface, so the crate builds and tests on its own: run `cargo test` in this folder.
//!
//! The app owns accounts, storage and the network. Its side of a search (asking each source,
//! asking the debrid account, storing what was found) is one file,
//! `src-tauri/src/moviebox/deadeye.rs`.
//!
//! - [`matching`]: is this release the title that was asked for?
//! - [`judge`]: what a release is, whether it fits what was asked, and which is best.
//! - [`rows`]: what an origin listed, as the rows a person chooses from.
//! - [`board`]: one search while its origins answer, and the report made from it.
//! - [`memory`]: what to keep of what an origin said, and for how long.
//! - [`library`]: the user's own debrid library as an origin.

pub mod board;
pub mod judge;
pub mod library;
pub mod matching;
pub mod memory;
pub mod rows;

use serde_json::Value;

pub(crate) fn strv<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

pub(crate) fn flag(value: &Value, key: &str) -> bool {
    value[key].as_bool().unwrap_or(false)
}

/// The picture height a quality label names, or 0 when it names none.
pub fn resolution_height(value: &str) -> i64 {
    let v = value.to_lowercase();
    if v.contains("2160") || v.contains("4k") {
        2160
    } else if v.contains("1080") {
        1080
    } else if v.contains("720") {
        720
    } else if v.contains("480") {
        480
    } else {
        0
    }
}

/// A torrent's info hash in the one spelling everything else compares, or nothing if it is not one.
pub fn info_hash(value: &str) -> Option<String> {
    let hash = value.trim();
    (hash.len() == 40 && hash.chars().all(|c| c.is_ascii_hexdigit()))
        .then(|| hash.to_ascii_lowercase())
}
