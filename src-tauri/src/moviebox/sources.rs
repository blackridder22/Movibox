use super::{catalog::http_url, flag, now, number, safe_name, strv, Runtime};
use crate::acquisition::{AcquisitionJob, AcquisitionState, EnqueueAcquisition};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{AppHandle, Emitter, Manager};
pub(super) const TORBOX: &str = "https://api.torbox.app/v1/api";
pub(super) use super::deadeye::NO_SOURCE;

impl Runtime {
    pub(super) fn torbox_base(&self) -> &str {
        #[cfg(test)]
        if let Some(url) = &self.provider_url {
            return url;
        }
        TORBOX
    }

    pub(super) async fn torbox(&self, request: reqwest::RequestBuilder) -> Result<Value, String> {
        // The two questions a search asks are worth repeating for a moment: every episode of a
        // series asks the library for the same title.
        let ttl = request
            .try_clone()
            .and_then(|r| r.build().ok())
            .map(|r| match r.url().path() {
                path if path.ends_with("checkcached") => 30_000,
                path if path.ends_with("downloads/search") => 60_000,
                _ => 0,
            })
            .unwrap_or(0);
        let result = self
            .requests
            .json(request, super::requests::Lane::TorBox, ttl)
            .await
            .map_err(|e| e.to_string())?;
        if result["success"] != true {
            return Err(super::providers::torbox_error(
                &result,
                super::requests::RequestError::from("TorBox request failed"),
            )
            .to_string());
        }
        Ok(result["data"].clone())
    }
    pub(super) async fn sources(
        &self,
        id: &str,
        kind: &str,
        season: Option<i32>,
        episode: Option<i32>,
        quality: &str,
        language: &str,
    ) -> Result<Vec<Value>, String> {
        let report = self
            .search_sources(id, kind, season, episode, quality, language)
            .await?;
        if matches!(strv(&report, "state"), "missing_provider" | "error") {
            return Err(strv(&report, "summary").into());
        }
        Ok(report["sources"]
            .as_array()
            .into_iter()
            .flatten()
            // Nothing picks a cinema recording on the user's behalf, whatever quality was asked.
            .filter(|s| !flag(s, "blocked") && !flag(s, "cinema"))
            .cloned()
            .collect())
    }
    pub(super) async fn search_sources(
        &self,
        id: &str,
        kind: &str,
        season: Option<i32>,
        episode: Option<i32>,
        quality: &str,
        language: &str,
    ) -> Result<Value, String> {
        self.search_releases(id, kind, season, episode, quality, language, false)
            .await
    }
    /// `lenient` keeps releases that miss the asked quality, audio or size and marks them,
    /// so a person choosing by hand sees everything; without it they are counted and dropped.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn search_releases(
        &self,
        id: &str,
        kind: &str,
        season: Option<i32>,
        episode: Option<i32>,
        quality: &str,
        language: &str,
        lenient: bool,
    ) -> Result<Value, String> {
        self.search_live(id, kind, season, episode, quality, language, lenient, None)
            .await
    }
    /// Remembers how each origin the user set up answered, so Settings can show which ones work.
    pub(super) fn note_source_health(&self, providers: &[Value]) -> Result<(), String> {
        for provider in providers {
            let id = strv(provider, "id");
            if id.is_empty()
                || strv(provider, "status") == "skipped"
                || strv(provider, "kind") == super::deadeye::LIBRARY
            {
                continue;
            }
            let old = self.get("source-health", id)?.unwrap_or(Value::Null);
            let failed = strv(provider, "status") == "failed";
            self.put(
                "source-health",
                id,
                &json!({
                    "lastSearchAt": now(),
                    "lastOkAt": if failed { old["lastOkAt"].clone() } else { json!(now()) },
                    "lastError": if failed { provider["message"].clone() } else { Value::Null },
                    "received": provider["received"],
                    "accepted": provider["accepted"],
                    "failures": if failed { old["failures"].as_u64().unwrap_or(0) + 1 } else { 0 },
                }),
            )?;
        }
        Ok(())
    }
    /// Every origin the user has set up, with how its last search went.
    pub(super) fn source_health(&self) -> Result<Vec<Value>, String> {
        let prefs = self.prefs()?;
        let addons = prefs["addons"].as_array().into_iter().flatten().map(|a| {
            (
                strv(a, "id").to_string(),
                public_addon_name(strv(a, "name")),
                "addon",
            )
        });
        let indexers = self.list("indexer")?;
        let indexers = indexers.iter().map(|i| {
            let kind = if strv(i, "kind") == "knaben" {
                "public"
            } else {
                "indexer"
            };
            (strv(i, "id").to_string(), strv(i, "name").to_string(), kind)
        });
        addons
            .chain(indexers)
            .map(|(id, name, kind)| {
                let health = self.get("source-health", &id)?.unwrap_or(Value::Null);
                Ok(json!({
                    "id": id, "name": name, "kind": kind,
                    "lastSearchAt": health["lastSearchAt"],
                    "lastOkAt": health["lastOkAt"],
                    "lastError": health["lastError"],
                    "received": health["received"].as_u64().unwrap_or(0),
                    "accepted": health["accepted"].as_u64().unwrap_or(0),
                    "failures": health["failures"].as_u64().unwrap_or(0),
                }))
            })
            .collect()
    }
    pub(super) fn enqueue_source(
        &self,
        app: &AppHandle,
        acquisition: &AcquisitionState,
        source_id: &str,
        destination: &str,
        window: &str,
        zone: &str,
        subtitle_policy: Option<Value>,
        rule_id: Option<&str>,
    ) -> Result<AcquisitionJob, String> {
        let source = self
            .get("source", source_id)?
            .ok_or("Source expired. Search again.")?;
        if flag(&source["display"], "blocked") {
            return Err(strv(&source["display"], "availability").into());
        }
        let id = strv(&source, "mediaId");
        let media = self.get("media", id)?.ok_or("Title metadata is missing")?;
        let season = source["season"].as_i64().map(|v| v as i32);
        let episode = source["episode"].as_i64().map(|v| v as i32);
        let mut filename = if let (Some(s), Some(e)) = (season, episode) {
            format!("{} S{s:02}E{e:02}.mkv", safe_name(strv(&media, "title")))
        } else {
            format!(
                "{} ({}).mkv",
                safe_name(strv(&media, "title")),
                safe_name(strv(&media, "year"))
            )
        };
        let preferences = self.prefs()?;
        let original = source["raw"]["behaviorHints"]["filename"]
            .as_str()
            .unwrap_or("");
        let direct = url::Url::parse(strv(&source["raw"], "url")).ok();
        let hint = if original.is_empty() {
            direct.as_ref().map(|u| u.path()).unwrap_or("")
        } else {
            original
        };
        if let Some(ext) = video_extension(hint) {
            filename = std::path::Path::new(&filename)
                .with_extension(ext)
                .to_string_lossy()
                .into();
        }
        if strv(&preferences, "naming") == "Original file names" && !original.is_empty() {
            filename = safe_name(original);
        }
        let path = self.destination(&media, destination, season, &filename)?;
        let binding = self.binding()?;
        let policy = subtitle_policy.unwrap_or(self.subtitle_policy(None)?);
        let context = json!({"moviebox":true,"subtitlePolicy":policy,"ruleId":rule_id,"providerBinding":binding,"sourceId":source_id,"source":source,"media":media,"window":window,"timezone":zone,"destination":destination,"skipDuplicates":flag(&preferences,"duplicates")});
        crate::acquisition::enqueue_native(
            app.clone(),
            acquisition,
            EnqueueAcquisition {
                media_id: id.into(),
                media_type: strv(&source, "kind").into(),
                title: filename.trim_end_matches(".mkv").into(),
                subtitle: None,
                poster: media["poster"].as_str().map(String::from),
                season,
                episode,
                stream_label: Some(strv(&source["display"], "quality").into()),
                provider: Some(
                    if strv(&source["raw"], "infoHash").is_empty() {
                        "Direct"
                    } else {
                        binding.label()
                    }
                    .into(),
                ),
                info_hash: source["raw"]["infoHash"].as_str().map(String::from),
                file_index: source["raw"]["fileIdx"].as_i64().map(|v| v as i32),
                source_context: context,
                url: String::new(),
                headers: HashMap::new(),
                path,
                scheduled_at: None,
            },
        )
    }
}
pub(super) fn public_addon_name(name: &str) -> String {
    if name.contains("://") {
        return "Source add-on".into();
    }
    name.chars().filter(|c| !c.is_control()).take(80).collect()
}
pub(super) fn cached_record<'a>(data: &'a Value, hash: &str) -> Option<&'a Value> {
    data.as_object()
        .and_then(|m| {
            m.iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(hash))
                .map(|(_, v)| v)
        })
        .or_else(|| {
            data.as_array()?
                .iter()
                .find(|v| strv(v, "hash").eq_ignore_ascii_case(hash))
        })
        .filter(|v| !v.is_null() && **v != json!(false))
}
pub(super) fn apply_cached_files(
    item: &mut Value,
    record: &Value,
    season: Option<i32>,
    episode: Option<i32>,
    max_gb: f64,
) {
    let Some(files) = record["files"].as_array().filter(|f| !f.is_empty()) else {
        return;
    };
    // Cached-file order is not guaranteed to match a Stremio fileIdx. Match names instead.
    let normalized:Vec<Value>=files.iter().map(|f|json!({"name":f["name"].as_str().or_else(||f["short_name"].as_str()).unwrap_or(""),"size":f["size"]})).collect();
    match pick_file(&normalized, season, episode, None) {
        Ok(file)
            if !file["size"]
                .as_u64()
                .is_some_and(|n| n as f64 > max_gb * 1e9) =>
        {
            item["verification"] = json!("file_matched");
            item["file"] = file.clone();
            item["size"] = file["size"]
                .as_u64()
                .map(|n| json!(n as f64 / 1e9))
                .unwrap_or(Value::Null);
            item["availability"] = json!(if episode.is_some() {
                "Cached · episode filename matched"
            } else {
                "Cached video file identified · not downloaded"
            });
        }
        Ok(_) => {
            item["blocked"] = json!(true);
            item["verification"] = json!("mismatch");
            item["availability"] = json!("Selected file exceeds the size limit");
        }
        Err(error) => {
            item["blocked"] = json!(true);
            item["verification"] = json!("mismatch");
            item["availability"] = json!(error);
        }
    }
}

pub(super) use deadeye::resolution_height;

pub(crate) async fn resolve_job(
    app: &AppHandle,
    acquisition: &AcquisitionState,
    job: &AcquisitionJob,
    cancel: &Arc<AtomicBool>,
) -> Result<Option<(String, HashMap<String, String>)>, String> {
    let runtime = app.state::<Runtime>().inner().clone();
    let mut source = job.source_context["source"].clone();
    if strv(&source["raw"], "infoHash").is_empty() && job.attempt > 0 {
        let candidates = runtime
            .sources(
                &job.media_id,
                &job.media_type,
                job.season,
                job.episode,
                "Any quality",
                "Any language",
            )
            .await?;
        let mut matches = Vec::new();
        for candidate in candidates {
            let Some(candidate) = runtime.get("source", strv(&candidate, "id"))? else {
                continue;
            };
            let old = &source["raw"];
            let new = &candidate["raw"];
            if old["addonId"] == new["addonId"]
                && old["name"] == new["name"]
                && old["title"] == new["title"]
                && old["behaviorHints"]["filename"] == new["behaviorHints"]["filename"]
                && strv(new, "infoHash").is_empty()
            {
                matches.push(candidate);
            }
        }
        if matches.len() != 1 {
            return Err(
                "Could not safely refresh this source. Choose a new source from Discover.".into(),
            );
        }
        source = matches.remove(0);
        acquisition.update_job(&job.id, |j| j.source_context["source"] = source.clone())?;
    }
    let raw = &source["raw"];
    if !flag(&job.source_context, "moviebox") {
        return Ok(Some((job.url.clone(), job.headers.clone())));
    }
    if cancel.load(Ordering::Relaxed) {
        return Ok(None);
    }
    if strv(raw, "infoHash").is_empty() {
        let mut headers = HashMap::new();
        if let Some(map) = raw["behaviorHints"]["proxyHeaders"]["request"].as_object() {
            for (k, v) in map {
                if let Some(v) = v.as_str() {
                    headers.insert(k.clone(), v.into());
                }
            }
        }
        let url = http_url(strv(raw, "url"))?;
        return Ok(Some((url.to_string(), headers)));
    }
    let binding = job
        .source_context
        .get("providerBinding")
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .map_err(|_| "Invalid provider binding")?
        .unwrap_or_default();
    let task = runtime.cloud_task(&binding, strv(raw, "infoHash")).await?;
    if job.source_context["cloud"] != task.public() {
        acquisition.update_job(&job.id, |j| j.source_context["cloud"] = task.public())?;
        let _ = app.emit("movibox://backend-changed", ());
    }
    if task.phase == "error" {
        return Err(task.message);
    }
    if task.phase != "ready" {
        return Ok(None);
    }
    let files = &task.files;
    let file = if let Some(planned) = job.source_context["plannedFilename"].as_str() {
        let root = strv(raw, "torrentRoot");
        let matches = files
            .iter()
            .filter(|f| {
                let name = strv(f, "name");
                name == planned
                    || !root.is_empty() && name.strip_prefix(&format!("{root}/")) == Some(planned)
            })
            .collect::<Vec<_>>();
        if matches.len() != 1 {
            return Err(
                "The reviewed file is missing or ambiguous in the provider. Find sources again."
                    .into(),
            );
        }
        let file = matches[0];
        let (season, episodes) = super::bridge::matching::episode_numbers(strv(file, "name"))
            .ok_or("Reviewed file has no explicit episode identity")?;
        if Some(season) != job.season
            || !super::bridge::job_episodes(job)
                .iter()
                .all(|e| episodes.contains(e))
        {
            return Err("Reviewed file does not cover the selected episodes".into());
        }
        file
    } else {
        pick_file(files, job.season, job.episode, job.file_index)?
    };
    if file["id"].as_u64().is_none() {
        return Err("Provider returned no valid file ID".into());
    }
    if let Some(extension) = video_extension(strv(file, "name")) {
        if !std::path::Path::new(&format!("{}.part", job.path)).exists() {
            let path = std::path::Path::new(&job.path).with_extension(extension);
            if path != std::path::Path::new(&job.path) && !path.exists() {
                acquisition.update_job(&job.id, |j| j.path = path.to_string_lossy().into())?;
            }
        }
    }
    let p = runtime.prefs()?;
    if file["size"]
        .as_u64()
        .is_some_and(|n| n as f64 > number(&p, "maxSize", 40.0) * 1e9)
    {
        return Err("Selected file exceeds the maximum size in Downloads settings".into());
    }
    let url = match runtime
        .provider_adapter(&binding)?
        .download_link(&task, file)
        .await
    {
        Ok(url) => url,
        Err(error) if !error.terminal => {
            let _guard = runtime.preparation.lock().await;
            if let Some(mut current) = runtime.get("cloud-task", &task.id)? {
                current["phase"] = json!("retrying");
                current["message"] = json!(error.message);
                current["nextCheckAt"] = json!(error.retry_at.max(super::now() + 30_000));
                runtime.put("cloud-task", &task.id, &current)?;
            }
            return Ok(None);
        }
        Err(error) => return Err(error.message),
    };
    Ok(Some((url.to_string(), HashMap::new())))
}
pub(super) fn pick_file(
    files: &[Value],
    season: Option<i32>,
    episode: Option<i32>,
    index: Option<i32>,
) -> Result<&Value, String> {
    let video = |f: &&Value| {
        let n = strv(f, "name").to_lowercase();
        [".mkv", ".mp4", ".avi", ".mov", ".webm", ".m4v", ".ts"]
            .iter()
            .any(|ext| n.ends_with(ext))
            && !n.contains("sample")
    };
    let candidates: Vec<_> = files.iter().filter(video).collect();
    if let (Some(s), Some(e)) = (season, episode) {
        let matches: Vec<_> = candidates
            .iter()
            .copied()
            .filter(|f| {
                if let Some((season, episodes)) =
                    super::bridge::matching::episode_numbers(strv(f, "name"))
                {
                    return season == s && episodes.contains(&e);
                }
                let raw = json!({"addonId":"torbox","addonName":"TorBox","title":strv(f,"name")});
                let Ok(stream) = serde_json::from_value::<harbor_core::Stream>(raw) else {
                    return false;
                };
                let p = harbor_core::parser::parse_stream(stream);
                p.season == Some(s) && p.episode == Some(e)
            })
            .collect();
        if matches.len() == 1 {
            return Ok(matches[0]);
        }
        if matches.len() > 1 {
            return Err("Several files match this episode; choose a more specific source".into());
        }
        // Trust a file index only when the filename has no conflicting episode identity.
        if let Some(f) = index
            .and_then(|i| usize::try_from(i).ok())
            .and_then(|i| files.get(i))
            .filter(|f| video(f))
        {
            let raw = json!({"addonId":"torbox","addonName":"TorBox","title":strv(f,"name")});
            if let Ok(stream) = serde_json::from_value::<harbor_core::Stream>(raw) {
                let p = harbor_core::parser::parse_stream(stream);
                if p.season.is_none_or(|n| n == s) && p.episode.is_none_or(|n| n == e) {
                    return Ok(f);
                }
            }
        }
        return Err("This pack has no unambiguous match for the selected episode".into());
    }
    if let Some(f) = index
        .and_then(|i| usize::try_from(i).ok())
        .and_then(|i| files.get(i))
        .filter(|f| video(f))
    {
        return Ok(f);
    }
    candidates
        .into_iter()
        .max_by_key(|f| f["size"].as_u64().unwrap_or(0))
        .ok_or("No video file found in this torrent".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_file_evidence_distinguishes_matched_missing_ambiguous_and_unknown() {
        let record = json!({"files":[
            {"name":"Show.S01E02.1080p.mkv", "size":9000000000u64},
            {"name":"Show.S01E01.1080p.mkv", "size":1000000000u64}
        ]});
        let mut item = json!({"verification":"unverified"});
        apply_cached_files(&mut item, &record, Some(1), Some(1), 4.0);
        assert_eq!(item["verification"], "file_matched");
        assert_eq!(item["file"]["name"], "Show.S01E01.1080p.mkv");
        assert_eq!(item["size"], 1.0);
        assert!(!flag(&item, "blocked"));
        for episode in [2, 3] {
            let mut item = json!({"verification":"unverified"});
            apply_cached_files(&mut item, &record, Some(1), Some(episode), 4.0);
            assert!(flag(&item, "blocked"));
            assert_eq!(item["verification"], "mismatch");
        }
        let mut item = json!({"verification":"unverified"});
        apply_cached_files(&mut item, &json!({"cached":true}), Some(1), Some(1), 4.0);
        assert_eq!(item["verification"], "unverified");
        apply_cached_files(
            &mut item,
            &json!({"files":[
                {"name":"Show.S01E01.1080p.mkv"}, {"name":"Show.S01E01.720p.mkv"}
            ]}),
            Some(1),
            Some(1),
            4.0,
        );
        assert!(flag(&item, "blocked"));
        assert!(strv(&item, "availability").contains("Several files"));
    }
    #[test]
    fn cache_presence_does_not_claim_file_evidence() {
        assert!(cached_record(&json!({"abc":false}), "ABC").is_none());
        assert!(cached_record(&json!({"abc":null}), "ABC").is_none());
        assert!(cached_record(&json!({"abc":{"files":[]}}), "ABC").is_some());
        assert!(cached_record(&json!([{"hash":"ABC"}]), "abc").is_some());
    }
    #[test]
    fn season_pack_matches_episode_instead_of_largest_file() {
        let files = vec![
            json!({"id":42,"name":"Show.S01E02.1080p.mkv","size":9000000000u64}),
            json!({"id":73,"name":"Show.S01E01.1080p.mkv","size":1000000000u64}),
        ];
        assert_eq!(pick_file(&files, Some(1), Some(1), None).unwrap()["id"], 73);
        assert!(pick_file(&files, Some(1), Some(3), Some(0)).is_err());
    }
    #[test]
    fn file_index_is_not_provider_file_id() {
        let files = vec![
            json!({"id":80,"name":"Movie.mkv","size":9000000000u64}),
            json!({"id":99,"name":"Movie.mp4","size":1000000000u64}),
        ];
        assert_eq!(pick_file(&files, None, None, Some(1)).unwrap()["id"], 99);
    }
}

fn video_extension(name: &str) -> Option<&str> {
    std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| {
            ["mkv", "mp4", "avi", "mov", "webm", "m4v", "ts"]
                .iter()
                .any(|v| e.eq_ignore_ascii_case(v))
        })
}
