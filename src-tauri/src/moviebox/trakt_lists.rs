//! The Trakt lists Discover shows: the watchlist, and playback paused on another device.
//! Both are read only when the page or the user asks, then kept in memory for a few minutes.
use super::{
    now, strv,
    trakt::{explain, is_imdb, millis, title_media},
    Runtime,
};
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const FRESH_FOR: i64 = 10 * 60_000;
const PAGE_LIMIT: &str = "250";
const MAX_PAGES: usize = 4;
/// Trakt may cap a page below the size asked for, but a page this short is always the last one.
const SHORT_PAGE: usize = 100;
const WATCHLIST_SHOWN: usize = 100;
const PLAYBACK_LIMIT: &str = "50";

pub(super) struct Saved {
    user: String,
    at: i64,
    list: Value,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Kind {
    Watchlist,
    Playback,
}
/// Holding the lock while fetching makes pages that ask at the same time share one request.
pub(super) type Lists = Arc<tokio::sync::Mutex<HashMap<Kind, Saved>>>;

impl Runtime {
    pub(super) async fn trakt_list(&self, kind: Kind, refresh: bool) -> Result<Value, String> {
        let mut lists = self.trakt.lists.lock().await;
        let prefs = self.prefs()?;
        if prefs["traktConnected"] != true {
            return Err("Connect Trakt in Settings first".into());
        }
        let user = strv(&prefs, "traktUser");
        if let Some(saved) = lists
            .get(&kind)
            .filter(|saved| !refresh && saved.user == user && saved.at + FRESH_FOR > now())
        {
            return self.with_media(&saved.list);
        }
        let list = match kind {
            Kind::Watchlist => self.fetch_watchlist().await?,
            Kind::Playback => self.fetch_playback().await?,
        };
        let reply = self.with_media(&list)?;
        lists.insert(
            kind,
            Saved {
                user: user.into(),
                at: now(),
                list,
            },
        );
        Ok(reply)
    }
    /// The saved list holds title IDs only, so details loaded since then are never undone.
    fn with_media(&self, list: &Value) -> Result<Value, String> {
        let mut reply = list.clone();
        let mut items = Vec::new();
        for item in list["items"].as_array().into_iter().flatten() {
            if let Some(media) = self.get("media", strv(item, "mediaId"))? {
                let mut item = item.clone();
                item["media"] = media;
                items.push(item);
            }
        }
        reply["items"] = json!(items);
        Ok(reply)
    }

    async fn fetch_watchlist(&self) -> Result<Value, String> {
        let mut listed = Vec::new();
        let mut previous = Value::Null;
        let mut more = true;
        for page in 1..=MAX_PAGES {
            let page = page.to_string();
            let items = self
                .trakt_call(
                    Method::GET,
                    "users/me/watchlist/movie,show",
                    &[
                        ("page", page.as_str()),
                        ("limit", PAGE_LIMIT),
                        ("sort_by", "added"),
                        ("sort_how", "desc"),
                    ],
                    None,
                )
                .await
                .map_err(|error| explain(&error))?;
            let list = items
                .as_array()
                .ok_or("Trakt returned an invalid watchlist")?;
            if items == previous {
                more = false;
                break;
            }
            listed.extend(list.iter().cloned());
            if list.len() < SHORT_PAGE {
                more = false;
                break;
            }
            previous = items;
        }
        listed.sort_by_key(|item| std::cmp::Reverse(added_at(item)));
        let (mut seen, mut items, mut total, mut skipped) = (HashSet::new(), Vec::new(), 0, 0);
        for item in &listed {
            let Some((kind, title)) = titled(item) else {
                continue;
            };
            let Some(id) = self.trakt_title_id(title, kind)? else {
                skipped += 1;
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            total += 1;
            if items.len() < WATCHLIST_SHOWN {
                self.keep_trakt_title(&id, kind, title)?;
                items.push(json!({ "mediaId": id }));
            }
        }
        Ok(json!({"items":items,"total":total,"more":more,"skipped":skipped}))
    }

    async fn fetch_playback(&self) -> Result<Value, String> {
        let paused = self
            .trakt_call(
                Method::GET,
                "sync/playback",
                &[("page", "1"), ("limit", PLAYBACK_LIMIT)],
                None,
            )
            .await
            .map_err(|error| explain(&error))?;
        let mut items = Vec::new();
        for item in paused
            .as_array()
            .ok_or("Trakt returned invalid playback progress")?
        {
            let Some((kind, title)) = titled(item) else {
                continue;
            };
            let Some(progress) = item["progress"].as_f64().filter(|p| *p > 0.0 && *p < 100.0)
            else {
                continue;
            };
            let Some(id) = self.trakt_title_id(title, kind)? else {
                continue;
            };
            let mut entry =
                json!({"mediaId":id,"progress":progress,"pausedAt":millis(&item["paused_at"])});
            if kind == "series" {
                let (Some(season), Some(episode)) = (
                    item["episode"]["season"].as_i64(),
                    item["episode"]["number"].as_i64(),
                ) else {
                    continue;
                };
                entry["season"] = json!(season);
                entry["episode"] = json!(episode);
            }
            self.keep_trakt_title(&id, kind, title)?;
            items.push(entry);
        }
        Ok(json!({ "items": items }))
    }

    /// The ID MoviBox knows a title by. Without an IMDb ID only TMDB can open it.
    fn trakt_title_id(&self, title: &Value, kind: &str) -> Result<Option<String>, String> {
        if strv(title, "title").is_empty() {
            return Ok(None);
        }
        let imdb = strv(&title["ids"], "imdb");
        if is_imdb(imdb) {
            return Ok(Some(imdb.into()));
        }
        let Some(tmdb) = title["ids"]["tmdb"].as_u64().filter(|id| *id > 0) else {
            return Ok(None);
        };
        if self.prefs()?["tmdbConnected"] != true {
            return Ok(None);
        }
        let id = format!("tmdb:{kind}:{tmdb}");
        let alias = self.get("tmdb-alias", &id)?;
        Ok(Some(
            alias
                .and_then(|alias| alias["id"].as_str().map(String::from))
                .unwrap_or(id),
        ))
    }
    /// Saves a title the catalog has not met yet; a known title only gains what it lacks.
    fn keep_trakt_title(&self, id: &str, kind: &str, title: &Value) -> Result<(), String> {
        let found = title_media(id, kind, title);
        let Some(mut media) = self.get("media", id)? else {
            return self.put("media", id, &found);
        };
        let mut changed = false;
        if strv(&media, "poster").is_empty() && !strv(&found, "poster").is_empty() {
            media["poster"] = found["poster"].clone();
            changed = true;
        }
        if media["tmdbId"].is_null() && !found["tmdbId"].is_null() {
            media["tmdbId"] = found["tmdbId"].clone();
            changed = true;
        }
        if changed {
            self.put("media", id, &media)?;
        }
        Ok(())
    }
}

/// The movie, or the show a watchlist or playback entry belongs to.
fn titled(item: &Value) -> Option<(&'static str, &Value)> {
    match strv(item, "type") {
        "movie" => Some(("movie", &item["movie"])),
        "show" | "episode" => Some(("series", &item["show"])),
        _ => None,
    }
}
fn added_at(item: &Value) -> i64 {
    item["listed_at"]
        .as_str()
        .and_then(|raw| chrono::DateTime::parse_from_rfc3339(raw).ok())
        .map_or(0, |date| date.timestamp_millis())
}

#[cfg(test)]
mod tests {
    use super::super::trakt::tests::{sign_in, trakt};
    use super::*;

    const WATCHLIST: &str = "/users/me/watchlist/movie,show";

    fn movie(id: usize, day: usize) -> Value {
        json!({"rank":id,"id":id,"listed_at":format!("2026-01-{day:02}T09:00:00.000Z"),"type":"movie",
            "movie":{"title":format!("Film {id}"),"year":2010,"ids":{"trakt":id,"slug":"film","imdb":format!("tt{id:07}"),"tmdb":id}}})
    }

    #[tokio::test]
    async fn the_watchlist_is_mapped_newest_first_and_fetched_once_until_refreshed() {
        let show = json!({"rank":2,"id":2,"listed_at":"2026-01-20T09:00:00.000Z","type":"show",
            "show":{"title":"Show","year":2008,"ids":{"trakt":5,"slug":"show","imdb":"tt0903747","tmdb":1396,"tvdb":81189}}});
        let no_id = json!({"rank":3,"id":3,"listed_at":"2026-01-21T09:00:00.000Z","type":"movie",
            "movie":{"title":"No IMDb","year":2020,"ids":{"trakt":9,"slug":"no-imdb","imdb":null,"tmdb":77}}});
        let (runtime, seen, server) = trakt(vec![
            (WATCHLIST, 200, json!([movie(1, 5), show, no_id])),
            (WATCHLIST, 200, json!([movie(1, 5)])),
        ])
        .await;
        sign_in(&runtime).await;
        let known = json!({"id":"tt0000001","title":"Known","kind":"movie","poster":"https://example.com/p.jpg","runtime":"90 min"});
        runtime.put("media", "tt0000001", &known).unwrap();

        let list = runtime.trakt_list(Kind::Watchlist, false).await.unwrap();
        assert_eq!(
            (
                list["total"].clone(),
                list["more"].clone(),
                list["skipped"].clone()
            ),
            (json!(2), json!(false), json!(1))
        );
        assert_eq!(list["items"][0]["media"]["id"], "tt0903747");
        assert_eq!(list["items"][0]["media"]["kind"], "series");
        assert_eq!(
            list["items"][0]["media"]["poster"],
            "https://images.metahub.space/poster/small/tt0903747/img"
        );
        let film = &list["items"][1]["media"];
        assert_eq!(film["poster"], known["poster"]);
        assert_eq!(film["runtime"], "90 min");
        assert_eq!(film["tmdbId"], 1);

        // Details loaded in the meantime must show up in the saved list.
        let mut detailed = list["items"][0]["media"].clone();
        detailed["episodes"] = json!([{"title":"Pilot","season":1,"episode":1,"released":""}]);
        runtime.put("media", "tt0903747", &detailed).unwrap();
        let again = runtime.trakt_list(Kind::Watchlist, false).await.unwrap();
        assert_eq!(again["items"][0]["media"], detailed);
        assert_eq!(seen.lock().unwrap().len(), 1);

        let fresh = runtime.trakt_list(Kind::Watchlist, true).await.unwrap();
        assert_eq!(fresh["total"], 1);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert_eq!(
            seen[0].0,
            format!("{WATCHLIST}?page=1&limit=250&sort_by=added&sort_how=desc")
        );
        server.abort();
    }

    #[tokio::test]
    async fn a_long_watchlist_is_paged_and_cut_to_the_newest_titles() {
        let first = (1..=250).map(|id| movie(id, 1)).collect::<Vec<_>>();
        let second = (251..=260).map(|id| movie(id, 9)).collect::<Vec<_>>();
        let (runtime, seen, server) = trakt(vec![
            (WATCHLIST, 200, json!(first)),
            (WATCHLIST, 200, json!(second)),
        ])
        .await;
        sign_in(&runtime).await;
        let list = runtime.trakt_list(Kind::Watchlist, false).await.unwrap();
        assert_eq!(list["items"].as_array().unwrap().len(), WATCHLIST_SHOWN);
        assert_eq!(list["total"], 260);
        assert_eq!(list["more"], false);
        assert_eq!(list["items"][0]["mediaId"], "tt0000251");
        assert_eq!(seen.lock().unwrap().len(), 2);
        // Titles that are not shown are not stored either.
        assert_eq!(runtime.list("media").unwrap().len(), WATCHLIST_SHOWN);
        server.abort();
    }

    #[tokio::test]
    async fn paused_playback_keeps_its_progress_and_episode() {
        let show = json!({"title":"Show","year":2008,"ids":{"trakt":5,"slug":"show","imdb":"tt0903747","tmdb":1396}});
        let (runtime, seen, server) = trakt(vec![(
            "/sync/playback",
            200,
            json!([
                {"progress":35.5,"paused_at":"2014-09-01T09:10:11.000Z","id":1,"type":"episode","show":show,
                    "episode":{"season":2,"number":5,"title":"Breakage","ids":{"trakt":62}}},
                {"progress":42,"paused_at":"2014-08-01T09:10:11.000Z","id":2,"type":"movie","movie":movie(1, 1)["movie"]},
                {"progress":0,"paused_at":"2014-08-01T09:10:11.000Z","id":3,"type":"movie","movie":movie(2, 1)["movie"]},
                {"progress":9,"paused_at":"2014-08-01T09:10:11.000Z","id":4,"type":"episode","show":show}
            ]),
        )])
        .await;
        sign_in(&runtime).await;
        let list = runtime.trakt_list(Kind::Playback, false).await.unwrap();
        let items = list["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["media"]["title"], "Show");
        assert_eq!(
            (
                items[0]["season"].clone(),
                items[0]["episode"].clone(),
                items[0]["progress"].clone()
            ),
            (json!(2), json!(5), json!(35.5))
        );
        assert_eq!(items[0]["pausedAt"], 1_409_562_611_000_i64);
        assert_eq!(items[1]["mediaId"], "tt0000001");
        assert!(items[1].get("season").is_none());
        assert_eq!(seen.lock().unwrap()[0].0, "/sync/playback?page=1&limit=50");
        server.abort();
    }

    #[tokio::test]
    async fn titles_without_an_imdb_id_need_tmdb_and_follow_its_alias() {
        let runtime = crate::moviebox::tests::test_runtime(std::path::Path::new(":memory:"));
        let title = json!({"title":"Film","ids":{"trakt":1,"tmdb":603}});
        assert_eq!(runtime.trakt_title_id(&title, "movie").unwrap(), None);
        runtime
            .put("settings", "preferences", &json!({"tmdbConnected":true}))
            .unwrap();
        assert_eq!(
            runtime.trakt_title_id(&title, "movie").unwrap().unwrap(),
            "tmdb:movie:603"
        );
        runtime
            .put("tmdb-alias", "tmdb:movie:603", &json!({"id":"tt0133093"}))
            .unwrap();
        assert_eq!(
            runtime.trakt_title_id(&title, "movie").unwrap().unwrap(),
            "tt0133093"
        );
    }

    #[tokio::test]
    async fn another_account_never_sees_a_saved_list_and_failures_are_not_saved() {
        let (runtime, seen, server) = trakt(vec![
            (WATCHLIST, 200, json!([movie(1, 1)])),
            (WATCHLIST, 404, Value::Null),
            (WATCHLIST, 200, json!([])),
        ])
        .await;
        assert!(runtime.trakt_list(Kind::Watchlist, false).await.is_err());
        assert!(seen.lock().unwrap().is_empty());
        sign_in(&runtime).await;
        runtime.trakt_list(Kind::Watchlist, false).await.unwrap();
        let mut prefs = runtime.prefs().unwrap();
        prefs["traktUser"] = json!("someone-else");
        runtime.put("settings", "preferences", &prefs).unwrap();
        assert_eq!(
            runtime
                .trakt_list(Kind::Watchlist, false)
                .await
                .unwrap_err(),
            "Trakt returned HTTP 404"
        );
        let list = runtime.trakt_list(Kind::Watchlist, false).await.unwrap();
        assert_eq!(list["items"], json!([]));
        server.abort();
    }
}
