//! Turns what a subtitle source sent into a UTF-8 subtitle file beside the video.
use super::matching::language_tag;
use crate::moviebox::bridge::matching::episode_numbers;
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub(super) const MAX_BYTES: usize = 5 * 1024 * 1024;
const EXTENSIONS: [&str; 4] = ["srt", "vtt", "ass", "ssa"];

/// What is known about the wanted subtitle, used to pick the right file out of an archive.
#[derive(Default)]
pub(super) struct Wanted<'a> {
    pub language: &'a str,
    pub season: Option<i32>,
    pub episodes: &'a [i32],
    /// The text encoding the source named, when it named one.
    pub encoding: Option<&'a str>,
}

#[derive(Debug)]
pub(super) struct SubtitleText {
    pub text: String,
    pub extension: &'static str,
    /// The encoding the file arrived in, when it was not UTF-8.
    pub converted_from: Option<&'static str>,
}

pub(super) fn read_subtitle(bytes: &[u8], wanted: &Wanted) -> Result<SubtitleText, String> {
    let unpacked = unpack(bytes, wanted)?;
    let (text, converted_from) = decode(&unpacked, wanted);
    let body = text.trim_start();
    let extension = if body.starts_with("WEBVTT") {
        "vtt"
    } else if body.contains("[Script Info]") && body.contains("[Events]") {
        "ass"
    } else if body.contains(" --> ") {
        "srt"
    } else {
        return Err("The source did not send a subtitle file MoviBox can use".into());
    };
    Ok(SubtitleText {
        text,
        extension,
        converted_from,
    })
}

fn unpack(bytes: &[u8], wanted: &Wanted) -> Result<Vec<u8>, String> {
    if bytes.starts_with(b"PK\x03\x04") {
        return zip_subtitle(bytes, wanted);
    }
    if bytes.starts_with(&[0x1f, 0x8b]) {
        return inflate(flate2::read::GzDecoder::new(bytes));
    }
    Ok(bytes.to_vec())
}

fn inflate(reader: impl Read) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    reader
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| "The subtitle archive is damaged")?;
    if data.len() > MAX_BYTES {
        return Err("The subtitle inside the archive is larger than 5 MB".into());
    }
    Ok(data)
}

struct ZipEntry {
    name: String,
    method: u16,
    crc: u32,
    packed: usize,
    size: usize,
    header: usize,
}

fn u16_at(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?) as usize)
}
fn u32_at(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}

/// Subtitle archives are small and plain, so only stored and deflated entries are read.
fn zip_entries(bytes: &[u8]) -> Option<Vec<ZipEntry>> {
    let earliest = bytes.len().saturating_sub(22 + u16::MAX as usize);
    let end = (earliest..=bytes.len().checked_sub(22)?)
        .rev()
        .find(|at| bytes[*at..].starts_with(b"PK\x05\x06"))?;
    let count = u16_at(bytes, end + 10)?;
    let mut at = u32_at(bytes, end + 16)?;
    let mut entries = Vec::new();
    for _ in 0..count.min(2000) {
        if !bytes.get(at..)?.starts_with(b"PK\x01\x02") {
            return None;
        }
        let (name, extra, comment) = (
            u16_at(bytes, at + 28)?,
            u16_at(bytes, at + 30)?,
            u16_at(bytes, at + 32)?,
        );
        let encrypted = u16_at(bytes, at + 8)? & 1 == 1;
        if !encrypted {
            entries.push(ZipEntry {
                name: String::from_utf8_lossy(bytes.get(at + 46..at + 46 + name)?).into_owned(),
                method: u16_at(bytes, at + 10)? as u16,
                crc: u32_at(bytes, at + 16)? as u32,
                packed: u32_at(bytes, at + 20)?,
                size: u32_at(bytes, at + 24)?,
                header: u32_at(bytes, at + 42)?,
            });
        }
        at += 46 + name + extra + comment;
    }
    Some(entries)
}

fn extension(name: &str) -> Option<&'static str> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    EXTENSIONS.into_iter().find(|known| *known == ext)
}

/// The archive entry for this video: the right episode first, then language, format and size.
fn pick_entry<'a>(entries: &'a [ZipEntry], wanted: &Wanted) -> Result<&'a ZipEntry, String> {
    let mut subtitles: Vec<&ZipEntry> = entries
        .iter()
        .filter(|entry| {
            let file = entry.name.rsplit(['/', '\\']).next().unwrap_or("");
            extension(file).is_some()
                && !file.starts_with('.')
                && !entry.name.starts_with("__MACOSX")
                && entry.size <= MAX_BYTES
        })
        .collect();
    if subtitles.is_empty() {
        return Err("The archive holds no subtitle file".into());
    }
    if let Some(season) = wanted.season.filter(|_| !wanted.episodes.is_empty()) {
        let numbered = subtitles
            .iter()
            .any(|entry| episode_numbers(&entry.name).is_some());
        let ours = |entry: &&ZipEntry| {
            episode_numbers(&entry.name).is_some_and(|(s, episodes)| {
                s == season && wanted.episodes.iter().all(|e| episodes.contains(e))
            })
        };
        if subtitles.iter().any(ours) {
            subtitles.retain(|entry| ours(entry));
        } else if numbered {
            return Err("The archive has no subtitle for this episode".into());
        }
    }
    let score = |entry: &ZipEntry| {
        let tags: Vec<String> = entry
            .name
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter_map(language_tag)
            .collect();
        let language = if tags.iter().any(|tag| tag == wanted.language) {
            2
        } else if tags.is_empty() {
            1
        } else {
            0
        };
        let format = match extension(&entry.name) {
            Some("srt") => 2,
            Some("ass" | "ssa") => 1,
            _ => 0,
        };
        (language, format, entry.size)
    };
    Ok(subtitles
        .into_iter()
        .max_by_key(|entry| score(entry))
        .expect("checked non-empty"))
}

fn zip_subtitle(bytes: &[u8], wanted: &Wanted) -> Result<Vec<u8>, String> {
    let damaged = "The subtitle archive is damaged";
    let entries = zip_entries(bytes).ok_or(damaged)?;
    let entry = pick_entry(&entries, wanted)?;
    let at = entry.header;
    if !bytes.get(at..).ok_or(damaged)?.starts_with(b"PK\x03\x04") {
        return Err(damaged.into());
    }
    let start =
        at + 30 + u16_at(bytes, at + 26).ok_or(damaged)? + u16_at(bytes, at + 28).ok_or(damaged)?;
    let packed = bytes
        .get(start..start.checked_add(entry.packed).ok_or(damaged)?)
        .ok_or(damaged)?;
    let data = match entry.method {
        0 => packed.to_vec(),
        8 => inflate(flate2::read::DeflateDecoder::new(packed))?,
        _ => return Err("The subtitle archive uses a format MoviBox cannot open".into()),
    };
    let mut crc = flate2::Crc::new();
    crc.update(&data);
    if data.len() != entry.size || crc.sum() != entry.crc {
        return Err(damaged.into());
    }
    Ok(data)
}

/// Legacy encodings a subtitle in this language is usually saved in, likeliest first.
fn legacy_encodings(language: &str) -> &'static [&'static encoding_rs::Encoding] {
    use encoding_rs::*;
    static JAPANESE: [&Encoding; 2] = [SHIFT_JIS, EUC_JP];
    static KOREAN: [&Encoding; 1] = [EUC_KR];
    static CHINESE: [&Encoding; 2] = [GB18030, BIG5];
    static WESTERN: [&Encoding; 1] = [WINDOWS_1252];
    match language {
        "ja" => &JAPANESE,
        "ko" => &KOREAN,
        "zh" => &CHINESE,
        _ => &WESTERN,
    }
}

fn native_letters(text: &str) -> usize {
    text.chars()
        .filter(|c| matches!(*c as u32, 0x3040..=0x30ff | 0xac00..=0xd7a3 | 0x4e00..=0x9fff))
        .count()
}

/// UTF-16 saved without a byte-order mark: every other byte of Latin text is zero.
fn unmarked_utf16(bytes: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    let sample = &bytes[..bytes.len().min(512) & !1];
    if sample.len() < 8 {
        return None;
    }
    let zeros = |offset: usize| {
        sample
            .iter()
            .skip(offset)
            .step_by(2)
            .filter(|b| **b == 0)
            .count()
    };
    let half = sample.len() / 2;
    if zeros(1) * 10 > half * 3 && zeros(0) * 10 < half {
        Some(encoding_rs::UTF_16LE)
    } else if zeros(0) * 10 > half * 3 && zeros(1) * 10 < half {
        Some(encoding_rs::UTF_16BE)
    } else {
        None
    }
}

fn decode(bytes: &[u8], wanted: &Wanted) -> (String, Option<&'static str>) {
    if let Some((encoding, mark)) = encoding_rs::Encoding::for_bom(bytes) {
        let (text, _) = encoding.decode_without_bom_handling(&bytes[mark..]);
        let converted = (encoding != encoding_rs::UTF_8).then(|| encoding.name());
        return (text.into_owned(), converted);
    }
    // Before the UTF-8 check: plain English in UTF-16 is also valid UTF-8, full of zero bytes.
    if let Some(encoding) = unmarked_utf16(bytes) {
        let (text, _) = encoding.decode_without_bom_handling(bytes);
        return (text.into_owned(), Some(encoding.name()));
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return (text.to_owned(), None);
    }
    // A UTF-8 file with a few damaged bytes must not be reread as a legacy code page.
    let lossy = String::from_utf8_lossy(bytes);
    let broken = lossy.chars().filter(|c| *c == '\u{fffd}').count();
    let intact = lossy.chars().filter(|c| !c.is_ascii()).count() - broken;
    if intact >= broken * 10 {
        return (lossy.into_owned(), None);
    }
    let named = wanted
        .encoding
        .and_then(|label| encoding_rs::Encoding::for_label(label.trim().as_bytes()));
    let best = named
        .iter()
        .chain(legacy_encodings(wanted.language))
        .filter_map(|encoding| {
            let text = encoding.decode_without_bom_handling_and_without_replacement(bytes)?;
            Some((native_letters(&text), *encoding, text.into_owned()))
        })
        // The first clean decoding wins unless a later one reads as far more of the language.
        .reduce(|best, next| if next.0 > best.0 * 2 { next } else { best });
    match best {
        Some((_, encoding, text)) => (text, Some(encoding.name())),
        None => {
            let (text, _) = encoding_rs::WINDOWS_1252.decode_without_bom_handling(bytes);
            (text.into_owned(), Some(encoding_rs::WINDOWS_1252.name()))
        }
    }
}

/// Every subtitle file MoviBox would write for this video and language.
pub(super) fn language_sidecars(video: &Path, language: &str) -> Vec<PathBuf> {
    ["srt", "vtt", "ass"]
        .iter()
        .map(|ext| video.with_extension(format!("{language}.{ext}")))
        .filter(|path| path.is_file())
        .collect()
}

#[derive(Debug, PartialEq)]
pub(super) enum Written {
    Saved(PathBuf),
    /// A subtitle was already there and nobody asked to replace it.
    Kept(PathBuf),
}

/// Saves beside the video. An existing subtitle is kept unless `replace` is set, and a replaced
/// one is handed to `trash` first: it is never deleted here.
pub(super) fn write_sidecar(
    video: &Path,
    language: &str,
    subtitle: &SubtitleText,
    replace: bool,
    trash: &dyn Fn(&Path) -> bool,
) -> Result<Written, String> {
    if language.is_empty()
        || !language
            .chars()
            .all(|c| c.is_ascii_alphabetic() || c == '-')
    {
        return Err("Invalid subtitle language".into());
    }
    let existing = language_sidecars(video, language);
    if let Some(kept) = existing.first().filter(|_| !replace) {
        return Ok(Written::Kept(kept.clone()));
    }
    let path = video.with_extension(format!("{language}.{}", subtitle.extension));
    let temp = video.with_extension(format!("{}.subtitle.part", uuid::Uuid::new_v4()));
    let result = (|| -> Result<Written, String> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| "Could not create the subtitle file beside the video")?;
        file.write_all(subtitle.text.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| "Could not save the subtitle file")?;
        for old in &existing {
            if !trash(old) {
                return Err(
                    "Could not move the current subtitle to the Trash, so it was kept".into(),
                );
            }
        }
        match std::fs::hard_link(&temp, &path) {
            Ok(()) => Ok(Written::Saved(path.clone())),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                Ok(Written::Kept(path.clone()))
            }
            // Drives formatted without hard links (exFAT, some network shares) get a plain copy.
            Err(_) => match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => file
                    .write_all(subtitle.text.as_bytes())
                    .and_then(|_| file.sync_all())
                    .map(|_| Written::Saved(path.clone()))
                    .map_err(|_| {
                        let _ = std::fs::remove_file(&path);
                        "Could not save the subtitle file".to_string()
                    }),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    Ok(Written::Kept(path.clone()))
                }
                Err(_) => Err("Could not save the subtitle file".to_string()),
            },
        }
    })();
    let _ = std::fs::remove_file(temp);
    result
}

/// A local file the user picked, read with the same size limit as a download.
pub(super) fn read_local(source: &Path) -> Result<Vec<u8>, String> {
    let known = source
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| {
            let e = e.to_ascii_lowercase();
            EXTENSIONS.contains(&e.as_str()) || e == "zip"
        });
    if !source.is_absolute() || !known {
        return Err("Choose a local SRT, VTT, ASS or ZIP subtitle file".into());
    }
    let input = std::fs::File::open(source).map_err(|_| "Could not read the selected subtitle")?;
    let metadata = input
        .metadata()
        .map_err(|_| "Could not inspect the selected subtitle")?;
    if !metadata.is_file() || metadata.len() > MAX_BYTES as u64 {
        return Err("Choose a subtitle file smaller than 5 MB".into());
    }
    let mut bytes = Vec::new();
    input
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the selected subtitle")?;
    if bytes.len() > MAX_BYTES {
        return Err("Choose a subtitle file smaller than 5 MB".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRT: &str = "1\n00:00:01,000 --> 00:00:02,000\nÇa va très bien, señor\n";

    fn french() -> Wanted<'static> {
        Wanted {
            language: "fr",
            ..Wanted::default()
        }
    }

    fn zip(files: &[(&str, &[u8], bool)]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut directory = Vec::new();
        for (name, data, deflate) in files {
            let mut crc = flate2::Crc::new();
            crc.update(data);
            let packed = if *deflate {
                let mut encoder =
                    flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                encoder.write_all(data).unwrap();
                encoder.finish().unwrap()
            } else {
                data.to_vec()
            };
            let offset = out.len() as u32;
            let mut fields = Vec::new();
            fields.extend_from_slice(&0u16.to_le_bytes());
            fields.extend_from_slice(&(if *deflate { 8u16 } else { 0 }).to_le_bytes());
            fields.extend_from_slice(&[0; 4]);
            fields.extend_from_slice(&crc.sum().to_le_bytes());
            fields.extend_from_slice(&(packed.len() as u32).to_le_bytes());
            fields.extend_from_slice(&(data.len() as u32).to_le_bytes());
            fields.extend_from_slice(&(name.len() as u16).to_le_bytes());
            fields.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(b"PK\x03\x04\x14\x00");
            out.extend_from_slice(&fields);
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(&packed);
            directory.extend_from_slice(b"PK\x01\x02\x14\x00\x14\x00");
            directory.extend_from_slice(&fields);
            directory.extend_from_slice(&[0; 10]);
            directory.extend_from_slice(&offset.to_le_bytes());
            directory.extend_from_slice(name.as_bytes());
        }
        let start = out.len() as u32;
        out.extend_from_slice(&directory);
        out.extend_from_slice(b"PK\x05\x06\x00\x00\x00\x00");
        out.extend_from_slice(&(files.len() as u16).to_le_bytes());
        out.extend_from_slice(&(files.len() as u16).to_le_bytes());
        out.extend_from_slice(&(directory.len() as u32).to_le_bytes());
        out.extend_from_slice(&start.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn subtitles_in_other_encodings_are_converted_to_utf8() {
        let (latin, _, _) = encoding_rs::WINDOWS_1252.encode(SRT);
        assert!(std::str::from_utf8(&latin).is_err());
        let read = read_subtitle(&latin, &french()).unwrap();
        assert_eq!(read.text, SRT);
        assert_eq!(read.converted_from, Some("windows-1252"));
        assert_eq!(read.extension, "srt");

        let mut marked = vec![0xef, 0xbb, 0xbf];
        marked.extend_from_slice(SRT.as_bytes());
        let read = read_subtitle(&marked, &french()).unwrap();
        assert_eq!(read.text, SRT);
        assert_eq!(read.converted_from, None);

        for (mark, big_endian) in [([0xff, 0xfe], false), ([0xfe, 0xff], true)] {
            let units = SRT.encode_utf16().flat_map(|unit| {
                if big_endian {
                    unit.to_be_bytes()
                } else {
                    unit.to_le_bytes()
                }
            });
            let unmarked: Vec<u8> = units.collect();
            let marked = [mark.as_slice(), &unmarked].concat();
            assert_eq!(read_subtitle(&marked, &french()).unwrap().text, SRT);
            let read = read_subtitle(&unmarked, &french()).unwrap();
            assert_eq!(read.text, SRT);
            assert!(read.converted_from.unwrap().starts_with("UTF-16"));
        }
    }

    #[test]
    fn the_wanted_language_guides_the_guess_and_a_named_encoding_wins() {
        let japanese = "1\n00:00:01,000 --> 00:00:02,000\nこんにちは、世界\n";
        for encoding in [encoding_rs::SHIFT_JIS, encoding_rs::EUC_JP] {
            let (bytes, _, _) = encoding.encode(japanese);
            let wanted = Wanted {
                language: "ja",
                ..Wanted::default()
            };
            let read = read_subtitle(&bytes, &wanted).unwrap();
            assert_eq!(read.text, japanese);
            assert_eq!(read.converted_from, Some(encoding.name()));
        }
        let korean = "1\n00:00:01,000 --> 00:00:02,000\n안녕하세요\n";
        let (bytes, _, _) = encoding_rs::EUC_KR.encode(korean);
        let wanted = Wanted {
            language: "ko",
            ..Wanted::default()
        };
        assert_eq!(read_subtitle(&bytes, &wanted).unwrap().text, korean);

        let polish = "1\n00:00:01,000 --> 00:00:02,000\nZażółć gęślą jaźń\n";
        let (bytes, _, _) = encoding_rs::WINDOWS_1250.encode(polish);
        let wanted = Wanted {
            language: "en",
            encoding: Some("CP1250"),
            ..Wanted::default()
        };
        assert_eq!(read_subtitle(&bytes, &wanted).unwrap().text, polish);
    }

    #[test]
    fn slightly_damaged_utf8_is_not_reread_as_a_legacy_code_page() {
        let mut bytes = SRT.repeat(8).into_bytes();
        bytes.push(0xff);
        let read = read_subtitle(&bytes, &french()).unwrap();
        assert!(read.text.contains("très bien"));
        assert_eq!(read.converted_from, None);
    }

    #[test]
    fn web_pages_and_empty_replies_are_not_subtitles() {
        assert!(read_subtitle(b"<html>Service error</html>", &french()).is_err());
        assert!(read_subtitle(b"", &french()).is_err());
        let vtt = read_subtitle(b"WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n", &french()).unwrap();
        assert_eq!(vtt.extension, "vtt");
        let ass = "[Script Info]\nTitle: x\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,x\n";
        assert_eq!(
            read_subtitle(ass.as_bytes(), &french()).unwrap().extension,
            "ass"
        );
    }

    #[test]
    fn a_zip_gives_the_subtitle_for_this_episode_and_language() {
        let english = b"1\n00:00:01,000 --> 00:00:02,000\nHello\n";
        let other = b"1\n00:00:01,000 --> 00:00:02,000\nAutre episode\n";
        let (latin, _, _) = encoding_rs::WINDOWS_1252.encode(SRT);
        let archive = zip(&[
            ("readme.nfo", b"release notes", false),
            ("Show.S01E01.fr.srt", other, true),
            ("Show.S01E02.en.srt", english, true),
            ("subs/Show.S01E02.fr.srt", &latin, true),
            ("__MACOSX/._Show.S01E02.fr.srt", b"junk", false),
        ]);
        let wanted = Wanted {
            language: "fr",
            season: Some(1),
            episodes: &[2],
            encoding: None,
        };
        let read = read_subtitle(&archive, &wanted).unwrap();
        assert_eq!(read.text, SRT);
        assert_eq!(read.converted_from, Some("windows-1252"));

        let missing = Wanted {
            episodes: &[7],
            ..wanted
        };
        assert_eq!(
            read_subtitle(&archive, &missing).unwrap_err(),
            "The archive has no subtitle for this episode"
        );
        let stored = zip(&[("Movie.2020.srt", english, false)]);
        assert!(read_subtitle(&stored, &french())
            .unwrap()
            .text
            .contains("Hello"));
        let empty = zip(&[("readme.txt", b"nothing here", false)]);
        assert_eq!(
            read_subtitle(&empty, &french()).unwrap_err(),
            "The archive holds no subtitle file"
        );
        let mut damaged = stored.clone();
        let payload = damaged.windows(5).position(|w| w == b"Hello").unwrap();
        damaged[payload] = b'J';
        assert_eq!(
            read_subtitle(&damaged, &french()).unwrap_err(),
            "The subtitle archive is damaged"
        );
        assert!(read_subtitle(b"PK\x03\x04 not an archive", &french()).is_err());
    }

    #[test]
    fn gzip_is_unpacked_too() {
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(SRT.as_bytes()).unwrap();
        let read = read_subtitle(&encoder.finish().unwrap(), &french()).unwrap();
        assert_eq!(read.text, SRT);
    }

    #[test]
    fn a_saved_subtitle_is_kept_unless_replaced_and_the_old_one_goes_to_the_trash() {
        let root = std::env::temp_dir().join(format!("subtitle-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let video = root.join("Owned S01E02.mkv");
        std::fs::write(&video, b"video").unwrap();
        let first = read_subtitle(SRT.as_bytes(), &french()).unwrap();
        let second =
            read_subtitle(b"WEBVTT\n\n00:01.000 --> 00:02.000\nNouveau\n", &french()).unwrap();
        let trashed = std::cell::RefCell::new(Vec::new());
        let trash = |path: &Path| {
            trashed.borrow_mut().push(path.to_owned());
            std::fs::remove_file(path).is_ok()
        };
        let saved = video.with_extension("fr.srt");
        assert_eq!(
            write_sidecar(&video, "fr", &first, false, &trash).unwrap(),
            Written::Saved(saved.clone())
        );
        assert_eq!(
            write_sidecar(&video, "fr", &second, false, &trash).unwrap(),
            Written::Kept(saved.clone())
        );
        assert_eq!(std::fs::read_to_string(&saved).unwrap(), SRT);
        assert!(trashed.borrow().is_empty());

        let refused = write_sidecar(&video, "fr", &second, true, &|_| false);
        assert!(refused.unwrap_err().contains("it was kept"));
        assert_eq!(std::fs::read_to_string(&saved).unwrap(), SRT);

        let replaced = video.with_extension("fr.vtt");
        assert_eq!(
            write_sidecar(&video, "fr", &second, true, &trash).unwrap(),
            Written::Saved(replaced.clone())
        );
        assert_eq!(*trashed.borrow(), vec![saved.clone()]);
        assert!(!saved.exists());
        assert!(std::fs::read_to_string(&replaced)
            .unwrap()
            .contains("Nouveau"));
        assert!(write_sidecar(&video, "../x", &first, false, &trash).is_err());
        // Only the video and its one subtitle remain: no temporary file is left behind.
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2);
        assert_eq!(std::fs::read(&video).unwrap(), b"video");
        std::fs::remove_dir_all(root).unwrap();
    }
}
