//! What a chat needs of the host beyond its turns: the marks the user puts on it in the list
//! (chat_book.rs) and when they go, and its move to another agent (handoff.rs). A child of
//! daemon.rs, so it works on the Hub's own chats.

use super::*;
use crate::chat_book::Mark;
use crate::handoff;

#[derive(Default)]
pub(super) struct Inbox {
    /// Chats whose conversation is being read for the agent that takes over: what their apps sent
    /// meanwhile, in order.
    waits: HashMap<String, Vec<(Option<u64>, Value)>>,
    /// Chats whose new agent has not begun a turn yet: the conversation they leave, and the block
    /// every prompt there carries until one does (a turn Codex refused, a sign-in first).
    owed: HashMap<String, (Value, String)>,
}

/// A conversation was read: the prompt (or the edited one) goes on its way with the block.
pub(super) struct Handed {
    chat: String,
    origin: Option<u64>,
    msg: Value,
    from: Value,
    block: String,
}

/// What must not pass a prompt that waits in `Inbox::waits`.
const AFTER_PROMPT: &[&str] = &["prompt", "interrupt", "rewind", "start", "restartSession", "close", "stop", "chatWake", "permissionResult"];

impl Hub {
    /// The app's messages about the list and about a change of agent. True when nothing more is to do.
    pub(super) fn from_inbox(&mut self, kind: &str, id: &str, msg: &mut Value) -> bool {
        if let Some(waits) = self.inbox.waits.get_mut(id).filter(|_| AFTER_PROMPT.contains(&kind)) {
            waits.push((self.origin, msg.take()));
            return true;
        }
        match kind {
            // Done and Snooze, and their undoing (no `mark`).
            "chatMark" => {
                let Some(sid) = str_of(msg, "sessionId") else { return true };
                let now = now_ms();
                let mark = match (str_of(msg, "mark"), msg.get("until").and_then(Value::as_u64)) {
                    (Some("done"), _) => Some(Mark::Done(now)),
                    (Some("snoozed"), Some(until)) if until > now => Some(Mark::Snoozed(until)),
                    _ => None,
                };
                self.book.set_mark(sid, mark);
                true
            }
            "chatLater" => { self.chat_later(msg); true }
            "chatWatch" => { self.chat_watch(msg); true }
            // The user writes in the chat: it is neither done nor put off. A prompt the host sends
            // (no app behind it) leaves a snooze as it is.
            "prompt" => {
                if self.origin.is_some() {
                    let sid = msg.pointer("/handoff/sessionId").and_then(Value::as_str).map(str::to_owned).or_else(|| self.sid_of(id));
                    if let Some(sid) = sid { self.book.set_mark(&sid, None); self.watch_user(&sid); }
                }
                self.hands_over(kind, id, msg)
            }
            "rewind" => self.hands_over(kind, id, msg),
            "loadTranscript" => { self.bot_page(id, msg); self.joins(msg); false }
            "close" | "stop" => { self.inbox.owed.remove(id); false }
            _ => false,
        }
    }

    // ---- another agent in the same chat (docs/handoff.md) --------------------------------------

    /// A prompt whose chat leaves `handoff` { agent, sessionId, cwd, name, to } for another agent,
    /// or the edit of the first one there (`handoff: true`). True: it waits for that conversation
    /// to be read, and comes back with the block (handed).
    fn hands_over(&mut self, kind: &str, id: &str, msg: &mut Value) -> bool {
        let Some(mut given) = msg.as_object_mut().map(|m| m.remove("handoff").unwrap_or(Value::Null)) else { return false };
        if self.incognito.has(id) { return false; }
        // A bot's agent is not the app's to change.
        let bot = crate::bots::parse(id).is_some();
        if bot { given = if kind == "prompt" { self.bot_leaves(id) } else { Value::Null }; }
        let from = if kind == "rewind" {
            if given != json!(true) { return false; }
            let Some(from) = self.sid_of(id).and_then(|sid| self.book.from(&sid).cloned()) else { return false };
            from
        } else if string_of(&given, "sessionId").is_some() {
            json!({ "agent": string_of(&given, "agent").unwrap_or_else(|| "claude".into()), "sessionId": given["sessionId"], "cwd": given["cwd"], "name": given["name"], "to": given["to"] })
        } else {
            // A bot's gets it after the bot's own notes (from_client).
            if !bot { self.owed(id, msg); }
            return false;
        };
        let sid = string_of(&from, "sessionId").unwrap_or_default();
        let cwd = string_of(&from, "cwd").map(|c| crate::cloud_files::real_path(&c).to_string_lossy().into_owned());
        let before = self.book.from(&sid).map(|f| (string_of(f, "sessionId").unwrap_or_default(), string_of(f, "ask").unwrap_or_default()));
        let codex = (str_of(&from, "agent") == Some("codex")).then(|| self.codex.whole(sid.clone()));
        let (state, tx, chat, origin, msg) = (self.opts.state.clone(), self.tx.clone(), id.to_owned(), self.origin, msg.take());
        self.inbox.waits.insert(chat.clone(), Vec::new());
        tokio::spawn(async move {
            let events = match codex {
                Some(read) => Some(read.await),
                None => None,
            };
            let about = from.clone();
            let made = tokio::task::spawn_blocking(move || {
                let events = events.unwrap_or_else(|| handoff::read(&sid, cwd.as_deref()));
                if let Err(e) = &events { log!("handoff: {sid} could not be read: {e}"); }
                handoff::block(&state, &about, events, before.as_ref().map(|(b, a)| (b.as_str(), a.as_str())))
            }).await;
            let (block, ask) = made.unwrap_or_default();
            let mut from = from;
            from["ask"] = json!(ask);
            let _ = tx.send(Ev::Handed(Box::new(Handed { chat, origin, msg, from, block })));
        });
        true
    }

    /// What was said before, for the prompt that begins the new conversation.
    pub(super) fn owed(&self, id: &str, msg: &mut Value) {
        if let Some((_, block)) = self.inbox.owed.get(id) { msg["text"] = json!(handoff::with(block, str_of(msg, "text").unwrap_or(""))); }
    }

    /// The chat is on its way to a new conversation, and its first turn has not begun.
    pub(super) fn goes_over(&self, id: &str) -> bool { self.inbox.owed.contains_key(id) }

    /// The conversation is read: its prompt goes on, then what came after it.
    pub(super) fn handed(&mut self, h: Handed) {
        let Handed { chat, origin, mut msg, from, block } = h;
        let after = self.inbox.waits.remove(&chat).unwrap_or_default();
        if str_of(&msg, "type") == Some("rewind") {
            msg["text"] = json!(handoff::with(&block, str_of(&msg, "text").unwrap_or("")));
        } else {
            self.inbox.owed.insert(chat, (from, block));
        }
        for (origin, msg) in std::iter::once((origin, msg)).chain(after) {
            self.origin = origin.filter(|o| self.clients.contains_key(o));
            self.from_client(msg);
        }
        self.origin = None;
    }

    /// The new agent's first turn began: its conversation takes the old one's place in the list.
    pub(super) fn after_inbox(&mut self) {
        if self.inbox.owed.is_empty() { return; }
        let begun: Vec<(String, String, String)> = self.inbox.owed.iter().filter_map(|(id, (from, _))| {
            let (sid, agent) = match self.codex_router.begun(id) {
                Some(sid) => (sid, "codex".to_owned()),
                None => self.sessions.get(id).filter(|s| s.saw_init).and_then(|s| Some((s.session_id.clone()?, s.agent.clone())))?,
            };
            (from["sessionId"] != json!(sid)).then(|| (id.clone(), sid, agent))
        }).collect();
        for (id, sid, agent) in begun {
            if let Some((from, _)) = self.inbox.owed.remove(&id) { self.book.take_over(&sid, &agent, from); }
        }
    }

    /// A page of a chat that changed its agent: which conversation it is from, and which comes
    /// before that one (transcript::join).
    fn joins(&self, msg: &mut Value) {
        let Some(shown) = string_of(msg, "sessionId") else { return };
        let cursor = msg.get("cursor").cloned().unwrap_or(Value::Null);
        let (mut at, mut sid) = (Value::Null, shown.clone());
        if str_of(&cursor, "kind") == Some("earlier") {
            let Some(earlier) = string_of(&cursor, "sessionId") else { return };
            for key in ["agent", "sessionId", "cwd", "cursor"] { msg[key] = cursor.get(key).cloned().unwrap_or(Value::Null); }
            at = json!({ "agent": cursor["agent"], "sessionId": earlier, "cwd": cursor["cwd"] });
            sid = earlier;
        }
        let from = self.book.from(&sid).cloned().unwrap_or(Value::Null);
        msg["join"] = if at.is_null() && from.is_null() { Value::Null } else { json!({ "shown": shown, "at": at, "from": from }) };
    }

    /// The conversation a chat holds, whatever its agent.
    pub(super) fn sid_of(&self, id: &str) -> Option<String> {
        self.sessions.get(id).and_then(|s| s.session_id.clone())
            .or_else(|| self.codex_router.tabs().find(|(_, chat)| *chat == id).map(|(sid, _)| sid.clone()))
    }

    /// A chat's state moved from `was` to `now` (tell_states): what that does to its mark.
    pub(super) fn mark_news(&mut self, id: &str, was: Option<&ChatState>, now: &ChatState) {
        let Some(sid) = now.session_id.as_deref() else { return };
        let new = |flag: fn(&ChatState) -> bool| flag(now) && !was.is_some_and(flag);
        if now.running != was.is_some_and(|s| s.running) { self.watch_turn(id, sid, !now.running); }
        if new(|s| s.running) {
            self.book.works(sid);
            self.book.set_stop(sid, None);
        }
        if new(|s| s.waiting) || new(|s| s.failed) { self.book.calls(sid); }
    }

    /// Every 30 seconds.
    pub(super) fn tick_inbox(&mut self) {
        if !self.book.loaded { return; }
        let back = self.book.wake(now_ms());
        if back.is_empty() { return; }
        let tabs = self.canonical_tabs();
        for (sid, title) in back {
            let chat = tabs.get(&sid).cloned().unwrap_or_else(|| format!("cloud-{sid}"));
            self.notify(crate::push::Note { title: if title.is_empty() { "Lizard Crew".into() } else { title }, body: "The snooze is over.".into(), chat });
        }
    }
}
