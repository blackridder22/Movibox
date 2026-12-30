//! The user's own debrid library as a source: what is already there is the fastest thing to use.
//!
//! The account is asked for downloads whose name holds the title's words, and what comes back
//! is held to the same identity rule as an indexer's releases, so a similar title is not taken
//! for the one that was asked for.

use crate::{info_hash, matching, strv};
use serde_json::{json, Value};

/// More than this from the library for one title is not a library, it is a search engine.
const MAX_RELEASES: usize = 50;

fn words(title: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for word in title.split(|c: char| !c.is_ascii_alphanumeric()) {
        // One letter says nothing, and the account matches plain substrings.
        if word.len() >= 2 && !words.iter().any(|w| w.eq_ignore_ascii_case(word)) {
            words.push(word.to_string());
        }
    }
    words.truncate(6);
    words
}

/// The words to ask the account for, or nothing when no name of the title can be searched
/// as plain text (a title in another script, say).
pub fn query(media: &Value) -> Option<String> {
    let title = words(strv(media, "title"));
    let words = if title.is_empty() {
        matching::aliases(media)
            .iter()
            .map(|alias| words(alias))
            .find(|words| !words.is_empty())?
    } else {
        title
    };
    Some(words.join(" "))
}

/// The account's downloads that are this title, in the shape of an indexer's releases.
pub fn releases(items: &[Value], media: &Value) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    items
        .iter()
        .filter(|item| matches!(strv(item, "download_type"), "" | "torrent"))
        .filter_map(|item| {
            let hash = info_hash(strv(item, "hash"))?;
            let name = strv(item, "name");
            matching::identity(media, name, &Value::Null).ok()?;
            seen.insert(hash.clone())
                .then(|| json!({"title": name, "hash": hash, "size": item["size"].as_u64()}))
        })
        .take(MAX_RELEASES)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(name: &str, n: u8) -> Value {
        json!({"download_type": "torrent", "name": name, "hash": format!("{n:040x}"), "size": 4_000_000_000u64, "cached": true})
    }

    #[test]
    fn the_account_is_asked_for_the_plain_words_of_the_title() {
        assert_eq!(
            query(&json!({"title": "Dune: Part Two"})).unwrap(),
            "Dune Part Two"
        );
        // An apostrophe is dropped in release names, so the letter after it is not asked for.
        assert_eq!(
            query(&json!({"title": "Schindler's List"})).unwrap(),
            "Schindler List"
        );
        assert_eq!(query(&json!({"title": "WALL·E"})).unwrap(), "WALL");
        assert_eq!(
            query(&json!({"title": "The The the Thing"})).unwrap(),
            "The Thing"
        );
        assert_eq!(
            query(&json!({"title": "아저씨", "aliases": ["The Man from Nowhere"]})).unwrap(),
            "The Man from Nowhere"
        );
        assert!(query(&json!({"title": "아저씨"})).is_none());
        assert!(query(&json!({"title": "E"})).is_none());
    }

    #[test]
    fn only_downloads_that_are_this_title_become_releases() {
        let movie = json!({"id": "tt1", "title": "Home", "year": "2020", "kind": "movie"});
        let items = [
            item("Home.2020.1080p.WEB-DL.H.264-GROUP", 1),
            item("Home.2020.1080p.WEB-DL.H.264-GROUP", 1),
            item("Homecoming.2020.1080p.WEB-DL", 2),
            item("Home.1999.1080p.BluRay", 3),
            json!({"download_type": "usenet", "name": "Home.2020.1080p.WEB-DL", "hash": format!("{:040x}", 4)}),
            json!({"download_type": "torrent", "name": "Home.2020.2160p.WEB-DL", "hash": "not-a-hash"}),
            item("Home.2020.2160p.UHD.BluRay.x265-GROUP", 5),
        ];
        let found = releases(&items, &movie);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0]["title"], "Home.2020.1080p.WEB-DL.H.264-GROUP");
        assert_eq!(found[0]["hash"], format!("{:040x}", 1));
        assert_eq!(found[0]["size"], 4_000_000_000u64);
        assert_eq!(found[1]["title"], "Home.2020.2160p.UHD.BluRay.x265-GROUP");
    }

    #[test]
    fn a_season_or_an_episode_of_the_series_is_kept_for_the_search_to_sort_out() {
        let series = json!({"id": "tt2", "title": "Dark", "year": "2017", "kind": "series"});
        let items = [
            item("Dark.S01.1080p.NF.WEB-DL.DDP5.1.x264-GROUP", 1),
            item("Dark.S02E03.1080p.WEB.H264-GROUP", 2),
            item("Dark.Matter.S01E01.1080p.WEB", 3),
            item("Darkest.Hour.2017.1080p", 4),
        ];
        let found = releases(&items, &series);
        assert_eq!(
            found.iter().map(|r| strv(r, "title")).collect::<Vec<_>>(),
            [
                "Dark.S01.1080p.NF.WEB-DL.DDP5.1.x264-GROUP",
                "Dark.S02E03.1080p.WEB.H264-GROUP"
            ]
        );
    }
}
