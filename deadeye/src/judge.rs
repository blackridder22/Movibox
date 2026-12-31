//! Reads what a release says about itself and decides whether it is what the user asked for.
//!
//! Release names are free text, so every reading here prefers "not stated" to a wrong guess:
//! a title word such as "It" or "The Italian Job" must never be taken for an audio language.

use crate::{flag, matching, resolution_height, strv};
use harbor_core::{AudioCodec, Codec, HdrFormat, ParsedStream, Source};
use serde_json::{json, Value};

/// Code, name, the words that state it in any case, and the short forms that count only in capitals.
const LANGUAGES: &[(&str, &str, &[&str], &[&str])] = &[
    ("en", "English", &["english"], &["ENG"]),
    (
        "fr",
        "French",
        &["french", "truefrench", "francais", "français"],
        &["FRE", "FRA", "VF", "VFF", "VFQ", "VFI", "VF2", "VOF"],
    ),
    (
        "es",
        "Spanish",
        &["spanish", "espanol", "español", "castellano", "latino"],
        &["SPA", "ESP", "LAT"],
    ),
    ("de", "German", &["german", "deutsch"], &["GER", "DEU"]),
    ("it", "Italian", &["italian", "italiano"], &["ITA"]),
    (
        "pt",
        "Portuguese",
        &["portuguese", "portugues", "português", "dublado"],
        &["POR", "PTBR"],
    ),
    ("ja", "Japanese", &["japanese"], &["JPN", "JAP"]),
    ("ko", "Korean", &["korean"], &["KOR"]),
    (
        "zh",
        "Chinese",
        &["chinese", "mandarin", "cantonese"],
        &["CHI", "CHN", "ZHO"],
    ),
    ("hi", "Hindi", &["hindi"], &["HIN"]),
    ("ta", "Tamil", &["tamil"], &["TAM"]),
    ("te", "Telugu", &["telugu"], &["TEL"]),
    ("ml", "Malayalam", &["malayalam"], &["MAL"]),
    ("kn", "Kannada", &["kannada"], &["KAN"]),
    ("bn", "Bengali", &["bengali"], &["BEN"]),
    ("pa", "Punjabi", &["punjabi"], &[]),
    ("mr", "Marathi", &["marathi"], &[]),
    ("ru", "Russian", &["russian"], &["RUS"]),
    ("uk", "Ukrainian", &["ukrainian"], &["UKR"]),
    ("pl", "Polish", &["polish", "polski", "lektor"], &[]),
    ("nl", "Dutch", &["dutch"], &["NLD", "DUT"]),
    ("tr", "Turkish", &["turkish"], &["TUR"]),
    ("ar", "Arabic", &["arabic"], &["ARA"]),
    ("sv", "Swedish", &["swedish"], &["SWE"]),
    ("no", "Norwegian", &["norwegian"], &[]),
    ("da", "Danish", &["danish"], &[]),
    ("fi", "Finnish", &["finnish"], &[]),
    ("cs", "Czech", &["czech"], &["CZE"]),
    ("hu", "Hungarian", &["hungarian"], &["HUN"]),
    ("el", "Greek", &["greek"], &[]),
    ("ro", "Romanian", &["romanian"], &[]),
    ("he", "Hebrew", &["hebrew"], &["HEB"]),
    ("th", "Thai", &["thai"], &["THA"]),
    ("vi", "Vietnamese", &["vietnamese"], &["VIE"]),
    ("id", "Indonesian", &["indonesian"], &[]),
    ("fa", "Persian", &["persian", "farsi"], &[]),
];

/// Flag emoji are written as two regional letters; these are the countries add-ons use for a language.
const FLAGS: &[(&str, &str)] = &[
    ("GB", "en"),
    ("US", "en"),
    ("AU", "en"),
    ("CA", "en"),
    ("FR", "fr"),
    ("ES", "es"),
    ("MX", "es"),
    ("AR", "es"),
    ("DE", "de"),
    ("AT", "de"),
    ("IT", "it"),
    ("PT", "pt"),
    ("BR", "pt"),
    ("JP", "ja"),
    ("KR", "ko"),
    ("CN", "zh"),
    ("TW", "zh"),
    ("HK", "zh"),
    ("IN", "hi"),
    ("RU", "ru"),
    ("UA", "uk"),
    ("PL", "pl"),
    ("NL", "nl"),
    ("TR", "tr"),
    ("SA", "ar"),
    ("AE", "ar"),
    ("EG", "ar"),
    ("SE", "sv"),
    ("NO", "no"),
    ("DK", "da"),
    ("FI", "fi"),
    ("CZ", "cs"),
    ("HU", "hu"),
    ("GR", "el"),
    ("RO", "ro"),
    ("IL", "he"),
    ("TH", "th"),
    ("VN", "vi"),
    ("ID", "id"),
    ("IR", "fa"),
];

/// Where a title was made, for catalogs that give a country and no language.
const COUNTRIES: &[(&str, &str)] = &[
    ("united states", "en"),
    ("usa", "en"),
    ("us", "en"),
    ("united kingdom", "en"),
    ("uk", "en"),
    ("australia", "en"),
    ("canada", "en"),
    ("ireland", "en"),
    ("new zealand", "en"),
    ("france", "fr"),
    ("germany", "de"),
    ("austria", "de"),
    ("spain", "es"),
    ("mexico", "es"),
    ("argentina", "es"),
    ("colombia", "es"),
    ("chile", "es"),
    ("italy", "it"),
    ("japan", "ja"),
    ("south korea", "ko"),
    ("korea", "ko"),
    ("china", "zh"),
    ("hong kong", "zh"),
    ("taiwan", "zh"),
    ("brazil", "pt"),
    ("portugal", "pt"),
    ("russia", "ru"),
    ("sweden", "sv"),
    ("denmark", "da"),
    ("norway", "no"),
    ("finland", "fi"),
    ("netherlands", "nl"),
    ("poland", "pl"),
    ("turkey", "tr"),
    ("thailand", "th"),
];

const TECHNICAL: &[&str] = &[
    "2160p", "1080p", "1080i", "720p", "576p", "480p", "4k", "uhd", "web", "webrip", "webdl",
    "bluray", "bdrip", "brrip", "hdrip", "hdtv", "dvdrip", "remux", "x264", "x265", "h264", "h265",
    "hevc", "xvid", "avc", "hdr", "10bit",
];

/// Words that say a copy was filmed in a cinema or leaked before release, in any case.
const CINEMA_WORDS: &[&str] = &[
    "cam",
    "camrip",
    "hdcam",
    "hqcam",
    "telesync",
    "hdts",
    "tsrip",
    "pdvd",
    "pdvdrip",
    "telecine",
    "hdtc",
    "dvdscr",
    "dvdscreener",
    "screener",
    "bdscr",
    "webscr",
    "predvd",
    "predvdrip",
];
const CINEMA_PAIRS: &[(&str, &str)] = &[
    ("hd", "cam"),
    ("hq", "cam"),
    ("new", "cam"),
    ("clean", "cam"),
    ("hd", "ts"),
    ("hd", "tc"),
    ("web", "scr"),
    ("dvd", "scr"),
    ("bd", "scr"),
    ("pre", "dvd"),
];

const SUBTITLE_WORDS: &[&str] = &[
    "sub",
    "subs",
    "subbed",
    "subtitle",
    "subtitles",
    "esub",
    "esubs",
    "msub",
    "msubs",
    "softsub",
    "softsubs",
    "hardsub",
    "hardsubs",
    "subfrench",
    "vostfr",
    "vost",
    "legendado",
    "legendas",
    "napisy",
];

fn language_code(value: &str) -> Option<&'static str> {
    let value = value.trim();
    let lower = value.to_lowercase();
    let short = lower.split(['-', '_']).next().unwrap_or("");
    LANGUAGES
        .iter()
        .find(|(code, name, words, codes)| {
            short == *code
                || lower == name.to_lowercase()
                || words.contains(&lower.as_str())
                || codes.iter().any(|c| c.eq_ignore_ascii_case(value))
        })
        .map(|l| l.0)
        // TMDB writes Cantonese as "cn".
        .or((short == "cn").then_some("zh"))
}

fn language_name(code: &str) -> &'static str {
    LANGUAGES
        .iter()
        .find(|l| l.0 == code)
        .map(|l| l.1)
        .unwrap_or("Another language")
}

/// The language a title was made in, when its catalog entry says or implies it.
fn original_language(media: &Value) -> Option<&'static str> {
    language_code(strv(media, "originalLanguage")).or_else(|| {
        let first = strv(media, "country")
            .split(',')
            .next()?
            .trim()
            .to_lowercase();
        COUNTRIES.iter().find(|c| c.0 == first).map(|c| c.1)
    })
}

#[derive(Clone, Debug, PartialEq)]
enum Language {
    Any,
    Original,
    Named(&'static str),
}

/// What a search asked for.
pub struct Wanted {
    lowest: i64,
    highest: i64,
    language: Language,
    original: Option<&'static str>,
    max_bytes: f64,
    movie: bool,
    /// Releases that miss the quality, audio or size are kept and marked instead of dropped.
    pub lenient: bool,
    titles: Vec<Vec<String>>,
    episode_title: Vec<String>,
}

fn words(value: &str) -> Vec<String> {
    matching::normalize(value)
        .split_whitespace()
        .map(String::from)
        .collect()
}

impl Wanted {
    pub fn new(
        media: &Value,
        season: Option<i32>,
        episode: Option<i32>,
        quality: &str,
        language: &str,
        max_gb: f64,
        lenient: bool,
    ) -> Self {
        let lowest = resolution_height(quality);
        let mut titles = matching::aliases(media)
            .iter()
            .map(|a| words(a))
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>();
        titles.sort_by_key(|w| std::cmp::Reverse(w.len()));
        let episode_title = media["episodes"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|e| {
                season.is_some()
                    && episode.is_some()
                    && e["season"].as_i64() == season.map(i64::from)
                    && e["episode"].as_i64() == episode.map(i64::from)
            })
            .map(|e| words(strv(e, "title")))
            .unwrap_or_default();
        Wanted {
            lowest,
            highest: if lowest > 0 && quality.to_lowercase().contains("only") {
                lowest
            } else {
                i64::MAX
            },
            language: match language.trim() {
                "" | "Any language" => Language::Any,
                "Original language" => Language::Original,
                other => language_code(other).map_or(Language::Any, Language::Named),
            },
            original: original_language(media),
            max_bytes: max_gb * 1e9,
            movie: strv(media, "kind") == "movie",
            lenient,
            titles,
            episode_title,
        }
    }
}

/// What a release states about its audio.
#[derive(Debug, Default, PartialEq)]
struct Stated {
    languages: Vec<&'static str>,
    /// Says it carries several audio tracks without naming them all.
    multi: bool,
    /// Says the audio is a dub without naming the language.
    dubbed: bool,
    cinema: bool,
}

fn marker(lower: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.len() <= 3 && s.chars().all(|c| c.is_ascii_digit());
    let year = lower.len() == 4
        && (lower.starts_with("19") || lower.starts_with("20"))
        && lower.chars().all(|c| c.is_ascii_digit());
    let numbered = |prefix: char| {
        lower
            .strip_prefix(prefix)
            .is_some_and(|rest| digits(rest.split('e').next().unwrap_or("")))
    };
    let cross = lower
        .split_once('x')
        .is_some_and(|(s, e)| digits(s) && digits(e));
    year || numbered('s') || numbered('e') || cross || lower == "season"
}

/// Reads one line. `group` is the release group, which is a name and never a language.
fn read_line(line: &str, wanted: &Wanted, group: &str, stated: &mut Stated) {
    let tokens = line
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>();
    let lower = tokens.iter().map(|t| t.to_lowercase()).collect::<Vec<_>>();
    let title = wanted
        .titles
        .iter()
        .find(|t| lower.starts_with(t))
        .map(Vec::len);
    let technical = lower.iter().position(|t| TECHNICAL.contains(&t.as_str()));
    // Without the title in front, only what follows the year or episode number describes the file.
    let start = title.unwrap_or_else(|| {
        let limit = technical.unwrap_or(lower.len());
        match lower[..limit].iter().rposition(|t| marker(t)) {
            Some(index) => index + 1,
            None if technical.is_some() => limit,
            None => 0,
        }
    });
    let mut skip = vec![false; tokens.len()];
    if !wanted.episode_title.is_empty() {
        if let Some(at) = lower[start..]
            .windows(wanted.episode_title.len())
            .position(|w| w == wanted.episode_title.as_slice())
        {
            for flag in &mut skip[start + at..start + at + wanted.episode_title.len()] {
                *flag = true;
            }
        }
    }
    let mut found = Vec::<(usize, &'static str)>::new();
    let mut subtitles = Vec::new();
    for index in start..tokens.len() {
        if skip[index] || (index + 1 == tokens.len() && lower[index] == group) {
            continue;
        }
        let (token, low) = (tokens[index], lower[index].as_str());
        let next = lower.get(index + 1).map(String::as_str).unwrap_or("");
        // Scene names write some letters small: "iTALiAN", "MULTi".
        let capitals = token.chars().all(|c| !c.is_lowercase() || c == 'i');
        if SUBTITLE_WORDS.contains(&low) {
            subtitles.push(index);
        } else if let Some(language) = LANGUAGES.iter().find(|l| {
            l.2.contains(&low) || (capitals && l.3.iter().any(|c| c.eq_ignore_ascii_case(token)))
        }) {
            found.push((index, language.0));
        } else if matches!(
            low,
            "multiaudio" | "dualaudio" | "multilang" | "multilanguage"
        ) || (matches!(low, "multi" | "dual") && !SUBTITLE_WORDS.contains(&next))
            // German releases mark "German plus the original track" with DL.
            || (token == "DL" && found.last().is_some_and(|f| f.0 + 1 == index))
        {
            stated.multi = true;
        } else if matches!(low, "dubbed" | "dub" | "doblado" | "dubbing") {
            stated.dubbed = true;
        }
        if CINEMA_WORDS.contains(&low)
            || CINEMA_PAIRS.contains(&(low, next))
            || (matches!(token, "TS" | "TC" | "SCR") && index + 1 < tokens.len())
        {
            stated.cinema = true;
        }
    }
    // A language next to a subtitle word names the subtitles, not the audio.
    for at in subtitles {
        let after = found
            .iter()
            .filter(|f| f.0 > at)
            .scan(at, |last, f| {
                let near = f.0 <= *last + 2;
                *last = f.0;
                near.then_some(f.0)
            })
            .collect::<Vec<_>>();
        if after.is_empty() {
            found.retain(|f| f.0 + 1 != at);
        } else {
            found.retain(|f| !after.contains(&f.0));
        }
    }
    let letters = line
        .chars()
        .filter_map(|c| {
            let offset = (c as u32).checked_sub(0x1F1E6)?;
            (offset < 26).then(|| (b'A' + offset as u8) as char)
        })
        .collect::<Vec<_>>();
    for pair in letters.as_chunks::<2>().0 {
        let country = pair.iter().collect::<String>();
        if let Some(flag) = FLAGS.iter().find(|f| f.0 == country) {
            found.push((usize::MAX, flag.1));
        }
    }
    for (_, code) in found {
        if !stated.languages.contains(&code) {
            stated.languages.push(code);
        }
    }
}

/// How the release's audio relates to what was asked, and why it does not fit, if it does not.
fn audio(wanted: &Wanted, stated: &Stated) -> (&'static str, Option<&'static str>) {
    let kind = if stated.languages.len() > 1 || (stated.multi && !stated.languages.is_empty()) {
        "mixed"
    } else if stated.languages.len() == 1 {
        "stated"
    } else if stated.multi {
        "multi"
    } else if stated.dubbed {
        "unknown"
    } else {
        "original"
    };
    let target = match &wanted.language {
        Language::Any => return (kind, None),
        Language::Original => wanted.original,
        Language::Named(code) => Some(*code),
    };
    let original = target.is_some() && target == wanted.original;
    let fits = if target.is_none() {
        // Nothing says what the title was made in, so only a dub is known to be wrong.
        !stated.dubbed
    } else if !stated.languages.is_empty() {
        target.is_some_and(|t| stated.languages.contains(&t))
            // A release with several tracks keeps the original one.
            || (stated.multi && original)
    } else if stated.multi {
        // Unnamed dual audio is the original plus, nearly always, English or French.
        original || matches!(target, Some("en" | "fr"))
    } else if stated.dubbed {
        false
    } else {
        // A release that names no language carries the original audio.
        wanted.language == Language::Original
            || original
            || (wanted.original.is_none() && target == Some("en"))
    };
    let misfit = if fits {
        None
    } else if stated.languages.is_empty() && !stated.dubbed && wanted.original.is_none() {
        Some("audio language not stated")
    } else {
        Some("audio in another language")
    };
    (kind, misfit)
}

/// A release as its origin described it.
pub struct Release<'a> {
    pub parsed: &'a ParsedStream,
    /// The release name first, then any other line the origin wrote about it.
    pub lines: &'a [&'a str],
    /// Languages the origin states in a field of their own.
    pub languages: &'a [String],
    pub seeders: Option<u32>,
    pub size: Option<u64>,
    pub pack: bool,
}

/// What a release is, how good it is, and whether it is what was asked for.
pub struct Verdict {
    pub height: i64,
    pub kind: &'static str,
    pub cinema: bool,
    pub codec: Option<&'static str>,
    pub hdr: Option<&'static str>,
    pub audio_format: Option<String>,
    pub audio: &'static str,
    pub audio_label: String,
    pub languages: Vec<&'static str>,
    pub group: Option<String>,
    pub seeders: Option<u32>,
    pub score: i64,
    /// Why it is not what was asked for, in plain words.
    pub misfit: Option<&'static str>,
}

pub fn judge(wanted: &Wanted, release: &Release) -> Verdict {
    let parsed = release.parsed;
    let group = parsed.release_group.as_deref().unwrap_or("").to_lowercase();
    let mut stated = Stated::default();
    for line in release.lines.iter().flat_map(|l| l.lines()) {
        read_line(line, wanted, &group, &mut stated);
    }
    for code in release
        .languages
        .iter()
        .flat_map(|l| l.split([',', '/', ';']))
        .filter_map(language_code)
    {
        if !stated.languages.contains(&code) {
            stated.languages.push(code);
        }
    }
    let height = resolution_height(
        serde_json::to_value(parsed.resolution)
            .ok()
            .as_ref()
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let cinema = stated.cinema;
    let kind = if cinema {
        "Cinema recording"
    } else {
        match parsed.source {
            Source::REMUX => "REMUX",
            Source::BluRay => "BluRay",
            Source::WebDl => "WEB-DL",
            Source::WEBRip => "WEBRip",
            Source::BDRip => "BDRip",
            Source::HDRip => "HDRip",
            Source::DVDRip => "DVDRip",
            Source::HDTV => "HDTV",
            // The shared parser reads the whole text, so a title word can look like a recording.
            _ => "",
        }
    };
    let hdr = parsed.hdr_format.map(|format| match format {
        HdrFormat::Dv | HdrFormat::DvHdr10 => "Dolby Vision",
        HdrFormat::Hdr10Plus => "HDR10+",
        HdrFormat::Hdr10 => "HDR10",
        HdrFormat::Hlg => "HLG",
    });
    let codec = match parsed.codec {
        Codec::Hevc => Some("HEVC"),
        Codec::Avc => Some("AVC"),
        Codec::Av1 => Some("AV1"),
        Codec::Vp9 => Some("VP9"),
        Codec::Mpeg2 => Some("MPEG-2"),
        Codec::Other => None,
    };
    let channels = match parsed.audio.channels {
        8 => "7.1",
        7 => "6.1",
        6 => "5.1",
        _ => "",
    };
    let audio_codec = match parsed.audio.codec {
        AudioCodec::Atmos => "Atmos",
        AudioCodec::TrueHd => "TrueHD",
        AudioCodec::DtsHdMa => "DTS-HD MA",
        AudioCodec::Dts => "DTS",
        AudioCodec::DdPlus => "DD+",
        AudioCodec::Ac3 => "DD",
        AudioCodec::Aac => "AAC",
        AudioCodec::Opus => "Opus",
        AudioCodec::Flac => "FLAC",
        AudioCodec::Other => "",
    };
    let audio_format = Some(format!("{audio_codec} {channels}").trim().to_string())
        .filter(|label| !label.is_empty());
    let (audio, wrong_audio) = audio(wanted, &stated);
    let original = wanted.original.map(language_name);
    let audio_label = match audio {
        "stated" | "mixed" if !stated.languages.is_empty() => {
            let mut names = stated
                .languages
                .iter()
                .map(|code| language_name(code))
                .collect::<Vec<_>>();
            if stated.multi {
                names.push("more");
            }
            names.join(" + ")
        }
        "multi" => "Several languages".into(),
        "unknown" => "Dubbed · language not stated".into(),
        _ => original.map_or("Original audio".into(), |name| {
            format!("Original audio ({name})")
        }),
    };
    let misfit = if cinema && wanted.lowest > 0 {
        Some("cinema recording")
    } else if wanted.lowest > 0 && height == 0 {
        Some("quality not stated")
    } else if height < wanted.lowest {
        Some("lower quality than you asked for")
    } else if height > wanted.highest {
        Some("higher quality than you asked for")
    } else if wrong_audio.is_some() {
        wrong_audio
    } else if !release.pack
        && release
            .size
            .is_some_and(|size| size as f64 > wanted.max_bytes)
    {
        Some("bigger than your size limit")
    } else {
        None
    };
    // A film far smaller than its stated quality allows is mislabeled or badly compressed.
    let thin = wanted.movie
        && !release.pack
        && release.size.is_some_and(|size| {
            size < match height {
                2160 => 2_000_000_000,
                1080 => 400_000_000,
                _ => 0,
            }
        });
    // With no language asked for, a dub is still taken, but only after the original audio.
    let dub = wanted.language == Language::Any
        && !stated.languages.is_empty()
        && wanted
            .original
            .is_some_and(|original| !stated.languages.contains(&original));
    let score = match kind {
        "REMUX" => 34,
        "BluRay" | "WEB-DL" => 30,
        "WEBRip" => 22,
        "BDRip" => 16,
        "HDRip" | "HDTV" => 14,
        "DVDRip" => 6,
        "Cinema recording" => -60,
        _ => 10,
    } + height / 72
        + match hdr {
            Some("Dolby Vision") => 3,
            Some(_) => 2,
            None => 0,
        }
        + i64::from(matches!(
            parsed.audio.codec,
            AudioCodec::Atmos | AudioCodec::TrueHd | AudioCodec::DtsHdMa
        )) * 2
        + i64::from(parsed.audio.channels >= 6)
        + match audio {
            "mixed" => -4,
            "multi" => -6,
            "unknown" => -10,
            _ => 0,
        }
        + match release.seeders {
            Some(0) => -30,
            Some(seeders) => (seeders.ilog2() as i64).min(8),
            None => 0,
        }
        + i64::from(harbor_core::parser::is_trusted_group(
            parsed.release_group_normalized.as_deref(),
        )) * 2
        + i64::from(parsed.proper || parsed.repack_iteration > 0)
        - i64::from(parsed.hardcoded) * 15
        - i64::from(thin) * 12
        - i64::from(dub) * 8;
    Verdict {
        height,
        kind,
        cinema,
        codec,
        hdr,
        audio_format,
        audio,
        audio_label,
        languages: stated.languages,
        group: parsed.release_group.clone(),
        seeders: release.seeders,
        score,
        misfit,
    }
}

/// A plain sentence for a reason written in lower case.
pub fn sentence(reason: &str) -> String {
    let mut letters = reason.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect())
        .unwrap_or_default()
}

/// Why a result is not the title that was searched, in plain words.
pub fn identity_reason(error: &str) -> &'static str {
    if error.contains("year") {
        "a different year"
    } else {
        "a different title"
    }
}

impl Verdict {
    pub fn quality(&self) -> String {
        match self.height {
            2160 => "4K".into(),
            0 => "Quality not stated".into(),
            height => format!("{height}p"),
        }
    }

    /// The short description kept on downloads and library files: "1080p · WEB-DL · English".
    pub fn label(&self) -> String {
        [
            self.quality(),
            self.kind.into(),
            self.hdr.unwrap_or("").into(),
            self.audio_label.clone(),
        ]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
    }

    /// Adds what the source list shows about a release to its row.
    pub fn describe(&self, row: &mut Value) {
        row["height"] = json!(self.height);
        row["type"] = json!(self.kind);
        row["cinema"] = json!(self.cinema);
        row["codec"] = json!(self.codec);
        row["hdr"] = json!(self.hdr);
        row["audioFormat"] = json!(self.audio_format);
        row["audio"] = json!(self.audio);
        row["audioLabel"] = json!(self.audio_label);
        row["languages"] = json!(self
            .languages
            .iter()
            .map(|code| language_name(code))
            .collect::<Vec<_>>());
        row["group"] = json!(self.group);
        row["seeders"] = json!(self.seeders);
        row["score"] = json!(self.score);
        row["fits"] = json!(self.misfit.is_none());
        row["fitNote"] = json!(self.misfit.map(sentence));
    }
}

/// The best release first: what was asked for, then what is ready, then the better copy.
pub fn rank(rows: &mut [Value], cached_first: bool) {
    rows.sort_by_key(|row| {
        (
            flag(row, "blocked"),
            row["fits"] == json!(false),
            cached_first && !flag(row, "cached"),
            -row["score"].as_i64().unwrap_or(0),
        )
    });
}

/// Adds up why results were turned down across searches: "audio in another language (12), cinema recording (3)".
pub fn why_nothing(reports: &[&Value]) -> Option<String> {
    let mut totals = std::collections::BTreeMap::<&str, u64>::new();
    for provider in reports
        .iter()
        .flat_map(|r| r["providers"].as_array().into_iter().flatten())
    {
        for (reason, count) in provider["rejected"].as_object().into_iter().flatten() {
            *totals.entry(reason).or_default() += count.as_u64().unwrap_or(0);
        }
    }
    let mut reasons = totals.into_iter().collect::<Vec<_>>();
    reasons.sort_by_key(|r| std::cmp::Reverse(r.1));
    (!reasons.is_empty()).then(|| {
        reasons
            .iter()
            .take(3)
            .map(|(reason, count)| format!("{reason} ({count})"))
            .collect::<Vec<_>>()
            .join(", ")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn verdict(media: &Value, quality: &str, language: &str, title: &str) -> Verdict {
        verdict_with(media, quality, language, title, None, None)
    }

    fn verdict_with(
        media: &Value,
        quality: &str,
        language: &str,
        title: &str,
        seeders: Option<u32>,
        size: Option<u64>,
    ) -> Verdict {
        let wanted = Wanted::new(media, None, None, quality, language, 40.0, false);
        let stream = serde_json::from_value::<harbor_core::Stream>(
            json!({"name":title,"title":title,"addonId":"a","addonName":"A"}),
        )
        .unwrap();
        let parsed = harbor_core::parser::parse_stream(stream);
        judge(
            &wanted,
            &Release {
                parsed: &parsed,
                lines: &[title],
                languages: &[],
                seeders,
                size,
                pack: false,
            },
        )
    }

    fn film(title: &str, language: &str) -> Value {
        json!({"id":"tt1","kind":"movie","title":title,"year":"2024","originalLanguage":language})
    }

    #[test]
    fn a_release_that_names_no_language_is_the_original_audio() {
        let dune = film("Dune: Part Two", "en");
        let name = "Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX";
        let v = verdict(&dune, "1080p or better", "English", name);
        assert_eq!((v.audio, v.misfit), ("original", None));
        assert_eq!(v.audio_label, "Original audio (English)");
        assert_eq!(
            (v.height, v.kind, v.hdr),
            (2160, "WEB-DL", Some("Dolby Vision"))
        );
        assert_eq!(
            verdict(&dune, "1080p or better", "French", name).misfit,
            Some("audio in another language")
        );
        assert_eq!(
            verdict(&dune, "1080p or better", "Original language", name).misfit,
            None
        );
    }

    #[test]
    fn title_words_are_never_read_as_languages() {
        for (title, name) in [
            ("It", "It.2017.1080p.BluRay.x264-SPARKS"),
            ("Iron Man", "Iron.Man.2008.1080p.BluRay.x264-GROUP"),
            ("The Italian Job", "The.Italian.Job.2003.1080p.BluRay.x264"),
            (
                "The French Dispatch",
                "The French Dispatch (2021) [1080p] [WEBRip] [5.1]",
            ),
            ("Us", "Us.2019.1080p.WEB-DL.DD5.1.H264-FGT"),
        ] {
            let v = verdict(&film(title, "en"), "1080p or better", "English", name);
            assert_eq!((v.audio, v.misfit), ("original", None), "{name}");
            assert!(v.languages.is_empty(), "{name}");
        }
        // Even when the catalog knows the film under another name.
        let v = verdict(
            &film("La Casa", "en"),
            "1080p or better",
            "English",
            "The.Spanish.House.2021.1080p.WEB-DL.x264",
        );
        assert!(v.languages.is_empty());
    }

    #[test]
    fn a_stated_language_decides() {
        let film = film("Oppenheimer", "en");
        for (name, english, french) in [
            (
                "Oppenheimer.2023.TRUEFRENCH.1080p.BluRay.x264-GROUP",
                false,
                true,
            ),
            (
                "Oppenheimer.FRENCH.2023.1080p.BluRay.x264-GROUP",
                false,
                true,
            ),
            (
                "Oppenheimer.2023.MULTi.VFF.1080p.BluRay.x264-GROUP",
                true,
                true,
            ),
            (
                "Oppenheimer.2023.1080p.BluRay.Hindi.English.Dual.Audio.x264",
                true,
                false,
            ),
            ("Oppenheimer.2023.iTALiAN.1080p.BluRay.x264", false, false),
            ("Oppenheimer.2023.1080p.WEB-DL.ITA.ENG.x264", true, false),
            ("Oppenheimer.2023.German.DL.1080p.BluRay.x264", true, false),
            (
                "Oppenheimer 2023 1080p BluRay [Hindi DD5.1 + English DD5.1] ESubs",
                true,
                false,
            ),
            ("Oppenheimer.2023.1080p.BluRay.x264.DUBBED", false, false),
        ] {
            let ok = |language| {
                verdict(&film, "1080p or better", language, name)
                    .misfit
                    .is_none()
            };
            assert_eq!((ok("English"), ok("French")), (english, french), "{name}");
        }
    }

    #[test]
    fn subtitle_languages_are_not_audio() {
        let parasite = film("Parasite", "ko");
        let name = "Parasite.2019.KOREAN.1080p.BluRay.x264.ENG.SUBS";
        let v = verdict(&parasite, "1080p or better", "English", name);
        assert_eq!(v.languages, ["ko"]);
        assert_eq!(v.misfit, Some("audio in another language"));
        assert_eq!(
            verdict(&parasite, "1080p or better", "Original language", name).misfit,
            None
        );
        let v = verdict(
            &parasite,
            "Any quality",
            "English",
            "Parasite.2019.1080p.ITA.ENG.SUB.ITA.ENG.x264",
        );
        assert_eq!(
            (v.languages.as_slice(), v.misfit),
            (["it", "en"].as_slice(), None)
        );
        assert!(verdict(
            &parasite,
            "Any quality",
            "English",
            "Parasite.2019.1080p.VOSTFR.x264"
        )
        .languages
        .is_empty());
    }

    #[test]
    fn flags_and_other_lines_state_languages() {
        let wanted = Wanted::new(&film("Heat", "en"), None, None, "", "Italian", 40.0, false);
        let mut stated = Stated::default();
        for line in [
            "Heat.1995.1080p.BluRay.x264",
            "👤 150 💾 2.1 GB ⚙️ 1337x",
            "Multi Audio / 🇬🇧 / 🇮🇹",
        ] {
            read_line(line, &wanted, "", &mut stated);
        }
        assert_eq!(stated.languages, ["en", "it"]);
        assert!(stated.multi);
        assert_eq!(audio(&wanted, &stated), ("mixed", None));
    }

    #[test]
    fn dubs_of_a_foreign_title_need_to_say_so() {
        let anime =
            json!({"id":"tt2","kind":"series","title":"Frieren","year":"2023","country":"Japan"});
        let ok = |language, name| {
            verdict(&anime, "1080p or better", language, name)
                .misfit
                .is_none()
        };
        assert!(!ok("English", "Frieren.S01E05.1080p.WEB.H264-GROUP"));
        assert!(ok(
            "Original language",
            "Frieren.S01E05.1080p.WEB.H264-GROUP"
        ));
        assert!(ok("Japanese", "Frieren.S01E05.1080p.WEB.H264-GROUP"));
        assert!(ok(
            "English",
            "Frieren.S01E05.1080p.WEB.Dual.Audio.H264-GROUP"
        ));
        assert!(ok(
            "English",
            "Frieren.S01E05.English.Dub.1080p.WEB.H264-GROUP"
        ));
        // With nothing known about the title, an unlabeled release is taken as English only.
        let unknown = json!({"id":"tt3","kind":"movie","title":"Heat","year":"1995"});
        assert!(
            verdict(&unknown, "", "English", "Heat.1995.1080p.BluRay.x264")
                .misfit
                .is_none()
        );
        assert_eq!(
            verdict(&unknown, "", "German", "Heat.1995.1080p.BluRay.x264").misfit,
            Some("audio language not stated")
        );
    }

    #[test]
    fn an_episode_title_is_not_a_language() {
        let show = json!({"id":"tt4","kind":"series","title":"The Show","year":"2020","originalLanguage":"en",
            "episodes":[{"season":1,"episode":5,"title":"The French Connection"}]});
        let wanted = Wanted::new(&show, Some(1), Some(5), "", "English", 40.0, false);
        let mut stated = Stated::default();
        read_line(
            "The.Show.S01E05.The.French.Connection.1080p.WEB.H264-GRP",
            &wanted,
            "grp",
            &mut stated,
        );
        assert!(stated.languages.is_empty());
    }

    #[test]
    fn cinema_recordings_are_recognized_and_refused() {
        let film = film("Wicked", "en");
        for name in [
            "Wicked.2024.1080p.HDCAM.x264-GROUP",
            "Wicked.2024.1080p.CAM.x264",
            "Wicked.2024.HD-TS.1080p.x264",
            "Wicked.2024.1080p.TELESYNC.x264",
            "Wicked.2024.1080p.TS.x264-GROUP",
            "Wicked.2024.DVDScr.x264",
        ] {
            let v = verdict(&film, "720p or better", "English", name);
            assert!(v.cinema, "{name}");
            assert_eq!(v.misfit, Some("cinema recording"), "{name}");
        }
        let v = verdict(
            &film,
            "Any quality",
            "Any language",
            "Wicked.2024.1080p.HDCAM.x264-GROUP",
        );
        assert_eq!((v.misfit, v.kind), (None, "Cinema recording"));
        // A film called "Cam", and a transport-stream file, are not cinema recordings.
        assert!(
            !verdict(
                &super::tests::film("Cam", "en"),
                "720p or better",
                "English",
                "Cam.2018.1080p.WEB-DL.x264"
            )
            .cinema
        );
        assert!(
            !verdict(
                &film,
                "720p or better",
                "English",
                "Wicked.2024.1080p.HDTV.x264.ts"
            )
            .cinema
        );
    }

    #[test]
    fn quality_limits_work_in_both_directions() {
        let film = film("Heat", "en");
        let misfit = |quality, name| verdict(&film, quality, "English", name).misfit;
        assert_eq!(
            misfit("1080p or better", "Heat.1995.720p.BluRay.x264"),
            Some("lower quality than you asked for")
        );
        assert_eq!(
            misfit("1080p or better", "Heat.1995.2160p.BluRay.x265"),
            None
        );
        assert_eq!(
            misfit("1080p only", "Heat.1995.2160p.BluRay.x265"),
            Some("higher quality than you asked for")
        );
        assert_eq!(misfit("1080p only", "Heat.1995.1080p.BluRay.x264"), None);
        assert_eq!(
            misfit("720p or better", "Heat.1995.BluRay.x264"),
            Some("quality not stated")
        );
        assert_eq!(misfit("Any quality", "Heat.1995.BluRay.x264"), None);
        let big = verdict_with(
            &film,
            "Any quality",
            "English",
            "Heat.1995.2160p.REMUX",
            None,
            Some(70_000_000_000),
        );
        assert_eq!(big.misfit, Some("bigger than your size limit"));
    }

    #[test]
    fn the_better_copy_scores_higher() {
        let film = film("Heat", "en");
        let score = |name, seeders, size| {
            verdict_with(&film, "Any quality", "Any language", name, seeders, size).score
        };
        let web = score("Heat.1995.1080p.WEB-DL.DDP5.1.H264-GRP", Some(120), None);
        assert!(web > score("Heat.1995.1080p.WEBRip.x264-GRP", Some(120), None));
        assert!(web > score("Heat.1995.1080p.HDCAM.x264-GRP", Some(5000), None));
        assert!(web > score("Heat.1995.1080p.WEB-DL.DDP5.1.H264-GRP", Some(0), None));
        assert!(web > score("Heat.1995.720p.WEB-DL.DDP5.1.H264-GRP", Some(120), None));
        assert!(web < score("Heat.1995.2160p.WEB-DL.DDP5.1.H265-GRP", Some(120), None));
        assert!(
            web > score(
                "Heat.1995.1080p.WEB-DL.DDP5.1.H264-GRP",
                Some(120),
                Some(200_000_000)
            )
        );
        assert!(
            web > score(
                "Heat.1995.1080p.WEB-DL.MULTi.DDP5.1.H264-GRP",
                Some(120),
                None
            )
        );
        // "Any language" still takes a dub, after the original audio of the same quality.
        let dub = "Heat.1995.TRUEFRENCH.1080p.WEB-DL.DDP5.1.H264-GRP";
        assert!(web > score(dub, Some(5000), None));
        assert!(
            score(dub, Some(120), None) > score("Heat.1995.720p.HDTV.x264-GRP", Some(120), None)
        );
        let asked = verdict_with(&film, "Any quality", "French", dub, Some(120), None);
        assert_eq!((asked.misfit, asked.score), (None, web));
    }

    #[test]
    fn rows_are_ranked_fit_first_then_ready_then_better() {
        let mut rows = vec![
            json!({"id":"better","fits":true,"cached":false,"score":60}),
            json!({"id":"ready","fits":true,"cached":true,"score":40}),
            json!({"id":"wrong","fits":false,"cached":true,"score":90}),
            json!({"id":"blocked","fits":true,"cached":true,"score":99,"blocked":true}),
        ];
        let order = |rows: &[Value]| {
            rows.iter()
                .map(|r| strv(r, "id").to_string())
                .collect::<Vec<_>>()
        };
        rank(&mut rows, true);
        assert_eq!(order(&rows), ["ready", "better", "wrong", "blocked"]);
        rank(&mut rows, false);
        assert_eq!(order(&rows), ["better", "ready", "wrong", "blocked"]);
    }

    #[test]
    fn reasons_are_added_up_across_searches() {
        let a = json!({"providers":[{"rejected":{"audio in another language":7,"cinema recording":1}}]});
        let b = json!({"providers":[{"rejected":{"audio in another language":5}},{"rejected":{"cinema recording":2}}]});
        assert_eq!(
            why_nothing(&[&a, &b]).unwrap(),
            "audio in another language (12), cinema recording (3)"
        );
        assert_eq!(why_nothing(&[&json!({"providers":[]})]), None);
    }
}
