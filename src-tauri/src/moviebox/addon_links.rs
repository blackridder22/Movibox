//! An add-on link with the user's own configuration in it works like a password, so it lives in
//! the operating system's credential store. Settings keep only the add-on's site. A link the
//! credential store will not take stays in settings, as it did before, so the add-on keeps working.
use super::{flag, strv};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

pub(super) const UNREADABLE: &str = "This add-on's link could not be read from the system keychain. Paste its link again in Settings → Sources & add-ons.";

enum Slot {
    /// The credential store holds this link.
    Kept(String),
    /// It was looked for there and could not be read.
    Missing,
    /// The credential store would not take this link, so settings still hold it.
    Refused(String),
}

/// What the credential store holds, read once per add-on so settings never wait on the
/// operating system, and so a refusal is not asked for again and again.
#[derive(Default)]
pub(super) struct Links {
    slots: Mutex<HashMap<String, Slot>>,
    // Tests keep links in memory and never touch the developer's credential store.
    #[cfg(test)]
    store: Mutex<HashMap<String, String>>,
    #[cfg(test)]
    pub(super) refuse: std::sync::atomic::AtomicBool,
}

/// True when a link holds more than the add-on's site: a configured path, or a query.
pub(super) fn carries_key(link: &str) -> bool {
    url::Url::parse(link).is_ok_and(|url| url.path() != "/manifest.json" || url.query().is_some())
}

/// The part of a link that is safe to keep in settings and to show.
fn site(link: &str) -> Option<String> {
    let url = url::Url::parse(link).ok()?;
    url.has_host().then(|| url.origin().ascii_serialization())
}

/// A stored add-on whose link is in the credential store has only its site left in `url`.
fn site_only(link: &str) -> bool {
    url::Url::parse(link).is_ok_and(|url| matches!(url.path(), "" | "/") && url.query().is_none())
}

/// The link to ask an add-on with, or why there is none.
pub(super) fn link(addon: &Value) -> Result<&str, String> {
    if flag(addon, "linkMissing") {
        Err(UNREADABLE.into())
    } else {
        Ok(strv(addon, "url"))
    }
}

/// Where an add-on's link is kept, for Settings: `kept`, `settings`, `missing`, or nothing for
/// a link with no key in it.
pub(super) fn place(addon: &Value) -> Option<&'static str> {
    if flag(addon, "linkMissing") {
        Some("missing")
    } else if flag(addon, "linkKept") {
        Some("kept")
    } else {
        carries_key(strv(addon, "url")).then_some("settings")
    }
}

#[cfg(not(test))]
fn entry(id: &str) -> Option<keyring::Entry> {
    keyring::Entry::new("app.movibox.addons", id).ok()
}

impl Links {
    fn load(&self, id: &str) -> Option<String> {
        #[cfg(test)]
        return self.store.lock().ok()?.get(id).cloned();
        // Bytes, as saved: Windows keeps a password string as UTF-16, halving its size limit.
        #[cfg(not(test))]
        String::from_utf8(entry(id)?.get_secret().ok()?).ok()
    }
    fn save(&self, id: &str, link: &str) -> bool {
        #[cfg(test)]
        {
            if self.refuse.load(std::sync::atomic::Ordering::SeqCst) {
                return false;
            }
            return self
                .store
                .lock()
                .map(|mut store| store.insert(id.into(), link.into()))
                .is_ok();
        }
        #[cfg(not(test))]
        entry(id).is_some_and(|entry| entry.set_secret(link.as_bytes()).is_ok())
    }
    fn delete(&self, id: &str) {
        #[cfg(test)]
        if let Ok(mut store) = self.store.lock() {
            store.remove(id);
        }
        #[cfg(not(test))]
        if let Some(entry) = entry(id) {
            let _ = entry.delete_credential();
        }
    }

    fn read(&self, id: &str) -> Option<String> {
        let mut slots = self.slots.lock().ok()?;
        match slots.get(id) {
            Some(Slot::Kept(link)) => return Some(link.clone()),
            Some(Slot::Missing | Slot::Refused(_)) => return None,
            None => {}
        }
        let found = self.load(id);
        slots.insert(id.into(), found.clone().map_or(Slot::Missing, Slot::Kept));
        found
    }
    /// True once the credential store holds `link` for this add-on.
    fn write(&self, id: &str, link: &str) -> bool {
        let Ok(mut slots) = self.slots.lock() else {
            return false;
        };
        match slots.get(id) {
            Some(Slot::Kept(kept)) if kept == link => return true,
            Some(Slot::Refused(refused)) if refused == link => return false,
            _ => {}
        }
        let saved = self.save(id, link);
        if !saved {
            // Whatever older link is still there must not come back in place of this one.
            self.delete(id);
        }
        slots.insert(
            id.into(),
            if saved {
                Slot::Kept(link.into())
            } else {
                Slot::Refused(link.into())
            },
        );
        saved
    }
    fn forget(&self, id: &str) {
        self.delete(id);
        if let Ok(mut slots) = self.slots.lock() {
            slots.remove(id);
        }
    }

    /// Settings as the rest of the app uses them: every kept link back in its add-on. An add-on
    /// whose link cannot be read is marked, so it is skipped with a reason instead of asked at
    /// the wrong address.
    pub(super) fn fill(&self, prefs: &mut Value) {
        for addon in prefs["addons"].as_array_mut().into_iter().flatten() {
            if !flag(addon, "linkKept") {
                continue;
            }
            match self.read(strv(addon, "id")) {
                Some(link) => addon["url"] = json!(link),
                None => addon["linkMissing"] = json!(true),
            }
        }
    }

    /// Settings as they are stored: each link that carries a key moved to the credential store,
    /// and the entries of add-ons that are gone or no longer need one removed. `stored` is what
    /// settings held until now.
    pub(super) fn strip(&self, prefs: &Value, stored: Option<&Value>) -> Value {
        let mut next = prefs.clone();
        let mut live = HashSet::new();
        for addon in next["addons"].as_array_mut().into_iter().flatten() {
            let id = strv(addon, "id").to_string();
            let link = strv(addon, "url").to_string();
            if let Some(fields) = addon.as_object_mut() {
                fields.remove("linkMissing");
            }
            live.insert(id.clone());
            // Already in its stored form: the link is in the credential store, or was. An
            // add-on whose link could not be read comes through here until it is pasted again.
            if flag(addon, "linkKept") && site_only(&link) {
                continue;
            }
            let moved = !id.is_empty() && carries_key(&link) && self.write(&id, &link);
            match site(&link).filter(|_| moved) {
                Some(site) => {
                    addon["url"] = json!(site);
                    addon["linkKept"] = json!(true);
                }
                None => {
                    if let Some(fields) = addon.as_object_mut() {
                        fields.remove("linkKept");
                    }
                    if !carries_key(&link) {
                        live.remove(&id);
                    }
                }
            }
        }
        let before = stored.map_or(&Value::Null, |stored| &stored["addons"]);
        for addon in before.as_array().into_iter().flatten() {
            let id = strv(addon, "id");
            if flag(addon, "linkKept") && !live.contains(id) {
                self.forget(id);
            }
        }
        next
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;

    const PLAIN: &str = "https://catalog.example/manifest.json";
    const KEYED: &str = "https://addon.example/secret-key/manifest.json";

    fn prefs(addons: Value) -> Value {
        json!({"theme":"Dark","addons":addons})
    }

    #[test]
    fn only_a_link_with_more_than_the_site_in_it_counts_as_carrying_a_key() {
        for link in [
            KEYED,
            "https://addon.example/manifest.json?token=1",
            "https://addon.example/a/b/manifest.json",
        ] {
            assert!(carries_key(link), "{link}");
        }
        for link in [
            PLAIN,
            "http://127.0.0.1:7000/manifest.json",
            "not a link",
            "",
        ] {
            assert!(!carries_key(link), "{link}");
        }
    }

    #[test]
    fn a_link_with_a_key_leaves_settings_and_comes_back_when_they_are_read() {
        let links = Links::default();
        let wanted = prefs(json!([
            {"id":"catalog","name":"Catalog","url":PLAIN,"enabled":true},
            {"id":"keyed","name":"Keyed","url":KEYED,"enabled":true},
        ]));
        let stored = links.strip(&wanted, None);
        assert!(!stored.to_string().contains("secret-key"));
        assert_eq!(
            stored["addons"],
            json!([
                {"id":"catalog","name":"Catalog","url":PLAIN,"enabled":true},
                {"id":"keyed","name":"Keyed","url":"https://addon.example","enabled":true,"linkKept":true},
            ])
        );
        assert_eq!(stored["theme"], "Dark");

        let mut read = stored.clone();
        links.fill(&mut read);
        assert_eq!(strv(&read["addons"][1], "url"), KEYED);
        assert_eq!(link(&read["addons"][1]).unwrap(), KEYED);
        assert_eq!(place(&read["addons"][1]), Some("kept"));
        assert_eq!(place(&read["addons"][0]), None);
        // Saving what was read changes nothing and never writes the link down.
        assert_eq!(links.strip(&read, Some(&stored)), stored);
        // Saving the stored form itself, as a restore does, leaves it alone too.
        assert_eq!(links.strip(&stored, Some(&stored)), stored);
    }

    #[test]
    fn a_new_start_reads_the_link_from_the_store_once() {
        let first = Links::default();
        let stored = first.strip(
            &prefs(json!([{"id":"keyed","url":KEYED,"enabled":true}])),
            None,
        );
        let again = Links::default();
        *again.store.lock().unwrap() = first.store.lock().unwrap().clone();
        let mut read = stored.clone();
        again.fill(&mut read);
        assert_eq!(strv(&read["addons"][0], "url"), KEYED);
        // The copy in memory answers from here on.
        again.store.lock().unwrap().clear();
        let mut later = stored.clone();
        again.fill(&mut later);
        assert_eq!(strv(&later["addons"][0], "url"), KEYED);
    }

    #[test]
    fn a_link_that_cannot_be_read_marks_the_addon_and_is_not_written_back() {
        let first = Links::default();
        let stored = first.strip(
            &prefs(json!([{"id":"keyed","url":KEYED,"enabled":true}])),
            None,
        );
        let empty = Links::default();
        let mut read = stored.clone();
        empty.fill(&mut read);
        assert_eq!(read["addons"][0]["linkMissing"], true);
        assert_eq!(link(&read["addons"][0]).unwrap_err(), UNREADABLE);
        assert_eq!(place(&read["addons"][0]), Some("missing"));
        // Another setting is saved meanwhile: the add-on stays as it was stored.
        read["theme"] = json!("Light");
        let saved = empty.strip(&read, Some(&stored));
        assert_eq!(saved["addons"], stored["addons"]);
        assert_eq!(saved["theme"], "Light");
        // Pasting the link again repairs it.
        read["addons"][0]["url"] = json!(KEYED);
        let repaired = empty.strip(&read, Some(&saved));
        assert!(!repaired.to_string().contains("secret-key"));
        let mut read = repaired.clone();
        empty.fill(&mut read);
        assert_eq!(link(&read["addons"][0]).unwrap(), KEYED);
    }

    #[test]
    fn a_link_the_store_refuses_stays_in_settings_and_is_not_offered_again() {
        let links = Links::default();
        links.refuse.store(true, Ordering::SeqCst);
        let wanted = prefs(json!([{"id":"keyed","url":KEYED,"enabled":true}]));
        let stored = links.strip(&wanted, None);
        assert_eq!(stored, wanted);
        assert_eq!(place(&stored["addons"][0]), Some("settings"));
        let mut read = stored.clone();
        links.fill(&mut read);
        assert_eq!(link(&read["addons"][0]).unwrap(), KEYED);
        // The store works again, but the same link is not offered twice in one run.
        links.refuse.store(false, Ordering::SeqCst);
        assert_eq!(links.strip(&read, Some(&stored)), wanted);
        assert!(links.store.lock().unwrap().is_empty());
    }

    #[test]
    fn removing_an_addon_or_replacing_its_link_clears_what_the_store_held() {
        let links = Links::default();
        let stored = links.strip(
            &prefs(json!([
                {"id":"one","url":KEYED,"enabled":true},
                {"id":"two","url":"https://other.example/key-two/manifest.json","enabled":true},
            ])),
            None,
        );
        assert_eq!(links.store.lock().unwrap().len(), 2);
        // "one" gets a link with no key in it; "two" is removed.
        let mut read = stored.clone();
        links.fill(&mut read);
        read["addons"] = json!([{"id":"one","url":PLAIN,"enabled":true,"linkKept":true}]);
        let next = links.strip(&read, Some(&stored));
        assert_eq!(
            next["addons"],
            json!([{"id":"one","url":PLAIN,"enabled":true}])
        );
        assert!(links.store.lock().unwrap().is_empty());

        // A replaced link takes the place of the old one in the store.
        let stored = links.strip(
            &prefs(json!([{"id":"one","url":KEYED,"enabled":true}])),
            Some(&next),
        );
        let mut read = stored.clone();
        links.fill(&mut read);
        read["addons"][0]["url"] = json!("https://addon.example/new-key/manifest.json");
        let replaced = links.strip(&read, Some(&stored));
        assert!(!replaced.to_string().contains("new-key"));
        assert_eq!(
            links.store.lock().unwrap().get("one").unwrap(),
            "https://addon.example/new-key/manifest.json"
        );
    }
}
