//! The app's side of Deadeye, the release engine in the `deadeye` crate.
//!
//! Deadeye decides; this file does the asking and storing those decisions need: asking each
//! origin, asking the debrid account what is ready, keeping the rows that were found, and
//! remembering what each origin said.

use super::{
    catalog::supports,
    flag,
    indexers::{origin_kind, torrent_metadata},
    now, number,
    providers::Binding,
    sources::{apply_cached_files, cached_record, public_addon_name},
    strv, Runtime,
};
use deadeye::{
    board::{self, Answer, Board},
    library, memory,
    rows::{self, Ids, Origin, Rejected, Reuse, Row, Search},
};
use futures_util::{stream, StreamExt};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};

pub(super) use deadeye::board::{LIBRARY, NO_SOURCE};

const ANSWER: &str = "deadeye-answer";
const LIBRARY_NAME: &str = "TorBox library";
const IN_LIBRARY: &str = "Ready · already in your TorBox library";
/// An indexer may take this long. An add-on's limit is the user's setting.
const INDEXER_TIMEOUT: Duration = Duration::from_secs(45);
/// Torrent files read in one search to learn the hash of releases listed without one.
const TORRENT_FILES: usize = 8;
/// How long releases that are on screen wait for the sources still answering before the debrid
/// account is asked about them. The app spaces its questions to TorBox, so one question for
/// several sources is quicker than one each.
const PATIENCE: Duration = Duration::from_millis(800);

/// Receives the report so far each time something new is known.
pub(super) type Progress<'a> = Option<&'a (dyn Fn(Value) + Sync)>;

/// One search as the app runs it: what Deadeye looks for, and how the origins are asked.
struct Ask<'a> {
    search: Search<'a>,
    media: &'a Value,
    /// The id add-ons are asked for.
    resource: String,
    /// The id answers are remembered under. A season's are kept apart from the whole title's.
    kept_as: String,
    timeout: Duration,
}

/// The debrid account, and what it has said about the releases of one search.
struct Account {
    binding: Binding,
    connected: bool,
    max_gb: f64,
    asked: HashSet<String>,
    checked: HashSet<String>,
    cached: HashMap<String, Value>,
    /// The rows that already say whether they are ready.
    settled: HashSet<String>,
}

/// One search while it runs: what is known so far, and who is told about it.
struct Live<'a> {
    board: Board,
    account: Account,
    request: String,
    started: i64,
    progress: Progress<'a>,
}

impl Live<'_> {
    /// Tells the report so far to whoever is listening. A row the account has not answered
    /// for yet says so.
    fn tell(&self) {
        let Some(progress) = self.progress else {
            return;
        };
        let mut report = self.board.report(&self.request, self.started, now());
        let mut checking = false;
        for row in report["sources"].as_array_mut().into_iter().flatten() {
            if !self.account.settled.contains(strv(row, "id")) {
                row["checking"] = json!(true);
                checking = true;
            }
        }
        // Every origin has answered, and the account is still being asked about the last rows.
        if checking && report["partial"] != true {
            report["partial"] = json!(true);
            report["state"] = json!("searching");
            report["finishedAt"] = Value::Null;
            report["summary"] = json!("Checking which releases are ready…");
        }
        progress(report);
    }
}

/// What an origin said. The library says nothing when it does not hold the title.
enum Told {
    Answer(Answer),
    NotInLibrary,
}

type Asking<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = Told> + Send + 'a>>;

fn fresh() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn line(id: &Value, kind: &str, name: &str, status: &str) -> Value {
    json!({"id":id,"kind":kind,"name":name,"status":status,"received":0,"accepted":0,"rejected":{},"message":""})
}

impl Runtime {
    /// What this origin last said about this title, and when, while it is recent enough to use.
    fn recall(&self, origin: &str, resource: &str) -> Option<(Vec<Value>, i64)> {
        let answer = self
            .get(ANSWER, &memory::key(origin, resource))
            .ok()
            .flatten()?;
        memory::usable(&answer, now()).map(|(rows, at)| (rows.to_vec(), at))
    }

    /// Keeps an origin's answer. An empty one changes nothing: a source that had releases an
    /// hour ago and says "none" now is more often limiting requests than out of releases.
    fn remember(
        &self,
        origin: &str,
        resource: &str,
        rows: &[Value],
        keep: fn(&Value) -> Option<Value>,
    ) {
        let answer = memory::answer(rows, keep, now());
        if answer["releases"].as_array().is_some_and(|r| !r.is_empty()) {
            // Remembering is a convenience: failing to must not fail the search that found them.
            let _ = self.put(ANSWER, &memory::key(origin, resource), &answer);
        }
    }

    /// Drops answers too old to use, or all of them when the user clears their search history.
    pub(super) fn forget_answers(&self, all: bool) -> Result<(), String> {
        let before = if all {
            i64::MAX
        } else {
            now() - memory::KEEP_MS
        };
        self.db
            .lock()
            .map_err(|_| "Database unavailable")?
            .execute(
                "DELETE FROM moviebox_documents WHERE kind=?1 AND json_extract(payload,'$.at') < ?2",
                rusqlite::params![ANSWER, before],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Stores what is behind each row and returns the rows as they are shown, with which row
    /// shows which release.
    fn keep_rows(&self, rows: Vec<Row>) -> Result<(Vec<Value>, Reuse), String> {
        let mut shown = Reuse::new();
        let mut displays = Vec::with_capacity(rows.len());
        for row in rows {
            if let Some((hash, magnet)) = &row.magnet {
                if self.get("source-torrent", hash)?.is_none() {
                    self.put("source-torrent", hash, &json!({"magnet":magnet,"at":now()}))?;
                }
            }
            self.put("source", row.id(), &row.source)?;
            if let Some(release) = &row.release {
                shown.insert(release.clone(), row.id().to_string());
            }
            displays.push(row.display().clone());
        }
        Ok((displays, shown))
    }

    fn stream_rows(
        &self,
        ask: &Ask,
        addon: &Value,
        streams: &[Value],
        reuse: &mut Reuse,
        remembered: Option<i64>,
    ) -> Result<(Vec<Value>, Rejected, Reuse), String> {
        let label = public_addon_name(strv(addon, "name"));
        let origin = Origin {
            id: strv(addon, "id"),
            name: strv(addon, "name"),
            label: &label,
            kind: "addon",
        };
        let mut fresh = fresh;
        let mut ids = Ids {
            now: now(),
            fresh: &mut fresh,
            reuse,
        };
        let (rows, rejected) =
            rows::from_streams(&ask.search, &origin, streams, remembered, &mut ids);
        let (rows, shown) = self.keep_rows(rows)?;
        Ok((rows, rejected, shown))
    }

    fn release_rows(
        &self,
        ask: &Ask,
        origin: &Origin,
        releases: &[Value],
        reuse: &mut Reuse,
        remembered: Option<i64>,
    ) -> Result<(Vec<Value>, Rejected, Reuse), String> {
        let mut fresh = fresh;
        let mut ids = Ids {
            now: now(),
            fresh: &mut fresh,
            reuse,
        };
        let (rows, rejected) = rows::from_releases(
            &ask.search,
            origin,
            ask.media,
            releases,
            remembered,
            &mut ids,
        );
        let (rows, shown) = self.keep_rows(rows)?;
        Ok((rows, rejected, shown))
    }

    /// The line and rows of an origin that did not answer: what it listed the last time stands
    /// in, and the line still says it failed.
    fn stood_in(
        &self,
        ask: &Ask,
        mut line: Value,
        error: String,
        rows: impl FnOnce(&[Value], i64) -> Result<Vec<Value>, String>,
    ) -> Answer {
        line["status"] = json!("failed");
        line["message"] = json!(error);
        let rows = self
            .recall(strv(&line, "id"), &ask.kept_as)
            .and_then(|(kept, at)| {
                let rows = rows(&kept, at).ok().filter(|rows| !rows.is_empty())?;
                board::stand_in(&mut line, rows.len(), at, now());
                Some(rows)
            })
            .unwrap_or_default();
        Answer { rows, line }
    }

    /// One add-on's streams for this search.
    async fn addon_answer(&self, ask: &Ask<'_>, addon: &Value, mut reuse: Reuse) -> Answer {
        let (kind, resource) = (ask.search.kind, ask.resource.as_str());
        let clock = Instant::now();
        let mut line = line(
            &addon["id"],
            "addon",
            &public_addon_name(strv(addon, "name")),
            "skipped",
        );
        let result = async {
            if kind == "series" && ask.search.season.is_some() && ask.search.episode.is_none() {
                line["message"] = json!("Add-ons are searched one episode at a time.");
                return Ok(Vec::new());
            }
            let manifest = tokio::time::timeout(ask.timeout, self.manifest(addon))
                .await
                .map_err(|_| "The add-on did not answer in time".to_string())??;
            if !supports(&manifest, "stream", kind, resource) {
                line["message"] =
                    json!("This add-on does not supply downloads for this kind of title.");
                return Ok(Vec::new());
            }
            line["status"] = json!("searched");
            let mut url = super::catalog::addon_root(super::addon_links::link(addon)?)?;
            url.path_segments_mut()
                .map_err(|_| "Invalid add-on URL")?
                .pop_if_empty()
                .push("stream")
                .push(kind)
                .push(&format!("{resource}.json"));
            let response = self
                .requests
                .json(
                    self.client.get(url).timeout(ask.timeout),
                    super::requests::Lane::Search,
                    60_000,
                )
                .await
                .map_err(|e| e.to_string())?;
            let streams = response["streams"]
                .as_array()
                .ok_or("The add-on sent an answer MoviBox could not read")?;
            line["received"] = json!(streams.len());
            let (found, rejected, _) = self.stream_rows(ask, addon, streams, &mut reuse, None)?;
            self.remember(
                strv(addon, "id"),
                &ask.kept_as,
                streams,
                memory::keep_stream,
            );
            line["accepted"] = json!(found.len());
            line["rejected"] = json!(rejected);
            line["message"] = json!(format!("{} found · {} usable", streams.len(), found.len()));
            Ok::<Vec<Value>, String>(found)
        }
        .await;
        line["ms"] = json!(clock.elapsed().as_millis() as u64);
        match result {
            Ok(rows) => Answer { rows, line },
            Err(error) => self.stood_in(ask, line, error, |kept, at| {
                Ok(self.stream_rows(ask, addon, kept, &mut reuse, Some(at))?.0)
            }),
        }
    }

    /// One indexer's releases for this search. `torrent_files` is how many torrent files the
    /// whole search may still read.
    async fn indexer_answer(
        &self,
        ask: &Ask<'_>,
        indexer: &Value,
        torrent_files: &AtomicUsize,
        mut reuse: Reuse,
    ) -> Answer {
        let name = strv(indexer, "name");
        let origin = Origin {
            id: strv(indexer, "id"),
            name,
            label: name,
            kind: origin_kind(indexer),
        };
        let clock = Instant::now();
        let mut line = line(&indexer["id"], origin.kind, name, "searched");
        let result = async {
            let listed = tokio::time::timeout(
                INDEXER_TIMEOUT,
                self.search_indexer(indexer, ask.media, ask.search.season, ask.search.episode),
            )
            .await
            .unwrap_or_else(|_| Err("The indexer did not answer in time".into()))?;
            line["received"] = json!(listed.len());
            let mut left_out = Rejected::new();
            let mut releases = Vec::with_capacity(listed.len());
            for mut release in listed {
                if rows::needs_torrent_file(ask.media, &release) {
                    if torrent_files
                        .try_update(Ordering::Relaxed, Ordering::Relaxed, |left| {
                            left.checked_sub(1)
                        })
                        .is_err()
                    {
                        rows::left_out(&mut left_out, None);
                        continue;
                    }
                    match torrent_metadata(
                        &self.requests,
                        strv(&release, "torrentUrl"),
                        strv(indexer, "url"),
                    )
                    .await
                    {
                        Ok((hash, root, files, bytes)) => {
                            self.put("source-torrent", &hash, &json!({"bytes":bytes,"at":now()}))?;
                            release["hash"] = json!(hash);
                            release["files"] = files;
                            release["torrentRoot"] = json!(root);
                        }
                        Err(error) => {
                            // A request error can quote the address it failed on.
                            let reason = if error.contains("://") {
                                "file list could not be read"
                            } else {
                                &error
                            };
                            rows::left_out(&mut left_out, Some(reason));
                            continue;
                        }
                    }
                }
                releases.push(release);
            }
            let (found, mut rejected, _) =
                self.release_rows(ask, &origin, &releases, &mut reuse, None)?;
            self.remember(origin.id, &ask.kept_as, &releases, memory::keep_release);
            for (reason, count) in left_out {
                *rejected.entry(reason).or_default() += count;
            }
            line["accepted"] = json!(found.len());
            line["rejected"] = json!(rejected);
            line["message"] = json!(format!(
                "{} found · {} usable",
                line["received"],
                found.len()
            ));
            Ok::<Vec<Value>, String>(found)
        }
        .await;
        line["ms"] = json!(clock.elapsed().as_millis() as u64);
        match result {
            Ok(rows) => Answer { rows, line },
            Err(error) => self.stood_in(ask, line, error, |kept, at| {
                Ok(self
                    .release_rows(ask, &origin, kept, &mut reuse, Some(at))?
                    .0)
            }),
        }
    }

    /// The words to ask the user's TorBox account for, or nothing when the library is not
    /// asked: no TorBox, or a title with no words the account can be searched for.
    fn library_query(&self, account: &Account, media: &Value) -> Option<String> {
        // A test asks only an account it stands up itself.
        #[cfg(test)]
        if self.provider_url.is_none() {
            return None;
        }
        if media.is_null() || account.binding.provider != "torbox" || !account.connected {
            return None;
        }
        library::query(media)
    }

    /// The user's own TorBox library as an origin. It is a shortcut, so when it does not hold
    /// the title, or cannot be read, the search ends without a line for it.
    async fn library_answer(&self, ask: &Ask<'_>, query: &str) -> Option<Answer> {
        let clock = Instant::now();
        let listed = async {
            let key = self.key()?;
            self.torbox(
                self.client
                    .get(format!("{}/downloads/search", self.torbox_base()))
                    .bearer_auth(&key)
                    .query(&[("query", query), ("type", "torrent"), ("limit", "200")])
                    .timeout(ask.timeout.min(Duration::from_secs(10))),
            )
            .await
        }
        .await;
        let Ok(listed) = listed else {
            let _ = self.log(
                "warning",
                "sources",
                "TorBox could not list your library for this search",
                None,
            );
            return None;
        };
        let releases = library::releases(
            listed.as_array().map(Vec::as_slice).unwrap_or_default(),
            ask.media,
        );
        let origin = Origin {
            id: LIBRARY,
            name: LIBRARY_NAME,
            label: LIBRARY_NAME,
            kind: LIBRARY,
        };
        let (rows, rejected, _) = self
            .release_rows(ask, &origin, &releases, &mut Reuse::new(), None)
            .ok()?;
        if rows.is_empty() {
            return None;
        }
        let mut line = line(&json!(LIBRARY), LIBRARY, LIBRARY_NAME, "searched");
        line["ms"] = json!(clock.elapsed().as_millis() as u64);
        line["received"] = json!(releases.len());
        line["accepted"] = json!(rows.len());
        line["rejected"] = json!(rejected);
        line["message"] = json!(format!("{} already in your library", rows.len()));
        Some(Answer { rows, line })
    }

    /// Writes on each row that does not say so yet whether the account has it ready. Rows
    /// whose release is in `asking` wait for the account's answer.
    fn mark_ready(
        &self,
        live: &mut Live,
        ask: &Ask,
        asking: &HashSet<String>,
    ) -> Result<(), String> {
        let (season, episode) = (ask.search.season, ask.search.episode);
        let account = &mut live.account;
        for item in live.board.rows_mut() {
            if account.settled.contains(strv(item, "id")) {
                continue;
            }
            let mut source = self
                .get("source", strv(item, "id"))?
                .ok_or("Source disappeared")?;
            let hash = strv(&source["raw"], "infoHash").to_ascii_lowercase();
            if asking.contains(&hash) {
                continue;
            }
            account.settled.insert(strv(item, "id").to_string());
            if !hash.is_empty() {
                if source["files"].as_array().is_none_or(|f| f.is_empty()) {
                    if let Some(saved) = self.get("torrent-files", &hash)? {
                        source["files"] = saved["files"].clone();
                    }
                }
                let ready = account.cached.contains_key(&hash);
                let mine = strv(&item["origin"], "kind") == LIBRARY;
                item["cached"] = json!(ready);
                item["availability"] = json!(if !account.connected {
                    format!(
                        "Connect {} in Settings to download this",
                        account.binding.label()
                    )
                } else if ready && mine {
                    IN_LIBRARY.to_string()
                } else if ready {
                    "Ready on TorBox".to_string()
                } else if mine {
                    "In your TorBox library · still downloading there".to_string()
                } else if account.checked.contains(&hash) {
                    "Not on TorBox yet · it is fetched there first".to_string()
                } else if account.binding.provider == "realdebrid" {
                    "Real-Debrid checks this when the download starts".to_string()
                } else {
                    "TorBox could not be asked whether this is ready".to_string()
                });
                if !account.connected {
                    item["blocked"] = json!(true);
                }
                // A torrent nobody shares cannot be fetched, however good it looks.
                if !ready && item["seeders"] == json!(0) {
                    item["fits"] = json!(false);
                    item["fitNote"] = json!("No one is sharing it right now");
                }
                if let Some(record) = account.cached.get(&hash) {
                    if record["files"].as_array().is_some_and(|f| !f.is_empty()) {
                        source["files"] = record["files"].clone();
                    }
                    self.put(
                        "torrent-files",
                        &hash,
                        &json!({"at":now(),"files":record["files"]}),
                    )?;
                    if !(ask.search.kind == "series" && episode.is_none()) {
                        apply_cached_files(item, record, season, episode, account.max_gb);
                    }
                    if mine && !flag(item, "blocked") {
                        item["availability"] = json!(IN_LIBRARY);
                    }
                }
            }
            source["display"] = item.clone();
            self.put("source", strv(item, "id"), &source)?;
        }
        Ok(())
    }

    /// The releases on the board the debrid account has not been asked about.
    fn unasked(&self, live: &Live) -> Result<Vec<String>, String> {
        let mut hashes = Vec::new();
        for row in live.board.rows() {
            if live.account.settled.contains(strv(row, "id")) {
                continue;
            }
            if let Some(source) = self.get("source", strv(row, "id"))? {
                let hash = strv(&source["raw"], "infoHash").to_ascii_lowercase();
                if !hash.is_empty()
                    && !live.account.asked.contains(&hash)
                    && !hashes.contains(&hash)
                {
                    hashes.push(hash);
                }
            }
        }
        Ok(hashes)
    }

    /// Writes what is already known on the new rows without asking the account. Says whether
    /// some of them wait for the account's answer.
    fn show(&self, live: &mut Live, ask: &Ask) -> Result<bool, String> {
        let waiting: HashSet<String> = self.unasked(live)?.into_iter().collect();
        self.mark_ready(live, ask, &waiting)?;
        Ok(!waiting.is_empty())
    }

    /// Asks the debrid account which of the releases it has not been asked about are ready,
    /// and writes the answer on their rows. A listener is told the new rows before the account
    /// is asked, so the list does not wait for it.
    async fn settle(&self, live: &mut Live<'_>, ask: &Ask<'_>) -> Result<(), String> {
        let mut hashes = self.unasked(live)?;
        live.account.asked.extend(hashes.iter().cloned());
        if hashes.is_empty() || live.account.binding.provider != "torbox" {
            return self.mark_ready(live, ask, &HashSet::new());
        }
        hashes.sort();
        let key = if live.account.connected {
            self.key()
        } else {
            Err("Connect TorBox in Settings to download these releases".into())
        };
        match key {
            Ok(key) => {
                self.mark_ready(live, ask, &hashes.iter().cloned().collect())?;
                // With "Cached only" a row is offered once the account has said it is ready.
                if !live.board.cached_only() {
                    live.tell();
                }
                for batch in hashes.chunks(50) {
                    let mut query: Vec<(&str, String)> =
                        batch.iter().map(|h| ("hash", h.clone())).collect();
                    query.push(("format", "object".into()));
                    query.push(("list_files", "true".into()));
                    match self
                        .torbox(
                            self.client
                                .get(format!("{}/torrents/checkcached", self.torbox_base()))
                                .bearer_auth(&key)
                                .query(&query)
                                .timeout(ask.timeout),
                        )
                        .await
                    {
                        Ok(data) => {
                            for hash in batch {
                                live.account.checked.insert(hash.clone());
                                if let Some(value) = cached_record(&data, hash) {
                                    live.account.cached.insert(hash.clone(), value.clone());
                                }
                            }
                        }
                        Err(error) => live.board.warn(format!(
                            "TorBox could not say which releases are ready: {error}"
                        )),
                    }
                }
            }
            Err(error) => live.board.warn(error),
        }
        self.mark_ready(live, ask, &HashSet::new())
    }

    /// A search told as it happens: `progress` gets the report so far each time an origin
    /// answers, and before that what the origins listed the last time they were asked, so one
    /// slow source does not hold back what the others found.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn search_live(
        &self,
        id: &str,
        kind: &str,
        season: Option<i32>,
        episode: Option<i32>,
        quality: &str,
        language: &str,
        lenient: bool,
        progress: Progress<'_>,
    ) -> Result<Value, String> {
        if !["movie", "series"].contains(&kind) || id.is_empty() {
            return Err("Choose a movie or series before searching sources".into());
        }
        let request_id = fresh();
        let started = now();
        let target = match (season, episode) {
            (Some(s), Some(e)) => format!("series S{s:02}E{e:02}"),
            _ => kind.into(),
        };
        self.log(
            "info",
            "sources",
            &format!("Source search started for {target}"),
            Some(&request_id),
        )?;
        self.db.lock().map_err(|_| "Database unavailable")?.execute(
            "DELETE FROM moviebox_documents WHERE kind='source' AND json_extract(payload,'$.at') < ?1", [now() - 86_400_000],
        ).map_err(|e| e.to_string())?;
        self.forget_answers(false)?;
        let p = self.prefs()?;
        let addons: Vec<&Value> = p["addons"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|addon| flag(addon, "enabled"))
            .collect();
        let media = self.get("media", id)?.unwrap_or(Value::Null);
        let indexers = if media.is_null() {
            Vec::new()
        } else {
            self.enabled_indexers()?
        };
        let max_gb = number(&p, "maxSize", 40.0);
        let wanted = super::release::Wanted::new(
            &media, season, episode, quality, language, max_gb, lenient,
        );
        let ask = Ask {
            search: Search {
                media_id: id,
                kind,
                season,
                episode,
                wanted: &wanted,
            },
            media: &media,
            resource: match (season, episode) {
                (Some(s), Some(e)) => format!("{id}:{s}:{e}"),
                _ => id.into(),
            },
            kept_as: match (season, episode) {
                (Some(s), Some(e)) => format!("{id}:{s}:{e}"),
                (Some(s), None) => format!("{id}:{s}"),
                _ => id.into(),
            },
            timeout: Duration::from_secs(
                strv(&p, "sourceTimeout")
                    .split_whitespace()
                    .next()
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(20)
                    .clamp(1, 60),
            ),
        };
        let ask = &ask;
        let binding = self.binding()?;
        let mut live = Live {
            board: Board::new(
                lenient,
                strv(&p, "sourcePreference") == "Cached only",
                strv(&p, "sourcePreference") != "Best quality",
            ),
            account: Account {
                connected: self.provider_connected(&binding),
                binding,
                max_gb,
                asked: HashSet::new(),
                checked: HashSet::new(),
                cached: HashMap::new(),
                settled: HashSet::new(),
            },
            request: request_id,
            started,
            progress,
        };
        let library = self.library_query(&live.account, &media);
        if library.is_some() {
            live.board.expect(LIBRARY, LIBRARY, LIBRARY_NAME);
        }
        for addon in &addons {
            live.board.expect(
                strv(addon, "id"),
                "addon",
                &public_addon_name(strv(addon, "name")),
            );
        }
        for indexer in &indexers {
            live.board.expect(
                strv(indexer, "id"),
                origin_kind(indexer),
                strv(indexer, "name"),
            );
        }
        // What each origin listed the last time is on screen before any of them answers again.
        let mut shown = HashMap::<&str, Reuse>::new();
        if progress.is_some() {
            for addon in &addons {
                let origin = strv(addon, "id");
                if let Some((kept, at)) = self.recall(origin, &ask.kept_as) {
                    let (rows, _, rows_shown) =
                        self.stream_rows(ask, addon, &kept, &mut Reuse::new(), Some(at))?;
                    live.board.show_remembered(origin, rows, at, now());
                    shown.insert(origin, rows_shown);
                }
            }
            for indexer in &indexers {
                let name = strv(indexer, "name");
                let origin = Origin {
                    id: strv(indexer, "id"),
                    name,
                    label: name,
                    kind: origin_kind(indexer),
                };
                if let Some((kept, at)) = self.recall(origin.id, &ask.kept_as) {
                    let (rows, _, rows_shown) =
                        self.release_rows(ask, &origin, &kept, &mut Reuse::new(), Some(at))?;
                    live.board.show_remembered(origin.id, rows, at, now());
                    shown.insert(origin.id, rows_shown);
                }
            }
            self.settle(&mut live, ask).await?;
            live.tell();
        }
        // TorBox is asked one thing at a time, and the app spaces its questions. So when
        // someone is watching, the library is asked last: what their sources found, and whether
        // it is ready, is what they are waiting for. A monitor's search asks it at once.
        let sources_checked = tokio::sync::Notify::new();
        if progress.is_none() || addons.len() + indexers.len() == 0 {
            sources_checked.notify_one();
        }
        let sources_checked = &sources_checked;
        let torrent_files = AtomicUsize::new(TORRENT_FILES);
        let torrent_files = &torrent_files;
        // Each origin's question is boxed under one named type: the compiler cannot work out
        // that a closure handing references to an async block is `Send` for every lifetime.
        let mut from_addons = Vec::<Asking<'_>>::new();
        for addon in addons.iter().copied() {
            let reuse = shown.remove(strv(addon, "id")).unwrap_or_default();
            from_addons.push(Box::pin(async move {
                Told::Answer(self.addon_answer(ask, addon, reuse).await)
            }));
        }
        let mut from_indexers = Vec::<Asking<'_>>::new();
        for indexer in &indexers {
            let reuse = shown.remove(strv(indexer, "id")).unwrap_or_default();
            from_indexers.push(Box::pin(async move {
                Told::Answer(
                    self.indexer_answer(ask, indexer, torrent_files, reuse)
                        .await,
                )
            }));
        }
        let mut from_library = Vec::<Asking<'_>>::new();
        if let Some(query) = &library {
            from_library.push(Box::pin(async move {
                sources_checked.notified().await;
                match self.library_answer(ask, query).await {
                    Some(answer) => Told::Answer(answer),
                    None => Told::NotInLibrary,
                }
            }));
        }
        // The origins are asked on one side and their answers taken on the other, so asking the
        // debrid account about one origin's releases never holds up the origins still answering.
        let (answered, mut answers) = tokio::sync::mpsc::unbounded_channel::<Told>();
        let asking = async move {
            let mut origins = stream::select(
                stream::select(
                    stream::iter(from_addons).buffer_unordered(3),
                    stream::iter(from_indexers).buffer_unordered(3),
                ),
                stream::iter(from_library).buffer_unordered(1),
            );
            while let Some(told) = origins.next().await {
                let _ = answered.send(told);
            }
            Ok::<(), String>(())
        };
        let asks_account = live.account.connected && live.account.binding.provider == "torbox";
        let taking = async {
            // Since when rows have been shown that the account was not asked about yet.
            let mut unchecked = None::<tokio::time::Instant>;
            loop {
                let arrived = match unchecked {
                    Some(since) => tokio::select! {
                        told = answers.recv() => told.map(Some),
                        _ = tokio::time::sleep_until(since + PATIENCE) => Some(None),
                    },
                    None => answers.recv().await.map(Some),
                };
                let Some(arrived) = arrived else {
                    break;
                };
                let waited_enough = arrived.is_none();
                let mut batch: Vec<Told> = arrived.into_iter().collect();
                while let Ok(next) = answers.try_recv() {
                    batch.push(next);
                }
                for told in batch {
                    match told {
                        Told::Answer(answer) => {
                            // A release listed again keeps its row, and the row is read again.
                            for row in &answer.rows {
                                live.account.settled.remove(strv(row, "id"));
                            }
                            live.board.accept(answer);
                        }
                        Told::NotInLibrary => live.board.withdraw(LIBRARY),
                    }
                }
                if progress.is_none() {
                    continue;
                }
                // One question covers every source that has answered. A source that is slow
                // does not keep the others' releases waiting longer than `PATIENCE`.
                let sources_answered = !live.board.waiting_for_sources();
                if sources_answered || waited_enough || !asks_account {
                    self.settle(&mut live, ask).await?;
                    unchecked = None;
                } else if self.show(&mut live, ask)? {
                    unchecked.get_or_insert_with(tokio::time::Instant::now);
                }
                if sources_answered {
                    sources_checked.notify_one();
                }
                if live.board.pending() {
                    live.tell();
                }
            }
            Ok::<(), String>(())
        };
        tokio::try_join!(asking, taking)?;
        self.settle(&mut live, ask).await?;
        let Live { board, request, .. } = live;
        let report = board.report(&request, started, now());
        for line in board.lines() {
            self.log(
                if strv(line, "status") == "failed" {
                    "error"
                } else {
                    "info"
                },
                "sources",
                format!(
                    "{}: {} {}",
                    strv(line, "name"),
                    strv(line, "message"),
                    strv(line, "standIn")
                )
                .trim_end(),
                Some(&request),
            )?;
            for (reason, count) in line["rejected"].as_object().into_iter().flatten() {
                self.log(
                    "info",
                    "sources",
                    &format!("Rejected {count}: {reason}"),
                    Some(&request),
                )?;
            }
        }
        self.note_source_health(board.lines())?;
        for warning in board.warnings() {
            self.log("warning", "sources", warning, Some(&request))?;
        }
        self.log(
            if strv(&report, "state") == "matches" {
                "info"
            } else {
                "warning"
            },
            "sources",
            strv(&report, "summary"),
            Some(&request),
        )?;
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::moviebox::tests::test_runtime;
    use axum::{
        extract::{RawQuery, State},
        http::StatusCode,
        routing::get,
        Json, Router,
    };
    use std::sync::{atomic::AtomicBool, Arc, Mutex};

    fn hash(letter: char) -> String {
        letter.to_string().repeat(40)
    }

    #[derive(Clone, Default)]
    struct Fixture {
        /// The fast add-on answers with an error.
        down: Arc<AtomicBool>,
        /// The account holds no copy of the film.
        empty_library: Arc<AtomicBool>,
        cache_checks: Arc<Mutex<Vec<String>>>,
    }

    /// Two add-ons, one of them slow, and a TorBox account that holds one copy of the film.
    async fn serve(fixture: Fixture) -> (String, tokio::task::JoinHandle<()>) {
        async fn manifest() -> Json<Value> {
            Json(json!({"id":"fixture","name":"Fixture","types":["movie"],"resources":["stream"]}))
        }
        let app = Router::new()
            .route("/fast/key-secret/manifest.json", get(manifest))
            .route("/slow/manifest.json", get(manifest))
            .route(
                "/fast/key-secret/stream/movie/tt1.json",
                get(|State(fixture): State<Fixture>| async move {
                    if fixture.down.load(Ordering::SeqCst) {
                        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({})));
                    }
                    (
                        StatusCode::OK,
                        Json(json!({"streams":[{"infoHash":hash('a'),"name":"Fast","title":"Owned.Film.2026.1080p.WEB-DL-GRP"}]})),
                    )
                }),
            )
            .route(
                "/slow/stream/movie/tt1.json",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    Json(json!({"streams":[{"infoHash":hash('b'),"title":"Owned.Film.2026.2160p.WEB-DL-GRP"}]}))
                }),
            )
            .route(
                "/torrents/checkcached",
                get(
                    |State(fixture): State<Fixture>, RawQuery(query): RawQuery| async move {
                        fixture
                            .cache_checks
                            .lock()
                            .unwrap()
                            .push(query.unwrap_or_default());
                        let files = json!({"files":[{"name":"Owned.Film.2026.mkv","size":1000}]});
                        Json(json!({"success":true,"data":{hash('a'):files,hash('c'):files}}))
                    },
                ),
            )
            .route(
                "/downloads/search",
                get(|State(fixture): State<Fixture>, RawQuery(query): RawQuery| async move {
                    assert!(query.unwrap_or_default().contains("query=Owned+Film"));
                    if fixture.empty_library.load(Ordering::SeqCst) {
                        return Json(json!({"success":true,"data":[]}));
                    }
                    Json(json!({"success":true,"data":[
                        {"download_type":"torrent","name":"Owned.Film.2026.720p.WEB-DL-GRP","hash":hash('c'),"size":1000,"cached":true},
                        {"download_type":"torrent","name":"Another.Film.2026.1080p.WEB-DL-GRP","hash":hash('d'),"size":1000,"cached":true}]}))
                }),
            )
            .with_state(fixture);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        (base, server)
    }

    fn runtime(path: &std::path::Path, base: &str, addons: &[&str]) -> Runtime {
        let mut runtime = test_runtime(path);
        runtime.provider_url = Some(base.to_string());
        *runtime.credential.lock().unwrap() = Some("fixture-key".into());
        let addons: Vec<Value> = addons
            .iter()
            .map(|id| {
                let path = if *id == "fast" { "fast/key-secret" } else { id };
                json!({"id":id,"name":format!("{}{}",id[..1].to_uppercase(),&id[1..]),"enabled":true,"url":format!("{base}/{path}/manifest.json")})
            })
            .collect();
        runtime
            .put(
                "settings",
                "preferences",
                &json!({"provider":true,"addons":addons,"maxSize":"40","sourcePreference":"Cached first"}),
            )
            .unwrap();
        runtime
            .put(
                "media",
                "tt1",
                &json!({"id":"tt1","kind":"movie","title":"Owned Film","year":"2026"}),
            )
            .unwrap();
        runtime
    }

    async fn search(runtime: &Runtime, told: Option<&Mutex<Vec<Value>>>) -> Value {
        let progress = |report: Value| told.unwrap().lock().unwrap().push(report);
        runtime
            .search_live(
                "tt1",
                "movie",
                None,
                None,
                "Any quality",
                "Any language",
                told.is_none(),
                told.map(|_| &progress as &(dyn Fn(Value) + Sync)),
            )
            .await
            .unwrap()
    }

    fn origins(report: &Value) -> Vec<&str> {
        report["sources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| strv(&row["origin"], "id"))
            .collect()
    }

    #[tokio::test]
    async fn results_arrive_as_each_source_answers_and_the_library_comes_first() {
        let fixture = Fixture::default();
        let (base, server) = serve(fixture.clone()).await;
        let runtime = runtime(std::path::Path::new(":memory:"), &base, &["fast", "slow"]);
        let told = Mutex::new(Vec::new());
        let report = search(&runtime, Some(&told)).await;
        let told = told.into_inner().unwrap();
        // Before anyone has answered, the search already says who it is asking.
        assert_eq!(
            (&told[0]["state"], &told[0]["summary"]),
            (
                &json!("searching"),
                &json!("Asking Fast, Slow and your TorBox library…")
            )
        );
        assert!(told[0]["sources"].as_array().unwrap().is_empty());
        // The fast add-on's release is shown while the slow one is still being asked, before
        // the account has said whether it is ready.
        let early = told
            .iter()
            .find(|report| origins(report).contains(&"fast"))
            .expect("the fast add-on is shown before the search ends");
        assert_eq!(early["pending"], json!(["Slow", "your TorBox library"]));
        assert!(!origins(early).contains(&"slow"));
        assert_eq!(early["sources"][0]["checking"], true);
        // Both add-ons' releases say whether they are ready while the library is still asked.
        let checked = told
            .iter()
            .find(|report| {
                origins(report).contains(&"slow")
                    && report["sources"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(|row| row.get("checking").is_none())
            })
            .expect("the add-ons' releases are checked before the search ends");
        assert_eq!(checked["pending"], json!(["your TorBox library"]));
        assert!(told.iter().all(|report| report["partial"] == true));
        // The finished report: the copy already in the account, then what the add-ons found.
        assert_eq!(report["state"], "matches");
        assert!(report.get("partial").is_none());
        let lines: Vec<&str> = report["providers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|line| strv(line, "id"))
            .collect();
        assert_eq!(lines, [LIBRARY, "fast", "slow"]);
        assert_eq!(report["sources"].as_array().unwrap().len(), 3);
        let row = |origin: &str| {
            report["sources"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["origin"]["id"] == origin)
                .unwrap()
        };
        assert_eq!(row(LIBRARY)["origin"]["name"], LIBRARY_NAME);
        assert_eq!(row(LIBRARY)["availability"], IN_LIBRARY);
        assert_eq!(row("fast")["cached"], true);
        assert_eq!(
            row("slow")["availability"],
            "Not on TorBox yet · it is fetched there first"
        );
        // The account is asked about each release once, however many times the list is told.
        let checks = fixture.cache_checks.lock().unwrap().join("&");
        for letter in ['a', 'b', 'c'] {
            assert_eq!(checks.matches(&hash(letter)).count(), 1, "{letter}");
        }
        // The library is not a source the user set up, and only sources are remembered.
        assert!(runtime.get("source-health", LIBRARY).unwrap().is_none());
        let kept = runtime.list(ANSWER).unwrap();
        assert_eq!(kept.len(), 2);
        let everything = format!("{report}{kept:?}{told:?}");
        for secret in ["fixture-key", "key-secret", base.as_str()] {
            assert!(!everything.contains(secret), "{secret}");
        }
        server.abort();
    }

    #[tokio::test]
    async fn what_a_source_listed_is_shown_at_once_and_stands_in_when_it_is_down() {
        let fixture = Fixture::default();
        fixture.empty_library.store(true, Ordering::SeqCst);
        let (base, server) = serve(fixture.clone()).await;
        let dir = std::env::temp_dir().join(format!("deadeye-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.sqlite");
        // Each search runs in a runtime of its own, as after a restart: nothing is answered
        // from the short-lived request cache.
        let first = search(&runtime(&path, &base, &["fast"]), None).await;
        assert_eq!(first["state"], "matches");
        assert!(first["sources"][0].get("remembered").is_none());

        let told = Mutex::new(Vec::new());
        let again = search(&runtime(&path, &base, &["fast"]), Some(&told)).await;
        let told = told.into_inner().unwrap();
        let shown = &told[0]["sources"][0];
        assert!(shown["remembered"].is_i64());
        let asked_again = told[0]["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|line| line["id"] == "fast")
            .unwrap();
        assert_eq!(
            (&asked_again["status"], &asked_again["remembered"]),
            (&json!("searching"), &json!(1))
        );
        // The add-on's fresh answer takes the place of the remembered row, in the same row.
        assert_eq!(again["sources"][0]["id"], shown["id"]);
        assert!(again["sources"][0].get("remembered").is_none());
        assert!(again["providers"][0].get("remembered").is_none());

        fixture.down.store(true, Ordering::SeqCst);
        let down = runtime(&path, &base, &["fast"]);
        let report = search(&down, None).await;
        assert_eq!(report["state"], "matches");
        assert!(report["sources"][0]["remembered"].is_i64());
        let line = &report["providers"][0];
        assert_eq!(
            (&line["status"], &line["remembered"]),
            (&json!("failed"), &json!(1))
        );
        assert_eq!(line["message"], "Service returned HTTP 503");
        assert!(strv(line, "standIn").starts_with("Showing what it listed "));
        // It still counts as a failure, so a source that stays down is reported.
        assert_eq!(down.source_health().unwrap()[0]["failures"], 1);

        down.clear_recent_searches().unwrap();
        assert!(down.list(ANSWER).unwrap().is_empty());
        let report = search(&runtime(&path, &base, &["fast"]), None).await;
        assert_eq!(report["state"], "error");
        assert!(report["sources"].as_array().unwrap().is_empty());
        server.abort();
        // Windows refuses to remove a database that is still open.
        drop(down);
        let _ = std::fs::remove_dir_all(dir);
    }
}
