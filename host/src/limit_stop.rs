//! A chat whose turn ended because its plan has nothing left (docs/limits.md): the list says so
//! (`limit` in its line, chat_book::Stop), with the time the limit is over. The user can have the
//! chat go on by itself then, also with no app open and the computer asleep until that time. A
//! child of daemon.rs, as inbox.rs is.

use super::*;
use crate::chat_book::Stop;
use std::sync::LazyLock;

/// The plan is back a moment after the time it says. The tests wait less (Web/test/later.mjs).
static AFTER_MS: LazyLock<u64> = LazyLock::new(|| std::env::var("LIZARD_BOT_LATER_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(30_000));
/// Nobody expects a chat to go on by itself this long after its time.
const LATE_MS: u64 = 12 * 3_600_000;
/// A chat that met the limit again this soon after it went on did nothing in between.
const AGAIN_MS: u64 = 10 * 60_000;
const TRIES: u8 = 3;
/// What it is told.
const WORDS: &str = "Continue";

#[derive(Default)]
pub(super) struct Stops {
    /// Claude's `rate_limit_event` of a turn that goes on: the limit's name and its end.
    hit: HashMap<String, (Option<String>, Option<u64>)>,
    /// Chats that went on by themselves: when, and how many times in a row.
    again: HashMap<String, (u64, u8)>,
}

/// Whether an agent's last words say that its plan is used up.
fn says_limit(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("usage limit") || t.contains("limit") && ["hit your", "reached your"].iter().any(|w| t.contains(w))
}

impl Hub {
    /// Claude said how its plan stands.
    pub(super) fn claude_limit(&mut self, id: &str, line: &Value) {
        let info = &line["rate_limit_info"];
        if str_of(info, "status") != Some("rejected") { self.stops.hit.remove(id); return; }
        self.stops.hit.insert(id.to_owned(), (string_of(info, "rateLimitType"), info["resetsAt"].as_u64().map(|s| s * 1000)));
    }

    /// A turn ended with this `result`.
    pub(super) fn limit_stop(&mut self, id: &str, agent: &str, sid: Option<String>, result: &Value) {
        let (hit, again) = (self.stops.hit.remove(id), self.stops.again.remove(id));
        if result["is_error"] != true || !says_limit(str_of(result, "result").unwrap_or("")) { return; }
        // A model of the user's own has a provider's limit, not the plan's.
        if self.spec_of(id).is_some_and(|s| crate::own_models::is(str_of(&s, "model"))) { return; }
        let now = now_ms();
        let (window, until) = hit.unwrap_or_default();
        let until = until.filter(|t| *t > now).or_else(|| self.limits.until(agent, now));
        let (account, next, auto, until) = self.ran_out(id, agent, window.as_deref(), until, now);
        let Some(sid) = sid.filter(|_| !self.incognito.has(id) && crate::bots::parse(id).is_none()) else {
            if auto { self.bot_ran_out(agent, next); }
            return;
        };
        let Some(start) = self.start_of(id, agent) else { return };
        if let Some(next) = next.as_ref().filter(|_| auto) { log!("{id} met the limit of {agent}, and goes on with {}", next.id); }
        let tries = again.filter(|(at, _)| now.saturating_sub(*at) < AGAIN_MS).map_or(0, |(_, n)| n);
        let at = if auto { Some(now) } else { until.filter(|_| tries > 0 && tries < TRIES).map(|t| t + *AFTER_MS) };
        if !auto { log!("{id} met the limit of {agent}{}", if at.is_some() { ", and waits for its end again" } else { "" }); }
        let next = next.map_or(Value::Null, |a| crate::logins::brief(&a));
        self.book.set_stop(&sid, Some(Stop { agent: agent.to_owned(), window, until, at, start, tries, account, next, with: auto }));
        self.wait_later(at);
    }

    /// Looks at the chats then. The 30 seconds' tick is there for a computer that slept meanwhile.
    fn wait_later(&self, at: Option<u64>) {
        let Some(left) = at.map(|t| t.saturating_sub(now_ms())) else { return };
        let tx = self.tx.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(left + 50)).await;
            let _ = tx.send(Ev::Later);
        });
    }

    /// What opens the chat again as it runs now.
    pub(super) fn start_of(&self, id: &str, agent: &str) -> Option<Value> {
        let mut start = self.spec_of(id)?;
        let cwd = self.sessions.get(id).map(|s| s.cwd.clone()).or_else(|| self.codex_router.cwd(id)).or_else(|| self.cwd_by_id.get(id).cloned()).filter(|c| !c.is_empty())?;
        (start["agent"], start["cwd"]) = (json!(agent), json!(cwd));
        Some(start)
    }

    /// The user wants the chat to go on by itself when the limit is over, or no longer.
    pub(super) fn chat_later(&mut self, msg: &Value) {
        let Some(sid) = str_of(msg, "sessionId") else { return };
        let Some(mut stop) = self.book.stop(sid).cloned() else { return };
        stop.at = stop.until.filter(|_| msg["on"] == true).map(|t| t.max(now_ms()) + *AFTER_MS);
        stop.with = false;
        // The model may be another one since.
        if let Some(start) = self.canonical_tabs().get(sid).and_then(|id| self.start_of(id, &stop.agent)) { stop.start = start; }
        let at = stop.at;
        self.book.set_stop(sid, Some(stop));
        self.wait_later(at);
    }

    /// An agent said its numbers: a stop that did not know its end may now.
    pub(super) fn limit_ends(&mut self, agent: &str) {
        let now = now_ms();
        let Some(until) = self.limits.until(agent, now) else { return };
        let current = self.accounts.current(agent).unwrap_or_default();
        let open: Vec<(String, Stop)> = self.book.stops().filter(|(_, s)| s.agent == agent && s.until.is_none() && (s.account.is_empty() || s.account == current)).map(|(sid, s)| (sid.clone(), s.clone())).collect();
        for (sid, stop) in open { self.book.set_stop(&sid, Some(Stop { until: Some(until), ..stop })); }
    }

    /// The next time a chat goes on by itself.
    pub(super) fn next_later(&self) -> Option<u64> {
        self.book.stops().filter_map(|(_, s)| s.at).min()
    }

    /// The chats whose time has come go on.
    pub(super) fn tick_later(&mut self) {
        let now = now_ms();
        let due: Vec<(String, Stop)> = self.book.stops().filter(|(_, s)| s.at.is_some_and(|at| at <= now)).map(|(sid, s)| (sid.clone(), s.clone())).collect();
        if due.is_empty() { return; }
        let tabs = self.canonical_tabs();
        for (sid, stop) in due {
            let late = now - stop.at.unwrap_or(now) > LATE_MS;
            let id = tabs.get(&sid).cloned().unwrap_or_else(|| format!("cloud-{sid}"));
            if late {
                log!("{id} was to go on by itself long ago: it stays");
                self.book.set_stop(&sid, Some(Stop { at: None, with: false, ..stop }));
                continue;
            }
            match self.ready_for(&stop, now) {
                Ok(true) => {}
                Ok(false) => { self.wait_later(Some(now + 500)); continue; }
                Err(e) => {
                    log!("{id} does not go on: {e}");
                    self.book.set_stop(&sid, Some(Stop { at: None, with: false, next: Value::Null, ..stop }));
                    continue;
                }
            }
            self.book.set_stop(&sid, Some(Stop { at: None, with: false, ..stop.clone() }));
            log!("{id} goes on by itself{}", if stop.with { " with another account" } else { ": the limit is over" });
            self.stops.again.insert(id, (now, if stop.with { 0 } else { stop.tries + 1 }));
            self.go_on(&sid, stop.start, WORDS, "later", &stop.account);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::says_limit;

    #[test]
    fn knows_a_limit_by_the_agents_words() {
        for t in ["You've hit your limit · resets 3pm (UTC)", "You’ve hit your weekly limit · resets Mon 9am", "You've reached your Opus limit", "Claude AI usage limit reached|1798908000",
            "You've hit your usage limit. Upgrade to Pro or try again in 2 hours 5 minutes.", "The provider's usage limit has been reached. Try again later."] { assert!(says_limit(t), "{t}"); }
        for t in ["API Error: 529 Overloaded", "The agent reached its response limit.", "", "Prompt is too long", "API Error: 429 Too many requests"] { assert!(!says_limit(t), "{t}"); }
    }
}
