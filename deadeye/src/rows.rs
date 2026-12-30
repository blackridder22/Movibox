//! Turns what an origin listed into the rows a person chooses from.
//!
//! An origin is whatever answered: an add-on, an indexer, or the user's own debrid library.
//! Add-ons answer with streams and the others with releases. Both end as the same kind of row,
//! judged against what was asked for, with a count of what was left out and why.

use crate::{
    info_hash,
    judge::{self, Release, Wanted},
    matching, strv,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

/// One add-on's answer is read this far and no further.
const MAX_STREAMS: usize = 200;
const TOO_MANY: &str = "more results than MoviBox reads at once";

/// How many of an origin's results were left out, by reason.
pub type Rejected = BTreeMap<String, usize>;
/// The row each release already has, so a release that is listed again keeps its row.
pub type Reuse = HashMap<String, String>;

/// What is being looked for.
pub struct Search<'a> {
    pub media_id: &'a str,
    /// `movie` or `series`.
    pub kind: &'a str,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub wanted: &'a Wanted,
}

/// Who answered.
pub struct Origin<'a> {
    pub id: &'a str,
    /// The name as it was set up. It is kept with the release and never shown: an add-on's name
    /// can be its link.
    pub name: &'a str,
    /// The name shown to the user.
    pub label: &'a str,
    /// `addon`, `indexer`, `public` or `library`.
    pub kind: &'a str,
}

/// What row building needs from outside: the time, fresh ids, and the rows already on screen.
pub struct Ids<'a> {
    pub now: i64,
    pub fresh: &'a mut dyn FnMut() -> String,
    pub reuse: &'a mut Reuse,
}

impl Ids<'_> {
    fn take(&mut self, release: Option<&String>) -> String {
        release
            .and_then(|key| self.reuse.remove(key))
            .unwrap_or_else(|| (self.fresh)())
    }
}

/// A row, with what is kept behind it so it can be downloaded later.
pub struct Row {
    /// The document kept under the row's id. Its `display` is the row as it is shown.
    pub source: Value,
    /// Names the release whichever origin lists it. A direct link has none.
    pub release: Option<String>,
    /// The release's hash and magnet link, when the origin gave a link to keep.
    pub magnet: Option<(String, String)>,
}

impl Row {
    pub fn id(&self) -> &str {
        strv(&self.source["display"], "id")
    }

    pub fn display(&self) -> &Value {
        &self.source["display"]
    }
}

/// Names a release whichever origin lists it: its hash, and the file in it when one is named.
pub fn release_key(hash: &str, file: Option<i64>) -> String {
    match file {
        Some(file) => format!("{hash}:{file}"),
        None => hash.to_string(),
    }
}

fn count(rejected: &mut Rejected, reason: &str) {
    *rejected.entry(reason.into()).or_default() += 1;
}

/// A link to a file that can be downloaded as it is: not a playlist, and with no login in it.
fn direct_link(link: &str) -> bool {
    url::Url::parse(link).is_ok_and(|url| {
        ["http", "https"].contains(&url.scheme())
            && url.username().is_empty()
            && url.password().is_none()
            && !["m3u8", "mpd"]
                .iter()
                .any(|ext| url.path().to_lowercase().ends_with(ext))
    })
}

fn source(search: &Search, raw: Value, display: Value, files: Option<&Value>, now: i64) -> Value {
    let mut source = json!({"raw":raw,"display":display,"at":now,"mediaId":search.media_id,"kind":search.kind,"season":search.season,"episode":search.episode});
    if let Some(files) = files {
        source["files"] = files.clone();
    }
    source
}

/// The usable rows among an add-on's streams. `remembered` is when the add-on listed them, for
/// streams that come from memory and not from the add-on just now.
pub fn from_streams(
    search: &Search,
    origin: &Origin,
    streams: &[Value],
    remembered: Option<i64>,
    ids: &mut Ids,
) -> (Vec<Row>, Rejected) {
    let (season, episode) = (search.season, search.episode);
    let mut rows = Vec::new();
    let mut rejected = Rejected::new();
    for raw in streams.iter().take(MAX_STREAMS) {
        let mut raw = raw.clone();
        if raw.is_object() {
            raw["addonId"] = json!(origin.id);
            raw["addonName"] = json!(origin.name);
        }
        let Ok(parsed) = serde_json::from_value::<harbor_core::Stream>(raw.clone())
            .map(harbor_core::parser::parse_stream)
        else {
            count(&mut rejected, "unreadable result");
            continue;
        };
        let direct = parsed.stream.url.as_deref().is_some_and(direct_link);
        let hash = parsed.stream.info_hash.as_deref().and_then(info_hash);
        // Add-ons write the release name first, then lines of their own about it.
        let text = [
            parsed.stream.title.as_deref(),
            parsed.stream.description.as_deref(),
        ]
        .into_iter()
        .flatten()
        .find(|text| !text.trim().is_empty())
        .unwrap_or("");
        let filename = raw["behaviorHints"]["filename"].as_str().unwrap_or("");
        let label = parsed.stream.name.as_deref().unwrap_or("");
        let mut described = text.lines().map(str::trim).filter(|line| !line.is_empty());
        let release_title = described
            .next()
            .or(Some(filename).filter(|name| !name.is_empty()))
            .or(label.lines().next())
            .unwrap_or("");
        let note = described.collect::<Vec<_>>().join("\n");
        let verdict = judge::judge(
            search.wanted,
            &Release {
                parsed: &parsed,
                lines: &[text, filename, label],
                languages: &[],
                seeders: parsed.seeders,
                size: parsed.size,
                pack: parsed.season_pack,
            },
        );
        let reason = if season.is_some() && parsed.season.is_some_and(|s| Some(s) != season) {
            Some("a different season")
        } else if episode.is_some()
            && matching::episode_numbers(strv(&raw, "title"))
                .map(|(_, listed)| !listed.contains(&episode.unwrap_or_default()))
                .unwrap_or_else(|| parsed.episode.is_some_and(|e| Some(e) != episode))
        {
            Some("a different episode")
        } else if !direct && hash.is_none() {
            Some("no usable download link")
        } else if !search.wanted.lenient {
            verdict.misfit
        } else {
            None
        };
        if let Some(reason) = reason {
            count(&mut rejected, reason);
            continue;
        }
        let release = hash.map(|hash| release_key(&hash, raw["fileIdx"].as_i64()));
        let id = ids.take(release.as_ref());
        let mut display = json!({"id":id,"name":format!("{} · {}",verdict.quality(),origin.label),"quality":verdict.label(),
            "size":parsed.size.map(|n|n as f64/1e9),"cached":direct,"availability":if direct{"Direct link · the file is checked when it downloads"}else{"Not checked yet"},
            "verification":"unverified","pack":parsed.season_pack,"mediaId":search.media_id,"season":season,"episode":episode,
            "origin":{"id":origin.id,"name":origin.label,"kind":origin.kind},"releaseTitle":release_title,"note":note,"direct":direct});
        if let Some(at) = remembered {
            display["remembered"] = json!(at);
        }
        verdict.describe(&mut display);
        rows.push(Row {
            source: source(search, raw, display, None, ids.now),
            release,
            magnet: None,
        });
    }
    if streams.len() > MAX_STREAMS {
        rejected.insert(TOO_MANY.into(), streams.len() - MAX_STREAMS);
    }
    (rows, rejected)
}

/// Whether a release's torrent file has to be read before the release can be used: it is the
/// right title, and the origin gave an address for the torrent but not its hash.
pub fn needs_torrent_file(media: &Value, release: &Value) -> bool {
    matching::identity(media, strv(release, "title"), &release["ids"]).is_ok()
        && strv(release, "hash").is_empty()
        && !strv(release, "torrentUrl").is_empty()
}

/// Counts a release that was left out before it reached [`from_releases`].
pub fn left_out(rejected: &mut Rejected, reason: Option<&str>) {
    count(rejected, reason.unwrap_or(TOO_MANY));
}

/// The usable rows among an indexer's or a library's releases. `remembered` is when the origin
/// listed them, for releases that come from memory.
pub fn from_releases(
    search: &Search,
    origin: &Origin,
    media: &Value,
    releases: &[Value],
    remembered: Option<i64>,
    ids: &mut Ids,
) -> (Vec<Row>, Rejected) {
    let (season, episode) = (search.season, search.episode);
    let mut rows = Vec::new();
    let mut rejected = Rejected::new();
    for release in releases {
        let hash = strv(release, "hash");
        let title = strv(release, "title");
        let identity = matching::identity(media, title, &release["ids"]);
        let mut raw = json!({"name":title,"title":title,"infoHash":hash,"magnet":release["magnet"],"torrentRoot":release["torrentRoot"],"indexerId":origin.id,"addonId":origin.id,"addonName":origin.name,"behaviorHints":{"videoSize":release["size"]}});
        let Ok(parsed) = serde_json::from_value::<harbor_core::Stream>(raw.clone())
            .map(harbor_core::parser::parse_stream)
        else {
            count(&mut rejected, "unreadable result");
            continue;
        };
        let languages = release["languages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let pack =
            matching::release_season(title).is_some() && matching::episode_numbers(title).is_none();
        let verdict = judge::judge(
            search.wanted,
            &Release {
                parsed: &parsed,
                lines: &[title],
                languages: &languages,
                seeders: release["seeders"].as_u64().map(|n| n as u32),
                size: release["size"].as_u64(),
                pack,
            },
        );
        let reason = if let Err(error) = identity {
            Some(judge::identity_reason(error))
        } else if info_hash(hash).is_none() {
            Some("no usable download link")
        } else if season.is_some()
            && matching::release_season(title).is_some_and(|s| Some(s) != season)
        {
            Some("a different season")
        } else if episode.is_some()
            && matching::episode_numbers(title)
                .is_some_and(|(_, listed)| !listed.contains(&episode.unwrap_or_default()))
        {
            Some("a different episode")
        } else if !search.wanted.lenient {
            verdict.misfit
        } else {
            None
        };
        if let Some(reason) = reason {
            count(&mut rejected, reason);
            continue;
        }
        raw["identityEvidence"] = json!(identity.unwrap_or_default());
        let key = release_key(&hash.to_ascii_lowercase(), None);
        let id = ids.take(Some(&key));
        let mut display = json!({"id":id,"name":format!("{} · {}",origin.label,title),"releaseTitle":title,"quality":verdict.label(),"size":release["size"].as_u64().map(|s|s as f64/1e9),"pack":pack,"cached":false,"availability":"Not checked yet","verification":"unverified","languageEvidence":"Stated by the release; the audio tracks are not inspected","mediaId":search.media_id,"season":season,"episode":episode,
            "origin":{"id":origin.id,"name":origin.label,"kind":origin.kind},"direct":false});
        if let Some(at) = remembered {
            display["remembered"] = json!(at);
        }
        verdict.describe(&mut display);
        rows.push(Row {
            source: source(search, raw, display, Some(&release["files"]), ids.now),
            release: Some(key),
            magnet: Some(strv(release, "magnet"))
                .filter(|magnet| !magnet.is_empty())
                .map(|magnet| (hash.to_string(), magnet.to_string())),
        });
    }
    (rows, rejected)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "abcdef0123456789abcdef0123456789abcdef01";
    const ADDON: Origin = Origin {
        id: "a1",
        name: "https://addon.example/secret-key/manifest.json",
        label: "Source add-on",
        kind: "addon",
    };
    const INDEXER: Origin = Origin {
        id: "i1",
        name: "My indexer",
        label: "My indexer",
        kind: "indexer",
    };

    fn film() -> Value {
        json!({"id":"tt1","kind":"movie","title":"Dune: Part Two","year":"2024","originalLanguage":"en"})
    }

    fn build<T>(
        media: &Value,
        lenient: bool,
        reuse: &mut Reuse,
        make: impl FnOnce(&Search, &mut Ids) -> T,
    ) -> T {
        let wanted = Wanted::new(
            media,
            None,
            None,
            "1080p or better",
            "Any language",
            40.0,
            lenient,
        );
        let search = Search {
            media_id: "tt1",
            kind: "movie",
            season: None,
            episode: None,
            wanted: &wanted,
        };
        let mut next = 0;
        let mut fresh = || {
            next += 1;
            format!("row{next}")
        };
        make(
            &search,
            &mut Ids {
                now: 1_000,
                fresh: &mut fresh,
                reuse,
            },
        )
    }

    #[test]
    fn a_stream_becomes_a_row_that_says_where_it_came_from_without_the_add_ons_link() {
        let streams = [
            json!({"infoHash":HASH.to_uppercase(),"fileIdx":2,"name":"4K","title":"Dune.Part.Two.2024.2160p.WEB-DL.H.265-FLUX\n👤 120 💾 18 GB"}),
            json!({"infoHash":"nothash","title":"Dune.Part.Two.2024.1080p.WEB-DL-GRP"}),
            json!({"url":"https://files.example/dune.part.two.2024.1080p.mkv","title":"Dune.Part.Two.2024.1080p.WEB-DL-GRP"}),
            json!({"url":"https://files.example/live.m3u8","title":"Dune.Part.Two.2024.1080p.WEB-DL-GRP"}),
        ];
        let (rows, rejected) = build(&film(), false, &mut Reuse::new(), |search, ids| {
            from_streams(search, &ADDON, &streams, None, ids)
        });
        assert_eq!(rows.len(), 2);
        let row = rows[0].display();
        assert_eq!(
            row["origin"],
            json!({"id":"a1","name":"Source add-on","kind":"addon"})
        );
        assert_eq!(
            row["releaseTitle"],
            "Dune.Part.Two.2024.2160p.WEB-DL.H.265-FLUX"
        );
        assert_eq!(row["note"], "👤 120 💾 18 GB");
        assert_eq!(rows[0].release.as_deref(), Some(&*format!("{HASH}:2")));
        assert_eq!(rows[0].source["raw"]["addonId"], "a1");
        assert!(row.get("remembered").is_none());
        assert!(!row.to_string().contains("secret-key"));
        assert_eq!(
            (rows[1].display()["direct"].clone(), rows[1].release.clone()),
            (json!(true), None)
        );
        assert_eq!(rejected["no usable download link"], 2);
    }

    #[test]
    fn a_release_listed_again_keeps_its_row_and_a_remembered_one_says_when() {
        let streams =
            [json!({"infoHash":HASH,"title":"Dune.Part.Two.2024.2160p.WEB-DL.H.265-FLUX"})];
        let mut reuse = Reuse::new();
        let (before, _) = build(&film(), false, &mut reuse, |search, ids| {
            from_streams(search, &ADDON, &streams, Some(700), ids)
        });
        assert_eq!(before[0].display()["remembered"], 700);
        reuse.insert(before[0].release.clone().unwrap(), "kept".into());
        let (after, _) = build(&film(), false, &mut reuse, |search, ids| {
            from_streams(search, &ADDON, &streams, None, ids)
        });
        assert_eq!(after[0].id(), "kept");
        assert!(reuse.is_empty());
    }

    #[test]
    fn what_does_not_fit_is_counted_or_kept_and_marked_when_choosing_by_hand() {
        let streams = [json!({"infoHash":HASH,"title":"Dune.Part.Two.2024.720p.WEB-DL-GRP"})];
        let (rows, rejected) = build(&film(), false, &mut Reuse::new(), |search, ids| {
            from_streams(search, &ADDON, &streams, None, ids)
        });
        assert!(rows.is_empty());
        assert_eq!(rejected.values().sum::<usize>(), 1);
        let (rows, rejected) = build(&film(), true, &mut Reuse::new(), |search, ids| {
            from_streams(search, &ADDON, &streams, None, ids)
        });
        assert_eq!((rows.len(), rejected.len()), (1, 0));
        assert_eq!(rows[0].display()["fits"], false);
    }

    #[test]
    fn an_indexers_release_must_be_the_title_and_name_a_torrent() {
        let media = film();
        let releases = [
            json!({"title":"Dune.Part.Two.2024.2160p.WEB-DL.H.265-FLUX","hash":HASH,"size":18_000_000_000u64,"seeders":40,"magnet":format!("magnet:?xt=urn:btih:{HASH}"),"files":[{"name":"a.mkv"}]}),
            json!({"title":"Dune.1984.1080p.BluRay-GRP","hash":HASH}),
            json!({"title":"Dune.Part.Two.2024.1080p.WEB-DL-GRP","hash":"","torrentUrl":"https://indexer.example/t/1"}),
        ];
        assert!(!needs_torrent_file(&media, &releases[0]));
        assert!(!needs_torrent_file(&media, &releases[1]));
        assert!(needs_torrent_file(&media, &releases[2]));
        let (rows, rejected) = build(&media, false, &mut Reuse::new(), |search, ids| {
            from_releases(search, &INDEXER, &media, &releases, None, ids)
        });
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].display()["origin"]["kind"], "indexer");
        assert_eq!(rows[0].display()["seeders"], 40);
        assert_eq!(rows[0].source["files"][0]["name"], "a.mkv");
        assert_eq!(rows[0].magnet.as_ref().unwrap().0, HASH);
        assert_eq!(rows[0].release.as_deref(), Some(HASH));
        assert_eq!(rejected["no usable download link"], 1);
        assert_eq!(rejected.values().sum::<usize>(), 2);
    }
}
