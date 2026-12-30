//! One search while its origins answer, and the report made from it at any moment.
//!
//! Every origin that will be asked has a line from the start. An answer replaces the origin's
//! line and its rows, so the report can be read before the last origin has answered and reads
//! the same way once it has.

use crate::{flag, judge, memory, strv};
use serde_json::{json, Value};

/// A debrid account downloads; it does not search. Shown wherever a search has nothing to ask.
pub const NO_SOURCE: &str =
    "No source is set up to search. Add a stream add-on or an indexer in Settings.";
/// The kind of the user's own debrid library. It is not a source the user set up, so it is
/// never counted as one, and it has a line only when it holds the title.
pub const LIBRARY: &str = "library";
const SEARCHING: &str = "searching";

/// What one origin said: its rows, and its line in the report.
pub struct Answer {
    pub rows: Vec<Value>,
    pub line: Value,
}

#[derive(Default)]
pub struct Board {
    rows: Vec<Value>,
    lines: Vec<Value>,
    warnings: Vec<String>,
    /// Releases that miss what was asked for are shown and marked instead of left out.
    lenient: bool,
    /// Only releases the debrid account already holds are offered.
    cached_only: bool,
    /// What the debrid account already holds is listed before a better copy it does not.
    cached_first: bool,
}

fn plural(count: usize) -> &'static str {
    if count == 1 {
        ""
    } else {
        "s"
    }
}

fn names(lines: &[&str]) -> String {
    match lines {
        [] => String::new(),
        [one] => one.to_string(),
        [first, second] => format!("{first} and {second}"),
        [first, second, third] => format!("{first}, {second} and {third}"),
        [first, second, rest @ ..] => format!("{first}, {second} and {} more", rest.len()),
    }
}

/// Notes on a failed origin's line that what it listed before is shown in its place. Why it
/// failed stays in `message` on its own: that is what is kept as the origin's last error.
pub fn stand_in(line: &mut Value, rows: usize, at: i64, now: i64) {
    line["remembered"] = json!(rows);
    line["rememberedAt"] = json!(at);
    line["standIn"] = json!(format!("Showing what it listed {}.", memory::age(at, now)));
}

impl Board {
    pub fn new(lenient: bool, cached_only: bool, cached_first: bool) -> Self {
        Board {
            lenient,
            cached_only,
            cached_first,
            ..Board::default()
        }
    }

    /// Adds the line of an origin that is about to be asked.
    pub fn expect(&mut self, id: &str, kind: &str, name: &str) {
        self.lines.push(json!({"id":id,"kind":kind,"name":name,"status":SEARCHING,"received":0,"accepted":0,"rejected":{},"message":"Asking…"}));
    }

    /// Shows what an origin listed the last time, while it is asked again.
    pub fn show_remembered(&mut self, id: &str, rows: Vec<Value>, at: i64, now: i64) {
        let Some(line) = self.lines.iter_mut().find(|line| strv(line, "id") == id) else {
            return;
        };
        line["remembered"] = json!(rows.len());
        line["rememberedAt"] = json!(at);
        line["message"] = json!(format!("Listed {}. Asking again…", memory::age(at, now)));
        self.rows.extend(rows);
    }

    /// Takes an origin's answer in place of whatever was shown for it.
    pub fn accept(&mut self, answer: Answer) {
        let id = strv(&answer.line, "id").to_string();
        self.rows.retain(|row| strv(&row["origin"], "id") != id);
        self.rows.extend(answer.rows);
        match self.lines.iter_mut().find(|line| strv(line, "id") == id) {
            Some(line) => *line = answer.line,
            None if strv(&answer.line, "kind") == LIBRARY => self.lines.insert(0, answer.line),
            None => self.lines.push(answer.line),
        }
    }

    /// Takes away the line and rows of an origin that turned out to have nothing to say.
    pub fn withdraw(&mut self, id: &str) {
        self.rows.retain(|row| strv(&row["origin"], "id") != id);
        self.lines.retain(|line| strv(line, "id") != id);
    }

    pub fn warn(&mut self, warning: String) {
        if !self.warnings.contains(&warning) {
            self.warnings.push(warning);
        }
    }

    /// Whether an origin has still to answer.
    pub fn pending(&self) -> bool {
        self.lines
            .iter()
            .any(|line| strv(line, "status") == SEARCHING)
    }

    /// Whether a source the user set up has still to answer.
    pub fn waiting_for_sources(&self) -> bool {
        self.lines
            .iter()
            .any(|line| strv(line, "status") == SEARCHING && strv(line, "kind") != LIBRARY)
    }

    pub fn cached_only(&self) -> bool {
        self.cached_only
    }

    pub fn rows(&self) -> &[Value] {
        &self.rows
    }

    pub fn rows_mut(&mut self) -> &mut [Value] {
        &mut self.rows
    }

    /// The origins' lines, in the order the origins were set up.
    pub fn lines(&self) -> &[Value] {
        &self.lines
    }

    pub fn warnings(&self) -> &[String] {
        &self.warnings
    }

    /// Where an origin's rows go among equally good ones: the library, then indexers, then
    /// add-ons, each in the order they were set up.
    fn place(&self, row: &Value) -> (bool, bool, usize) {
        let origin = &row["origin"];
        (
            strv(origin, "kind") != LIBRARY,
            strv(origin, "kind") == "addon",
            self.lines
                .iter()
                .position(|line| line["id"] == origin["id"])
                .unwrap_or(usize::MAX),
        )
    }

    /// The report as it stands. While an origin has not answered it is `partial`, its state is
    /// `searching` and `pending` names who is still being asked.
    pub fn report(&self, request_id: &str, started: i64, now: i64) -> Value {
        let mut lines = self.lines.clone();
        let mut rows = self.rows.clone();
        // Outside a lenient search only what fits is offered; the origin's counts say what was left out.
        rows.retain(|row| {
            let reason = if self.cached_only && !flag(row, "cached") {
                "not ready on your debrid account"
            } else if !self.lenient && row["fits"] == json!(false) {
                "no one is sharing it right now"
            } else {
                return true;
            };
            let origin = &row["origin"]["id"];
            if let Some(line) = lines.iter_mut().find(|line| &line["id"] == origin) {
                let shown = if line["remembered"].is_u64() {
                    "remembered"
                } else {
                    "accepted"
                };
                line[shown] = json!(line[shown].as_u64().unwrap_or(1).saturating_sub(1));
                line["rejected"][reason] =
                    json!(line["rejected"][reason].as_u64().unwrap_or(0) + 1);
            }
            false
        });
        rows.sort_by_key(|row| self.place(row));
        judge::rank(&mut rows, self.cached_first);
        let count = |status: &str| {
            lines
                .iter()
                .filter(|line| strv(line, "status") == status && strv(line, "kind") != LIBRARY)
                .count()
        };
        let (capable, failed) = (count("searched"), count("failed"));
        // The sources the user set up are named first, and the library as part of a sentence.
        let mut pending: Vec<&str> = lines
            .iter()
            .filter(|line| strv(line, "status") == SEARCHING && strv(line, "kind") != LIBRARY)
            .map(|line| strv(line, "name"))
            .collect();
        if lines
            .iter()
            .any(|line| strv(line, "status") == SEARCHING && strv(line, "kind") == LIBRARY)
        {
            pending.push("your TorBox library");
        }
        let usable = rows.iter().filter(|row| !flag(row, "blocked")).count();
        let found = format!("{usable} release{}", plural(usable));
        let (state, summary) = if !pending.is_empty() {
            (
                SEARCHING,
                if usable == 0 {
                    format!("Asking {}…", names(&pending))
                } else {
                    format!("{found} so far. Still asking {}.", names(&pending))
                },
            )
        } else if capable == 0 && failed == 0 && usable == 0 {
            ("missing_provider", NO_SOURCE.to_string())
        } else if usable == 0 && failed > 0 {
            (
                "error",
                "The search failed. See below which source did not answer, then try again.".into(),
            )
        } else if usable == 0 {
            (
                "empty",
                match judge::why_nothing(&[&json!({ "providers": lines })]) {
                    Some(why) => format!("Nothing usable was found. Left out: {why}."),
                    None => "Nothing was found for this title yet.".into(),
                },
            )
        } else {
            ("matches", format!("{found} found."))
        };
        let mut report = json!({"requestId":request_id,"startedAt":started,"finishedAt":now,"state":state,"summary":summary,"sources":rows,"providers":lines,"warnings":self.warnings});
        if !pending.is_empty() {
            report["partial"] = json!(true);
            report["pending"] = json!(pending);
            report["finishedAt"] = Value::Null;
        }
        report
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, origin: &str, kind: &str, score: i64) -> Value {
        json!({"id":id,"origin":{"id":origin,"kind":kind},"score":score,"cached":false,"fits":true})
    }

    fn line(id: &str, kind: &str, status: &str, accepted: usize) -> Value {
        json!({"id":id,"kind":kind,"name":id.to_uppercase(),"status":status,"received":accepted,"accepted":accepted,"rejected":{},"message":"The add-on did not answer in time"})
    }

    fn board() -> Board {
        let mut board = Board::default();
        board.expect("a1", "addon", "A1");
        board.expect("i1", "indexer", "I1");
        board
    }

    #[test]
    fn a_search_is_partial_until_the_last_origin_has_answered() {
        let mut board = board();
        let report = board.report("r", 1, 2);
        assert_eq!(
            (report["state"].clone(), report["partial"].clone()),
            (json!("searching"), json!(true))
        );
        assert_eq!(report["summary"], "Asking A1 and I1…");
        assert_eq!(report["finishedAt"], Value::Null);
        board.accept(Answer {
            rows: vec![row("x", "i1", "indexer", 5)],
            line: line("i1", "indexer", "searched", 1),
        });
        let report = board.report("r", 1, 2);
        assert_eq!(report["summary"], "1 release so far. Still asking A1.");
        assert_eq!(report["pending"], json!(["A1"]));
        assert_eq!(report["sources"][0]["id"], "x");
        board.accept(Answer {
            rows: vec![row("y", "a1", "addon", 9), row("z", "a1", "addon", 5)],
            line: line("a1", "addon", "searched", 2),
        });
        let report = board.report("r", 1, 2);
        assert_eq!(
            (report["state"].clone(), report["summary"].clone()),
            (json!("matches"), json!("3 releases found."))
        );
        assert!(report.get("partial").is_none());
        assert_eq!(report["finishedAt"], 2);
        // The better copy first; between equals the indexer's before the add-on's.
        let order: Vec<&str> = report["sources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["id"].as_str().unwrap())
            .collect();
        assert_eq!(order, ["y", "x", "z"]);
        // Lines stay in the order the origins were set up, whoever answered first.
        assert_eq!(report["providers"][0]["id"], "a1");
    }

    #[test]
    fn what_was_remembered_is_shown_until_the_origin_answers_again() {
        let mut board = board();
        board.show_remembered("a1", vec![row("old", "a1", "addon", 5)], 1_000, 7_201_000);
        let report = board.report("r", 1, 2);
        assert_eq!(report["sources"][0]["id"], "old");
        assert_eq!(
            report["providers"][0]["message"],
            "Listed 2 hours ago. Asking again…"
        );
        assert_eq!(report["providers"][0]["remembered"], 1);
        board.accept(Answer {
            rows: vec![row("new", "a1", "addon", 5)],
            line: line("a1", "addon", "searched", 1),
        });
        let report = board.report("r", 1, 2);
        assert_eq!(report["sources"].as_array().unwrap().len(), 1);
        assert_eq!(report["sources"][0]["id"], "new");
        assert!(report["providers"][0].get("remembered").is_none());
    }

    #[test]
    fn a_failed_origin_can_be_stood_in_for_and_still_counts_as_failed() {
        let mut board = board();
        let mut failed = line("a1", "addon", "failed", 0);
        stand_in(&mut failed, 1, 1_000, 61_000);
        assert_eq!(failed["message"], "The add-on did not answer in time");
        assert_eq!(failed["standIn"], "Showing what it listed 1 minute ago.");
        board.accept(Answer {
            rows: vec![row("old", "a1", "addon", 5)],
            line: failed,
        });
        board.accept(Answer {
            rows: vec![],
            line: line("i1", "indexer", "searched", 0),
        });
        let report = board.report("r", 1, 2);
        assert_eq!(report["state"], "matches");
        assert_eq!(report["providers"][0]["status"], "failed");
        assert_eq!(report["providers"][0]["accepted"], 0);
    }

    #[test]
    fn the_library_is_listed_first_and_is_never_a_source_that_was_set_up() {
        let mut board = Board::default();
        assert_eq!(board.report("r", 1, 2)["state"], "missing_provider");
        board.accept(Answer {
            rows: vec![row("mine", LIBRARY, LIBRARY, 1)],
            line: line(LIBRARY, LIBRARY, "searched", 1),
        });
        // Nothing is set up to search, yet the title is already in the account.
        assert_eq!(board.report("r", 1, 2)["state"], "matches");
        // While it is asked it is waited for like any origin, and leaves no line when empty.
        let mut board = Board::default();
        board.expect(LIBRARY, LIBRARY, "TorBox library");
        assert!(!board.waiting_for_sources());
        assert_eq!(
            board.report("r", 1, 2)["summary"],
            "Asking your TorBox library…"
        );
        board.withdraw(LIBRARY);
        let report = board.report("r", 1, 2);
        assert_eq!(report["state"], "missing_provider");
        assert!(report["providers"].as_array().unwrap().is_empty());
        let mut board = self::board();
        board.accept(Answer {
            rows: vec![row("mine", LIBRARY, LIBRARY, 1)],
            line: line(LIBRARY, LIBRARY, "searched", 1),
        });
        board.accept(Answer {
            rows: vec![row("x", "i1", "indexer", 1)],
            line: line("i1", "indexer", "searched", 1),
        });
        board.accept(Answer {
            rows: vec![],
            line: line("a1", "addon", "failed", 0),
        });
        let report = board.report("r", 1, 2);
        assert_eq!(report["providers"][0]["id"], LIBRARY);
        assert_eq!(report["sources"][0]["id"], "mine");
    }

    #[test]
    fn what_is_left_out_is_counted_on_its_origins_line() {
        let mut board = board();
        board.cached_only = true;
        let mut ready = row("ready", "a1", "addon", 1);
        ready["cached"] = json!(true);
        board.accept(Answer {
            rows: vec![ready, row("not", "a1", "addon", 9)],
            line: line("a1", "addon", "searched", 2),
        });
        board.accept(Answer {
            rows: vec![],
            line: line("i1", "indexer", "failed", 0),
        });
        let report = board.report("r", 1, 2);
        assert_eq!(report["sources"].as_array().unwrap().len(), 1);
        assert_eq!(report["providers"][0]["accepted"], 1);
        assert_eq!(
            report["providers"][0]["rejected"]["not ready on your debrid account"],
            1
        );
        board.accept(Answer {
            rows: vec![],
            line: line("a1", "addon", "searched", 0),
        });
        assert_eq!(board.report("r", 1, 2)["state"], "error");
    }
}
