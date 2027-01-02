//! Another account of the same agent (logins.rs, docs/accounts.md): the user picks one in Settings or
//! on the card of a chat that met its limit, signs in to one more, or a plan runs out and the chats go
//! on with the next. A child of daemon.rs, as limit_stop.rs is.

use super::*;
use crate::chat_book::Stop;
use crate::logins::{self, Account, Logins};
use std::path::Path;

pub(super) struct Accounts {
    pub(super) logins: Logins,
    /// The account ChatGPT's server still works with while the new one waits for its turns to end.
    codex_was: Option<String>,
    /// When the agents were asked for their numbers, and when an account last changed: numbers
    /// asked for before that are another account's.
    asked_at: u64,
    changed_at: u64,
    /// The frames for Settings: the last one asked for, and the last one sent with what it said.
    frames: u64,
    told: (u64, Value),
}

/// Hidden in the prompt a chat goes on with: the apps draw "Continued with …" from it.
fn note(name: &str) -> String {
    let (open, close) = ("\u{200b}\u{200b}\u{200b}", "\u{200c}\u{200c}\u{200c}");
    format!("{open}{}\n\n{close}", crate::bots::block("account", json!({ "to": name }), "The plan of the last account had nothing left. Go on from where it stopped.\n"))
}

/// A limit of one model only: the account still works with the others.
pub(super) fn of_a_model(window: Option<&str>) -> bool {
    matches!(window, Some("seven_day_opus" | "seven_day_sonnet"))
}

impl Accounts {
    pub(super) fn open(state: &Path) -> Accounts {
        let logins = Logins::open(state, &home());
        crate::briefing::use_own_claude(logins.own_claude());
        Accounts { logins, codex_was: None, asked_at: 0, changed_at: 0, frames: 0, told: (0, Value::Null) }
    }
    pub(super) fn current(&self, agent: &str) -> Option<String> { self.logins.current(agent).map(str::to_owned) }
    /// Whether the chat's agent was started with an account that is not in use any more. Its
    /// background jobs end with it: with one of those it changes only when its account has nothing left.
    pub(super) fn another(&self, s: &Session) -> bool {
        let (Some(was), Some(now)) = (s.account.as_deref(), self.logins.current(&s.agent)) else { return false };
        was != now && (!s.busy() || self.logins.get(&s.agent, was).is_none_or(|a| !a.free(now_ms())))
    }
    pub(super) fn asking(&mut self) { self.asked_at = now_ms(); }
    /// Whether numbers that come now are the account's in use.
    pub(super) fn fresh(&self) -> bool { self.asked_at >= self.changed_at }
}

impl Hub {
    /// The app's messages about accounts. True when nothing more is to do.
    pub(super) fn from_accounts(&mut self, kind: &str, id: &str, msg: &Value) -> bool {
        let agent = str_of(msg, "agent").unwrap_or("").to_owned();
        let account = str_of(msg, "account").unwrap_or("").to_owned();
        let done = match kind {
            "accountUse" => self.use_account(&agent, &account),
            "accountRemove" => {
                let was = self.accounts.current(&agent);
                let done = self.accounts.logins.remove(&agent, &account, now_ms());
                if self.accounts.current(&agent) != was { self.account_changed(&agent, was); }
                done
            }
            "accountAuto" => { self.accounts.logins.set_auto(msg["on"] == true); Ok(()) }
            "chatAccount" => { self.chat_account(msg); return true }
            "authLogin" if account == "new" && logins::AGENTS.contains(&agent.as_str()) => { self.auth_login(id, &agent, true); return true }
            "authCode" if self.auth.as_ref().is_some_and(|a| a.fresh && a.id == id && a.agent == "codex") => { self.codex_code(id, msg); return true }
            "authCode" | "authCancel" if self.auth.as_ref().is_some_and(|a| a.fresh && a.id == id) => {
                // As for the sign-in of a chat; the ACP agents and ChatGPT would not let it through.
                if kind == "authCancel" {
                    if let Some(kill) = self.auth.as_mut().and_then(|a| a.kill.take()) { let _ = kill.send(()); }
                } else if let Some(auth) = &self.auth {
                    let _ = auth.stdin.send(format!("{}\n", str_of(msg, "code").unwrap_or("").trim()));
                }
                return true;
            }
            _ => return false,
        };
        if let Err(e) = done { self.send(json!({ "type": "accountError", "agent": agent, "message": e })); }
        self.send_accounts(None);
        true
    }

    /// ChatGPT's sign-in ends on a page of the sandbox: the app pastes its address.
    fn codex_code(&mut self, id: &str, msg: &Value) {
        let Some((port, path)) = crate::codex::login_callback(str_of(msg, "code").unwrap_or("")) else {
            return self.send(json!({ "type": "authDone", "id": id, "ok": false, "message": crate::codex::PASTE_IT }));
        };
        let (tx, gen) = (self.tx.clone(), self.auth.as_ref().map_or(0, |a| a.gen));
        tokio::spawn(async move {
            // It went well: the sign-in ends by itself, and that answers the chat.
            if let Err(e) = crate::codex::open_local(port, &path).await {
                let _ = tx.send(Ev::AuthFailed(gen, format!("Couldn't finish the sign-in in the sandbox ({e}). Start it again.")));
            }
        });
    }

    /// A sign-in to one more account ended.
    pub(super) fn account_added(&mut self, agent: &str) -> Result<(), String> {
        let was = self.accounts.current(agent);
        self.accounts.logins.signed_in(agent, now_ms())?;
        self.account_changed(agent, was);
        self.send_accounts(None);
        Ok(())
    }

    fn use_account(&mut self, agent: &str, account: &str) -> Result<(), String> {
        let was = self.accounts.current(agent);
        self.accounts.logins.use_it(agent, account, now_ms())?;
        if self.accounts.current(agent) != was { self.account_changed(agent, was); }
        Ok(())
    }

    /// The agent has another sign-in: its chats take it at their next prompt.
    fn account_changed(&mut self, agent: &str, was: Option<String>) {
        self.accounts.changed_at = now_ms();
        crate::briefing::use_own_claude(self.accounts.logins.own_claude());
        if agent == "codex" {
            if self.accounts.codex_was.is_none() { self.accounts.codex_was = was; }
            self.codex_current();
        }
        self.tell_owner();
        self.new_account(agent);
        self.stops_next();
    }

    /// Whether ChatGPT's server works with the account in use; it is replaced once it has nothing to do.
    fn codex_current(&mut self) -> bool {
        let current = self.codex.on_new_login();
        if current { self.accounts.codex_was = None; }
        current
    }

    /// The account a chat's agent works with: the one it was started with.
    pub(super) fn account_of(&mut self, id: &str, agent: &str) -> Option<String> {
        // Nothing tells when ChatGPT's server has been replaced: it is asked here.
        if agent == "codex" && self.accounts.codex_was.is_some() { self.codex_current(); }
        if agent == "codex" { return self.accounts.codex_was.clone().or_else(|| self.accounts.current(agent)); }
        self.sessions.get(id).and_then(|s| s.account.clone()).or_else(|| self.accounts.current(agent))
    }

    /// What the agents and the user did to the sign-ins meanwhile. Every 30 seconds.
    pub(super) fn tick_accounts(&mut self) {
        let was: Vec<(&str, Option<String>)> = logins::AGENTS.iter().map(|a| (*a, self.accounts.current(a))).collect();
        if !self.accounts.logins.sync(now_ms()) { self.stops_next(); return; }
        for (agent, was) in was {
            if was.is_some() && self.accounts.current(agent) != was { self.account_changed(agent, was); }
        }
        self.tell_owner();
        self.send_accounts(None);
    }

    /// The accounts, for one app or (None) for all.
    pub(super) fn send_accounts(&mut self, to: Option<u64>) {
        let (tx, state) = (self.tx.clone(), self.opts.state.clone());
        self.accounts.frames += 1;
        let n = self.accounts.frames;
        tokio::spawn(async move { let _ = tx.send(Ev::Accounts(to, n, crate::accounts::frame(&state).await)); });
    }

    /// The agents have answered. Two questions may be answered in the other order: the accounts are
    /// those of now, and what an agent said before the last change is not told again.
    pub(super) fn accounts_read(&mut self, to: Option<u64>, n: u64, mut frame: Value) {
        if n < self.accounts.told.0 { frame["agents"] = self.accounts.told.1.clone(); } else { self.accounts.told = (n, frame["agents"].clone()); }
        for (k, v) in self.accounts.logins.frame().as_object().into_iter().flatten() { frame[k] = v.clone(); }
        let _ = self.tx.send(Ev::Send(to, frame));
    }

    // ---- a ChatGPT conversation is its account's ----------------------------------------------
    // OpenAI seals what the model thought for the account it thought for: with another one the
    // conversation can't go on. Its chat goes on in a new one, as with another agent (handoff.rs).

    /// For the list: the chats of an account that is not in use say so (chat_book::Book::line).
    fn tell_owner(&mut self) {
        let here = self.accounts.logins.current("codex").and_then(|id| self.accounts.logins.get("codex", id)).map(|a| (a.id.clone(), a.label()));
        self.book.set_codex(self.accounts.logins.first("codex").map(str::to_owned), here);
    }

    /// A chat with ChatGPT has a conversation now: it is this account's.
    pub(super) fn owns(&mut self, sid: &str) {
        if let Some(account) = self.account_of("", "codex") { self.book.set_owner(sid, &account); }
    }

    // ---- going on -----------------------------------------------------------------------------

    /// The account a stopped chat may go on with now.
    fn next_account(&self, agent: &str, ran_out: &str, now: u64) -> Option<Account> {
        let l = &self.accounts.logins;
        let current = l.current(agent)?;
        if current != ran_out && l.free(agent, now) { return l.get(agent, current); }
        l.next(agent, now).filter(|a| a.id != ran_out)
    }

    /// The plan of the account this chat works with has nothing left. What the chat does then: the
    /// account to go on with, whether it does so by itself, and when the first account is back.
    pub(super) fn ran_out(&mut self, id: &str, agent: &str, window: Option<&str>, until: Option<u64>, now: u64) -> (String, Option<Account>, bool, Option<u64>) {
        let Some(account) = self.account_of(id, agent) else { return (String::new(), None, false, until) };
        let model = of_a_model(window);
        if !model { self.accounts.logins.ran_out(agent, &account, until, now); }
        let next = self.next_account(agent, &account, now);
        let others = self.accounts.logins.of(agent).len() > 1;
        let back = until.into_iter().chain(self.accounts.logins.back(agent).filter(|t| others && !model && *t > now)).min();
        let auto = next.is_some() && !model && self.accounts.logins.auto();
        (account, next, auto, back)
    }

    /// A bot's chat does not go on by itself; its next one finds an account that works.
    pub(super) fn bot_ran_out(&mut self, agent: &str, next: Option<Account>) {
        let Some(next) = next else { return };
        if let Err(e) = self.use_account(agent, &next.id) { log!("accounts: {agent}: {e}"); }
        self.send_accounts(None);
    }

    /// The stopped chats' "Continue with …", after the accounts changed or one of them is back.
    fn stops_next(&mut self) {
        let now = now_ms();
        let open: Vec<(String, Stop)> = self.book.stops().filter(|(_, s)| !s.with && !s.account.is_empty()).map(|(sid, s)| (sid.clone(), s.clone())).collect();
        for (sid, stop) in open {
            let next = self.next_account(&stop.agent, &stop.account, now).map_or(Value::Null, |a| logins::brief(&a));
            if next != stop.next { self.book.set_stop(&sid, Some(Stop { next, ..stop })); }
        }
    }

    /// "Continue with …" on the card of a chat that met its limit.
    fn chat_account(&mut self, msg: &Value) {
        let Some(sid) = str_of(msg, "sessionId") else { return };
        let Some(stop) = self.book.stop(sid).cloned() else { return };
        let Some(next) = str_of(msg, "account").and_then(|a| self.accounts.logins.get(&stop.agent, a)) else { return };
        self.book.set_stop(sid, Some(Stop { next: logins::brief(&next), with: true, at: Some(now_ms()), tries: 0, ..stop }));
        self.tick_later();
    }

    /// Puts the account the chat goes on with into use. False: ChatGPT still works with the last
    /// one, in other chats; the chat waits for that.
    pub(super) fn ready_for(&mut self, stop: &Stop, now: u64) -> Result<bool, String> {
        let l = &self.accounts.logins;
        let want = if stop.with { str_of(&stop.next, "id").map(str::to_owned) }
            else if l.free(&stop.agent, now) { None } else { l.next(&stop.agent, now).map(|a| a.id) };
        if let Some(want) = want.filter(|w| l.current(&stop.agent) != Some(w)) {
            self.use_account(&stop.agent, &want)?;
            self.send_accounts(None);
        }
        Ok(stop.agent != "codex" || self.accounts.codex_was.is_none() || self.codex_current())
    }

    /// Sends a chat on as if an app had: `start` opens it, also one that is closed. `ran_out`: the
    /// account it stopped with.
    pub(super) fn go_on(&mut self, sid: &str, mut start: Value, text: &str, why: &str, ran_out: &str) {
        let id = self.canonical_tabs().get(sid).cloned().unwrap_or_else(|| format!("cloud-{sid}"));
        let agent = str_of(&start, "agent").unwrap_or("claude").to_owned();
        let account = self.accounts.logins.current(&agent).and_then(|a| self.accounts.logins.get(&agent, a));
        let mut prompt = json!({ "type": "prompt", "id": id, "agent": agent, "text": text, "promptId": format!("{why}-{sid}-{}", now_ms()) });
        for (k, v) in [("type", json!("start")), ("id", json!(id)), ("resume", json!(sid)), ("lazy", json!(true))] { start[k] = v; }
        if let Some(name) = self.book.other_account(sid).filter(|_| agent == "codex").map(str::to_owned) {
            start.as_object_mut().map(|s| s.remove("resume"));
            prompt["handoff"] = json!({ "agent": agent, "sessionId": sid, "cwd": start["cwd"], "name": crate::handoff::name_of(&agent), "to": name });
        } else if let Some(a) = account.filter(|a| !ran_out.is_empty() && a.id != ran_out) {
            prompt["text"] = json!(note(&a.label()) + text);
        }
        // Every app shows these words, also the one whose button this was: it did not write them.
        let origin = self.origin.take();
        self.from_client(start);
        self.from_client(prompt);
        self.origin = origin;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_note_is_no_word_of_the_users() {
        assert_eq!(crate::transcript::prompt_title(&(note("b@x.y") + "Continue")), "Continue");
        assert!(note("</account>").matches("</account>").count() == 2, "{}", note("</account>"));
        assert!(of_a_model(Some("seven_day_opus")) && !of_a_model(Some("seven_day")) && !of_a_model(None));
    }
}
