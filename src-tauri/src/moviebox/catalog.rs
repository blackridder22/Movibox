use super::{flag, now, strv, Runtime};
use futures_util::{stream, StreamExt};
use serde_json::{json, Value};

pub(super) fn http_url(raw: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(raw).map_err(|_| "Invalid service URL")?;
    if !["http", "https"].contains(&url.scheme())
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Use an HTTP(S) URL without embedded credentials".into());
    }
    Ok(url)
}
/// A host on this computer or its own network, where plain HTTP never crosses the internet.
pub(super) fn local_address(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => {
            let [a, b, ..] = ip.octets();
            // 100.64.0.0/10 is the range private overlay networks hand out.
            ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || (a == 100 && b & 0xc0 == 64)
        }
        Some(url::Host::Ipv6(ip)) => {
            let first = ip.segments()[0];
            ip.is_loopback() || first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80
        }
        Some(url::Host::Domain(name)) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            // A name without a dot only resolves on the local network.
            !name.contains('.')
                || [".local", ".lan", ".internal", ".home.arpa", ".localhost"]
                    .iter()
                    .any(|suffix| name.ends_with(suffix))
        }
        None => false,
    }
}
const ADDON_LINK_HELP: &str = "Paste the add-on's full link. It ends in manifest.json.";
const ADDON_NEEDS_SETUP: &str = "This add-on must be set up before it can be added. Open its setup page, finish the setup there, then paste the link it gives you.";

/// The address an add-on is fetched from, from the link the user pasted. A `stremio://` link is
/// the same address over HTTPS. Plain HTTP never leaves this computer or its own network.
pub(super) fn addon_link(raw: &str) -> Result<url::Url, String> {
    let raw = raw.trim();
    let scheme = "stremio://";
    let text = match raw.get(..scheme.len()) {
        Some(start) if start.eq_ignore_ascii_case(scheme) => {
            format!("https://{}", &raw[scheme.len()..])
        }
        _ => raw.to_string(),
    };
    let url = url::Url::parse(&text).map_err(|_| ADDON_LINK_HELP)?;
    if !["http", "https"].contains(&url.scheme()) || url.host().is_none() {
        return Err(ADDON_LINK_HELP.into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Remove the user name and password from the link.".into());
    }
    if !url.path().ends_with("/manifest.json") {
        return Err(
            "This link does not end in manifest.json. Copy the add-on's install link.".into(),
        );
    }
    if url.scheme() == "http" && !local_address(&url) {
        return Err("This add-on's link must start with https://. Plain http:// only works for an add-on on this computer or your own network.".into());
    }
    Ok(url)
}
/// True when the add-on says it cannot be used until it has been set up on its own page.
fn needs_setup(manifest: &Value) -> bool {
    flag(&manifest["behaviorHints"], "configurationRequired")
}
/// True when the add-on answers with releases for movies or series, not only titles or subtitles.
pub(super) fn offers_downloads(manifest: &Value) -> bool {
    manifest["resources"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|r| {
            let types = r.get("types").or_else(|| manifest.get("types"));
            (r.as_str() == Some("stream") || strv(r, "name") == "stream")
                && types.and_then(Value::as_array).is_none_or(|ts| {
                    ts.iter()
                        .any(|t| matches!(t.as_str(), Some("movie" | "series")))
                })
        })
}
// What went wrong while asking an add-on for its description, without codes or addresses.
fn addon_error(error: String) -> String {
    match error.as_str() {
        "Service timed out" => "The add-on took too long to answer. Try again.".into(),
        "Service could not be reached" => {
            "The add-on could not be reached. Check the link and your connection.".into()
        }
        e if e.starts_with("Service returned HTTP") => {
            "The add-on did not answer at this link. Check that the link is complete.".into()
        }
        e if e.starts_with("Service") || e.starts_with("Incomplete") => {
            "This link does not lead to a Stremio add-on".into()
        }
        _ => error,
    }
}
pub(super) fn addon_root(raw: &str) -> Result<url::Url, String> {
    let mut url = http_url(raw)?;
    if !url.path().ends_with("/manifest.json") {
        return Err("Invalid add-on manifest path".into());
    }
    url.path_segments_mut()
        .map_err(|_| "Invalid add-on URL")?
        .pop();
    Ok(url)
}
pub(super) async fn json_response(request: reqwest::RequestBuilder) -> Result<Value, String> {
    let response = request.send().await.map_err(|e| -> String {
        if e.is_timeout() {
            "Service timed out".into()
        } else {
            "Service could not be reached".into()
        }
    })?;
    if !response.status().is_success() {
        return Err(format!(
            "Service returned HTTP {}",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|n| n > 16 * 1024 * 1024)
    {
        return Err("Service response is too large".into());
    }
    let mut bytes = Vec::new();
    let mut chunks = response.bytes_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|_| "Incomplete service response")?;
        if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err("Service response is too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Service returned invalid JSON".into())
}
fn media(meta: &Value, kind: &str) -> Option<Value> {
    let id = strv(meta, "id");
    let title = strv(meta, "name");
    if id.is_empty() || title.is_empty() {
        return None;
    }
    let genres = meta["genres"].as_array().cloned().unwrap_or_default();
    let episodes=meta["videos"].as_array().into_iter().flatten().filter(|v|v["season"].as_i64().is_some()&&v["episode"].as_i64().is_some()).map(|v|json!({
        "id":v["id"],"title":v["title"].as_str().or_else(||v["name"].as_str()).unwrap_or("Episode"),"season":v["season"],"episode":v["episode"],"released":v["released"].as_str().unwrap_or("")
    })).collect::<Vec<_>>();
    Some(
        json!({"id":id,"title":title,"year":meta["releaseInfo"].as_str().or_else(||meta["year"].as_str()).unwrap_or(""),"kind":kind,
        "genre":genres.first().and_then(Value::as_str).unwrap_or(""),"genres":genres,"runtime":strv(meta,"runtime"),
        "rating":meta["imdbRating"].as_f64().or_else(||strv(meta,"imdbRating").parse().ok()).unwrap_or(0.0),
        "poster":strv(meta,"poster"),"description":strv(meta,"description"),"episodes":episodes,"country":strv(meta,"country"),
        "aliases":meta["aliases"].as_array().cloned().unwrap_or_default(),
        "externalIds":{"imdb":meta["imdb_id"].as_str().or_else(||if id.starts_with("tt"){Some(id)}else{None}),"tmdb":meta["tmdb_id"].as_str().map(String::from).or_else(||meta["tmdb_id"].as_u64().map(|v|v.to_string())),"tvdb":meta["tvdb_id"].as_str().map(String::from).or_else(||meta["tvdb_id"].as_u64().map(|v|v.to_string()))}}),
    )
}
impl Runtime {
    pub(super) async fn manifest(&self, addon: &Value) -> Result<Value, String> {
        let id = strv(addon, "id");
        if let Some(saved) = self.get("manifest", id)? {
            if saved["at"].as_i64().unwrap_or(0) + 86_400_000 > now() {
                return Ok(saved["manifest"].clone());
            }
        }
        let value = self
            .fetch_manifest(http_url(super::addon_links::link(addon)?)?)
            .await?;
        self.put("manifest", id, &json!({"at":now(),"manifest":value}))?;
        Ok(value)
    }
    async fn fetch_manifest(&self, url: url::Url) -> Result<Value, String> {
        let value = json_response(self.client.get(url)).await?;
        if strv(&value, "id").is_empty()
            || strv(&value, "name").is_empty()
            || !value["resources"].is_array()
        {
            return Err("This link does not lead to a Stremio add-on".into());
        }
        Ok(value)
    }
    /// The description behind a link the user pasted, or what to do when it cannot be used yet.
    async fn pasted_manifest(&self, raw: &str) -> Result<(url::Url, Value), String> {
        let url = addon_link(raw)?;
        let manifest = self
            .fetch_manifest(url.clone())
            .await
            .map_err(addon_error)?;
        if needs_setup(&manifest) {
            return Err(ADDON_NEEDS_SETUP.into());
        }
        Ok((url, manifest))
    }
    pub(super) async fn add_addon(&self, raw: &str) -> Result<Value, String> {
        let (url, manifest) = self.pasted_manifest(raw).await?;
        let mut p = self.prefs()?;
        let addons = p["addons"]
            .as_array_mut()
            .ok_or("Invalid add-on settings")?;
        if addons.iter().any(|a| strv(a, "url") == url.as_str()) {
            return Err("This add-on is already added".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        addons.push(json!({"id":id,"url":url.as_str(),"enabled":true,"name":manifest["name"]}));
        self.put("manifest", &id, &json!({"at":now(),"manifest":manifest}))?;
        self.put("settings", "preferences", &p)?;
        self.log(
            "info",
            "sources",
            "Source add-on validated and installed",
            None,
        )?;
        Ok(json!({"name":manifest["name"],"downloads":offers_downloads(&manifest)}))
    }
    /// Points an add-on at a new link, keeping its place in the list and whether it is enabled.
    pub(super) async fn replace_addon(&self, id: &str, raw: &str) -> Result<Value, String> {
        if id == "cinemeta" {
            return Err("The built-in catalog's link cannot be replaced".into());
        }
        let (url, manifest) = self.pasted_manifest(raw).await?;
        let mut p = self.prefs()?;
        let addons = p["addons"]
            .as_array_mut()
            .ok_or("Invalid add-on settings")?;
        if addons
            .iter()
            .any(|a| strv(a, "id") != id && strv(a, "url") == url.as_str())
        {
            return Err("This add-on is already added".into());
        }
        let addon = addons
            .iter_mut()
            .find(|a| strv(a, "id") == id)
            .ok_or("Add-on not found")?;
        addon["url"] = json!(url.as_str());
        addon["name"] = manifest["name"].clone();
        self.put("manifest", id, &json!({"at":now(),"manifest":manifest}))?;
        self.put("settings", "preferences", &p)?;
        self.log("info", "sources", "Source add-on link replaced", None)?;
        Ok(json!({"name":manifest["name"],"downloads":offers_downloads(&manifest)}))
    }
    pub(super) async fn catalog(
        &self,
        kind: &str,
        query: &str,
        skip: u64,
    ) -> Result<Value, String> {
        if !["movie", "series"].contains(&kind) || query.len() > 200 || skip > 10_000 {
            return Err("Invalid catalog request".into());
        }
        let p = self.prefs()?;
        let mut fallback = false;
        if p["catalogProvider"] == "tmdb" && p["tmdbConnected"] == true {
            match self.tmdb_catalog(kind, query, skip).await {
                Ok(result) => return Ok(result),
                Err(_) => {
                    fallback = true;
                }
            }
        }

        let addons = p["addons"].as_array().cloned().unwrap_or_default();
        let results = stream::iter(addons.into_iter().filter(|a| flag(a, "enabled")).map(
            |addon| async move {
                let manifest = self.manifest(&addon).await?;
                let mut items = Vec::new();
                for cat in manifest["catalogs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|c| strv(c, "type") == kind)
                {
                    let search = cat["extra"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|e| strv(e, "name") == "search");
                    if query.is_empty()
                        && cat["extra"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .any(|e| flag(e, "isRequired"))
                    {
                        continue;
                    }
                    if !query.is_empty() && !search {
                        continue;
                    }
                    let mut url = addon_root(super::addon_links::link(&addon)?)?;
                    {
                        let mut path =
                            url.path_segments_mut().map_err(|_| "Invalid add-on path")?;
                        path.pop_if_empty()
                            .push("catalog")
                            .push(kind)
                            .push(strv(cat, "id"));
                        let extra = if query.is_empty() {
                            format!("skip={skip}.json")
                        } else {
                            format!("search={query}&skip={skip}.json")
                        };
                        path.push(&extra);
                    }
                    let data = json_response(self.client.get(url)).await?;
                    items.extend(
                        data["metas"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|m| media(m, kind)),
                    );
                    // One matching catalog per add-on avoids duplicate popular/search rows.
                    break;
                }
                Ok::<_, String>(items)
            },
        ))
        .buffered(4)
        .collect::<Vec<_>>()
        .await;
        let mut seen = std::collections::HashSet::new();
        let mut items = Vec::new();
        let mut errors = 0;
        for result in results {
            match result {
                Ok(values) => {
                    for mut m in values {
                        if let Some(cached) = self.get("media", strv(&m, "id"))? {
                            for field in [
                                "episodes",
                                "genres",
                                "genre",
                                "rating",
                                "runtime",
                                "description",
                            ] {
                                if m[field].is_null()
                                    || m[field] == json!([])
                                    || m[field] == json!("")
                                    || m[field] == json!(0)
                                {
                                    if let Some(value) = cached.get(field) {
                                        m[field] = value.clone();
                                    }
                                }
                            }
                        }
                        if seen.insert(strv(&m, "id").to_string()) {
                            self.put("media", strv(&m, "id"), &m)?;
                            items.push(m)
                        }
                    }
                }
                Err(_) => errors += 1,
            }
        }
        if items.is_empty() && errors > 0 {
            return Err(
                "Catalog services could not be reached. Check your connection or add-ons.".into(),
            );
        }
        Ok(
            json!({"items":items,"partial":errors>0 || fallback,"warning":if fallback {"TMDB is unavailable; showing add-on catalogs."}else{""},"hasMore":items.len()>=100,"nextSkip":skip+100}),
        )
    }
    pub(super) async fn detail(&self, id: &str, kind: &str) -> Result<Value, String> {
        if !["movie", "series"].contains(&kind) {
            return Err("Invalid media type".into());
        }
        let p = self.prefs()?;
        let cached = self.get("media", id)?;
        let tmdb_id = super::tmdb::parse_id(id)
            .filter(|(k, _)| *k == kind)
            .map(|(_, n)| n)
            .or_else(|| cached.as_ref().and_then(|m| m["tmdbId"].as_u64()));
        if let Some(tmdb_id) = tmdb_id.filter(|_| p["tmdbConnected"] == true) {
            match self.tmdb_detail(id, kind, tmdb_id).await {
                Ok(media) => return Ok(media),
                Err(error) if id.starts_with("tmdb:") => return Err(error),
                Err(_) => {}
            }
        }

        for addon in p["addons"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|a| flag(a, "enabled"))
        {
            let Ok(manifest) = self.manifest(addon).await else {
                continue;
            };
            if !supports(&manifest, "meta", kind, id) {
                continue;
            }
            let mut url = addon_root(super::addon_links::link(addon)?)?;
            url.path_segments_mut()
                .map_err(|_| "Invalid add-on path")?
                .pop_if_empty()
                .push("meta")
                .push(kind)
                .push(&format!("{id}.json"));
            if let Ok(response) = json_response(self.client.get(url)).await {
                if let Some(value) = media(&response["meta"], kind) {
                    self.put("media", id, &value)?;
                    return Ok(value);
                }
            }
        }
        Err("Title details could not be loaded from the enabled add-ons".into())
    }
}
pub(super) fn supports(manifest: &Value, resource: &str, kind: &str, id: &str) -> bool {
    manifest["resources"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|r| {
            let named = r.as_str() == Some(resource) || strv(r, "name") == resource;
            let types = r.get("types").or_else(|| manifest.get("types"));
            let prefixes = r.get("idPrefixes").or_else(|| manifest.get("idPrefixes"));
            named
                && types
                    .and_then(Value::as_array)
                    .is_none_or(|ts| ts.iter().any(|t| t.as_str() == Some(kind)))
                && prefixes
                    .and_then(Value::as_array)
                    .is_none_or(|ps| ps.iter().any(|p| id.starts_with(p.as_str().unwrap_or(""))))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn episode_titles_accept_cinemeta_names_and_standard_titles() {
        let result = media(
            &json!({"id":"series-fixture", "name":"Owned series", "videos":[
                {"id":"series-fixture:1:1", "name":"First episode", "season":1, "episode":1},
                {"id":"series-fixture:1:2", "title":"Second episode", "season":1, "episode":2}
            ]}),
            "series",
        )
        .unwrap();
        assert_eq!(result["episodes"][0]["title"], "First episode");
        assert_eq!(result["episodes"][1]["title"], "Second episode");
    }

    #[test]
    fn addon_links_accept_stremio_and_local_http_and_refuse_the_rest() {
        let link = |raw: &str| addon_link(raw).map(String::from);
        assert_eq!(
            link("  stremio://addon.example/abc/manifest.json ").unwrap(),
            "https://addon.example/abc/manifest.json"
        );
        assert_eq!(
            link("STREMIO://addon.example/manifest.json?key=1").unwrap(),
            "https://addon.example/manifest.json?key=1"
        );
        for local in [
            "http://127.0.0.1:7000/manifest.json",
            "http://localhost:7000/manifest.json",
            "http://192.168.1.20:7000/key/manifest.json",
            "http://nas.local/manifest.json",
            "http://[::1]:7000/manifest.json",
        ] {
            assert!(link(local).is_ok(), "{local}");
        }
        let https = link("http://addon.example/manifest.json").unwrap_err();
        assert!(https.contains("https://"));
        assert!(link("http://8.8.8.8/manifest.json").is_err());
        assert!(link("https://user:secret@addon.example/manifest.json")
            .unwrap_err()
            .contains("user name and password"));
        for wrong in [
            "",
            "addon.example/manifest.json",
            "ftp://addon.example/manifest.json",
            "stremio://",
        ] {
            assert_eq!(link(wrong).unwrap_err(), ADDON_LINK_HELP, "{wrong}");
        }
        for incomplete in [
            "https://addon.example/",
            "https://addon.example/configure",
            "https://addon.example/notmanifest.json",
        ] {
            assert!(link(incomplete).unwrap_err().contains("manifest.json"));
        }
    }

    #[test]
    fn a_manifest_says_whether_it_finds_downloads_and_needs_setup() {
        let catalog = json!({"id":"a","name":"A","types":["movie"],"resources":["catalog","meta"]});
        let streams =
            json!({"id":"a","name":"A","types":["movie","series"],"resources":["stream"]});
        let detailed = json!({"id":"a","name":"A","types":["other"],
            "resources":[{"name":"stream","types":["series"],"idPrefixes":["tt"]}]});
        let subtitles = json!({"id":"a","name":"A","types":["movie"],"resources":["subtitles"]});
        let channels = json!({"id":"a","name":"A","types":["tv"],"resources":["stream"]});
        assert!(!offers_downloads(&catalog));
        assert!(offers_downloads(&streams));
        assert!(offers_downloads(&detailed));
        assert!(!offers_downloads(&subtitles));
        assert!(!offers_downloads(&channels));
        assert!(!needs_setup(&streams));
        assert!(needs_setup(
            &json!({"behaviorHints":{"configurable":true,"configurationRequired":true}})
        ));
        assert!(!needs_setup(
            &json!({"behaviorHints":{"configurable":true}})
        ));
    }

    /// Serves one manifest per path on this computer, where plain HTTP is allowed.
    async fn addon_server() -> (String, tokio::task::JoinHandle<()>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0; 8192];
                let size = socket.read(&mut buffer).await.unwrap();
                let request = String::from_utf8_lossy(&buffer[..size]).to_string();
                let body = if request.contains("/setup/manifest.json") {
                    json!({"id":"fixture.setup","name":"Needs setup","types":["movie"],"resources":["stream"],
                        "behaviorHints":{"configurable":true,"configurationRequired":true}})
                } else if request.contains("/secret-two/manifest.json") {
                    json!({"id":"fixture.streams","name":"Streams two","types":["movie","series"],"resources":["stream"]})
                } else if request.contains("/secret-one/manifest.json") {
                    json!({"id":"fixture.streams","name":"Streams one","types":["movie","series"],"resources":["stream"]})
                } else if request.contains("/titles/manifest.json") {
                    json!({"id":"fixture.titles","name":"Titles","types":["movie"],"resources":["catalog","meta"]})
                } else {
                    json!({"page":"not an add-on"})
                }
                .to_string();
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                socket.write_all(header.as_bytes()).await.unwrap();
                socket.write_all(body.as_bytes()).await.unwrap();
            }
        });
        (address, task)
    }
    fn addon_runtime() -> Runtime {
        let dir = std::env::temp_dir().join(format!("movibox-addon-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let runtime = super::super::tests::test_runtime(&dir.join("test.sqlite"));
        runtime
            .put("settings", "preferences", &json!({"addons":[]}))
            .unwrap();
        runtime
    }

    #[tokio::test]
    async fn adding_an_addon_checks_it_first_and_never_adds_a_dead_entry() {
        let (root, task) = addon_server().await;
        let runtime = addon_runtime();
        let setup = runtime
            .add_addon(&format!("{root}/setup/manifest.json"))
            .await
            .unwrap_err();
        assert_eq!(setup, ADDON_NEEDS_SETUP);
        let page = runtime
            .add_addon(&format!("{root}/page/manifest.json"))
            .await
            .unwrap_err();
        assert_eq!(page, "This link does not lead to a Stremio add-on");
        assert_eq!(runtime.prefs().unwrap()["addons"], json!([]));

        let titles = runtime
            .add_addon(&format!("{root}/titles/manifest.json"))
            .await
            .unwrap();
        assert_eq!(titles, json!({"name":"Titles","downloads":false}));
        let streams = runtime
            .add_addon(&format!("{root}/secret-one/manifest.json"))
            .await
            .unwrap();
        assert_eq!(streams, json!({"name":"Streams one","downloads":true}));
        let again = runtime
            .add_addon(&format!("{root}/secret-one/manifest.json"))
            .await
            .unwrap_err();
        assert_eq!(again, "This add-on is already added");
        assert_eq!(
            runtime.prefs().unwrap()["addons"].as_array().unwrap().len(),
            2
        );
        for message in [setup, page, again] {
            assert!(!message.contains("127.0.0.1") && !message.contains("secret"));
        }
        assert!(runtime
            .logs(None)
            .unwrap()
            .iter()
            .all(|entry| !entry.to_string().contains("secret-one")));
        task.abort();
    }

    #[tokio::test]
    async fn replacing_a_link_keeps_the_addon_in_place() {
        let (root, task) = addon_server().await;
        let runtime = addon_runtime();
        runtime
            .add_addon(&format!("{root}/secret-one/manifest.json"))
            .await
            .unwrap();
        runtime
            .add_addon(&format!("{root}/titles/manifest.json"))
            .await
            .unwrap();
        let mut p = runtime.prefs().unwrap();
        p["addons"][0]["enabled"] = json!(false);
        runtime.put("settings", "preferences", &p).unwrap();
        let id = strv(&p["addons"][0], "id").to_string();

        let refused = runtime
            .replace_addon(&id, &format!("{root}/setup/manifest.json"))
            .await
            .unwrap_err();
        assert_eq!(refused, ADDON_NEEDS_SETUP);
        let taken = runtime
            .replace_addon(&id, &format!("{root}/titles/manifest.json"))
            .await
            .unwrap_err();
        assert_eq!(taken, "This add-on is already added");
        assert_eq!(runtime.prefs().unwrap()["addons"], p["addons"]);

        let replaced = runtime
            .replace_addon(&id, &format!("{root}/secret-two/manifest.json"))
            .await
            .unwrap();
        assert_eq!(replaced, json!({"name":"Streams two","downloads":true}));
        let saved = runtime.prefs().unwrap()["addons"].clone();
        assert_eq!(saved.as_array().unwrap().len(), 2);
        assert_eq!(saved[0]["id"], json!(id));
        assert_eq!(saved[0]["enabled"], json!(false));
        assert_eq!(saved[0]["name"], "Streams two");
        assert!(strv(&saved[0], "url").ends_with("/secret-two/manifest.json"));
        // The next search reads the new add-on's description, not the one cached for the old link.
        let manifest = runtime.manifest(&saved[0]).await.unwrap();
        assert_eq!(manifest["name"], "Streams two");
        assert!(runtime
            .replace_addon("cinemeta", &format!("{root}/titles/manifest.json"))
            .await
            .is_err());
        assert!(runtime
            .replace_addon("missing", &format!("{root}/secret-two/manifest.json"))
            .await
            .is_err());
        task.abort();
    }

    #[tokio::test]
    async fn a_link_with_a_key_stays_out_of_the_settings_database() {
        use super::super::addon_links;
        let (root, task) = addon_server().await;
        let runtime = addon_runtime();
        runtime
            .add_addon(&format!("{root}/secret-one/manifest.json"))
            .await
            .unwrap();
        let stored = runtime.get("settings", "preferences").unwrap().unwrap();
        assert!(!stored.to_string().contains("secret-one"));
        assert_eq!(strv(&stored["addons"][0], "url"), root);
        assert_eq!(stored["addons"][0]["linkKept"], true);
        // The app itself still asks the add-on at its full link.
        let read = runtime.prefs().unwrap();
        let id = strv(&read["addons"][0], "id").to_string();
        assert!(addon_links::link(&read["addons"][0])
            .unwrap()
            .ends_with("/secret-one/manifest.json"));
        // Adding the same link again is still noticed.
        let again = runtime
            .add_addon(&format!("{root}/secret-one/manifest.json"))
            .await
            .unwrap_err();
        assert_eq!(again, "This add-on is already added");

        // The same database without its credential store: the add-on says why it is skipped.
        let mut copied = runtime.clone();
        copied.addon_links = Default::default();
        let read = copied.prefs().unwrap();
        assert_eq!(
            addon_links::link(&read["addons"][0]).unwrap_err(),
            addon_links::UNREADABLE
        );
        assert_eq!(addon_links::place(&read["addons"][0]), Some("missing"));
        // Saving another setting there loses nothing, and pasting the link again repairs it.
        let mut changed = read.clone();
        changed["theme"] = json!("Light");
        copied.put("settings", "preferences", &changed).unwrap();
        assert_eq!(
            copied.get("settings", "preferences").unwrap().unwrap()["addons"],
            stored["addons"]
        );
        copied
            .replace_addon(&id, &format!("{root}/secret-two/manifest.json"))
            .await
            .unwrap();
        let repaired = copied.prefs().unwrap();
        assert!(addon_links::link(&repaired["addons"][0])
            .unwrap()
            .ends_with("/secret-two/manifest.json"));
        let stored = copied.get("settings", "preferences").unwrap().unwrap();
        assert!(!stored.to_string().contains("secret-two"));
        task.abort();
    }
}
