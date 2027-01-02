//! How much of its plan each agent has used: one `limits` frame for every app (the gauge over
//! Settings, Web/pwa/limits.inc.js). Asking starts no chat and spends nothing of a plan. Claude's
//! numbers also come with each of its replies, and that is the only way for a sign-in with a
//! token, which may not ask. ChatGPT's come from Codex (`planUsage`).
//!
//! An agent signed in to a plan that has not told its numbers yet is there with no windows. One
//! with an API key has no plan and is not there.

use crate::util::{home, str_of, write_private};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const AGENTS: [&str; 3] = ["claude", "codex", "grok"];
/// While someone uses an app the agents are asked this often.
const EVERY_MS: u64 = 300_000;
/// An app that opens, or opens the panel, gets numbers this fresh.
const SOON_MS: u64 = 60_000;

/// What an agent said.
#[derive(Debug, PartialEq)]
pub enum Said {
    NoPlan,
    /// Signed in to a plan, and no numbers now: the last ones stay.
    Nothing,
    Windows(Vec<Value>),
}

pub struct Limits {
    file: PathBuf,
    /// Agent → its windows.
    agents: Map<String, Value>,
    looked_at: u64,
    looking: bool,
}

impl Limits {
    pub fn open(state: &Path) -> Limits {
        let file = state.join("limits.json");
        let agents = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Limits { file, agents, looked_at: 0, looking: false }
    }

    pub fn frame(&self) -> Value {
        let agents: Vec<Value> = AGENTS.iter().filter_map(|a| Some(json!({ "agent": a, "windows": self.agents.get(*a)? }))).collect();
        json!({ "type": "limits", "agents": agents })
    }

    /// The frame for every app, when this is news.
    pub fn hear(&mut self, agent: &str, said: Said) -> Option<Value> {
        let was = self.agents.get(agent);
        let now = match said {
            Said::NoPlan => None,
            Said::Nothing => Some(was.cloned().unwrap_or_else(|| json!([]))),
            Said::Windows(list) => Some(json!(list)),
        };
        if was == now.as_ref() { return None; }
        match now {
            Some(windows) => self.agents.insert(agent.to_owned(), windows),
            None => self.agents.remove(agent),
        };
        let _ = write_private(&self.file, json!(self.agents).to_string().as_bytes());
        Some(self.frame())
    }

    /// When the agent's plan is back, if a window of it is used up now: the last of those to end.
    pub fn until(&self, agent: &str, now: u64) -> Option<u64> {
        self.agents.get(agent)?.as_array()?.iter().filter(|w| w["pct"].as_u64() >= Some(100))
            .filter_map(|w| Some(w["resetsAt"].as_u64()? * 1000)).filter(|t| *t > now).max()
    }

    /// Another account may have signed in: the last one's numbers are not its.
    pub fn forget(&mut self, agent: &str) {
        self.agents.remove(agent);
        self.looked_at = 0;
    }

    /// Whether to ask the agents now; the caller does. `used_at`: when someone last did something.
    /// Nobody did since the last look: the numbers stand, and asking Codex would keep the computer
    /// from going to sleep.
    pub fn due(&mut self, now: u64, used_at: u64) -> bool {
        self.start(now, EVERY_MS, used_at >= self.looked_at)
    }
    pub fn due_soon(&mut self, now: u64) -> bool {
        self.start(now, SOON_MS, true)
    }
    fn start(&mut self, now: u64, every: u64, wanted: bool) -> bool {
        if self.looking || !wanted || now.saturating_sub(self.looked_at) < every { return false; }
        (self.looking, self.looked_at) = (true, now);
        true
    }
    pub fn looked(&mut self) {
        self.looking = false;
    }
}

/// Asks who is signed in, then Claude and Grok for their numbers. An agent that could not answer
/// is not in the list.
pub async fn look(state: &Path) -> Vec<(&'static str, Said)> {
    let accounts = crate::accounts::frame(state).await;
    let plan = |agent: &str| {
        let a = &accounts["agents"][agent];
        a["signedIn"].as_bool().map(|signed| signed && a["plan"] != "API key")
    };
    let (claude, grok) = tokio::join!(
        async { match plan("claude")? { true => Some(claude().await), false => Some(Said::NoPlan) } },
        async { match plan("grok")? { true => grok(state).await, false => Some(Said::NoPlan) } },
    );
    let codex = plan("codex").map(|signed| if signed { Said::Nothing } else { Said::NoPlan });
    AGENTS.into_iter().zip([claude, codex, grok]).filter_map(|(agent, said)| Some((agent, said?))).collect()
}

async fn claude() -> Said {
    let ask = crate::daemon::ask_claude(home(), json!({ "subtype": "get_usage", "skip_behaviors": true }));
    match tokio::time::timeout(Duration::from_secs(20), ask).await {
        Ok(Ok(answer)) => of_usage(&answer["response"]["rate_limits"]),
        _ => Said::Nothing,
    }
}

async fn grok(state: &Path) -> Option<Said> {
    match crate::acp::billing(state).await {
        Ok(config) => Some(of_billing(&config)),
        Err(e) => { crate::log!("limits: grok: {e:#}"); None }
    }
}

fn window(mins: u64, used: f64, resets_at: Option<i64>) -> Value {
    // 99.6 % is not all of it.
    let pct = if used >= 100.0 { 100 } else { used.max(0.0).round().min(99.0) as u64 };
    json!({ "mins": mins, "pct": pct, "resetsAt": resets_at })
}

fn seconds(date: &Value) -> Option<i64> {
    date.as_str()?.parse::<jiff::Timestamp>().ok().map(|t| t.as_second())
}

const CLAUDE: [(&str, u64); 2] = [("five_hour", 300), ("seven_day", 10_080)];

fn told(windows: Vec<Value>) -> Said {
    if windows.is_empty() { Said::Nothing } else { Said::Windows(windows) }
}

/// Claude's `get_usage`.
fn of_usage(limits: &Value) -> Said {
    told(CLAUDE.iter().filter_map(|(key, mins)| {
        Some(window(*mins, limits[key]["utilization"].as_f64()?, seconds(&limits[key]["resets_at"])))
    }).collect())
}

/// The `rate_limit_event` line that comes with Claude's replies.
pub fn of_reply(line: &Value) -> Said {
    let windows = &line["rate_limit_info"]["unifiedWindows"];
    told(CLAUDE.iter().filter_map(|(key, mins)| {
        Some(window(*mins, windows[key]["utilization"].as_f64()? * 100.0, windows[key]["resetsAt"].as_i64()))
    }).collect())
}

/// Codex's `planUsage`: the plan's own limit, not one of a single model.
pub fn of_plan_usage(frame: &Value) -> Said {
    let limits = frame["limits"].as_array().map(Vec::as_slice).unwrap_or_default();
    let Some(limit) = limits.iter().find(|l| str_of(l, "limitId") == Some("codex")).or(limits.first()) else { return Said::Nothing };
    told(["primary", "secondary"].iter().filter_map(|key| {
        Some(window(limit[key]["windowDurationMins"].as_u64()?, limit[key]["usedPercent"].as_f64()?, limit[key]["resetsAt"].as_i64()))
    }).collect())
}

/// Grok's `_x.ai/billing`. It leaves the percent out at 0.
fn of_billing(config: &Value) -> Said {
    let period = &config["currentPeriod"];
    match (seconds(&period["start"]), seconds(&period["end"])) {
        (Some(start), Some(end)) if end > start => {
            Said::Windows(vec![window((end - start) as u64 / 60, config["creditUsagePercent"].as_f64().unwrap_or(0.0), Some(end))])
        }
        _ => Said::NoPlan,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_each_agent_says() {
        let usage = json!({ "five_hour": { "utilization": 82.4, "resets_at": "2027-01-02T16:40:00.123456+00:00" },
            "seven_day": { "utilization": 99.7, "resets_at": "2027-01-04T10:00:00+00:00" }, "seven_day_opus": null });
        let five = json!({ "mins": 300, "pct": 82, "resetsAt": 1_798_908_000 });
        assert_eq!(of_usage(&usage), Said::Windows(vec![five.clone(), json!({ "mins": 10_080, "pct": 99, "resetsAt": 1_799_056_800 })]));
        // Before the first message the five hours have not begun.
        assert_eq!(of_usage(&json!({ "five_hour": { "utilization": 0, "resets_at": null }, "seven_day": null })),
            Said::Windows(vec![json!({ "mins": 300, "pct": 0, "resetsAt": null })]));
        // A token may not ask.
        assert_eq!(of_usage(&Value::Null), Said::Nothing);

        let line = json!({ "type": "rate_limit_event", "rate_limit_info": { "unifiedWindows": { "five_hour": { "utilization": 0.82, "resetsAt": 1_798_908_000 } } } });
        assert_eq!(of_reply(&line), Said::Windows(vec![five]));
        assert_eq!(of_reply(&json!({ "rate_limit_info": { "status": "allowed" } })), Said::Nothing);

        let week = json!({ "usedPercent": 41, "windowDurationMins": 10_080, "resetsAt": 9 });
        let frame = json!({ "limits": [{ "limitId": "spark", "primary": { "usedPercent": 100, "windowDurationMins": 300 } },
            { "limitId": "codex", "primary": week, "secondary": null }] });
        assert_eq!(of_plan_usage(&frame), Said::Windows(vec![json!({ "mins": 10_080, "pct": 41, "resetsAt": 9 })]));
        assert_eq!(of_plan_usage(&json!({ "limits": [] })), Said::Nothing);

        let period = json!({ "type": "USAGE_PERIOD_TYPE_WEEKLY", "start": "2026-12-28T15:23:33Z", "end": "2027-01-04T15:23:33Z" });
        assert_eq!(of_billing(&json!({ "currentPeriod": period })), Said::Windows(vec![json!({ "mins": 10_080, "pct": 0, "resetsAt": 1_799_076_213 })]));
        assert_eq!(of_billing(&json!({ "currentPeriod": period, "creditUsagePercent": 100.0 })), Said::Windows(vec![json!({ "mins": 10_080, "pct": 100, "resetsAt": 1_799_076_213 })]));
        assert_eq!(of_billing(&json!({})), Said::NoPlan);
    }

    #[test]
    fn says_only_news_and_keeps_it() {
        let dir = std::env::temp_dir().join(format!("lizard-limits-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut l = Limits::open(&dir);
        assert_eq!(l.frame()["agents"], json!([]));
        let some = || Said::Windows(vec![window(300, 82.0, None)]);
        assert_eq!(l.hear("grok", Said::NoPlan), None);
        assert_eq!(l.hear("codex", Said::Nothing).unwrap()["agents"], json!([{ "agent": "codex", "windows": [] }]));
        assert_eq!(l.hear("claude", some()).unwrap()["agents"][0]["windows"][0]["pct"], 82);
        assert_eq!(l.hear("claude", some()), None);
        // It could not say now: the last numbers stay, after a restart too.
        assert_eq!(l.hear("claude", Said::Nothing), None);
        assert_eq!(Limits::open(&dir).frame(), l.frame());
        l.forget("claude");
        assert_eq!(l.hear("claude", Said::Nothing).unwrap()["agents"][0], json!({ "agent": "claude", "windows": [] }));
        assert_eq!(l.hear("claude", Said::NoPlan).unwrap()["agents"][0]["agent"], "codex");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn asks_while_someone_is_there() {
        let mut l = Limits::open(Path::new("/nowhere"));
        let start = 10 * EVERY_MS;
        assert!(l.due_soon(start));
        assert!(!l.due_soon(start + SOON_MS), "one look at a time");
        l.looked();
        assert!(!l.due(start + SOON_MS, start + 1));
        assert!(!l.due(start + EVERY_MS, start - 1), "nobody did anything since");
        assert!(l.due(start + EVERY_MS, start + 1));
        l.looked();
        assert!(!l.due_soon(start + EVERY_MS + 1));
        assert!(l.due_soon(start + EVERY_MS + SOON_MS));
    }
}
