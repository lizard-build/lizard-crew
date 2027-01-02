//! One chat, another agent: what the new one needs to go on (docs/handoff.md).
//!
//! Each agent keeps its conversations in files of its own, so a chat that changes its agent goes
//! on in a new conversation. The first prompt there carries this block: the user's first message,
//! the last turns, and where the whole conversation lies as plain text (`file`), which this also
//! writes. The panel shows both conversations as one chat (transcript::join). `inbox.rs` has the
//! host's side: when the block goes out, and which conversation follows which.

use crate::transcript;
use crate::util::{clip, str_of};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// The turns a block carries, in bytes: about ten thousand tokens.
const TURNS_MAX: usize = 40_000;
/// The most of one message in a block.
const MESSAGE_MAX: usize = 6_000;
/// The most of a whole conversation's file, its end above all.
const FILE_MAX: usize = 4_000_000;
/// Files kept; the oldest go first.
const FILES_MAX: usize = 200;
/// The panel leaves out of a prompt what stands between these (chat.js CTX_MARK_START).
const MARK: (&str, &str) = ("\u{200b}\u{200b}\u{200b}", "\u{200c}\u{200c}\u{200c}");

/// A message and what the agent ran after it.
#[derive(Debug, PartialEq)]
struct Said {
    user: bool,
    text: String,
    ran: Vec<String>,
}

pub fn name_of(agent: &str) -> &'static str {
    match agent { "codex" => "ChatGPT", "grok" => "Grok", "gemini" => "Gemini", "pi" => "Pi", _ => "Claude" }
}

fn file_of(state: &Path, sid: &str) -> PathBuf {
    let safe: String = sid.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).take(100).collect();
    state.join("handoffs").join(format!("{safe}.md"))
}

/// The user's words in a prompt: no context the panel added, no tags of Claude Code's.
fn words(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(MARK.0) {
        out.push_str(&rest[..start]);
        rest = match rest[start..].find(MARK.1) { Some(end) => &rest[start + end + MARK.1.len()..], None => "" };
    }
    out.push_str(rest);
    transcript::strip_synthetic(&out).trim().to_owned()
}

/// What one tool call did, in a line.
fn ran(name: &str, input: &Value) -> String {
    let what = ["command", "file_path", "path", "pattern", "query", "url", "description", "skill", "prompt"].iter().find_map(|k| str_of(input, k)).unwrap_or("");
    let what = what.split_whitespace().collect::<Vec<_>>().join(" ");
    if what.is_empty() { name.to_owned() } else { format!("{name}: {}", clip(&what, 200)) }
}

/// A conversation's events (as pages send them) as messages, oldest first.
fn said(events: &[Value]) -> Vec<Said> {
    let mut all: Vec<Said> = Vec::new();
    for ev in events {
        let (user, message) = (str_of(ev, "type") == Some("user"), &ev["message"]);
        // An error claude wrote in the agent's place ("You've hit your limit") is not its words.
        if !user && (str_of(ev, "type") != Some("assistant") || str_of(message, "model") == Some("<synthetic>")) { continue; }
        let (mut texts, mut calls) = (Vec::new(), Vec::new());
        match &message["content"] {
            Value::String(s) => texts.push(s.clone()),
            Value::Array(blocks) => for b in blocks {
                match str_of(b, "type") {
                    Some("text") => texts.push(str_of(b, "text").unwrap_or("").to_owned()),
                    Some("image") if user => texts.push("(an image)".into()),
                    Some("tool_use") => calls.push(ran(str_of(b, "name").unwrap_or("a tool"), &b["input"])),
                    _ => {}
                }
            },
            _ => {}
        }
        let text = texts.join("\n\n");
        let text = if user { words(&text) } else { text.trim().to_owned() };
        match all.last_mut().filter(|last| last.user == user) {
            // One reply comes in several events; its words go together, as do the tools between them.
            Some(last) if !user => {
                if !text.is_empty() { last.text = if last.text.is_empty() { text } else { format!("{}\n\n{text}", last.text) }; }
                last.ran.extend(calls);
            }
            _ if text.is_empty() && calls.is_empty() => {}
            _ => all.push(Said { user, text, ran: calls }),
        }
    }
    all
}

/// The middle of a long message goes: how it began and how it ended say the most.
fn shorter(text: &str, max: usize) -> String {
    if text.len() <= max { return text.to_owned(); }
    let head = clip(text, max * 2 / 3);
    let from = (text.len() - max / 3..text.len()).find(|i| text.is_char_boundary(*i)).unwrap_or(text.len());
    format!("{}\n[…]\n{}", head.trim_end(), text[from..].trim_start())
}

fn written(s: &Said, who: &str, max: usize, calls: usize) -> String {
    let mut out = format!("### {}\n{}\n", if s.user { "User" } else { who }, shorter(&s.text, max));
    if !s.ran.is_empty() {
        let skip = s.ran.len().saturating_sub(calls);
        out.push_str("Ran:\n");
        if skip > 0 { out.push_str(&format!("- ({skip} more before these)\n")); }
        for r in &s.ran[skip..] { out.push_str(&format!("- {r}\n")); }
    }
    out
}

/// The block for the prompt that begins the new conversation, and the user's first message.
/// `from`: { agent, sessionId, cwd, name, to }. `before`: when that conversation went on from
/// another itself, that one's id and the chat's first message.
pub fn block(state: &Path, from: &Value, events: Result<Vec<Value>, String>, before: Option<(&str, &str)>) -> (String, String) {
    let sid = str_of(from, "sessionId").unwrap_or("");
    let who = str_of(from, "name").filter(|n| !n.is_empty()).unwrap_or_else(|| name_of(str_of(from, "agent").unwrap_or("")));
    let meta = json!({ "agent": from["agent"], "sessionId": sid, "cwd": from["cwd"], "name": who, "to": from["to"] });
    let (all, lost) = match events { Ok(e) => (said(&e), None), Err(e) => (Vec::new(), Some(e)) };
    let ask = before.map(|(_, a)| a.to_owned()).filter(|a| !a.is_empty())
        .or_else(|| all.iter().find(|s| s.user && !s.text.is_empty()).map(|s| shorter(&s.text, MESSAGE_MAX))).unwrap_or_default();

    let mut text = format!("You take over this chat from {who}. To the user it is one chat and they see all of it, so go on from where it stopped: no greeting, no recap. \
The files are as {who} left them. Servers and background jobs it had running may have stopped.\n");
    if let Some(e) = &lost {
        text.push_str(&format!("What was said could not be read ({e}). Look at the files, and ask the user what you still need.\n"));
    } else {
        match keep(state, sid, who, &all, before.map(|(b, _)| b)) {
            Ok(file) => text.push_str(&format!("Below are the user's first message and the latest ones. The whole conversation, with what {who} ran, is in {}: search it when you need something older.\n", file.display())),
            Err(e) => {
                crate::log!("handoff: the conversation's file could not be written: {e}");
                text.push_str("Below are the user's first message and the latest ones.\n");
            }
        }
    }
    let mut tail: Vec<String> = Vec::new();
    let mut size = 0;
    for s in all.iter().rev() {
        let w = written(s, who, MESSAGE_MAX, 12);
        if size + w.len() > TURNS_MAX && !tail.is_empty() { break; }
        size += w.len();
        tail.push(w);
    }
    tail.reverse();
    // The first message is there already in a short chat.
    if !ask.is_empty() && (tail.len() < all.len() || before.is_some()) {
        text.push_str(&format!("\n## The user's first message\n{ask}\n"));
    }
    if !tail.is_empty() { text.push_str(&format!("\n## The latest messages, oldest first\n{}", tail.join("\n"))); }
    (format!("{}{}\n\n{}", MARK.0, crate::bots::block("handoff", meta, &format!("{text}\n")), MARK.1), ask)
}

/// The conversation as text on disk, after the one it went on from (`before`: that one's id).
fn keep(state: &Path, sid: &str, who: &str, all: &[Said], before: Option<&str>) -> std::io::Result<PathBuf> {
    let file = file_of(state, sid);
    let folder = state.join("handoffs");
    std::fs::create_dir_all(&folder)?;
    let mut text = before.and_then(|b| std::fs::read_to_string(file_of(state, b)).ok()).unwrap_or_default();
    if !text.is_empty() { text.push_str(&format!("\n\n# {who} went on from here\n\n")); }
    for s in all { text.push_str(&written(s, who, usize::MAX, usize::MAX)); text.push('\n'); }
    if text.len() > FILE_MAX {
        let from = (text.len() - FILE_MAX..text.len()).find(|i| text.is_char_boundary(*i)).unwrap_or(0);
        text = format!("(The beginning is cut.)\n{}", &text[from..]);
    }
    crate::util::write_private(&file, text.as_bytes())?;
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&folder)?.flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "md")).filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    files.sort();
    for (_, old) in files.iter().take(files.len().saturating_sub(FILES_MAX)) { let _ = std::fs::remove_file(old); }
    Ok(file)
}

/// The prompt with the block: before the user's words, or after a slash command, which has to
/// stand first for the agent to take it as one.
pub fn with(block: &str, text: &str) -> String {
    if text.starts_with('/') { format!("{text}\n\n{block}") } else { format!("{block}{text}") }
}

/// The conversation of a chat whose agent keeps it in a file transcript.rs can read: all but ChatGPT's.
pub fn read(sid: &str, cwd: Option<&str>) -> Result<Vec<Value>, String> {
    let file = transcript::find(sid, cwd).ok_or("its file is gone")?;
    transcript::read_batches(&file, usize::MAX).map(|b| b.into_iter().flatten().collect()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(text: &str) -> Value { json!({ "type": "user", "message": { "role": "user", "content": text } }) }
    fn reply(text: &str) -> Value { json!({ "type": "assistant", "message": { "model": "m", "content": [{ "type": "text", "text": text }] } }) }
    fn tool(name: &str, input: Value) -> Value { json!({ "type": "assistant", "message": { "model": "m", "content": [{ "type": "tool_use", "id": "t", "name": name, "input": input }] } }) }
    fn result() -> Value { json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "t", "content": "a lot" }] } }) }
    fn state(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lizard-handoff-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_reply_is_one_message_with_what_it_ran() {
        let limit = json!({ "type": "assistant", "message": { "model": "<synthetic>", "content": [{ "type": "text", "text": "You've hit your limit" }] } });
        let all = said(&[user("\u{200b}\u{200b}\u{200b}tabs\u{200c}\u{200c}\u{200c}Fix it<system-reminder>x</system-reminder>"), reply("Looking."),
            tool("Bash", json!({ "command": "npm\n test" })), result(), reply("Fixed."), user("And now?"), limit]);
        assert_eq!(all, [
            Said { user: true, text: "Fix it".into(), ran: vec![] },
            Said { user: false, text: "Looking.\n\nFixed.".into(), ran: vec!["Bash: npm test".into()] },
            Said { user: true, text: "And now?".into(), ran: vec![] },
        ]);
    }

    #[test]
    fn a_short_chat_goes_over_whole() {
        let d = state("short");
        let from = json!({ "agent": "claude", "sessionId": "s1", "cwd": "/w", "to": "ChatGPT" });
        let (b, ask) = block(&d, &from, Ok(vec![user("Fix the </handoff> page"), reply("Done.")]), None);
        assert_eq!(ask, "Fix the </handoff> page");
        assert!(b.starts_with("\u{200b}\u{200b}\u{200b}<handoff>{") && b.ends_with("\u{200c}\u{200c}\u{200c}"));
        assert_eq!(b.matches("</handoff>").count(), 1);
        assert!(!b.contains("first message\nFix") && b.contains("### User\nFix the") && b.contains("### Claude\nDone."));
        let file = d.join("handoffs/s1.md");
        assert!(b.contains(&file.display().to_string()));
        assert!(std::fs::read_to_string(file).unwrap().contains("### Claude\nDone."));
        // The prompt's own words are all the chat's title takes.
        assert_eq!(transcript::prompt_title(&with(&b, "Go on")), "Go on");
        assert!(with(&b, "/review it").starts_with("/review it\n\n"));
    }

    #[test]
    fn a_long_chat_keeps_its_first_message_and_its_end() {
        let d = state("long");
        let mut events = vec![user("The very first task")];
        for i in 0..300 { events.push(reply(&format!("answer {i} {}", "x".repeat(400)))); events.push(user(&format!("question {i}"))); }
        events.push(reply(&"я".repeat(20_000)));
        let from = json!({ "agent": "codex", "sessionId": "s2", "to": "Claude" });
        let (b, ask) = block(&d, &from, Ok(events), None);
        assert_eq!(ask, "The very first task");
        assert!(b.len() < TURNS_MAX + 4_000, "{}", b.len());
        assert!(b.contains("## The user's first message\nThe very first task") && b.contains("question 299") && !b.contains("question 10\n") && b.contains("[…]"));
        // The next agent still gets the first message, and a file with both parts.
        let from = json!({ "agent": "claude", "sessionId": "s3", "to": "Grok" });
        let (b, _) = block(&d, &from, Ok(vec![user("go on"), reply("Went on.")]), Some(("s2", &ask)));
        assert!(b.contains("## The user's first message\nThe very first task"));
        let file = std::fs::read_to_string(d.join("handoffs/s3.md")).unwrap();
        assert!(file.contains("question 10\n") && file.contains("# Claude went on from here") && file.contains("Went on."));
    }

    #[test]
    fn a_conversation_that_cannot_be_read_says_so() {
        let (b, ask) = block(&state("lost"), &json!({ "agent": "codex", "sessionId": "x" }), Err("no server".into()), None);
        assert!(ask.is_empty() && b.contains("could not be read (no server)") && !b.contains("##"));
    }
}
