//! Finding subtitles for one downloaded video: which sources can be asked, what each one
//! offers, and saving the one that was chosen.
use super::{
    file_hash,
    files::{self, Wanted, Written},
    matching::{self, Candidate, Fetch, HearingImpaired, Video},
    SubtitleError, NO_SOURCE,
};
use crate::acquisition::{AcquisitionJob, AcquisitionState};
use crate::moviebox::{
    bridge::job_episodes,
    catalog::{addon_root, http_url, supports},
    flag, now,
    requests::{Lane, RequestError},
    strv, subtitle_policy, Runtime,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const FILE_MISSING: &str = "The video file is missing. Locate it in Library first.";
/// How long the candidates of a search can still be saved without searching again.
const FOUND_FOR: i64 = 30 * 60_000;

#[cfg(not(test))]
fn moved_to_trash(path: &Path) -> bool {
    crate::moviebox::discard(path)
}
// Tests must not fill the developer's Trash: the replaced file is set aside beside the video.
#[cfg(test)]
fn moved_to_trash(path: &Path) -> bool {
    std::fs::rename(path, path.with_extension("trashed")).is_ok()
}

/// The tool that reads which subtitle tracks a video already carries. An app started from the
/// Dock or the Start menu does not get the shell's PATH, so the usual install folders count too.
pub(super) fn ffprobe() -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    };
    let mut folders: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    if cfg!(windows) {
        for (variable, folder) in [
            ("LOCALAPPDATA", "Microsoft\\WinGet\\Links"),
            ("USERPROFILE", "scoop\\shims"),
            ("ProgramData", "chocolatey\\bin"),
        ] {
            if let Some(root) = std::env::var_os(variable) {
                folders.push(PathBuf::from(root).join(folder));
            }
        }
    } else {
        folders.extend(
            [
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/opt/local/bin",
                "/usr/bin",
                "/snap/bin",
            ]
            .map(PathBuf::from),
        );
    }
    folders
        .into_iter()
        .map(|folder| folder.join(name))
        .find(|path| path.is_file())
}

/// Languages of the full subtitle tracks inside the video, or `None` when they cannot be read.
pub(super) async fn embedded_languages(path: &Path) -> Option<Vec<String>> {
    let mut command = tokio::process::Command::new(ffprobe()?);
    command
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type:stream_tags=language:stream_disposition=forced",
            "-of",
            "json",
        ])
        .arg(path)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    // Without this, Windows flashes a console window for every video checked.
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(std::time::Duration::from_secs(8), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() || output.stdout.len() > 1024 * 1024 {
        return None;
    }
    let value: Value = serde_json::from_slice(&output.stdout).ok()?;
    Some(
        value["streams"]
            .as_array()?
            .iter()
            .filter(|s| strv(s, "codec_type") == "subtitle" && s["disposition"]["forced"] != 1)
            .filter_map(|s| matching::language_tag(strv(&s["tags"], "language")))
            .collect(),
    )
}

/// One downloaded video, as a subtitle search needs to know it.
pub(super) struct Target {
    pub job: AcquisitionJob,
    /// Where the file is now: a file moved and located again in Library is found there.
    pub path: PathBuf,
    pub video: Video,
}

impl Target {
    pub(super) fn new(job: AcquisitionJob, path: &str) -> Self {
        let context = &job.source_context;
        let source = &context["source"];
        let disk = Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        // The name a release was published under says more than the tidy name MoviBox saves it as.
        let release = matching::richest_release([
            strv(context, "plannedFilename"),
            strv(&source["raw"]["behaviorHints"], "filename"),
            strv(&source["display"]["file"], "name"),
            disk,
            strv(&source["display"], "releaseTitle"),
            strv(&source["raw"], "title"),
            job.title.as_str(),
        ]);
        let video = Video {
            media_id: job.media_id.clone(),
            series: job.media_type == "series",
            season: job.season,
            episodes: job_episodes(&job),
            release,
        };
        Self {
            path: PathBuf::from(path),
            job,
            video,
        }
    }
    /// The name subtitle add-ons are told, so they can match the release themselves.
    fn published_name(&self) -> &str {
        let context = &self.job.source_context;
        context["plannedFilename"]
            .as_str()
            .or_else(|| context["source"]["raw"]["behaviorHints"]["filename"].as_str())
            .unwrap_or(&self.job.title)
    }
    fn wanted<'a>(&'a self, language: &'a str, encoding: Option<&'a str>) -> Wanted<'a> {
        Wanted {
            language,
            season: self.video.season.filter(|_| self.video.series),
            episodes: &self.video.episodes,
            encoding,
        }
    }
}

/// How one source answered a search.
#[derive(Clone, Debug)]
pub(super) struct SourceReport {
    pub id: String,
    pub name: String,
    pub addon: bool,
    /// "ok", "empty", "failed" or "skipped".
    pub state: &'static str,
    /// Why it failed: "authentication", "rate_limited" or "unavailable".
    pub failure: Option<&'static str>,
    pub found: usize,
    pub message: String,
    pub retry_at: i64,
}

impl SourceReport {
    fn new(id: &str, name: &str, addon: bool) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            addon,
            state: "empty",
            failure: None,
            found: 0,
            message: String::new(),
            retry_at: 0,
        }
    }
    fn answered(mut self, found: usize) -> Self {
        self.found = found;
        self.state = if found > 0 { "ok" } else { "empty" };
        self
    }
    fn skipped(mut self, message: &str) -> Self {
        self.state = "skipped";
        self.message = message.into();
        self
    }
    fn failed(mut self, error: &RequestError) -> Self {
        self.state = "failed";
        self.retry_at = error.retry_at;
        (self.failure, self.message) = match error.status {
            Some(401 | 403) => (
                Some("authentication"),
                format!("{} refused the request", self.name),
            ),
            Some(429) => (
                Some("rate_limited"),
                format!("{} is limiting requests", self.name),
            ),
            _ => (
                Some("unavailable"),
                format!("{} could not be reached", self.name),
            ),
        };
        self
    }
    fn public(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "kind": if self.addon { "addon" } else { "opensubtitles" },
            "state": self.state,
            "found": self.found,
            "message": self.message,
        })
    }
}

pub(super) struct Collected {
    pub candidates: Vec<Candidate>,
    pub sources: Vec<SourceReport>,
}

/// A subtitle that is now beside the video.
pub(super) struct Saved {
    pub path: PathBuf,
    /// An existing subtitle was left in place instead.
    pub kept: bool,
    pub converted_from: Option<&'static str>,
}

/// The candidates of the last search for one video. They stay here because an add-on's download
/// address can hold a private token, which the interface must never receive.
pub(super) struct Found {
    at: i64,
    candidates: Vec<Candidate>,
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

impl Runtime {
    /// Which sources a search could ask right now, as a short fingerprint. Empty: none.
    /// Reads saved settings only, so the worker can call it on every pass.
    pub(super) fn subtitle_sources(&self) -> Result<String, String> {
        let preferences = self.prefs()?;
        let mut sources = Vec::new();
        if preferences["subtitlesAccount"]["connected"] == true {
            sources.push("opensubtitles".to_owned());
        }
        if preferences["subtitleAddons"].as_bool().unwrap_or(true) {
            for addon in preferences["addons"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|addon| flag(addon, "enabled"))
            {
                let id = strv(addon, "id");
                let offers = self.get("manifest", id)?.is_some_and(|saved| {
                    saved["manifest"]["resources"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|r| r.as_str() == Some("subtitles") || strv(r, "name") == "subtitles")
                });
                if offers {
                    sources.push(id.to_owned());
                }
            }
        }
        Ok(sources.join("|"))
    }

    pub(super) fn subtitle_target(
        &self,
        acquisition: &AcquisitionState,
        id: &str,
    ) -> Result<Target, String> {
        let job = acquisition
            .load_job(id)?
            .ok_or("This download is no longer in MoviBox")?;
        if job.status != "done" {
            return Err("Subtitles can be added once the download has finished".into());
        }
        let path = match self.get("library", &job.id)? {
            Some(file) if !strv(&file, "path").is_empty() => strv(&file, "path").to_owned(),
            _ => job.path.clone(),
        };
        Ok(Target::new(job, &path))
    }

    async fn addon_subtitles(
        &self,
        target: &Target,
        languages: &[String],
        hash: Option<&(String, u64)>,
    ) -> Result<Collected, String> {
        let mut collected = Collected {
            candidates: Vec::new(),
            sources: Vec::new(),
        };
        let job = &target.job;
        let resource = match (job.season, job.episode) {
            (Some(season), Some(episode)) => format!("{}:{season}:{episode}", job.media_id),
            _ => job.media_id.clone(),
        };
        for addon in self.prefs()?["addons"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|addon| flag(addon, "enabled"))
        {
            let id = strv(addon, "id");
            // An add-on that cannot be reached right now is still known by its saved description,
            // so a stream add-on that is down is never mistaken for a failing subtitle source.
            let manifest = match self.manifest(addon).await {
                Ok(manifest) => manifest,
                Err(_) => match self.get("manifest", id)? {
                    Some(saved) => saved["manifest"].clone(),
                    None => continue,
                },
            };
            if !supports(&manifest, "subtitles", &job.media_type, &resource) {
                continue;
            }
            let name = Some(strv(addon, "name"))
                .filter(|name| !name.is_empty())
                .unwrap_or("Subtitle add-on");
            let report = SourceReport::new(id, name, true);
            if target.video.multi_episode() {
                collected
                    .sources
                    .push(report.skipped("A file with several episodes cannot be looked up"));
                continue;
            }
            let extra = {
                let mut extra = url::form_urlencoded::Serializer::new(String::new());
                if let Some((hash, size)) = hash {
                    extra
                        .append_pair("videoHash", hash)
                        .append_pair("videoSize", &size.to_string());
                }
                extra
                    .append_pair("filename", target.published_name())
                    .finish()
            };
            let mut url = addon_root(crate::moviebox::addon_links::link(addon)?)?;
            url.path_segments_mut()
                .map_err(|_| "Invalid subtitle add-on address")?
                .pop_if_empty()
                .push("subtitles")
                .push(&job.media_type)
                .push(&resource)
                .push(&format!("{extra}.json"));
            let answer = self
                .subtitles
                .requests
                .json(self.client.get(url), Lane::Search, 60_000)
                .await;
            collected.sources.push(match answer {
                Ok(value) => {
                    let found: Vec<Candidate> = value["subtitles"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|item| {
                            matching::from_addon(item, (id, name), &target.video, languages)
                        })
                        .collect();
                    let report = report.answered(found.len());
                    collected.candidates.extend(found);
                    report
                }
                Err(error) => report.failed(&error),
            });
        }
        Ok(collected)
    }

    async fn account_subtitles(
        &self,
        target: &Target,
        languages: &[String],
        hash: Option<&str>,
    ) -> Collected {
        let mut collected = Collected {
            candidates: Vec::new(),
            sources: Vec::new(),
        };
        let mut report = SourceReport::new("opensubtitles", "OpenSubtitles", false);
        let access = match self.subtitle_access(None).await {
            Ok(None) => return collected,
            Ok(Some(access)) => access,
            Err(message) => {
                report.state = "failed";
                report.failure = Some("authentication");
                report.message = message;
                collected.sources.push(report);
                return collected;
            }
        };
        let Some(query) = matching::opensubtitles_query(&target.video, languages, hash) else {
            collected
                .sources
                .push(report.skipped("OpenSubtitles cannot look up this title"));
            return collected;
        };
        let answer = self
            .opensubtitles(access, 60_000, |access| {
                self.client
                    .get(format!("{}/subtitles", access.base))
                    .query(&query)
            })
            .await;
        collected.sources.push(match answer {
            Ok(results) => {
                collected.candidates = results["data"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|item| matching::from_opensubtitles(item, &target.video, languages))
                    .collect();
                report.answered(collected.candidates.len())
            }
            Err(error) => {
                let mut report = report.failed(&error);
                if report.failure == Some("authentication") {
                    report.message =
                        "OpenSubtitles refused the request. Check the API key in Settings.".into();
                }
                report
            }
        });
        collected
    }

    /// Asks every connected source. One source failing never hides what the others found.
    pub(super) async fn collect_subtitles(
        &self,
        target: &Target,
        languages: &[String],
        addons: bool,
    ) -> Result<Collected, String> {
        let path = target.path.clone();
        // A file too small to hash can still be found by its title.
        let hash = tokio::task::spawn_blocking(move || file_hash(&path).ok())
            .await
            .ok()
            .flatten();
        let from_addons = async {
            if addons {
                self.addon_subtitles(target, languages, hash.as_ref()).await
            } else {
                Ok(Collected {
                    candidates: Vec::new(),
                    sources: Vec::new(),
                })
            }
        };
        let from_account = self.account_subtitles(
            target,
            languages,
            hash.as_ref().map(|(hash, _)| hash.as_str()),
        );
        let (from_addons, mut collected) =
            futures_util::future::join(from_addons, from_account).await;
        let from_addons = from_addons?;
        collected.candidates.extend(from_addons.candidates);
        collected.sources.extend(from_addons.sources);
        Ok(collected)
    }

    async fn fetch_subtitle(&self, candidate: &Candidate) -> Result<Vec<u8>, SubtitleError> {
        let unavailable = |error: RequestError| match error.status {
            Some(429) => SubtitleError::temporary(
                "rate_limited",
                &format!("{} is limiting requests", candidate.origin_name),
                error.retry_at,
            ),
            _ => SubtitleError::temporary(
                "provider_unavailable",
                &format!("{} could not be reached", candidate.origin_name),
                error.retry_at,
            ),
        };
        let link = match &candidate.fetch {
            Fetch::Url { url, .. } => url.clone(),
            Fetch::OpenSubtitles(file_id) => {
                let limit = self.subtitle_limit_until();
                if limit > 0 {
                    return Err(SubtitleError::limit(limit));
                }
                let access = self
                    .subtitle_access(None)
                    .await
                    .map_err(|message| SubtitleError::account(&message))?
                    .ok_or_else(|| SubtitleError::account("OpenSubtitles is not connected"))?;
                let answer = self
                    .opensubtitles(access, 0, |access| {
                        self.client
                            .post(format!("{}/download", access.base))
                            .json(&json!({"file_id":file_id,"sub_format":"srt"}))
                    })
                    .await
                    .map_err(|error| match error.status {
                        // Unverified against the live service: the documentation names no status
                        // for a used-up allowance; 406 is what the service has answered so far.
                        Some(406) => SubtitleError::limit(self.note_subtitle_limit()),
                        Some(401 | 403) => SubtitleError::account(
                            "OpenSubtitles refused the download. Check the account in Settings.",
                        ),
                        _ => unavailable(error),
                    })?;
                self.note_subtitle_download(&answer);
                strv(&answer, "link").to_owned()
            }
        };
        let link = http_url(&link).map_err(|_| {
            SubtitleError::unusable("The source sent an address MoviBox cannot use")
        })?;
        self.subtitles
            .requests
            .bytes(self.client.get(link), Lane::Search, 0, files::MAX_BYTES)
            .await
            .map_err(|error| match error.status {
                // The file itself is gone or refused: another candidate has to do.
                Some(400..=499) if error.status != Some(429) => SubtitleError::unusable(&format!(
                    "{} no longer has this subtitle",
                    candidate.origin_name
                )),
                _ => unavailable(error),
            })
    }

    /// Downloads one candidate and saves it beside the video. With `replace`, the subtitle it
    /// replaces goes to the system Trash first.
    pub(super) async fn save_candidate(
        &self,
        target: &Target,
        candidate: &Candidate,
        language: &str,
        replace: bool,
    ) -> Result<Saved, SubtitleError> {
        let bytes = self.fetch_subtitle(candidate).await?;
        let encoding = match &candidate.fetch {
            Fetch::Url { encoding, .. } => encoding.clone(),
            Fetch::OpenSubtitles(_) => None,
        };
        let (video, language) = (target.path.clone(), language.to_owned());
        let season = target.video.season.filter(|_| target.video.series);
        let episodes = target.video.episodes.clone();
        // Decoding and unpacking are bounded but not instant, and the Trash can be slow.
        tokio::task::spawn_blocking(move || {
            let wanted = Wanted {
                language: &language,
                season,
                episodes: &episodes,
                encoding: encoding.as_deref(),
            };
            let subtitle =
                files::read_subtitle(&bytes, &wanted).map_err(|m| SubtitleError::unusable(&m))?;
            files::write_sidecar(&video, &language, &subtitle, replace, &moved_to_trash)
                .map(|written| match written {
                    Written::Saved(path) => Saved {
                        path,
                        kept: false,
                        converted_from: subtitle.converted_from,
                    },
                    Written::Kept(path) => Saved {
                        path,
                        kept: true,
                        converted_from: None,
                    },
                })
                .map_err(|message| SubtitleError::temporary("failed", &message, 0))
        })
        .await
        .map_err(|_| SubtitleError::temporary("failed", "Saving the subtitle was interrupted", 0))?
    }

    fn found_candidate(&self, id: &str, key: &str) -> Option<Candidate> {
        let found = self.subtitles.found.lock().ok()?;
        found
            .get(id)
            .filter(|found| found.at + FOUND_FOR > now())?
            .candidates
            .iter()
            .find(|candidate| candidate.key == key)
            .cloned()
    }

    /// What Find subtitles shows for one video: what is saved now, what each source offers for
    /// each language, and anything that stands in the way with its next step. Changes nothing.
    pub(in crate::moviebox) async fn search_subtitles(
        &self,
        acquisition: &AcquisitionState,
        input: &Value,
    ) -> Result<Value, String> {
        let languages = subtitle_policy::languages(&input["languages"])?;
        let target = self.subtitle_target(acquisition, strv(input, "id"))?;
        let preferences = self.prefs()?;
        let video = json!({
            "label": target.job.title,
            "file": file_name(&target.path),
            "missing": !target.path.is_file(),
            "series": target.video.series,
            "season": target.video.season,
            "episodes": target.video.episodes,
        });
        let account = self.subtitle_status(false).await?;
        let mut problems = Vec::new();
        if video["missing"] == true {
            problems.push(json!({"code":"file_missing","message":FILE_MISSING}));
            return Ok(
                json!({"video":video,"ready":false,"problems":problems,"sources":[],"languages":[],"account":account}),
            );
        }
        let embedded = embedded_languages(&target.path).await;
        let collected = self
            .collect_subtitles(
                &target,
                &languages,
                preferences["subtitleAddons"].as_bool().unwrap_or(true),
            )
            .await?;
        if collected.sources.is_empty() {
            problems.push(json!({"code":"no_source","message":NO_SOURCE}));
        }
        if embedded.is_none() {
            problems.push(json!({"code":"no_probe","message":if ffprobe().is_some() {
                "MoviBox could not read which subtitles are already inside this video."
            } else {
                "MoviBox cannot check which subtitles are already inside this video, because ffprobe is not installed on this computer. Searching still works."
            }}));
        }
        let hearing = HearingImpaired::from_setting(strv(&preferences, "subtitleHearingImpaired"));
        let sources: Vec<Value> = collected.sources.iter().map(SourceReport::public).collect();
        let mut remaining = collected.candidates;
        let mut all = Vec::new();
        let mut by_language = Vec::new();
        for language in &languages {
            let task = self
                .get("subtitle-job", &format!("{}:{language}", target.job.id))?
                .unwrap_or_default();
            let tried: Vec<String> = task["rejected"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|key| key.as_str().map(str::to_owned))
                .collect();
            let saved = files::language_sidecars(&target.path, language)
                .into_iter()
                .next();
            // What is known about the saved subtitle, when it is the one MoviBox put there.
            let choice = saved
                .as_ref()
                .filter(|path| strv(&task["choice"], "file") == file_name(path))
                .map(|_| &task["choice"]);
            let chosen = choice.map(|choice| strv(choice, "candidate")).unwrap_or("");
            let (mut mine, rest): (Vec<Candidate>, Vec<Candidate>) = remaining
                .into_iter()
                .partition(|candidate| &candidate.language == language);
            remaining = rest;
            matching::rank(&mut mine, hearing, &tried);
            by_language.push(json!({
                "language": language,
                "name": matching::language_name(language),
                "current": saved.as_ref().map(|path| json!({
                    "file": file_name(path),
                    "origin": choice.map(|choice| &choice["origin"]),
                    "release": choice.map(|choice| &choice["release"]),
                    "match": choice.map(|choice| &choice["match"]),
                    "manual": choice.map(|choice| &choice["manual"]),
                })),
                "embedded": embedded.as_ref().is_some_and(|inside| inside.contains(language)),
                "total": mine.len(),
                "candidates": mine
                    .iter()
                    .take(40)
                    .map(|candidate| {
                        candidate.public(tried.contains(&candidate.key), candidate.key == chosen)
                    })
                    .collect::<Vec<_>>(),
            }));
            all.extend(mine);
        }
        if let Ok(mut found) = self.subtitles.found.lock() {
            found.retain(|_, found| found.at + FOUND_FOR > now());
            if found.len() >= 32 {
                found.clear();
            }
            found.insert(
                target.job.id.clone(),
                Found {
                    at: now(),
                    candidates: all,
                },
            );
        }
        Ok(json!({
            "video": video,
            "ready": !sources.is_empty(),
            "problems": problems,
            "sources": sources,
            "languages": by_language,
            "account": account,
        }))
    }

    /// Saves the candidate the user chose. With `replace`, the subtitle saved before goes to the
    /// Trash and is remembered, so neither the list nor a later automatic search offers it first.
    pub(in crate::moviebox) async fn save_subtitle(
        &self,
        acquisition: &AcquisitionState,
        input: &Value,
    ) -> Result<Value, String> {
        let language = subtitle_policy::languages(&json!([input["language"]]))?.remove(0);
        let target = self.subtitle_target(acquisition, strv(input, "id"))?;
        if !target.path.is_file() {
            return Err(FILE_MISSING.into());
        }
        let candidate = self
            .found_candidate(&target.job.id, strv(input, "candidate"))
            .filter(|candidate| candidate.language == language)
            .ok_or("These results are out of date. Search again, then choose a subtitle.")?;
        let replace = flag(input, "replace");
        let name = matching::language_name(&language);
        let saved = self
            .save_candidate(&target, &candidate, &language, replace)
            .await
            .map_err(|error| error.message)?;
        if saved.kept {
            return Err(format!(
                "A {name} subtitle is already saved for this video. Use Try another to replace it."
            ));
        }
        let choice = json!({
            "candidate": candidate.key,
            "origin": candidate.origin_name,
            "release": candidate.release,
            "match": candidate.level.code(),
            "manual": true,
            "file": file_name(&saved.path),
        });
        let evidence = candidate.level.evidence(target.video.series);
        self.record_subtitle(
            &target,
            &language,
            &format!("{name} subtitle saved · {evidence} · chosen by you"),
            choice,
        )?;
        Ok(
            json!({"file":file_name(&saved.path),"convertedFrom":saved.converted_from,"replaced":replace}),
        )
    }

    /// Saves a subtitle file from this computer. Accepts the older form that names a task.
    pub(in crate::moviebox) fn import_subtitle(
        &self,
        acquisition: &AcquisitionState,
        input: &Value,
    ) -> Result<Value, String> {
        let (job, language) = if strv(input, "target").is_empty() {
            let task = self
                .get("subtitle-job", strv(input, "id"))?
                .ok_or("Subtitle task not found")?;
            (
                strv(&task, "jobId").to_owned(),
                strv(&task, "language").to_owned(),
            )
        } else {
            (
                strv(input, "id").to_owned(),
                strv(input, "language").to_owned(),
            )
        };
        let language = subtitle_policy::languages(&json!([language]))?.remove(0);
        let target = self.subtitle_target(acquisition, &job)?;
        if !target.path.is_file() {
            return Err(FILE_MISSING.into());
        }
        let bytes = files::read_local(Path::new(strv(input, "path")))?;
        let subtitle = files::read_subtitle(&bytes, &target.wanted(&language, None))?;
        let name = matching::language_name(&language);
        let replace = flag(input, "replace");
        let path = match files::write_sidecar(
            &target.path,
            &language,
            &subtitle,
            replace,
            &moved_to_trash,
        )? {
            Written::Saved(path) => path,
            Written::Kept(_) => {
                return Err(format!(
                    "A {name} subtitle is already saved for this video. Choose to replace it first."
                ))
            }
        };
        self.record_subtitle(
            &target,
            &language,
            &format!("{name} subtitle imported from a file you chose"),
            json!({"origin":"Imported file","manual":true,"file":file_name(&path)}),
        )?;
        Ok(
            json!({"file":file_name(&path),"convertedFrom":subtitle.converted_from,"replaced":replace}),
        )
    }

    /// Moves the saved subtitle of one language to the Trash and stops looking for another.
    pub(in crate::moviebox) fn remove_subtitle(
        &self,
        acquisition: &AcquisitionState,
        input: &Value,
    ) -> Result<Value, String> {
        let language = subtitle_policy::languages(&json!([input["language"]]))?.remove(0);
        let target = self.subtitle_target(acquisition, strv(input, "id"))?;
        let name = matching::language_name(&language);
        let saved = files::language_sidecars(&target.path, &language);
        if saved.is_empty() {
            return Err(format!("No {name} subtitle file is saved for this video"));
        }
        for path in &saved {
            if !moved_to_trash(path) {
                return Err("Could not move the subtitle to the Trash, so it was kept".into());
            }
        }
        self.forget_subtitle(
            &target,
            &language,
            &format!("{name} subtitle removed by you"),
        )?;
        Ok(json!({ "removed": saved.len() }))
    }

    /// Whether Find subtitles could ask anything at all, for requests that queue work.
    pub(in crate::moviebox) fn require_subtitle_source(&self) -> Result<(), String> {
        if self.subtitle_sources()?.is_empty() {
            return Err(NO_SOURCE.into());
        }
        Ok(())
    }
}
