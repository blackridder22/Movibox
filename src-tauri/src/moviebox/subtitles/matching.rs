//! How well a subtitle fits one exact video file, and which candidate comes first.
use crate::moviebox::bridge::matching::episode_numbers;
use crate::moviebox::{flag, strv};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub(super) const LANGUAGES: [(&str, &str); 8] = [
    ("en", "English"),
    ("fr", "French"),
    ("es", "Spanish"),
    ("pt", "Portuguese"),
    ("de", "German"),
    ("it", "Italian"),
    ("ja", "Japanese"),
    ("ko", "Korean"),
];

pub(super) fn language_name(code: &str) -> &str {
    LANGUAGES
        .iter()
        .find(|(known, _)| *known == code)
        .map_or(code, |(_, name)| name)
}

/// MoviBox's code for a language written as a name, a two- or three-letter code, or a regional
/// variant such as `pt-br`.
pub(super) fn language_tag(value: &str) -> Option<String> {
    let code = match value.trim().to_ascii_lowercase().as_str() {
        "en" | "eng" | "english" => "en",
        "fr" | "fre" | "fra" | "french" => "fr",
        "es" | "spa" | "spanish" | "es-es" | "es-419" | "es-mx" => "es",
        "pt" | "por" | "portuguese" | "pt-pt" | "pt-br" | "pob" | "pb" => "pt",
        "de" | "ger" | "deu" | "german" => "de",
        "it" | "ita" | "italian" => "it",
        "ja" | "jpn" | "japanese" => "ja",
        "ko" | "kor" | "korean" => "ko",
        _ => return None,
    };
    Some(code.into())
}

fn language_variant(value: &str) -> Option<&'static str> {
    match value.trim().to_ascii_lowercase().as_str() {
        "pt-br" | "pob" | "pb" => Some("Brazilian"),
        "es-419" | "es-mx" => Some("Latin American"),
        _ => None,
    }
}

/// The codes OpenSubtitles files a language under.
fn opensubtitles_codes(language: &str) -> &'static [&'static str] {
    match language {
        "en" => &["en"],
        "fr" => &["fr"],
        "es" => &["es"],
        "pt" => &["pt-br", "pt-pt"],
        "de" => &["de"],
        "it" => &["it"],
        "ja" => &["ja"],
        "ko" => &["ko"],
        _ => &[],
    }
}

/// The parts of a release name that decide whether a subtitle's timing fits a file.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Release {
    /// The kind of master the video came from: "bluray", "web", "hdtv", "dvd" or "cam".
    pub source: Option<&'static str>,
    pub group: Option<String>,
    pub editions: Vec<&'static str>,
    pub episode: Option<(i32, Vec<i32>)>,
}

impl Release {
    /// How much this name says about the release, to choose between several names of one file.
    fn evidence(&self) -> usize {
        usize::from(self.source.is_some()) + usize::from(self.group.is_some()) * 2
    }
}

const EXTENSIONS: [&str; 14] = [
    "mkv", "mp4", "avi", "m4v", "mov", "webm", "mpg", "mpeg", "ts", "m2ts", "srt", "vtt", "ass",
    "ssa",
];
/// Words that follow a hyphen inside a release name without being its group.
const NOT_A_GROUP: [&str; 12] = [
    "dl", "hd", "ray", "rip", "ma", "x264", "x265", "h264", "h265", "hevc", "cut", "tv",
];
/// What subtitle sites append after the group: "…-GROUP.HI.en".
const SUBTITLE_TAGS: [&str; 6] = ["hi", "sdh", "cc", "forced", "utf8", "subs"];

fn stem(name: &str) -> &str {
    let mut name = name.trim();
    if let Some((rest, ext)) = name.rsplit_once('.') {
        if EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()) {
            name = rest;
        }
    }
    // Uploader tags such as "[TGx]" come after the group.
    while name.ends_with(']') {
        match name.rfind('[') {
            Some(open) if open > 0 => name = name[..open].trim_end(),
            _ => break,
        }
    }
    name
}

pub(super) fn parse_release(name: &str) -> Release {
    let name = name.lines().next().unwrap_or("");
    let stem = stem(name);
    let lower = stem.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect();
    let mut release = Release {
        episode: episode_numbers(name),
        ..Release::default()
    };
    for (index, word) in words.iter().enumerate() {
        let pair = words
            .get(index + 1)
            .map(|next| format!("{word}{next}"))
            .unwrap_or_default();
        for token in [*word, pair.as_str()] {
            let source = match token {
                "bluray" | "bdrip" | "brrip" | "bdremux" | "remux" | "bdmv" => Some("bluray"),
                "webdl" | "webrip" | "web" | "webhd" | "amzn" | "dsnp" | "hmax" | "atvp" => {
                    Some("web")
                }
                "hdtv" | "pdtv" | "sdtv" | "tvrip" => Some("hdtv"),
                "dvdrip" | "dvd" | "dvdr" | "dvdscr" => Some("dvd"),
                "cam" | "camrip" | "hdcam" | "hdts" | "telesync" | "telecine" => Some("cam"),
                _ => None,
            };
            // The last mention wins: a title can hold one of these words, the release tags follow it.
            release.source = source.or(release.source);
            let edition = match token {
                "extended" => Some("extended"),
                "unrated" | "uncut" => Some("unrated"),
                "theatrical" => Some("theatrical"),
                "imax" => Some("imax"),
                "remastered" => Some("remastered"),
                "directorscut" | "directorcut" | "directors" => Some("directors"),
                _ => None,
            };
            if let Some(edition) = edition.filter(|e| !release.editions.contains(e)) {
                release.editions.push(edition);
            }
        }
    }
    release.editions.sort_unstable();
    release.group = stem.rsplit_once('-').and_then(|(_, tail)| {
        let tail = tail.trim().to_lowercase();
        let mut parts = tail.split(['.', ' ', '_']).filter(|part| !part.is_empty());
        let group = parts.next()?.to_owned();
        let plain = (2..=20).contains(&group.len())
            && group.chars().all(char::is_alphanumeric)
            && !group.chars().all(|c| c.is_ascii_digit())
            && !NOT_A_GROUP.contains(&group.as_str())
            && parts.all(|tag| SUBTITLE_TAGS.contains(&tag) || language_tag(tag).is_some());
        plain.then_some(group)
    });
    release
}

/// The name that says the most about a file's release, out of everything known about it.
pub(super) fn richest_release<'a>(names: impl IntoIterator<Item = &'a str>) -> Release {
    names
        .into_iter()
        .map(parse_release)
        .reduce(|best, next| {
            if next.evidence() > best.evidence() {
                next
            } else {
                best
            }
        })
        .unwrap_or_default()
}

fn episodes_conflict(a: &Release, b: &Release) -> bool {
    match (&a.episode, &b.episode) {
        (Some((season, episodes)), Some((other, others))) => {
            season != other || !episodes.iter().any(|e| others.contains(e))
        }
        _ => false,
    }
}

/// The same group cut the same kind of master: resolution and codec do not change timing.
/// Both names must state their source, so two bare titles such as "X-Men" never count.
pub(super) fn same_release(file: &Release, subtitle: &Release) -> bool {
    file.group.is_some()
        && file.group == subtitle.group
        && source_fit(file, subtitle) == 2
        && file.editions == subtitle.editions
        && !episodes_conflict(file, subtitle)
}

/// 2 when both come from the same kind of master, 0 when they state different ones.
fn source_fit(file: &Release, subtitle: &Release) -> u8 {
    match (file.source, subtitle.source) {
        (Some(a), Some(b)) if a == b => 2,
        (Some(_), Some(_)) => 0,
        _ => 1,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Level {
    /// Only the title (and episode) is known to be right.
    Title,
    Release,
    Hash,
}

impl Level {
    pub(super) fn code(self) -> &'static str {
        match self {
            Level::Hash => "hash",
            Level::Release => "release",
            Level::Title => "title",
        }
    }
    /// How to describe a saved subtitle of this level.
    pub(super) fn evidence(self, series: bool) -> &'static str {
        match (self, series) {
            (Level::Hash, _) => "made for this exact file",
            (Level::Release, _) => "made for the same release",
            (Level::Title, true) => "matches the episode only, so timing may be off",
            (Level::Title, false) => "matches the movie only, so timing may be off",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum HearingImpaired {
    Avoid,
    Allow,
    Prefer,
}

impl HearingImpaired {
    pub(super) fn from_setting(value: &str) -> Self {
        match value {
            "prefer" => Self::Prefer,
            "allow" => Self::Allow,
            _ => Self::Avoid,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Fetch {
    OpenSubtitles(u64),
    Url {
        url: String,
        encoding: Option<String>,
    },
}

#[derive(Clone, Debug)]
pub(super) struct Candidate {
    pub key: String,
    pub origin_id: String,
    pub origin_name: String,
    pub release: String,
    pub language: String,
    pub variant: Option<&'static str>,
    pub level: Level,
    source_fit: u8,
    edition_fit: bool,
    pub hearing_impaired: bool,
    pub machine: bool,
    pub forced: bool,
    trusted: bool,
    downloads: Option<u64>,
    pub fetch: Fetch,
}

impl Candidate {
    pub(super) fn addon(&self) -> bool {
        matches!(self.fetch, Fetch::Url { .. })
    }
    /// What the interface may know: never the download address, which can carry a private token.
    pub(super) fn public(&self, tried: bool, current: bool) -> Value {
        json!({
            "id": self.key,
            "origin": {
                "id": self.origin_id,
                "name": self.origin_name,
                "kind": if self.addon() { "addon" } else { "opensubtitles" },
            },
            "release": self.release,
            "language": self.language,
            "variant": self.variant,
            "match": self.level.code(),
            "hearingImpaired": self.hearing_impaired,
            "machineTranslated": self.machine,
            "forced": self.forced,
            "trusted": self.trusted,
            "downloads": self.downloads,
            "tried": tried,
            "current": current,
        })
    }
}

/// What a search needs to know about the video.
#[derive(Clone, Debug, Default)]
pub(super) struct Video {
    pub media_id: String,
    pub series: bool,
    pub season: Option<i32>,
    /// One episode, or several when a single file holds more than one.
    pub episodes: Vec<i32>,
    pub release: Release,
}

impl Video {
    pub(super) fn multi_episode(&self) -> bool {
        self.episodes.len() > 1
    }
    fn numbered(&self) -> Option<(i32, &[i32])> {
        self.season
            .filter(|_| self.series && !self.episodes.is_empty())
            .map(|season| (season, self.episodes.as_slice()))
    }
    fn imdb(&self) -> Option<u64> {
        self.media_id.strip_prefix("tt")?.parse().ok()
    }
    fn tmdb(&self) -> Option<u64> {
        self.media_id.strip_prefix("tmdb:")?.parse().ok()
    }
}

/// The search OpenSubtitles asks for: a show's own id goes in `parent_imdb_id` with the season
/// and episode numbers, and parameters are sorted, lowercase and free of leading zeros so the
/// service answers without a redirect. `None` when nothing identifies the video.
pub(super) fn opensubtitles_query(
    video: &Video,
    languages: &[String],
    hash: Option<&str>,
) -> Option<Vec<(&'static str, String)>> {
    let mut query = Vec::new();
    match (video.numbered(), video.imdb(), video.tmdb()) {
        (Some(_), Some(id), _) => query.push(("parent_imdb_id", id.to_string())),
        (Some(_), None, Some(id)) => query.push(("parent_tmdb_id", id.to_string())),
        (None, Some(id), _) => query.push(("imdb_id", id.to_string())),
        (None, None, Some(id)) => query.push(("tmdb_id", id.to_string())),
        _ => {}
    }
    if query.is_empty() && hash.is_none() {
        return None;
    }
    if let Some((season, episodes)) = video.numbered() {
        query.push(("season_number", season.to_string()));
        query.push(("episode_number", episodes[0].to_string()));
    }
    let mut codes: Vec<&str> = languages
        .iter()
        .flat_map(|language| opensubtitles_codes(language).iter().copied())
        .collect();
    codes.sort_unstable();
    codes.dedup();
    if codes.is_empty() {
        return None;
    }
    query.push(("languages", codes.join(",")));
    // Machine translations are left out by default; MoviBox lists them, marked, and ranks them last.
    query.push(("machine_translated", "include".into()));
    if let Some(hash) = hash {
        query.push(("moviehash", hash.to_ascii_lowercase()));
    }
    query.sort_by_key(|(name, _)| *name);
    Some(query)
}

fn one_line(value: &str) -> String {
    value
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .chars()
        .take(200)
        .collect()
}

fn candidate(
    key: String,
    origin: (&str, &str),
    release: String,
    language: (&str, &str),
    hash: bool,
    names: &[&str],
    video: &Video,
    fetch: Fetch,
) -> Option<Candidate> {
    let releases: Vec<Release> = names.iter().map(|name| parse_release(name)).collect();
    let same = releases.iter().any(|r| same_release(&video.release, r));
    if !hash && releases.iter().any(|r| video_conflict(video, r)) {
        return None;
    }
    let best = releases
        .iter()
        .max_by_key(|r| source_fit(&video.release, r))
        .cloned()
        .unwrap_or_default();
    Some(Candidate {
        key,
        origin_id: origin.0.into(),
        origin_name: origin.1.into(),
        release,
        language: language.0.into(),
        variant: language_variant(language.1),
        level: if hash {
            Level::Hash
        } else if same {
            Level::Release
        } else {
            Level::Title
        },
        source_fit: source_fit(&video.release, &best),
        edition_fit: video.release.editions == best.editions,
        hearing_impaired: false,
        machine: false,
        forced: false,
        trusted: false,
        downloads: None,
        fetch,
    })
}

/// The name itself says it belongs to another episode.
fn video_conflict(video: &Video, release: &Release) -> bool {
    match (video.numbered(), &release.episode) {
        (Some((season, episodes)), Some((other, others))) => {
            season != *other || !episodes.iter().all(|e| others.contains(e))
        }
        _ => false,
    }
}

/// One OpenSubtitles search result, or `None` when it is for another language, episode or title.
pub(super) fn from_opensubtitles(
    item: &Value,
    video: &Video,
    languages: &[String],
) -> Option<Candidate> {
    let a = &item["attributes"];
    let language = language_tag(strv(a, "language")).filter(|l| languages.contains(l))?;
    let files = a["files"].as_array()?;
    // A subtitle split over several files cannot be saved as one sidecar.
    if files.len() != 1 {
        return None;
    }
    let file_id = files[0]["file_id"].as_u64()?;
    let hash = flag(a, "moviehash_match");
    let details = &a["feature_details"];
    let names = [strv(a, "release"), strv(&files[0], "file_name")];
    let mut found = candidate(
        format!("os:{file_id}"),
        ("opensubtitles", "OpenSubtitles"),
        one_line(names.iter().find(|name| !name.trim().is_empty())?),
        (&language, strv(a, "language")),
        hash,
        &names,
        video,
        Fetch::OpenSubtitles(file_id),
    )?;
    if !hash {
        if let Some((season, episodes)) = video.numbered() {
            let stated = (
                details["season_number"].as_i64(),
                details["episode_number"].as_i64(),
            );
            match stated {
                (Some(s), Some(e)) => {
                    if s != i64::from(season) || !episodes.iter().any(|n| i64::from(*n) == e) {
                        return None;
                    }
                }
                // Unknown episode numbers are only safe with evidence for this exact release.
                _ if found.level == Level::Title => return None,
                _ => {}
            }
            if video.multi_episode() {
                return None;
            }
        }
        let stated = if video.numbered().is_some() {
            details["parent_imdb_id"].as_u64()
        } else {
            details["imdb_id"].as_u64()
        };
        if stated.zip(video.imdb()).is_some_and(|(a, b)| a != b) {
            return None;
        }
    }
    found.hearing_impaired = flag(a, "hearing_impaired");
    found.machine = flag(a, "machine_translated") || flag(a, "ai_translated");
    found.forced = flag(a, "foreign_parts_only");
    found.trusted = flag(a, "from_trusted");
    found.downloads = a["download_count"].as_u64();
    Some(found)
}

/// One entry of a Stremio subtitle add-on's reply. The protocol only promises an address and a
/// language, so anything else it says about itself is read when present.
pub(super) fn from_addon(
    item: &Value,
    addon: (&str, &str),
    video: &Video,
    languages: &[String],
) -> Option<Candidate> {
    let language = language_tag(strv(item, "lang")).filter(|l| languages.contains(l))?;
    let url = strv(item, "url");
    if url.is_empty() || video.multi_episode() {
        return None;
    }
    let name = [
        "title",
        "name",
        "label",
        "release",
        "releaseName",
        "fileName",
        "filename",
    ]
    .iter()
    .map(|key| one_line(strv(item, key)))
    .find(|value| !value.is_empty())
    .unwrap_or_default();
    let digest = Sha256::digest(url.as_bytes());
    let key = format!(
        "addon:{}:{}",
        addon.0,
        digest[..8]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    );
    let encoding = ["SubEncoding", "encoding"]
        .iter()
        .map(|key| strv(item, key))
        .find(|value| !value.is_empty())
        .map(str::to_owned);
    let mut found = candidate(
        key,
        addon,
        name.clone(),
        (&language, strv(item, "lang")),
        false,
        &[&name],
        video,
        Fetch::Url {
            url: url.into(),
            encoding,
        },
    )?;
    let lower = name.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect();
    let tail = &words[words.len().saturating_sub(4)..];
    let stated = |keys: &[&str]| keys.iter().any(|key| flag(item, key));
    found.hearing_impaired = stated(&["hearing_impaired", "hearingImpaired", "hi"])
        || words.contains(&"sdh")
        || tail.contains(&"hi");
    found.machine = stated(&["machine_translated", "ai_translated", "machineTranslated"])
        || [
            "machine translat",
            "ai translat",
            "auto translat",
            "google translat",
        ]
        .iter()
        .any(|phrase| words.join(" ").contains(phrase));
    found.forced = stated(&["foreign_parts_only", "forced"]) || words.contains(&"forced");
    Some(found)
}

/// Best first. A subtitle the user already replaced, a forced-only file and a machine
/// translation each rank below everything else; then the match with the file decides, and the
/// hearing-impaired setting only chooses between equally good matches.
pub(super) fn rank(candidates: &mut [Candidate], hearing: HearingImpaired, tried: &[String]) {
    candidates.sort_by_key(|c| {
        let hearing = match hearing {
            HearingImpaired::Avoid => !c.hearing_impaired,
            HearingImpaired::Prefer => c.hearing_impaired,
            HearingImpaired::Allow => false,
        };
        std::cmp::Reverse((
            !tried.contains(&c.key),
            !c.forced,
            !c.machine,
            c.level,
            hearing,
            c.source_fit,
            c.edition_fit,
            c.trusted,
            c.downloads.unwrap_or(0),
        ))
    });
}

/// What an unattended search may save, and what it passed over.
#[derive(Debug, Default)]
pub(super) struct Automatic<'a> {
    pub picks: Vec<&'a Candidate>,
    /// Passed over because exact matching is on, or one file holds several episodes.
    pub weak: usize,
    /// Machine translations held back while a human one may still appear.
    pub machine: usize,
}

pub(super) fn automatic<'a>(
    ranked: &'a [Candidate],
    video: &Video,
    exact_only: bool,
    machine_allowed: bool,
    tried: &[String],
) -> Automatic<'a> {
    let mut result = Automatic::default();
    let needed = if video.multi_episode() {
        Level::Hash
    } else if exact_only {
        Level::Release
    } else {
        Level::Title
    };
    for candidate in ranked {
        if candidate.forced || tried.contains(&candidate.key) {
            continue;
        }
        if candidate.level < needed {
            result.weak += 1;
        } else {
            result.picks.push(candidate);
        }
    }
    // A machine translation is a last resort: never while one made by a person can be had.
    if !machine_allowed || result.picks.iter().any(|candidate| !candidate.machine) {
        let before = result.picks.len();
        result.picks.retain(|candidate| !candidate.machine);
        result.machine = before - result.picks.len();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(name: &str) -> Video {
        Video {
            media_id: "tt0903747".into(),
            series: true,
            season: Some(1),
            episodes: vec![2],
            release: parse_release(name),
        }
    }
    fn result(file_id: u64, release: &str, extra: Value) -> Value {
        let mut attributes = json!({
            "language":"fr","release":release,"download_count":10,
            "feature_details":{"season_number":1,"episode_number":2,"parent_imdb_id":903747},
            "files":[{"file_id":file_id,"file_name":format!("{release}.srt")}]
        });
        for (key, value) in extra.as_object().unwrap() {
            attributes[key] = value.clone();
        }
        json!({ "attributes": attributes })
    }
    fn french() -> Vec<String> {
        vec!["fr".into()]
    }

    #[test]
    fn release_names_are_compared_by_their_parts() {
        let file = parse_release("Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-NTb[TGx].mkv");
        assert_eq!(file.source, Some("web"));
        assert_eq!(file.group.as_deref(), Some("ntb"));
        assert_eq!(file.episode, Some((1, vec![2])));
        // Another resolution, codec and container of the same group's WEB release.
        assert!(same_release(
            &file,
            &parse_release("show s01e02 720p WEBRip x265-NTb")
        ));
        assert!(!same_release(
            &file,
            &parse_release("Show.S01E02.1080p.WEB-DL.H.264-FLUX")
        ));
        assert!(!same_release(
            &file,
            &parse_release("Show.S01E02.720p.HDTV.x264-NTb")
        ));
        assert!(!same_release(
            &file,
            &parse_release("Show.S01E03.1080p.WEB-DL.H.264-NTb")
        ));
        assert!(!same_release(&file, &parse_release("Show S01E02")));
        // A file MoviBox named itself says nothing about its release.
        let plain = parse_release("Show S01E02.mkv");
        assert_eq!(plain.group, None);
        assert!(!same_release(&plain, &parse_release("Show S01E02")));
        assert!(!same_release(
            &parse_release("X-Men"),
            &parse_release("X-Men")
        ));

        let cut = parse_release("Film.2010.Extended.Directors.Cut.BluRay.x264-GRP");
        assert_eq!(cut.editions, vec!["directors", "extended"]);
        assert!(!same_release(
            &cut,
            &parse_release("Film.2010.BluRay.x264-GRP")
        ));
        for (name, group) in [
            ("Film.2010.1080p.WEB-DL", None),
            ("Film.2010.DTS-HD.MA.5.1", None),
            ("Film.2010.Blu-Ray", None),
            ("Film.2010.BDRip.XviD-AMIABLE", Some("amiable")),
            ("Show.S01E02.720p.BluRay.x264-DEMAND.HI.en", Some("demand")),
            ("Spider-Man.2002.1080p.BluRay.x264", None),
        ] {
            assert_eq!(parse_release(name).group.as_deref(), group, "{name}");
        }
        assert_eq!(parse_release("Film.2010.Blu-Ray").source, Some("bluray"));
        assert_eq!(
            parse_release("Charlottes.Web.2006.1080p.BluRay.x264-GRP").source,
            Some("bluray")
        );
        let richest = richest_release(["Film (2010).mkv", "Film.2010.1080p.BluRay.x264-GRP.mkv"]);
        assert_eq!(richest.group.as_deref(), Some("grp"));
    }

    #[test]
    fn hash_then_release_then_episode_and_flags_decide_the_order() {
        let video = video("Show.S01E02.1080p.WEB-DL.H.264-NTb.mkv");
        let items = [
            result(
                1,
                "Show.S01E02.HDTV.x264-LOL",
                json!({"download_count":9000}),
            ),
            result(2, "Show.S01E02.1080p.WEB.H264-OTHER", json!({})),
            result(3, "Show.S01E02.720p.WEB-DL.x264-NTb", json!({})),
            result(
                4,
                "Show.S01E02.720p.WEB-DL.x264-NTb",
                json!({"hearing_impaired":true,"download_count":500}),
            ),
            result(
                5,
                "Show.S01E02.BluRay.x264-DEMAND",
                json!({"moviehash_match":true,"hearing_impaired":true}),
            ),
            result(
                6,
                "Show.S01E02.1080p.WEB-DL.H.264-NTb",
                json!({"moviehash_match":true,"ai_translated":true}),
            ),
            result(
                7,
                "Show.S01E02.1080p.WEB-DL.H.264-NTb",
                json!({"foreign_parts_only":true}),
            ),
        ];
        let mut found: Vec<Candidate> = items
            .iter()
            .filter_map(|item| from_opensubtitles(item, &video, &french()))
            .collect();
        assert_eq!(found.len(), 7);
        rank(&mut found, HearingImpaired::Avoid, &[]);
        let order = |found: &[Candidate]| found.iter().map(|c| c.key.clone()).collect::<Vec<_>>();
        // The exact file first even though it is hearing impaired, then the same release without
        // and with it, then the same kind of source, then the rest. Machine and forced last.
        assert_eq!(
            order(&found),
            ["os:5", "os:3", "os:4", "os:2", "os:1", "os:6", "os:7"]
        );
        assert_eq!(found[0].level, Level::Hash);
        assert_eq!(found[1].level, Level::Release);
        assert_eq!(found[3].level, Level::Title);
        assert!(found[5].machine && found[6].forced);

        rank(&mut found, HearingImpaired::Prefer, &[]);
        assert_eq!(order(&found)[..3], ["os:5", "os:4", "os:3"]);
        rank(&mut found, HearingImpaired::Avoid, &["os:5".into()]);
        assert_eq!(order(&found)[0], "os:3");
        assert_eq!(order(&found)[6], "os:5");
    }

    #[test]
    fn an_unattended_search_respects_exact_matching_machine_translations_and_earlier_choices() {
        let video = video("Show.S01E02.1080p.WEB-DL.H.264-NTb.mkv");
        let items = [
            result(1, "Show.S01E02.HDTV.x264-LOL", json!({})),
            result(
                3,
                "Show.S01E02.720p.WEB-DL.x264-NTb",
                json!({"machine_translated":true}),
            ),
            result(
                7,
                "Show.S01E02.1080p.WEB-DL.H.264-NTb",
                json!({"foreign_parts_only":true}),
            ),
        ];
        let mut found: Vec<Candidate> = items
            .iter()
            .filter_map(|item| from_opensubtitles(item, &video, &french()))
            .collect();
        rank(&mut found, HearingImpaired::Avoid, &[]);
        let keys = |a: &Automatic| a.picks.iter().map(|c| c.key.clone()).collect::<Vec<_>>();
        // A subtitle made by a person exists, so the machine translation is left alone.
        let loose = automatic(&found, &video, false, true, &[]);
        assert_eq!((keys(&loose), loose.machine), (vec!["os:1".to_string()], 1));
        let held = automatic(&found, &video, false, false, &[]);
        assert_eq!((keys(&held), held.machine), (vec!["os:1".to_string()], 1));
        let exact = automatic(&found, &video, true, false, &[]);
        assert_eq!((exact.picks.len(), exact.weak, exact.machine), (0, 1, 1));
        let tried = automatic(&found, &video, false, true, &["os:1".into()]);
        assert_eq!(keys(&tried), ["os:3"]);

        let mut pack = video.clone();
        pack.episodes = vec![1, 2];
        let several = automatic(&found, &pack, false, true, &[]);
        assert_eq!((several.picks.len(), several.weak), (0, 2));
    }

    #[test]
    fn results_for_another_episode_show_or_language_are_dropped() {
        let video = video("Show.S01E02.1080p.WEB-DL.H.264-NTb.mkv");
        let keep = |item: Value| from_opensubtitles(&item, &video, &french()).is_some();
        assert!(keep(result(1, "Show.S01E02.HDTV", json!({}))));
        assert!(!keep(result(
            1,
            "Show.S01E02.HDTV",
            json!({"language":"en"})
        )));
        assert!(!keep(result(
            1,
            "Show.S01E03.HDTV",
            json!({"feature_details":{"season_number":1,"episode_number":3}})
        )));
        assert!(!keep(result(
            1,
            "Other.S01E02.HDTV",
            json!({"feature_details":{"season_number":1,"episode_number":2,"parent_imdb_id":42}})
        )));
        // No episode numbers: kept only when the release itself matches.
        assert!(!keep(result(1, "Show.HDTV", json!({"feature_details":{}}))));
        assert!(keep(result(
            1,
            "Show.S01E02.720p.WEB-DL.x264-NTb",
            json!({"feature_details":{}})
        )));
        // The name contradicts the listing: a mislabeled upload.
        assert!(!keep(result(1, "Show.S01E09.HDTV.x264-LOL", json!({}))));
        assert!(keep(result(
            1,
            "Show.S01E09.HDTV.x264-LOL",
            json!({"moviehash_match":true})
        )));
        let mut two_files = result(1, "Show.S01E02.HDTV", json!({}));
        two_files["attributes"]["files"] = json!([{"file_id":1},{"file_id":2}]);
        assert!(!keep(two_files));
        let brazilian = result(9, "Show.S01E02.HDTV", json!({"language":"pt-br"}));
        let found = from_opensubtitles(&brazilian, &video, &["pt".into()]).unwrap();
        assert_eq!(
            (found.language.as_str(), found.variant),
            ("pt", Some("Brazilian"))
        );
    }

    #[test]
    fn addon_results_are_judged_by_the_same_rules() {
        let video = video("Show.S01E02.1080p.WEB-DL.H.264-NTb.mkv");
        let addon = ("subs", "Owned subtitles");
        let entry = |item: Value| from_addon(&item, addon, &video, &french());
        let bare =
            entry(json!({"lang":"fre","url":"https://subs.invalid/a?token=secret"})).unwrap();
        assert_eq!((bare.level, bare.release.as_str()), (Level::Title, ""));
        assert!(bare.addon());
        assert!(!bare.public(false, false).to_string().contains("secret"));
        let named = entry(json!({"lang":"French","url":"https://subs.invalid/b","title":"Show.S01E02.720p.WEB-DL.x264-NTb","SubEncoding":"CP1252"})).unwrap();
        assert_eq!(named.level, Level::Release);
        assert_eq!(
            named.fetch,
            Fetch::Url {
                url: "https://subs.invalid/b".into(),
                encoding: Some("CP1252".into())
            }
        );
        let impaired =
            entry(json!({"lang":"fr","url":"https://subs.invalid/c","name":"Show S01E02 WEB SDH"}))
                .unwrap();
        assert!(impaired.hearing_impaired);
        let machine = entry(json!({"lang":"fr","url":"https://subs.invalid/d","name":"Show S01E02 (machine translated)"})).unwrap();
        assert!(machine.machine);
        assert!(entry(json!({"lang":"eng","url":"https://subs.invalid/e"})).is_none());
        assert!(entry(json!({"lang":"fr","url":""})).is_none());
        assert!(entry(
            json!({"lang":"fr","url":"https://subs.invalid/f","title":"Show.S01E05.HDTV"})
        )
        .is_none());
        assert_ne!(bare.key, named.key);

        let mut found = vec![bare, impaired, machine, named];
        rank(&mut found, HearingImpaired::Avoid, &[]);
        assert_eq!(found[0].level, Level::Release);
        assert!(found[3].machine);
        // Exact matching skips the add-on results that carry no evidence, and counts them.
        let exact = automatic(&found, &video, true, true, &[]);
        assert_eq!((exact.picks.len(), exact.weak), (1, 3));
    }

    #[test]
    fn a_series_is_searched_by_the_show_id_with_season_and_episode() {
        let video = video("Show S01E02.mkv");
        let languages = vec!["pt".to_string(), "en".to_string()];
        let query = opensubtitles_query(&video, &languages, Some("00AB34cd56ef7890")).unwrap();
        assert_eq!(
            query,
            [
                ("episode_number", "2".to_string()),
                ("languages", "en,pt-br,pt-pt".to_string()),
                ("machine_translated", "include".to_string()),
                ("moviehash", "00ab34cd56ef7890".to_string()),
                ("parent_imdb_id", "903747".to_string()),
                ("season_number", "1".to_string()),
            ]
        );
        let movie = Video {
            media_id: "tt0012345".into(),
            ..Video::default()
        };
        assert_eq!(
            opensubtitles_query(&movie, &french(), None).unwrap(),
            [
                ("imdb_id", "12345".to_string()),
                ("languages", "fr".to_string()),
                ("machine_translated", "include".to_string()),
            ]
        );
        let other = Video {
            media_id: "tmdb:603".into(),
            series: true,
            season: Some(2),
            episodes: vec![4],
            ..Video::default()
        };
        let query = opensubtitles_query(&other, &french(), None).unwrap();
        assert!(query.contains(&("parent_tmdb_id", "603".to_string())));
        let unknown = Video {
            media_id: "custom-id".into(),
            ..Video::default()
        };
        assert!(opensubtitles_query(&unknown, &french(), None).is_none());
        assert!(opensubtitles_query(&unknown, &french(), Some("00ab34cd56ef7890")).is_some());
    }

    #[test]
    fn language_names_codes_and_variants_resolve_to_one_code() {
        for (written, code) in [
            ("French", "fr"),
            ("fre", "fr"),
            ("pob", "pt"),
            ("pt-BR", "pt"),
            ("por", "pt"),
            ("GER", "de"),
        ] {
            assert_eq!(language_tag(written).as_deref(), Some(code));
        }
        assert_eq!(language_tag("srt"), None);
        assert_eq!(language_name("pt"), "Portuguese");
        assert_eq!(HearingImpaired::from_setting(""), HearingImpaired::Avoid);
    }
}
