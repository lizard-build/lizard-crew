//! The chat list every app shows (the `chatList` frame): one list, kept here, so the Mac app and
//! a phone list the same chats, under the same names, in the same order.
//!
//! Each app used to keep its own list and learn the others' chats from events (cloudSessions):
//! an event it missed (asleep, an older host, a name given or a chat removed elsewhere) left the
//! lists apart for good. Now the host sends its whole list whenever it changes, and each app
//! makes its own list match it (Web/bot/worker.js, Web/pwa/chat-sync.inc.js).
//!
//! What is listed: the conversations on disk (transcript::past_chats), and the ones that moved
//! since. Kept in state/chat-book.json: the names the user gave chats, the chats the user
//! removed (a removed chat used again later comes back) and the marks the user put on them (Mark).
//! `tab` is the chat (the panel's id) that holds the conversation on this host now: an app opens
//! the conversation under that id, so every app shows one chat with the same events instead of a
//! copy each.

use crate::util::{read_json, write_private};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

/// The most chats a list carries.
const LIST_MAX: usize = 500;
/// Removed chats remembered (the oldest go first).
const REMOVED_MAX: usize = 5000;

/// What the user said of a chat: out of the way until it has news. Done goes with the next turn,
/// a snooze with its time, a question or an error, both with the user's next words.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mark {
    Done(u64),
    /// Until when.
    Snoozed(u64),
    /// Its snooze ended and nobody has looked since.
    Back(u64),
}

impl Mark {
    fn from(v: &Value) -> Option<Mark> {
        let at = v.get(1)?.as_u64()?;
        Some(match v.get(0)?.as_str()? { "done" => Mark::Done(at), "snoozed" => Mark::Snoozed(at), "back" => Mark::Back(at), _ => return None })
    }

    /// Its name in the saved file and in a chat's line, and its time.
    fn parts(self) -> (&'static str, u64) {
        match self { Mark::Done(at) => ("done", at), Mark::Snoozed(at) => ("snoozed", at), Mark::Back(at) => ("back", at) }
    }
}

/// A chat whose agent has nothing left of its plan: its last turn ended on that. It goes with the
/// chat's next turn.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Stop {
    pub agent: String,
    /// The limit's name as Claude gives it (`five_hour`, `seven_day_opus`), when it said one.
    pub window: Option<String>,
    /// When it is over, when anyone knows.
    pub until: Option<u64>,
    /// The chat goes on by itself then (limit_stop.rs), as `start` says.
    pub at: Option<u64>,
    pub start: Value,
    /// How many times in a row it went on by itself and met the limit again.
    pub tries: u8,
    /// The account that ran out, another one with something left { id, name }, and whether the chat
    /// goes on with that one now (switch.rs).
    pub account: String,
    pub next: Value,
    pub with: bool,
}

/// The pull request a chat looks after (pull_watch.rs), and what of it the chat was told.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Watch {
    pub repo: String,
    pub number: u64,
    pub since: u64,
    /// The first look is done: what comes now is new.
    pub first: bool,
    /// The commits whose failed checks, whose conflicts and whose passed checks were told.
    pub red: String,
    pub clash: String,
    pub green: String,
    /// The newest comment that was told.
    pub seen_at: u64,
    /// When the chat's last turn ended, and when the user last wrote in it.
    pub turn_at: u64,
    pub asked_at: u64,
    pub news_at: u64,
    /// When the host looks next, and when the computer wakes for it.
    pub next: u64,
    pub due: u64,
    /// Looks without news, prompts in a row, looks without an answer.
    pub calm: u8,
    pub turns: u8,
    pub misses: u8,
    /// What opens the chat again.
    pub start: Value,
}

pub struct Book {
    path: PathBuf,
    /// By session id: { agent, sessionId, cwd, title, updatedAt }.
    chats: HashMap<String, Value>,
    /// Names the user gave chats, by session id.
    names: HashMap<String, String>,
    /// Chats the user removed, by session id: when.
    removed: HashMap<String, u64>,
    /// The marks the user put on chats, by session id.
    marks: HashMap<String, Mark>,
    /// Chats that stopped at their plan's limit, by session id.
    stops: HashMap<String, Stop>,
    /// Chats that look after a pull request, by session id.
    watches: HashMap<String, Watch>,
    /// Conversations a chat left for a new one, old session id to new (Book::replace).
    moved: HashMap<String, (String, u64)>,
    /// Whose each ChatGPT conversation is, by the account's id (logins.rs). Nothing here: the first
    /// account's. And the first account, and the one in use with its name.
    owners: HashMap<String, String>,
    codex: (Option<String>, Option<(String, String)>),
    /// The conversation each of these goes on from, with another agent (Book::take_over):
    /// { agent, sessionId, cwd, title, ask, at }.
    from: HashMap<String, Value>,
    /// Conversations an agent started itself (transcript::is_own_run): no list shows them, and the
    /// apps hear they are removed, since an app may have listed one before.
    own: HashSet<String>,
    /// The disk has been read once (until then the list holds only what moved since the start).
    pub loaded: bool,
    /// Conversations whose line in the list changed since the apps were last told.
    changed: HashSet<String>,
}

fn u(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

impl Book {
    pub fn open(path: PathBuf) -> Book {
        let saved = read_json(&path);
        let names = saved.get("names").and_then(Value::as_object)
            .map(|m| m.iter().filter_map(|(k, v)| v.as_str().map(|t| (k.clone(), t.to_owned()))).collect())
            .unwrap_or_default();
        let removed = saved.get("removed").and_then(Value::as_object)
            .map(|m| m.iter().filter_map(|(k, v)| v.as_u64().map(|t| (k.clone(), t))).collect())
            .unwrap_or_default();
        let marks = saved.get("marks").and_then(Value::as_object)
            .map(|m| m.iter().filter_map(|(k, v)| Some((k.clone(), Mark::from(v)?))).collect())
            .unwrap_or_default();
        let moved = saved.get("moved").and_then(Value::as_object)
            .map(|m| m.iter().filter_map(|(k, v)| Some((k.clone(), (v.get(0)?.as_str()?.to_owned(), v.get(1)?.as_u64()?)))).collect())
            .unwrap_or_default();
        let from = saved.get("from").and_then(Value::as_object).map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
        let stops = saved.get("stops").cloned().and_then(|s| serde_json::from_value(s).ok()).unwrap_or_default();
        let watches = saved.get("watches").cloned().and_then(|s| serde_json::from_value(s).ok()).unwrap_or_default();
        let owners = saved.get("owners").cloned().and_then(|s| serde_json::from_value(s).ok()).unwrap_or_default();
        Book { path, chats: HashMap::new(), names, removed, marks, stops, watches, owners, codex: (None, None), moved, from, own: HashSet::new(), loaded: false, changed: HashSet::new() }
    }

    fn save(&self) {
        let moved: HashMap<&String, Value> = self.moved.iter().map(|(k, (to, at))| (k, json!([to, at]))).collect();
        let marks: HashMap<&String, Value> = self.marks.iter().map(|(k, m)| (k, json!(m.parts()))).collect();
        let body = json!({ "names": self.names, "removed": self.removed, "marks": marks, "stops": self.stops, "watches": self.watches, "owners": self.owners, "moved": moved, "from": self.from });
        let _ = write_private(&self.path, body.to_string().as_bytes());
    }

    /// The conversations on disk (transcript::past_chats): a newer time seen live stays.
    pub fn load(&mut self, past: Vec<Value>) {
        for c in past {
            if !crate::transcript::is_own_run(&c) { self.touch(c); continue; }
            let Some(sid) = c["sessionId"].as_str() else { continue };
            // One the user talks to here now is a chat.
            if !self.chats.contains_key(sid) && self.own.insert(sid.to_owned()) { self.changed.insert(sid.to_owned()); }
        }
        self.loaded = true;
    }

    /// The conversation's line changed elsewhere (another chat holds it now).
    pub fn mark(&mut self, sid: &str) {
        self.changed.insert(sid.to_owned());
    }

    /// A conversation moved (a prompt went out, a reply landed) or was found on disk.
    pub fn touch(&mut self, entry: Value) {
        let Some(sid) = entry.get("sessionId").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned) else { return };
        // A bot's conversations are the bot's: no list has them.
        if entry.get("cwd").and_then(Value::as_str).is_some_and(crate::bots::is_home) { return; }
        // A conversation a chat left: its file holds nothing more (or is gone).
        if self.moved.contains_key(&sid) { return; }
        self.own.remove(&sid);
        let at = u(&entry, "updatedAt");
        let keep = |e: &Value| json!({ "agent": e.get("agent").cloned().unwrap_or(json!("claude")), "sessionId": sid,
            "cwd": e.get("cwd").cloned().unwrap_or(Value::Null), "title": e.get("title").cloned().unwrap_or(json!("")), "updatedAt": u(e, "updatedAt") });
        match self.chats.get_mut(&sid) {
            Some(old) if u(old, "updatedAt") >= at => {
                // Older news: only what the list lacked (a title the first look missed).
                if old.get("title").and_then(Value::as_str).unwrap_or("").is_empty() {
                    if let Some(t) = entry.get("title").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                        old["title"] = json!(t);
                        self.changed.insert(sid.to_owned());
                    }
                }
            }
            Some(old) => {
                // The title is the conversation's first words: a chat resumed in a new claude
                // reports its newest prompt, which must not rename it.
                let title = old.get("title").cloned().filter(|t| !t.as_str().unwrap_or("").is_empty());
                *old = keep(&entry);
                if let Some(t) = title { old["title"] = t; }
                self.changed.insert(sid.to_owned());
            }
            None => {
                self.chats.insert(sid.clone(), keep(&entry));
                self.changed.insert(sid.to_owned());
            }
        }
    }

    /// A name the user gave the chat (empty: the chat's own first words again).
    pub fn rename(&mut self, sid: &str, title: &str) {
        let title: String = title.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
        if sid.is_empty() { return; }
        let sid = sid.to_owned();
        if title.is_empty() { self.names.remove(&sid); } else { self.names.insert(sid.clone(), title); }
        self.save();
        self.changed.insert(sid.to_owned());
    }

    /// Puts a mark on the chat, or takes the one it has (None).
    pub fn set_mark(&mut self, sid: &str, mark: Option<Mark>) {
        if sid.is_empty() || self.marks.get(sid).copied() == mark { return; }
        match mark {
            Some(m) => { self.marks.insert(sid.to_owned(), m); }
            None => { self.marks.remove(sid); }
        }
        if self.marks.len() > REMOVED_MAX {
            // A snooze still has its time to come: the oldest of the others go.
            let mut by_age: Vec<(String, u64)> = self.marks.iter().filter(|(_, m)| !matches!(m, Mark::Snoozed(_))).map(|(k, m)| (k.clone(), m.parts().1)).collect();
            by_age.sort_by_key(|(_, at)| *at);
            for (k, _) in by_age.into_iter().take(self.marks.len() - REMOVED_MAX) { self.marks.remove(&k); }
        }
        self.save();
        self.changed.insert(sid.to_owned());
    }

    /// The chat began a turn by itself: it is not done. A snooze holds: its work goes on.
    pub fn works(&mut self, sid: &str) {
        if matches!(self.marks.get(sid), Some(Mark::Done(_) | Mark::Back(_))) { self.set_mark(sid, None); }
    }

    /// The chat asks something or failed: a snooze ends. Its state says the rest.
    pub fn calls(&mut self, sid: &str) {
        if matches!(self.marks.get(sid), Some(Mark::Snoozed(_))) { self.set_mark(sid, None); }
    }

    /// The chat's last turn ended at the plan's limit, or (None) that is over.
    pub fn set_stop(&mut self, sid: &str, stop: Option<Stop>) {
        if sid.is_empty() || self.stops.get(sid) == stop.as_ref() { return; }
        match stop {
            Some(s) => { self.stops.insert(sid.to_owned(), s); }
            None => { self.stops.remove(sid); }
        }
        self.save();
        self.changed.insert(sid.to_owned());
    }

    pub fn stop(&self, sid: &str) -> Option<&Stop> {
        self.stops.get(sid)
    }
    pub fn stops(&self) -> impl Iterator<Item = (&String, &Stop)> {
        self.stops.iter().filter(|(sid, _)| !self.chats.get(*sid).is_some_and(|c| self.is_removed(sid, u(c, "updatedAt"))))
    }

    /// The chat looks after this pull request, or (None) no longer.
    pub fn set_watch(&mut self, sid: &str, watch: Option<Watch>) {
        if sid.is_empty() || self.watches.get(sid) == watch.as_ref() { return; }
        let told = |w: Option<&Watch>| w.map(|w| (w.repo.clone(), w.number));
        if told(self.watches.get(sid)) != told(watch.as_ref()) { self.changed.insert(sid.to_owned()); }
        match watch {
            Some(w) => { self.watches.insert(sid.to_owned(), w); }
            None => { self.watches.remove(sid); }
        }
        self.save();
    }
    pub fn watch(&self, sid: &str) -> Option<&Watch> {
        self.watches.get(sid)
    }
    pub fn watches(&self) -> impl Iterator<Item = (&String, &Watch)> {
        self.watches.iter().filter(|(sid, _)| !self.chats.get(*sid).is_some_and(|c| self.is_removed(sid, u(c, "updatedAt"))))
    }

    /// The first ChatGPT account here, and the one in use: its id and name.
    pub fn set_codex(&mut self, first: Option<String>, here: Option<(String, String)>) {
        if self.codex == (first.clone(), here.clone()) { return; }
        self.codex = (first, here);
        self.changed.extend(self.chats.iter().filter(|(_, c)| c["agent"] == "codex").map(|(sid, _)| sid.clone()));
    }
    /// A ChatGPT conversation is the account's that it began with, for good: opening it with another
    /// one in use does not make it theirs.
    pub fn set_owner(&mut self, sid: &str, account: &str) {
        if sid.is_empty() || self.owners.contains_key(sid) { return; }
        self.owners.insert(sid.to_owned(), account.to_owned());
        self.save();
        self.changed.insert(sid.to_owned());
    }
    fn owner(&self, sid: &str) -> Option<&str> {
        self.owners.get(sid).or(self.codex.0.as_ref()).map(String::as_str)
    }
    /// The name of the account in use, when this ChatGPT conversation is another one's.
    pub fn other_account(&self, sid: &str) -> Option<&str> {
        if self.chats.get(sid).is_some_and(|c| c["agent"] != "codex") { return None; }
        let (id, name) = self.codex.1.as_ref()?;
        self.owner(sid).filter(|o| o != id).map(|_| name.as_str())
    }

    /// When the next snooze ends.
    pub fn next_back(&self) -> Option<u64> {
        self.marks.values().filter_map(|m| match m { Mark::Snoozed(until) => Some(*until), _ => None }).min()
    }

    /// Ends the snoozes whose time has come, and returns those chats: session id and title.
    pub fn wake(&mut self, now: u64) -> Vec<(String, String)> {
        let due: Vec<String> = self.marks.iter().filter(|(_, m)| matches!(m, Mark::Snoozed(until) if *until <= now)).map(|(k, _)| k.clone()).collect();
        due.into_iter().filter_map(|sid| {
            self.set_mark(&sid, Some(Mark::Back(now)));
            self.chats.get(&sid).filter(|c| !self.is_removed(&sid, u(c, "updatedAt")))?;
            let title = self.title(&sid);
            Some((sid, title))
        }).collect()
    }

    /// What the list calls a chat; empty when it has no name.
    pub fn title(&self, sid: &str) -> String {
        self.names.get(sid).cloned().unwrap_or_else(|| self.chats.get(sid).and_then(|c| c["title"].as_str()).unwrap_or("").to_owned())
    }

    /// A chat left conversation `old` for `new` (an edit of its first prompt starts a new one,
    /// as does a --resume claude can't read): `old` leaves every list, and an app that holds it
    /// (open, or in its history) takes `new` in its place, under the name the user gave it.
    /// Without this the old one stayed in each app's list as a second chat with the same words.
    pub fn replace(&mut self, old: &str, new: &str) {
        if old.is_empty() || new.is_empty() || old == new { return; }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        self.moved.remove(new);
        self.moved.insert(old.to_owned(), (new.to_owned(), now));
        if self.moved.len() > REMOVED_MAX {
            let mut by_age: Vec<(String, u64)> = self.moved.iter().map(|(k, (_, at))| (k.clone(), *at)).collect();
            by_age.sort_by_key(|(_, at)| *at);
            for (k, _) in by_age.into_iter().take(self.moved.len() - REMOVED_MAX) {
                self.moved.remove(&k);
            }
        }
        if let Some(name) = self.names.remove(old) {
            self.names.entry(new.to_owned()).or_insert(name);
        }
        if let Some(mark) = self.marks.remove(old) {
            self.marks.entry(new.to_owned()).or_insert(mark);
        }
        if let Some(stop) = self.stops.remove(old) {
            self.stops.entry(new.to_owned()).or_insert(stop);
        }
        if let Some(watch) = self.watches.remove(old) {
            self.watches.entry(new.to_owned()).or_insert(watch);
        }
        if let Some(from) = self.from.remove(old) {
            self.from.entry(new.to_owned()).or_insert(from);
        }
        if let Some(mut c) = self.chats.remove(old) {
            if !self.chats.contains_key(new) {
                c["sessionId"] = json!(new);
                self.chats.insert(new.to_owned(), c);
            }
        }
        self.save();
        self.changed.insert(old.to_owned());
        self.changed.insert(new.to_owned());
    }

    /// The chat went on in `new` with another agent (handoff.rs): as `replace`, and `new` keeps
    /// what it goes on from, so its history has the older conversation above it. `from` names that
    /// one (agent, sessionId, cwd) and has the user's first message (`ask`); `agent` runs `new`.
    pub fn take_over(&mut self, new: &str, agent: &str, mut from: Value) {
        let old = from["sessionId"].as_str().unwrap_or("").to_owned();
        if old.is_empty() || new.is_empty() || old == new { return; }
        // The chat's name when the user gave it none: its first words, which `new` does not have.
        let title = self.from.get(&old).and_then(|f| f["title"].as_str()).map(str::to_owned)
            .or_else(|| self.chats.get(&old).and_then(|c| c["title"].as_str()).filter(|t| !t.is_empty()).map(str::to_owned));
        if let Some(t) = title { from["title"] = json!(t); }
        from["at"] = json!(crate::util::now_ms());
        // The limit was the old agent's.
        self.stops.remove(&old);
        // What `old` went on from stays its own.
        let before = self.from.remove(&old);
        self.replace(&old, new);
        // ChatGPT's conversation is not listed yet: the line is the old one's, and an app that reads
        // it would go back to the old agent.
        if let Some(c) = self.chats.get_mut(new) { c["agent"] = json!(agent); }
        if let Some(b) = before { self.from.insert(old, b); }
        self.from.insert(new.to_owned(), from);
        if self.from.len() > REMOVED_MAX {
            let mut by_age: Vec<(String, u64)> = self.from.iter().map(|(k, f)| (k.clone(), u(f, "at"))).collect();
            by_age.sort_by_key(|(_, at)| *at);
            for (k, _) in by_age.into_iter().take(self.from.len() - REMOVED_MAX) { self.from.remove(&k); }
        }
        self.save();
    }

    /// The conversation this one goes on from.
    pub fn from(&self, sid: &str) -> Option<&Value> {
        self.from.get(sid)
    }

    fn moved_map<'a>(&self, sids: impl Iterator<Item = &'a String>) -> serde_json::Map<String, Value> {
        sids.filter_map(|k| self.moved.get(k).map(|(to, _)| (k.clone(), json!(to)))).collect()
    }

    /// The user removed the chat from the list (its file stays on disk).
    pub fn remove(&mut self, sid: &str, now: u64) {
        if sid.is_empty() { return; }
        let sid = sid.to_owned();
        self.removed.insert(sid.clone(), now);
        self.marks.remove(&sid);
        self.stops.remove(&sid);
        self.watches.remove(&sid);
        self.owners.remove(&sid);
        if self.removed.len() > REMOVED_MAX {
            let mut by_age: Vec<(String, u64)> = self.removed.iter().map(|(k, v)| (k.clone(), *v)).collect();
            by_age.sort_by_key(|(_, at)| *at);
            for (k, _) in by_age.into_iter().take(self.removed.len() - REMOVED_MAX) {
                self.removed.remove(&k);
            }
        }
        self.save();
        self.changed.insert(sid.to_owned());
    }

    /// Removed, and not used since.
    fn is_removed(&self, sid: &str, updated: u64) -> bool {
        self.removed.get(sid).is_some_and(|at| *at >= updated)
    }

    /// A conversation's line in the list, as the apps get it.
    fn line(&self, c: &Value, tabs: &HashMap<String, String>) -> Value {
        let sid = c["sessionId"].as_str().unwrap_or("");
        let mut e = c.clone();
        if let Some(from) = self.from.get(sid) {
            e["from"] = from["sessionId"].clone();
            if let Some(title) = from.get("title") { e["title"] = title.clone(); }
        }
        if let Some(name) = self.names.get(sid) {
            e["title"] = json!(name);
            e["titleEdited"] = json!(true);
        }
        if let Some(tab) = tabs.get(sid) {
            e["tab"] = json!(tab);
        }
        if let Some(mark) = self.marks.get(sid) {
            let (name, at) = mark.parts();
            e[name] = json!(at);
        }
        if let Some(s) = self.stops.get(sid) {
            e["limit"] = json!({ "agent": s.agent, "window": s.window, "until": s.until, "at": s.at });
            if s.next.is_object() { e["limit"]["next"] = s.next.clone(); }
            if s.with { e["limit"]["with"] = json!(true); }
        }
        if let Some(name) = self.other_account(sid).filter(|_| c["agent"] == "codex") { e["account"] = json!(name); }
        if let Some(w) = self.watches.get(sid) {
            e["watch"] = json!({ "repo": w.repo, "number": w.number });
        }
        e
    }

    /// The whole `chatList` frame. `tabs`: the chat that holds each conversation here now.
    pub fn frame(&self, tabs: &HashMap<String, String>) -> Value {
        let mut list: Vec<&Value> = self.chats.values().filter(|c| !self.is_removed(c["sessionId"].as_str().unwrap_or(""), u(c, "updatedAt"))).collect();
        list.sort_by_key(|c| std::cmp::Reverse(u(c, "updatedAt")));
        list.truncate(LIST_MAX);
        let chats: Vec<Value> = list.into_iter().map(|c| self.line(c, tabs)).collect();
        let removed: Vec<&String> = self.removed.iter()
            .filter(|(sid, at)| self.chats.get(*sid).map_or(true, |c| u(c, "updatedAt") <= **at))
            .map(|(sid, _)| sid).chain(self.own.iter().filter(|sid| !self.removed.contains_key(*sid))).collect();
        let moved = self.moved_map(self.moved.keys());
        json!({ "type": "chatList", "chats": chats, "removed": removed, "moved": moved, "complete": self.loaded, "delta": false })
    }

    /// The lines that changed since the last call, as a `chatList` frame with `delta`; None when
    /// nothing did. An app takes each line as it comes (a line without `tab`: no chat holds it).
    pub fn take_changes(&mut self, tabs: &HashMap<String, String>) -> Option<Value> {
        if self.changed.is_empty() {
            return None;
        }
        let (mut chats, mut removed) = (Vec::new(), Vec::new());
        let changed = std::mem::take(&mut self.changed);
        let moved = self.moved_map(changed.iter());
        for sid in changed {
            match self.chats.get(&sid) {
                Some(c) if !self.is_removed(&sid, u(c, "updatedAt")) => chats.push(self.line(c, tabs)),
                _ if self.removed.contains_key(&sid) || self.own.contains(&sid) => removed.push(sid),
                _ => {}
            }
        }
        if chats.is_empty() && removed.is_empty() && moved.is_empty() {
            return None;
        }
        chats.sort_by_key(|c| std::cmp::Reverse(u(c, "updatedAt")));
        Some(json!({ "type": "chatList", "chats": chats, "removed": removed, "moved": moved, "complete": self.loaded, "delta": true }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(name: &str) -> Book {
        let d = std::env::temp_dir().join(format!("lizard-bot-book-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        Book::open(d.join("chat-book.json"))
    }
    fn chat(sid: &str, title: &str, at: u64) -> Value {
        json!({ "agent": "claude", "sessionId": sid, "cwd": "/workspace", "title": title, "updatedAt": at })
    }
    fn sids(frame: &Value) -> Vec<String> {
        frame["chats"].as_array().unwrap().iter().map(|c| c["sessionId"].as_str().unwrap().to_owned()).collect()
    }

    #[test]
    fn newest_first_and_live_news_wins_over_the_disk() {
        let mut b = book("order");
        b.touch(chat("a", "live a", 300));
        b.load(vec![chat("a", "disk a", 100), chat("b", "disk b", 200)]);
        let f = b.frame(&HashMap::new());
        assert_eq!(sids(&f), ["a", "b"]);
        assert_eq!(f["chats"][0]["title"], "live a");
        assert_eq!(f["complete"], true);
        // A newer turn moves a chat up, under its first words.
        b.touch(chat("b", "a later prompt", 400));
        assert_eq!(b.frame(&HashMap::new())["chats"][0]["title"], "disk b");
        assert_eq!(sids(&b.frame(&HashMap::new())), ["b", "a"]);
    }

    #[test]
    fn names_and_removals_last_across_restarts() {
        let mut b = book("keep");
        b.load(vec![chat("a", "first words", 100), chat("b", "other", 200)]);
        b.rename("a", "  My   chat ");
        b.remove("b", 250);
        let path = b.path.clone();
        let mut b = Book::open(path);
        b.load(vec![chat("a", "first words", 100), chat("b", "other", 200)]);
        let f = b.frame(&HashMap::new());
        assert_eq!(sids(&f), ["a"]);
        assert_eq!(f["chats"][0]["title"], "My chat");
        assert_eq!(f["chats"][0]["titleEdited"], true);
        assert_eq!(f["removed"], json!(["b"]));
        // Used again after it was removed: back in every list.
        b.touch(chat("b", "other", 300));
        let f = b.frame(&HashMap::new());
        assert_eq!(sids(&f), ["b", "a"]);
        assert_eq!(f["removed"], json!([]));
    }

    #[test]
    fn a_mark_stays_until_the_chat_has_news() {
        let mut b = book("marks");
        b.load(vec![chat("a", "one", 100), chat("b", "two", 200)]);
        b.set_mark("a", Some(Mark::Done(300)));
        b.set_mark("b", Some(Mark::Snoozed(900)));
        // Across a restart, in the chat's line.
        let mut b = Book::open(b.path.clone());
        b.load(vec![chat("a", "one", 100), chat("b", "two", 200)]);
        let f = b.frame(&HashMap::new());
        assert_eq!((&f["chats"][0]["snoozed"], &f["chats"][1]["done"]), (&json!(900), &json!(300)));
        let _ = b.take_changes(&HashMap::new());
        // Work of its own ends Done, not a snooze; a question ends a snooze, not Done.
        b.calls("a");
        b.works("b");
        assert!(b.take_changes(&HashMap::new()).is_none());
        b.works("a");
        let f = b.take_changes(&HashMap::new()).unwrap();
        assert_eq!((sids(&f), f["chats"][0].get("done")), (vec!["a".to_owned()], None));
        // Its time comes: once, under the chat's name.
        b.rename("b", "Named");
        assert!(b.wake(899).is_empty());
        assert_eq!(b.wake(900), [("b".to_owned(), "Named".to_owned())]);
        assert!(b.wake(901).is_empty());
        assert_eq!(b.take_changes(&HashMap::new()).unwrap()["chats"].as_array().unwrap().iter().find(|c| c["sessionId"] == "b").unwrap()["back"], 900);
        // The mark goes with the chat to its new conversation, and away with a removed one.
        b.set_mark("b", Some(Mark::Snoozed(2000)));
        b.replace("b", "c");
        assert_eq!(b.take_changes(&HashMap::new()).unwrap()["chats"][0]["snoozed"], 2000);
        b.remove("c", 1000);
        assert!(b.wake(3000).is_empty());
    }

    #[test]
    fn a_chat_goes_on_with_another_agent() {
        let mut b = book("over");
        b.load(vec![chat("a", "first words", 100)]);
        // The new conversation is in the list by its own first words already.
        b.touch(json!({ "agent": "codex", "sessionId": "b", "cwd": "/workspace", "title": "go on", "updatedAt": 200 }));
        b.take_over("b", "codex", json!({ "agent": "claude", "sessionId": "a", "cwd": "/workspace", "ask": "first words" }));
        let f = b.frame(&HashMap::new());
        assert_eq!((sids(&f), &f["chats"][0]["title"], &f["chats"][0]["agent"], &f["moved"]), (vec!["b".to_owned()], &json!("first words"), &json!("codex"), &json!({ "a": "b" })));
        // And on with a third, which starts anew once (an edit of its first prompt). Across a restart.
        b.touch(json!({ "agent": "grok", "sessionId": "c", "cwd": "/workspace", "title": "more", "updatedAt": 300 }));
        b.take_over("c", "grok", json!({ "agent": "codex", "sessionId": "b", "cwd": "/workspace", "ask": "first words" }));
        b.replace("c", "d");
        let mut b = Book::open(b.path.clone());
        b.load(vec![chat("a", "first words", 100), chat("b", "go on", 200), chat("d", "more", 300)]);
        let f = b.frame(&HashMap::new());
        assert_eq!((sids(&f), &f["chats"][0]["title"]), (vec!["d".to_owned()], &json!("first words")));
        assert_eq!(b.from("d").unwrap()["sessionId"], "b");
        assert_eq!(b.from("b").unwrap()["sessionId"], "a");
        assert!(b.from("a").is_none() && b.from("c").is_none());
        // Before the new conversation is listed, its line already names the new agent.
        b.take_over("e", "codex", json!({ "agent": "grok", "sessionId": "d", "cwd": "/workspace", "ask": "first words" }));
        let f = b.frame(&HashMap::new());
        assert_eq!((sids(&f), &f["chats"][0]["agent"], &f["chats"][0]["title"]), (vec!["e".to_owned()], &json!("codex"), &json!("first words")));
    }

    #[test]
    fn a_stop_at_the_limit_is_the_agents_own() {
        let mut b = book("stops");
        b.load(vec![chat("a", "one", 100), chat("b", "two", 200)]);
        let stop = |at| Stop { agent: "claude".into(), window: Some("five_hour".into()), until: Some(900), at, ..Default::default() };
        b.set_stop("a", Some(stop(Some(930))));
        b.set_stop("b", Some(stop(None)));
        let _ = b.take_changes(&HashMap::new());
        b.set_stop("b", Some(stop(None)));
        assert!(b.take_changes(&HashMap::new()).is_none());
        // Across a restart, in the chat's line, and with the chat to its new conversation.
        let mut b = Book::open(b.path.clone());
        b.load(vec![chat("a", "one", 100), chat("b", "two", 200)]);
        b.replace("a", "c");
        assert_eq!(b.take_changes(&HashMap::new()).unwrap()["chats"].as_array().unwrap().iter().find(|c| c["sessionId"] == "c").unwrap()["limit"],
            json!({ "agent": "claude", "window": "five_hour", "until": 900, "at": 930 }));
        // Another agent is not held by it, and a removed chat does not go on.
        b.take_over("d", "codex", json!({ "agent": "claude", "sessionId": "b", "cwd": "/workspace", "ask": "two" }));
        assert!(b.stop("d").is_none() && b.stop("b").is_none());
        b.remove("c", 1000);
        assert_eq!(b.stops().count(), 0);
    }

    #[test]
    fn a_watch_stays_with_the_chat_whatever_its_agent() {
        let mut b = book("watches");
        b.load(vec![chat("a", "one", 100)]);
        let w = Watch { repo: "o/n".into(), number: 7, ..Default::default() };
        b.set_watch("a", Some(w.clone()));
        assert_eq!(b.take_changes(&HashMap::new()).unwrap()["chats"][0]["watch"], json!({ "repo": "o/n", "number": 7 }));
        // What the host keeps for itself is no news for the apps.
        b.set_watch("a", Some(Watch { next: 5, turns: 1, ..w }));
        assert!(b.take_changes(&HashMap::new()).is_none());
        let mut b = Book::open(b.path.clone());
        b.load(vec![chat("a", "one", 100)]);
        b.take_over("d", "codex", json!({ "agent": "claude", "sessionId": "a", "cwd": "/workspace", "ask": "one" }));
        assert!(b.watch("a").is_none() && b.watch("d").is_some_and(|w| w.turns == 1));
        b.remove("d", 1000);
        assert_eq!(b.watches().count(), 0);
    }

    #[test]
    fn a_chatgpt_conversation_stays_with_the_account_it_began_with() {
        let mut b = book("owners");
        let gpt = |sid: &str| { let mut c = chat(sid, sid, 100); c["agent"] = json!("codex"); c };
        b.load(vec![gpt("old"), gpt("one"), chat("c", "claude", 100)]);
        b.set_codex(Some("a".into()), Some(("a".into(), "a@x.y".into())));
        b.set_owner("one", "a");
        assert!(["old", "one", "c"].iter().all(|s| b.other_account(s).is_none()));
        b.set_codex(Some("a".into()), Some(("b".into(), "b@x.y".into())));
        // Opened with the other account in use; and one that began with it.
        b.set_owner("one", "b");
        b.touch(gpt("two"));
        b.set_owner("two", "b");
        assert_eq!(["old", "one", "two", "c"].map(|s| b.other_account(s)), [Some("b@x.y"), Some("b@x.y"), None, None]);
    }

    #[test]
    fn apps_get_only_what_changed() {
        let mut b = book("changes");
        b.load(vec![chat("a", "one", 100), chat("b", "two", 200)]);
        let all = b.take_changes(&HashMap::new()).unwrap();
        assert_eq!(all["delta"], true);
        assert_eq!(sids(&all), ["b", "a"]);
        assert!(b.take_changes(&HashMap::new()).is_none());
        // The same news again changes nothing.
        b.touch(chat("a", "one", 100));
        assert!(b.take_changes(&HashMap::new()).is_none());
        b.rename("a", "Named");
        b.remove("b", 300);
        let f = b.take_changes(&HashMap::new()).unwrap();
        assert_eq!(sids(&f), ["a"]);
        assert_eq!(f["chats"][0]["title"], "Named");
        assert_eq!(f["removed"], json!(["b"]));
        // Another chat holds a conversation now.
        b.mark("a");
        let tabs = HashMap::from([("a".to_owned(), "tab-9".to_owned())]);
        assert_eq!(b.take_changes(&tabs).unwrap()["chats"][0]["tab"], "tab-9");
    }

    #[test]
    fn an_agents_own_run_leaves_every_list() {
        let mut b = book("own");
        let own = json!({ "agent": "codex", "sessionId": "x", "own": true });
        b.load(vec![chat("a", "one", 100), own.clone()]);
        let f = b.frame(&HashMap::new());
        assert_eq!((sids(&f), &f["removed"]), (vec!["a".to_owned()], &json!(["x"])));
        assert_eq!(b.take_changes(&HashMap::new()).unwrap()["removed"], json!(["x"]));
        // Found again: no news.
        b.load(vec![own.clone()]);
        assert!(b.take_changes(&HashMap::new()).is_none());
        // The user writes in it: a chat, also when the disk is read again.
        b.touch(chat("x", "go on", 200));
        b.load(vec![own]);
        let f = b.frame(&HashMap::new());
        assert_eq!((sids(&f), &f["removed"]), (vec!["x".to_owned(), "a".to_owned()], &json!([])));
    }

    #[test]
    fn the_tab_that_holds_a_conversation_is_named() {
        let mut b = book("tab");
        b.load(vec![chat("a", "one", 100), chat("b", "two", 200)]);
        let tabs = HashMap::from([("a".to_owned(), "tab-1".to_owned())]);
        let f = b.frame(&tabs);
        assert_eq!(f["chats"][1]["tab"], "tab-1");
        assert!(f["chats"][0].get("tab").is_none());
    }

    #[test]
    fn a_chat_that_left_its_conversation_lists_once() {
        let mut b = book("moved");
        b.load(vec![chat("old", "first words", 100), chat("x", "other", 50)]);
        b.rename("old", "My chat");
        let _ = b.take_changes(&HashMap::new());
        b.replace("old", "new");
        let d = b.take_changes(&HashMap::new()).unwrap();
        assert_eq!(d["moved"], json!({ "old": "new" }));
        assert_eq!(sids(&d), ["new"]);
        assert_eq!(d["chats"][0]["title"], "My chat");
        // The old one found on disk again (a restart) stays out; the swap is remembered.
        let mut b = Book::open(b.path.clone());
        b.load(vec![chat("old", "first words", 100), chat("new", "first words", 200), chat("x", "other", 50)]);
        let f = b.frame(&HashMap::new());
        assert_eq!(sids(&f), ["new", "x"]);
        assert_eq!(f["moved"], json!({ "old": "new" }));
        assert_eq!(f["chats"][0]["title"], "My chat");
    }
}
