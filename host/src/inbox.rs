//! What the chat list needs of the host beyond the list itself (chat_book.rs): the marks the user
//! puts on chats, and when they go. A child of daemon.rs, so it works on the Hub's own chats.

use super::*;
use crate::chat_book::Mark;

impl Hub {
    /// The app's messages about the list. True when it was one.
    pub(super) fn from_inbox(&mut self, kind: &str, id: &str, msg: &Value) -> bool {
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
            // The user writes in the chat: it is neither done nor put off. A prompt the host sends
            // (no app behind it) leaves a snooze as it is.
            "prompt" => {
                if self.origin.is_some() {
                    if let Some(sid) = self.sid_of(id) { self.book.set_mark(&sid, None); }
                }
                false
            }
            _ => false,
        }
    }

    /// The conversation a chat holds, whatever its agent.
    pub(super) fn sid_of(&self, id: &str) -> Option<String> {
        self.sessions.get(id).and_then(|s| s.session_id.clone())
            .or_else(|| self.codex_router.tabs().find(|(_, chat)| *chat == id).map(|(sid, _)| sid.clone()))
    }

    /// A chat's state moved from `was` to `now` (tell_states): what that does to its mark.
    pub(super) fn mark_news(&mut self, was: Option<&ChatState>, now: &ChatState) {
        let Some(sid) = now.session_id.as_deref() else { return };
        let new = |flag: fn(&ChatState) -> bool| flag(now) && !was.is_some_and(flag);
        if new(|s| s.running) { self.book.works(sid); }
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
