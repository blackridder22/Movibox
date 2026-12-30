use super::{now, requests::Lane, strv, Runtime};
use serde_json::{json, Value};

fn credential() -> Result<keyring::Entry, String> {
    keyring::Entry::new("app.movibox.backend", "tmdb")
        .map_err(|_| "Credential store unavailable".into())
}
fn api_kind(kind: &str) -> Result<&'static str, String> {
    match kind {
        "movie" => Ok("movie"),
        "series" => Ok("tv"),
        _ => Err("Unknown catalog type".into()),
    }
}
pub(super) fn parse_id(id: &str) -> Option<(&str, u64)> {
    let rest = id.strip_prefix("tmdb:")?;
    let (kind, id) = rest.split_once(':')?;
    if !matches!(kind, "movie" | "series") {
        return None;
    }
    let id = id.parse::<u64>().ok()?;
    (id > 0).then_some((kind, id))
}
fn image(item: &Value, field: &str, size: &str) -> String {
    let path = strv(item, field);
    if path.starts_with('/') {
        format!("https://image.tmdb.org/t/p/{size}{path}")
    } else {
        String::new()
    }
}
// Title logos come in several languages; the catalog language wins, then English, then any.
fn logo(logos: &Value, language: &str) -> String {
    let logos = logos.as_array().map(Vec::as_slice).unwrap_or_default();
    let pick = [language, "en"]
        .iter()
        .find_map(|code| logos.iter().find(|l| l["iso_639_1"] == *code))
        .or_else(|| logos.first());
    // TMDB serves vector logos as PNG under the same path.
    pick.map(|l| image(l, "file_path", "w500").replace(".svg", ".png"))
        .unwrap_or_default()
}
fn names(people: &Value, limit: usize) -> Vec<&str> {
    people
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["name"].as_str())
        .take(limit)
        .collect()
}
// Fields only the detail request fills; a list refresh must not wipe them.
const DETAIL_FIELDS: [&str; 7] = [
    "episodes",
    "runtime",
    "director",
    "cast",
    "logo",
    "trailer",
    "metadataUpdatedAt",
];
fn keep_details(media: &mut Value, old: &Value) {
    for field in DETAIL_FIELDS {
        if media[field].is_null() || media[field] == json!([]) || media[field] == json!("") {
            if let Some(value) = old.get(field) {
                media[field] = value.clone();
            }
        }
    }
}
fn year(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|y| (1870..=2200).contains(y))
}
fn normalized(item: &Value, kind: &str, genres: &Value) -> Option<Value> {
    let id = item["id"].as_u64()?;
    let title = item[if kind == "series" { "name" } else { "title" }].as_str()?;
    let original = item[if kind == "series" {
        "original_name"
    } else {
        "original_title"
    }]
    .as_str()
    .unwrap_or(title);
    let genre_names = if let Some(names) = item["genres"].as_array() {
        names
            .iter()
            .filter_map(|g| g["name"].as_str())
            .collect::<Vec<_>>()
    } else {
        genres["genres"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|g| {
                item["genre_ids"]
                    .as_array()
                    .is_some_and(|ids| ids.contains(&g["id"]))
            })
            .filter_map(|g| g["name"].as_str())
            .collect::<Vec<_>>()
    };
    let date = strv(
        item,
        if kind == "series" {
            "first_air_date"
        } else {
            "release_date"
        },
    );
    Some(
        json!({"id":format!("tmdb:{kind}:{id}"),"tmdbId":id,"title":title,"aliases":[original],"originalLanguage":strv(item,"original_language"),"kind":kind,"year":date.get(..4).unwrap_or(""),"description":item["overview"].as_str().unwrap_or(""),"poster":image(item,"poster_path","w342"),"backdrop":image(item,"backdrop_path","w1280"),"genres":genre_names,"genre":genre_names.first().copied().unwrap_or(""),"rating":item["vote_average"].as_f64().unwrap_or(0.0),"runtime":item["runtime"].as_u64().map(|n|format!("{n} min")).unwrap_or_default(),"episodes":[],"catalog":"TMDB"}),
    )
}
impl Runtime {
    async fn tmdb_request(
        &self,
        path: &str,
        params: &[(&str, String)],
        ttl: i64,
    ) -> Result<Value, String> {
        #[cfg(test)]
        if let Some(root) = &self.provider_url {
            return self
                .requests
                .json(
                    self.client.get(format!("{root}{path}")).query(params),
                    Lane::Provider,
                    ttl,
                )
                .await
                .map_err(|e| e.to_string());
        }
        let key = credential()?
            .get_password()
            .map_err(|_| "Connect TMDB in Settings → Catalog first")?;
        self.requests
            .json(
                self.client
                    .get(format!("https://api.themoviedb.org/3/{path}"))
                    .bearer_auth(key)
                    .query(params),
                Lane::Provider,
                ttl,
            )
            .await
            .map_err(|e| e.to_string())
    }
    fn tmdb_language(&self) -> Result<String, String> {
        Ok(self.prefs()?["catalogLanguage"]
            .as_str()
            .unwrap_or("en-US")
            .to_owned())
    }
    fn tmdb_items(
        &self,
        results: &Value,
        kind: &str,
        genres: &Value,
    ) -> Result<Vec<Value>, String> {
        let mut items = Vec::new();
        for item in results["results"].as_array().into_iter().flatten() {
            if let Some(mut media) = normalized(item, kind, genres) {
                let synthetic = strv(&media, "id").to_owned();
                if let Some(alias) = self.get("tmdb-alias", &synthetic)? {
                    media["id"] = alias["id"].clone();
                }
                if let Some(old) = self.get("media", strv(&media, "id"))? {
                    keep_details(&mut media, &old);
                }
                self.put("media", strv(&media, "id"), &media)?;
                items.push(media);
            }
        }
        Ok(items)
    }
    pub(super) async fn connect_tmdb(&self, token: &str) -> Result<(), String> {
        let token = token.trim();
        if token.len() < 16 || token.len() > 4096 || token.chars().any(char::is_whitespace) {
            return Err("Enter your TMDB API Read Access Token".into());
        }
        self.requests
            .json(
                self.client
                    .get("https://api.themoviedb.org/3/configuration")
                    .bearer_auth(token),
                Lane::Provider,
                0,
            )
            .await
            .map_err(|e| e.to_string())?;
        credential()?
            .set_password(token)
            .map_err(|_| "Could not save TMDB token")?;
        let mut prefs = self.prefs()?;
        // A first connection switches the catalog over; a reconnect keeps the user's choice.
        if prefs["tmdbConnected"] != true {
            prefs["catalogProvider"] = json!("tmdb");
        }
        prefs["tmdbConnected"] = json!(true);
        self.put("settings", "preferences", &prefs)
    }
    pub(super) fn disconnect_tmdb(&self) -> Result<(), String> {
        match credential()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err("Could not remove TMDB token".into()),
        }
        let mut prefs = self.prefs()?;
        prefs["tmdbConnected"] = json!(false);
        prefs["catalogProvider"] = json!("addons");
        self.put("settings", "preferences", &prefs)
    }
    pub(super) async fn tmdb_catalog(
        &self,
        kind: &str,
        query: &str,
        skip: u64,
    ) -> Result<Value, String> {
        let api = api_kind(kind)?;
        let language = self.tmdb_language()?;
        let page = skip / 20 + 1;
        let mut params = vec![
            ("language", language.clone()),
            ("page", page.to_string()),
            ("include_adult", "false".into()),
        ];
        let path = if query.is_empty() {
            format!("discover/{api}")
        } else {
            params.push(("query", query.into()));
            format!("search/{api}")
        };
        let results = self.tmdb_request(&path, &params, 5 * 60_000).await?;
        let genres = self
            .tmdb_request(
                &format!("genre/{api}/list"),
                &[("language", language)],
                24 * 3600_000,
            )
            .await?;
        let items = self.tmdb_items(&results, kind, &genres)?;
        Ok(
            json!({"items":items,"partial":false,"hasMore":page<results["total_pages"].as_u64().unwrap_or(page).min(500),"nextSkip":page*20,"provider":"TMDB"}),
        )
    }
    pub(super) async fn tmdb_genres(&self, kind: &str) -> Result<Value, String> {
        let api = api_kind(kind)?;
        let data = self
            .tmdb_request(
                &format!("genre/{api}/list"),
                &[("language", self.tmdb_language()?)],
                24 * 3600_000,
            )
            .await?;
        Ok(json!({"genres":data["genres"].as_array().cloned().unwrap_or_default()}))
    }
    /// One page of a Discover feed. TMDB's ready-made lists take no filters, so a filtered
    /// list is rebuilt from `discover` with the sort and date window that list stands for.
    pub(super) async fn tmdb_feed(&self, input: &Value) -> Result<Value, String> {
        let kind = strv(input, "kind");
        let api = api_kind(kind)?;
        let list = strv(input, "list");
        let language = self.tmdb_language()?;
        let page = input["page"].as_u64().unwrap_or(1).clamp(1, 500);
        let genre = input["genre"].as_u64().filter(|id| *id > 0);
        let from = year(&input["fromYear"]);
        let until = year(&input["untilYear"]);
        let rating = input["minRating"]
            .as_f64()
            .filter(|r| *r > 0.0 && *r <= 10.0);
        let filtered = genre.is_some() || from.is_some() || until.is_some() || rating.is_some();
        let mut params = vec![
            ("language", language.clone()),
            ("page", page.to_string()),
            ("include_adult", "false".into()),
        ];
        let ready_made = matches!(
            (list, kind),
            ("trending" | "popular" | "top_rated", _)
                | ("now_playing" | "upcoming", "movie")
                | ("on_the_air" | "airing_today", "series")
        );
        let path = if list == "similar" {
            let title = input["id"]
                .as_u64()
                .filter(|id| *id > 0)
                .ok_or("Unknown title")?;
            format!("{api}/{title}/recommendations")
        } else if ready_made && !filtered {
            if list == "trending" {
                format!("trending/{api}/week")
            } else {
                format!("{api}/{list}")
            }
        } else {
            let released = if kind == "series" {
                "first_air_date"
            } else {
                "primary_release_date"
            };
            let today = chrono::Utc::now().date_naive();
            let day = |offset: i64| {
                (today + chrono::Duration::days(offset))
                    .format("%Y-%m-%d")
                    .to_string()
            };
            let mut after = from.map(|y| format!("{y}-01-01"));
            let mut before = until.map(|y| format!("{y}-12-31"));
            let mut votes = 0;
            let sort = match (list, kind) {
                ("trending" | "popular", _) => "popularity.desc".to_owned(),
                ("top_rated", _) => {
                    votes = 300;
                    "vote_average.desc".to_owned()
                }
                ("newest", _) => {
                    votes = 20;
                    before.get_or_insert_with(|| day(0));
                    format!("{released}.desc")
                }
                ("now_playing", "movie") => {
                    after.get_or_insert_with(|| day(-42));
                    before.get_or_insert_with(|| day(0));
                    "popularity.desc".to_owned()
                }
                ("upcoming", "movie") => {
                    after.get_or_insert_with(|| day(1));
                    before.get_or_insert_with(|| day(120));
                    "popularity.desc".to_owned()
                }
                ("on_the_air" | "airing_today", "series") => {
                    params.push(("air_date.gte", day(0)));
                    params.push((
                        "air_date.lte",
                        day(if list == "on_the_air" { 7 } else { 0 }),
                    ));
                    "popularity.desc".to_owned()
                }
                _ => return Err("Unknown TMDB list".into()),
            };
            params.push(("sort_by", sort));
            if let Some(genre) = genre {
                params.push(("with_genres", genre.to_string()));
            }
            if let Some(date) = after {
                params.push((
                    if kind == "series" {
                        "first_air_date.gte"
                    } else {
                        "primary_release_date.gte"
                    },
                    date,
                ));
            }
            if let Some(date) = before {
                params.push((
                    if kind == "series" {
                        "first_air_date.lte"
                    } else {
                        "primary_release_date.lte"
                    },
                    date,
                ));
            }
            if let Some(rating) = rating {
                // A handful of votes can put an obscure title above every classic.
                votes = votes.max(200);
                params.push(("vote_average.gte", rating.to_string()));
            }
            if votes > 0 {
                params.push(("vote_count.gte", votes.to_string()));
            }
            format!("discover/{api}")
        };
        let results = self.tmdb_request(&path, &params, 10 * 60_000).await?;
        let genres = self
            .tmdb_request(
                &format!("genre/{api}/list"),
                &[("language", language.clone())],
                24 * 3600_000,
            )
            .await?;
        let mut items = self.tmdb_items(&results, kind, &genres)?;
        // The hero shows title logos, which only the images endpoint carries.
        let logos = input["logos"].as_u64().unwrap_or(0).min(8) as usize;
        let short = language.get(..2).unwrap_or("en");
        let found = futures_util::future::join_all(
            items
                .iter()
                .take(logos)
                .filter(|media| strv(media, "logo").is_empty())
                .filter_map(|media| Some((strv(media, "id").to_owned(), media["tmdbId"].as_u64()?)))
                .map(|(id, tmdb_id)| async move {
                    let images = self
                        .tmdb_request(
                            &format!("{api}/{tmdb_id}/images"),
                            &[("include_image_language", format!("{short},en,null"))],
                            24 * 3600_000,
                        )
                        .await
                        .unwrap_or_default();
                    (id, logo(&images["logos"], short))
                }),
        )
        .await;
        for (id, logo) in found.into_iter().filter(|(_, logo)| !logo.is_empty()) {
            if let Some(media) = items.iter_mut().find(|media| media["id"] == id.as_str()) {
                media["logo"] = json!(logo);
                self.put("media", &id, media)?;
            }
        }
        let pages = results["total_pages"].as_u64().unwrap_or(page).min(500);
        Ok(
            json!({"items":items,"page":page,"hasMore":page<pages,"total":results["total_results"].as_u64().unwrap_or(0).min(pages*20)}),
        )
    }
    pub(super) async fn tmdb_detail(
        &self,
        id: &str,
        kind: &str,
        tmdb_id: u64,
    ) -> Result<Value, String> {
        let api = api_kind(kind)?;
        let language = self.tmdb_language()?;
        let short = language.get(..2).unwrap_or("en");
        let base = format!("{api}/{tmdb_id}");
        let data = self
            .tmdb_request(
                &base,
                &[
                    ("language", language.clone()),
                    (
                        "append_to_response",
                        "external_ids,credits,images,videos".into(),
                    ),
                    ("include_image_language", format!("{short},en,null")),
                    ("include_video_language", format!("{short},en")),
                ],
                15 * 60_000,
            )
            .await?;
        let mut media = normalized(&data, kind, &Value::Null)
            .ok_or("TMDB returned incomplete title metadata")?;
        let directors = if kind == "series" {
            names(&data["created_by"], 3)
        } else {
            data["credits"]["crew"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|person| person["job"] == "Director")
                .filter_map(|person| person["name"].as_str())
                .take(3)
                .collect()
        };
        media["director"] = json!(directors.join(", "));
        media["cast"] = json!(names(&data["credits"]["cast"], 6));
        media["logo"] = json!(logo(&data["images"]["logos"], short));
        let videos = data["videos"]["results"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let trailers = || {
            videos
                .iter()
                .filter(|v| v["site"] == "YouTube" && v["type"] == "Trailer")
        };
        let trailer = trailers()
            .find(|v| v["official"] == true)
            .or_else(|| trailers().next())
            .and_then(|v| v["key"].as_str())
            .filter(|key| {
                key.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            });
        media["trailer"] = json!(trailer
            .map(|key| format!("https://www.youtube.com/watch?v={key}"))
            .unwrap_or_default());
        let imdb = data["external_ids"]["imdb_id"]
            .as_str()
            .or_else(|| data["imdb_id"].as_str())
            .unwrap_or("");
        if imdb.starts_with("tt") && imdb[2..].chars().all(|c| c.is_ascii_digit()) && imdb.len() > 2
        {
            media["id"] = json!(imdb);
        } else if id.starts_with("tt") {
            media["id"] = json!(id);
        }
        if kind == "series" {
            let seasons = data["seasons"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["season_number"].as_u64())
                .collect::<Vec<_>>();
            let mut episodes = Vec::new();
            for batch in seasons.chunks(20) {
                let append = batch
                    .iter()
                    .map(|s| format!("season/{s}"))
                    .collect::<Vec<_>>()
                    .join(",");
                let response = self
                    .tmdb_request(
                        &base,
                        &[
                            ("language", language.clone()),
                            ("append_to_response", append),
                        ],
                        15 * 60_000,
                    )
                    .await?;
                for season in batch {
                    for episode in response[format!("season/{season}")]["episodes"]
                        .as_array()
                        .into_iter()
                        .flatten()
                    {
                        let date = strv(episode, "air_date");
                        episodes.push(json!({"title":episode["name"],"season":season,"episode":episode["episode_number"],"released":if date.len()==10 {format!("{date}T00:00:00Z")}else{String::new()}}));
                    }
                }
            }
            media["episodes"] = json!(episodes);
        }
        media["metadataUpdatedAt"] = json!(now());
        let synthetic = format!("tmdb:{kind}:{tmdb_id}");
        self.put("tmdb-alias", &synthetic, &json!({"id":media["id"]}))?;
        self.put("media", strv(&media, "id"), &media)?;
        Ok(media)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn catalog_maps_to_imdb_and_loads_episode_identity_from_tmdb() {
        use axum::{routing::get, Json, Router};
        let app=Router::new()
            .route("/discover/tv",get(||async {Json(json!({"page":1,"total_pages":2,"results":[{"id":1396,"name":"Titre traduit","original_name":"Original title","first_air_date":"2008-01-20","genre_ids":[18]}]}))}))
            .route("/genre/tv/list",get(||async {Json(json!({"genres":[{"id":18,"name":"Drame"}]}))}))
            .route("/tv/1396",get(||async {Json(json!({"id":1396,"name":"Titre traduit","external_ids":{"imdb_id":"tt0903747"},"seasons":[{"season_number":1}],"season/1":{"episodes":[{"episode_number":1,"name":"Pilote","air_date":"2008-01-20"}]}}))}));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let path = std::env::temp_dir().join(format!("tmdb-{}.sqlite", uuid::Uuid::new_v4()));
        let mut runtime = crate::moviebox::tests::test_runtime(&path);
        runtime.provider_url = Some(root);
        let first = runtime.tmdb_catalog("series", "", 0).await.unwrap();
        assert_eq!(first["items"][0]["id"], "tmdb:series:1396");
        assert_eq!(first["hasMore"], true);
        let full = runtime
            .tmdb_detail("tmdb:series:1396", "series", 1396)
            .await
            .unwrap();
        assert_eq!(full["id"], "tt0903747");
        assert_eq!(full["episodes"][0]["title"], "Pilote");
        assert_eq!(full["episodes"][0]["season"], 1);
        assert_eq!(full["episodes"][0]["episode"], 1);
        let again = runtime.tmdb_catalog("series", "", 0).await.unwrap();
        assert_eq!(again["items"][0]["id"], "tt0903747");
        assert_eq!(again["items"][0]["episodes"][0]["title"], "Pilote");
        drop(runtime);
        server.abort();
        std::fs::remove_file(path).unwrap();
    }
    #[tokio::test]
    async fn feeds_use_ready_made_lists_and_rebuild_filtered_ones_with_discover() {
        use axum::{extract::Query, routing::get, Json, Router};
        use std::collections::HashMap;
        let movie = json!({"id":603,"title":"The Matrix","release_date":"1999-03-31","genre_ids":[878],"poster_path":"/p.jpg","backdrop_path":"/b.jpg","vote_average":8.2});
        let trending = movie.clone();
        let app = Router::new()
            .route("/trending/movie/week", get(move || { let movie = trending.clone(); async move { Json(json!({"page":1,"total_pages":3,"total_results":60,"results":[movie]})) } }))
            .route("/genre/movie/list", get(|| async { Json(json!({"genres":[{"id":878,"name":"Science Fiction"}]})) }))
            .route("/movie/603/recommendations", get(|| async { Json(json!({"page":1,"total_pages":1,"total_results":1,"results":[{"id":604,"title":"The Matrix Reloaded"}]})) }))
            .route("/movie/603/images", get(|| async { Json(json!({"logos":[{"iso_639_1":"fr","file_path":"/fr.png"},{"iso_639_1":"en","file_path":"/en.svg"}]})) }))
            // The query is echoed back as the title so the test can read what was asked.
            .route("/discover/movie", get(|Query(q): Query<HashMap<String, String>>| async move {
                let mut asked = q.into_iter().filter(|(k, _)| !["language", "page", "include_adult"].contains(&k.as_str())).map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>();
                asked.sort();
                Json(json!({"page":2,"total_pages":900,"total_results":18000,"results":[{"id":11,"title":asked.join("&")}]}))
            }))
            .route("/movie/603", get(|| async { Json(json!({"id":603,"title":"The Matrix","runtime":136,"backdrop_path":"/b.jpg","external_ids":{"imdb_id":"tt0133093"},
                "credits":{"cast":[{"name":"Keanu Reeves"},{"name":"Carrie-Anne Moss"}],"crew":[{"name":"A Producer","job":"Producer"},{"name":"Lana Wachowski","job":"Director"},{"name":"Lilly Wachowski","job":"Director"}]},
                "images":{"logos":[{"iso_639_1":"en","file_path":"/logo.png"}]},
                "videos":{"results":[{"site":"YouTube","type":"Teaser","key":"teaser"},{"site":"YouTube","type":"Trailer","key":"fan-cut"},{"site":"YouTube","type":"Trailer","official":true,"key":"vKQi3bBA1y8"}]}})) }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let path = std::env::temp_dir().join(format!("tmdb-{}.sqlite", uuid::Uuid::new_v4()));
        let mut runtime = crate::moviebox::tests::test_runtime(&path);
        runtime.provider_url = Some(root);

        let feed = runtime
            .tmdb_feed(&json!({"kind":"movie","list":"trending","logos":1}))
            .await
            .unwrap();
        assert_eq!(feed["items"][0]["id"], "tmdb:movie:603");
        assert_eq!(
            feed["items"][0]["poster"],
            "https://image.tmdb.org/t/p/w342/p.jpg"
        );
        assert_eq!(
            feed["items"][0]["backdrop"],
            "https://image.tmdb.org/t/p/w1280/b.jpg"
        );
        assert_eq!(feed["items"][0]["genre"], "Science Fiction");
        // English wins over another language, and vector logos are asked for as PNG.
        assert_eq!(
            feed["items"][0]["logo"],
            "https://image.tmdb.org/t/p/w500/en.png"
        );
        assert_eq!(
            (feed["hasMore"].clone(), feed["total"].clone()),
            (json!(true), json!(60))
        );

        let filtered = runtime
            .tmdb_feed(&json!({"kind":"movie","list":"top_rated","genre":878,"fromYear":"1990","untilYear":1999,"minRating":7,"page":2}))
            .await
            .unwrap();
        assert_eq!(
            filtered["items"][0]["title"],
            "primary_release_date.gte=1990-01-01&primary_release_date.lte=1999-12-31&sort_by=vote_average.desc&vote_average.gte=7&vote_count.gte=300&with_genres=878"
        );
        // TMDB serves at most 500 pages of 20.
        assert_eq!(
            (filtered["page"].clone(), filtered["total"].clone()),
            (json!(2), json!(10000))
        );
        let similar = runtime
            .tmdb_feed(&json!({"kind":"movie","list":"similar","id":603}))
            .await
            .unwrap();
        assert_eq!(similar["items"][0]["title"], "The Matrix Reloaded");
        assert!(runtime
            .tmdb_feed(&json!({"kind":"movie","list":"similar"}))
            .await
            .is_err());
        assert!(runtime
            .tmdb_feed(&json!({"kind":"movie","list":"on_the_air"}))
            .await
            .is_err());
        assert!(runtime
            .tmdb_feed(&json!({"kind":"person","list":"popular"}))
            .await
            .is_err());

        let full = runtime
            .tmdb_detail("tmdb:movie:603", "movie", 603)
            .await
            .unwrap();
        assert_eq!(full["id"], "tt0133093");
        assert_eq!(full["director"], "Lana Wachowski, Lilly Wachowski");
        assert_eq!(full["cast"], json!(["Keanu Reeves", "Carrie-Anne Moss"]));
        assert_eq!(full["logo"], "https://image.tmdb.org/t/p/w500/logo.png");
        assert_eq!(
            full["trailer"],
            "https://www.youtube.com/watch?v=vKQi3bBA1y8"
        );
        // A later list refresh keeps what only the detail request knows.
        let again = runtime
            .tmdb_feed(&json!({"kind":"movie","list":"trending"}))
            .await
            .unwrap();
        assert_eq!(again["items"][0]["id"], "tt0133093");
        assert_eq!(
            again["items"][0]["director"],
            "Lana Wachowski, Lilly Wachowski"
        );
        assert_eq!(again["items"][0]["runtime"], "136 min");
        let genres = runtime.tmdb_genres("movie").await.unwrap();
        assert_eq!(genres["genres"][0]["name"], "Science Fiction");
        drop(runtime);
        server.abort();
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn tmdb_ids_and_translated_catalog_metadata_do_not_invent_episode_mapping() {
        assert_eq!(parse_id("tmdb:series:1396"), Some(("series", 1396)));
        assert!(parse_id("tmdb:series:0").is_none());
        assert!(parse_id("tmdb:person:4").is_none());
        let m=normalized(&json!({"id":1396,"name":"Titre traduit","original_name":"Original title","first_air_date":"2008-01-20","genre_ids":[18],"vote_average":8.9}),"series",&json!({"genres":[{"id":18,"name":"Drame"}]})).unwrap();
        assert_eq!(m["genre"], "Drame");
        assert!(super::super::bridge::matching::aliases(&m).contains(&"Original title".to_string()));
        assert_eq!(m["year"], "2008");
        assert_eq!(m["episodes"], json!([]));
    }
}
