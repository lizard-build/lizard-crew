//! Several accounts of one agent on this computer (docs/accounts.md): two Claude plans, a ChatGPT
//! plan of each teammate. One of them is in use, and that one is the agent's own sign-in, in the file
//! where the agent keeps it: a terminal, another tool and the agent itself see a normal sign-in, and
//! the agent renews it there. The others wait here, each in a file of its own under `<state>/accounts`.
//!
//! Claude can also be signed in through the project (briefing::agent_env has its token): that account
//! is in the list as `project`, and only whether it is in use is kept here.
//!
//! switch.rs has the host's side: when another account comes into use, and what the chats do then.

use crate::util::{now_ms, read_json, str_of, write_private};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const AGENTS: [&str; 3] = ["claude", "codex", "grok"];
/// The id of the account whose token the project gives Claude.
pub const PROJECT: &str = "project";
/// Accounts of one agent.
const MOST: usize = 10;
/// An agent that renews its token while another account comes into use writes the old one back: in
/// this time that is no choice of the user's.
const SETTLE_MS: u64 = 60_000;
/// A limit that does not say its end.
const UNKNOWN_MS: u64 = 3_600_000;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Account {
    pub id: String,
    pub agent: String,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub added: u64,
    /// The sign-in as the agent wrote it. It never leaves this computer.
    login: Value,
    /// Its limits as last heard (limits.rs), and until when it has nothing left.
    windows: Vec<Value>,
    out: Option<u64>,
}

impl Account {
    pub fn label(&self) -> String {
        self.email.clone().unwrap_or_else(|| if self.id == PROJECT { "the account from Lizard".into() } else { "another account".into() })
    }
    pub fn free(&self, now: u64) -> bool {
        self.out.is_none_or(|t| t <= now)
    }
}

/// What is not one account's.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    /// A chat that meets a limit does not go on with the next account by itself.
    stay: bool,
    /// Claude uses a sign-in of this computer although the project gives one.
    own: bool,
    /// The project's account: its limits.
    project: Account,
    /// The first account of each agent here: conversations from before the second one are its own.
    first: HashMap<String, String>,
}

pub struct Logins {
    home: PathBuf,
    state: PathBuf,
    dir: PathBuf,
    kept: Kept,
    list: Vec<Account>,
    /// The sign-in each agent has now.
    live: HashMap<String, String>,
    /// When this put an account into use, and which.
    put_at: HashMap<String, (u64, String)>,
}

/// Who a sign-in is, and what it consists of.
#[derive(Debug, PartialEq)]
struct Login {
    id: String,
    email: Option<String>,
    plan: Option<String>,
    login: Value,
}

fn id_of(agent: &str, who: &str) -> String {
    Sha256::digest(format!("{agent}:{who}")).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn full<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    str_of(v, key).filter(|s| !s.is_empty())
}

/// Claude Code: the tokens are in `.credentials.json`, whose they are in `.claude.json`.
fn of_claude(creds: &Value, config: &Value) -> Option<Login> {
    let oauth = creds.get("claudeAiOauth")?;
    full(oauth, "refreshToken")?;
    let who = full(oauth, "accountUuid");
    let profile = Some(&config["oauthAccount"]).filter(|p| p.is_object() && (who.is_none() || full(p, "accountUuid").is_none_or(|a| who == Some(a))));
    let of = |key: &str| full(oauth, key).or_else(|| profile.and_then(|p| full(p, key))).unwrap_or("");
    Some(Login {
        id: id_of("claude", &format!("{}:{}", of("accountUuid"), of("organizationUuid"))),
        email: profile.and_then(|p| full(p, "emailAddress")).map(str::to_owned),
        plan: full(oauth, "subscriptionType").map(str::to_owned),
        login: json!({ "claudeAiOauth": oauth, "oauthAccount": profile }),
    })
}

fn claims(token: &str) -> Option<Value> {
    let body = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(token.split('.').nth(1)?.trim_end_matches('=')).ok()?;
    serde_json::from_slice(&body).ok()
}

fn of_codex(auth: &Value) -> Option<Login> {
    let tokens = &auth["tokens"];
    full(tokens, "refresh_token")?;
    let id = claims(full(tokens, "id_token")?)?;
    let more = &id["https://api.openai.com/auth"];
    let account = full(tokens, "account_id").or_else(|| full(more, "chatgpt_account_id")).unwrap_or("");
    let user = full(more, "chatgpt_user_id").or_else(|| full(&id, "sub")).or_else(|| full(&id, "email")).unwrap_or("");
    Some(Login { id: id_of("codex", &format!("{account}:{user}")), email: full(&id, "email").map(str::to_owned),
        plan: full(more, "chatgpt_plan_type").map(str::to_owned), login: auth.clone() })
}

fn of_grok(auth: &Value) -> Option<Login> {
    let e = auth.as_object()?.values().find(|e| full(e, "key").is_some())?;
    let who = full(e, "user_id").or_else(|| full(e, "email")).unwrap_or("");
    Some(Login { id: id_of("grok", who), email: full(e, "email").map(str::to_owned), plan: None, login: auth.clone() })
}

/// The file itself where the path is a link: writing goes by a rename, which would replace the link.
fn write(path: &Path, v: &Value) -> std::io::Result<()> {
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    if let Some(dir) = real.parent() { std::fs::create_dir_all(dir)?; }
    write_private(&real, (serde_json::to_string_pretty(v).unwrap_or_default() + "\n").as_bytes())
}

fn private_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
}

/// Sets one key of a file that also holds other things, or takes it out.
fn set_key(path: &Path, key: &str, v: Option<&Value>) -> std::io::Result<()> {
    let mut whole = match std::fs::read(path) {
        // A file that does not read as JSON is not ours to replace.
        Ok(body) => serde_json::from_slice::<Value>(&body).ok().filter(Value::is_object).ok_or_else(|| std::io::Error::other(format!("{} is not JSON", path.display())))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e),
    };
    if whole.get(key) == v { return Ok(()); }
    match v {
        Some(v) => whole[key] = v.clone(),
        None => { whole.as_object_mut().map(|m| m.remove(key)); }
    }
    write(path, &whole)
}

impl Logins {
    pub fn open(state: &Path, home: &Path) -> Logins {
        let dir = state.join("accounts");
        let mut list: Vec<Account> = std::fs::read_dir(&dir).into_iter().flatten().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| serde_json::from_slice::<Account>(&std::fs::read(e.path()).ok()?).ok())
            .filter(|a| AGENTS.contains(&a.agent.as_str()) && !a.id.is_empty()).collect();
        list.sort_by_key(|a| a.added);
        let kept = serde_json::from_value(read_json(&state.join("accounts.json"))).unwrap_or_default();
        let mut l = Logins { home: home.to_owned(), state: state.to_owned(), dir, kept, list, live: HashMap::new(), put_at: HashMap::new() };
        l.sync(now_ms());
        l
    }

    fn save(&self) {
        let _ = write_private(&self.state.join("accounts.json"), json!(self.kept).to_string().as_bytes());
    }
    fn save_one(&self, id: &str) {
        let Some(a) = self.list.iter().find(|a| a.id == id) else { return };
        let _ = private_dir(&self.dir);
        if let Err(e) = write_private(&self.dir.join(format!("{id}.json")), json!(a).to_string().as_bytes()) { crate::log!("accounts: {id} was not saved: {e}"); }
    }

    fn file(&self, agent: &str) -> PathBuf {
        match agent {
            "claude" => self.home.join(".claude/.credentials.json"),
            "codex" => std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| self.home.join(".codex")).join("auth.json"),
            _ => crate::acp::grok_home(&self.state).unwrap_or_else(|| self.home.join(".grok")).join("auth.json"),
        }
    }

    fn read(&self, agent: &str) -> Option<Login> {
        let v = read_json(&self.file(agent));
        match agent { "claude" => of_claude(&v, &read_json(&self.home.join(".claude.json"))), "codex" => of_codex(&v), _ => of_grok(&v) }
    }

    /// Makes `login` the agent's own sign-in; None signs it out.
    fn put(&self, agent: &str, login: Option<&Value>) -> std::io::Result<()> {
        let file = self.file(agent);
        if agent == "claude" {
            // Its MCP servers' sign-ins are in the same file and stay.
            set_key(&file, "claudeAiOauth", login.map(|l| &l["claudeAiOauth"]))?;
            return set_key(&self.home.join(".claude.json"), "oauthAccount", login.map(|l| &l["oauthAccount"]).filter(|p| p.is_object()));
        }
        match login {
            Some(l) => write(&file, l),
            None => std::fs::remove_file(&file).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }),
        }
    }

    /// The project's token for Claude, if there is one.
    fn given(&self) -> bool {
        crate::briefing::project_env(&self.home).iter().any(|(k, v)| k == "CLAUDE_CODE_OAUTH_TOKEN" && !v.is_empty())
    }

    /// Takes up what the agents and the user did to the sign-ins since: a renewed token, a new
    /// account. True when the list is another one now.
    pub fn sync(&mut self, now: u64) -> bool {
        let was = self.frame();
        for agent in AGENTS {
            let Some(login) = self.read(agent) else { self.live.remove(agent); continue };
            let id = login.id.clone();
            let late = self.put_at.get(agent).filter(|(at, want)| now.saturating_sub(*at) < SETTLE_MS && *want != id).map(|(_, want)| want.clone());
            let known = self.list.iter().any(|a| a.id == id);
            self.take(agent, login, now);
            if let Some(a) = late.filter(|_| known).and_then(|want| self.list.iter().find(|a| a.id == want)) {
                crate::log!("accounts: {agent} wrote the last account back: {} is in use again", a.id);
                if self.put(agent, Some(&a.login)).is_ok() { self.live.insert(agent.into(), a.id.clone()); continue; }
            }
            self.live.insert(agent.into(), id);
        }
        // Signed out here: the project's account is what is left.
        if self.kept.own && !self.live.contains_key("claude") { self.kept.own = false; self.save(); }
        was != self.frame()
    }

    /// Keeps a sign-in, as a new account or as the newest state of the one it is.
    fn take(&mut self, agent: &str, login: Login, now: u64) {
        let Login { id, email, plan, login } = login;
        match self.list.iter_mut().find(|a| a.id == id) {
            Some(a) => {
                if a.login == login && (email.is_none() || a.email == email) && (plan.is_none() || a.plan == plan) { return; }
                (a.login, a.email, a.plan) = (login, email.or(a.email.take()), plan.or(a.plan.take()));
            }
            None => {
                self.list.push(Account { id: id.clone(), agent: agent.into(), email, plan, added: now, login, ..Default::default() });
                if !self.kept.first.contains_key(agent) { self.kept.first.insert(agent.into(), id.clone()); self.save(); }
            }
        }
        self.save_one(&id);
    }

    /// The account the agent works with now.
    pub fn current(&self, agent: &str) -> Option<&str> {
        if agent == "claude" && !self.kept.own && self.given() { return Some(PROJECT); }
        self.live.get(agent).map(String::as_str)
    }
    /// Whose a conversation is that nothing was written down about.
    pub fn first(&self, agent: &str) -> Option<&str> {
        self.kept.first.get(agent).map(String::as_str)
    }

    /// The agent's accounts, in the order they came.
    pub fn of(&self, agent: &str) -> Vec<Account> {
        let project = (agent == "claude" && self.given()).then(|| Account { id: PROJECT.into(), agent: agent.into(), ..self.kept.project.clone() });
        project.into_iter().chain(self.list.iter().filter(|a| a.agent == agent).cloned()).collect()
    }
    pub fn get(&self, agent: &str, id: &str) -> Option<Account> {
        self.of(agent).into_iter().find(|a| a.id == id)
    }

    /// The first account beside the one in use that has something left of its plan, or none.
    pub fn next(&self, agent: &str, now: u64) -> Option<Account> {
        let current = self.current(agent)?;
        self.of(agent).into_iter().find(|a| a.id != current && a.free(now))
    }
    /// The account in use has something left, as far as anyone knows.
    pub fn free(&self, agent: &str, now: u64) -> bool {
        self.current(agent).and_then(|id| self.get(agent, id)).is_some_and(|a| a.free(now))
    }
    /// When the first of them has something left again.
    pub fn back(&self, agent: &str) -> Option<u64> {
        self.of(agent).iter().filter_map(|a| a.out).min()
    }

    /// Claude works with a sign-in of this computer although the project gives one
    /// (briefing::use_own_claude).
    pub fn own_claude(&self) -> bool { self.kept.own }

    /// Claude works with one of several accounts of this computer: signing in again is signing in to
    /// that one again, not to the project's.
    pub fn claude_again(&self) -> bool { self.of("claude").len() > 1 && self.current("claude").is_some_and(|id| id != PROJECT) }

    pub fn auto(&self) -> bool { !self.kept.stay }
    pub fn set_auto(&mut self, on: bool) {
        self.kept.stay = !on;
        self.save();
    }

    fn change(&mut self, agent: &str, id: &str, f: impl FnOnce(&mut Account)) {
        if id == PROJECT && agent == "claude" {
            f(&mut self.kept.project);
            self.save();
        } else if let Some(a) = self.list.iter_mut().find(|a| a.id == id && a.agent == agent) {
            f(a);
            self.save_one(id);
        }
    }

    /// The account in use said its numbers.
    pub fn hear(&mut self, agent: &str, windows: &[Value], now: u64) {
        let Some(id) = self.current(agent).map(str::to_owned) else { return };
        let out = windows.iter().filter(|w| w["pct"].as_u64() >= Some(100)).filter_map(|w| Some(w["resetsAt"].as_u64()? * 1000)).filter(|t| *t > now).max();
        if self.get(agent, &id).is_some_and(|a| a.windows != windows || a.out != out) {
            self.change(agent, &id, |a| (a.windows, a.out) = (windows.to_vec(), out));
        }
    }

    /// This account has nothing left of its plan.
    pub fn ran_out(&mut self, agent: &str, id: &str, until: Option<u64>, now: u64) {
        self.change(agent, id, |a| a.out = Some(until.filter(|t| *t > now).unwrap_or(now + UNKNOWN_MS)));
    }

    /// Puts an account into use. The one before keeps what it has.
    pub fn use_it(&mut self, agent: &str, id: &str, now: u64) -> Result<(), String> {
        self.sync(now);
        if self.current(agent) == Some(id) { return Ok(()); }
        if id == PROJECT {
            if agent != "claude" || !self.given() { return Err("This account is gone.".into()); }
        } else {
            let a = self.list.iter().find(|a| a.id == id && a.agent == agent).ok_or("This account is gone.")?;
            if self.live.get(agent).map(String::as_str) != Some(id) {
                self.put(agent, Some(&a.login)).map_err(|e| format!("Could not change the account: {e}"))?;
                self.put_at.insert(agent.into(), (now, id.to_owned()));
                self.live.insert(agent.into(), id.to_owned());
            }
        }
        if agent == "claude" {
            self.kept.own = id != PROJECT && self.given();
            self.save();
        }
        crate::log!("accounts: {agent} works with {id} now");
        Ok(())
    }

    /// Takes an account off the list. One in use makes room for the next first.
    pub fn remove(&mut self, agent: &str, id: &str, now: u64) -> Result<(), String> {
        self.sync(now);
        if id == PROJECT { return Err("This account is on your Lizard project.".into()); }
        if self.current(agent) == Some(id) {
            let next = self.next(agent, now).or_else(|| self.of(agent).into_iter().find(|a| a.id != id));
            if let Some(next) = next { self.use_it(agent, &next.id, now)?; }
        }
        // The project's may be in use with this one still in its place.
        if self.live.get(agent).map(String::as_str) == Some(id) {
            self.put(agent, None).map_err(|e| format!("Could not remove the account: {e}"))?;
            self.live.remove(agent);
        }
        self.put_at.remove(agent);
        self.list.retain(|a| a.id != id);
        let _ = std::fs::remove_file(self.dir.join(format!("{id}.json")));
        self.sync(now);
        Ok(())
    }

    // ---- signing in to one more ---------------------------------------------------------------

    /// An empty folder for a sign-in, so the account in use is not touched by it.
    pub fn room(&self) -> std::io::Result<PathBuf> {
        let room = self.dir.join("sign-in");
        let _ = std::fs::remove_dir_all(&room);
        private_dir(&room)?;
        Ok(room)
    }

    /// What an agent wrote there becomes an account, and comes into use.
    pub fn signed_in(&mut self, agent: &str, now: u64) -> Result<String, String> {
        let room = self.dir.join("sign-in");
        let login = match agent {
            "claude" => of_claude(&read_json(&room.join(".credentials.json")), &read_json(&room.join(".claude.json"))),
            "codex" => of_codex(&read_json(&room.join("auth.json"))),
            _ => of_grok(&read_json(&room.join("auth.json"))),
        };
        let _ = std::fs::remove_dir_all(&room);
        let login = login.ok_or("The sign-in left no account.")?;
        let id = login.id.clone();
        self.sync(now);
        if !self.list.iter().any(|a| a.id == id) && self.list.iter().filter(|a| a.agent == agent).count() >= MOST {
            return Err(format!("{MOST} accounts are the most."));
        }
        let mine = self.live.get(agent) == Some(&id);
        self.take(agent, login, now);
        self.change(agent, &id, |a| a.out = None);
        // The same account again: its new tokens go where the old ones were.
        if mine {
            if let Some(a) = self.list.iter().find(|a| a.id == id) { self.put(agent, Some(&a.login)).map_err(|e| e.to_string())?; }
        }
        self.use_it(agent, &id, now)?;
        Ok(id)
    }

    /// For Settings: who they are and what is left, never a token.
    pub fn frame(&self) -> Value {
        let lists: serde_json::Map<String, Value> = AGENTS.iter().map(|agent| {
            let current = self.current(agent);
            ((*agent).to_owned(), json!(self.of(agent).iter().map(|a| json!({ "id": a.id, "email": a.email, "plan": a.plan, "used": current == Some(&a.id),
                "until": a.out, "project": a.id == PROJECT })).collect::<Vec<_>>()))
        }).collect();
        json!({ "lists": lists, "auto": self.auto() })
    }
}

/// The name of an account in a chat's line of the list.
pub fn brief(a: &Account) -> Value {
    json!({ "id": a.id, "name": a.label() })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Later than the time `open` writes for the account it finds.
    const T: u64 = 4_000_000_000_000;

    fn token(email: &str, account: &str) -> Value {
        let body = json!({ "email": email, "https://api.openai.com/auth": { "chatgpt_plan_type": "pro", "chatgpt_account_id": account, "chatgpt_user_id": format!("u-{account}") } });
        json!(format!("h.{}.s", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(body.to_string())))
    }
    fn codex(email: &str, account: &str, refresh: &str) -> Value {
        json!({ "auth_mode": "chatgpt", "tokens": { "id_token": token(email, account), "access_token": "a", "refresh_token": refresh, "account_id": account } })
    }
    fn claude(account: &str, refresh: &str) -> Value {
        json!({ "claudeAiOauth": { "accessToken": "a", "refreshToken": refresh, "subscriptionType": "max", "accountUuid": account, "organizationUuid": "o" }, "mcpOAuth": { "linear": { "accessToken": "keep" } } })
    }
    fn profile(account: &str, email: &str) -> Value {
        json!({ "numStartups": 3, "oauthAccount": { "accountUuid": account, "organizationUuid": "o", "emailAddress": email } })
    }
    struct Home { root: PathBuf }
    impl Home {
        fn new(name: &str) -> Home {
            let root = std::env::temp_dir().join(format!("lizard-logins-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            for d in ["state", "home/.claude", "home/.codex"] { std::fs::create_dir_all(root.join(d)).unwrap(); }
            Home { root }
        }
        fn set(&self, file: &str, v: &Value) { std::fs::write(self.root.join("home").join(file), v.to_string()).unwrap(); }
        fn get(&self, file: &str) -> Value { read_json(&self.root.join("home").join(file)) }
        fn open(&self) -> Logins { Logins::open(&self.root.join("state"), &self.root.join("home")) }
        fn room(&self, l: &Logins, file: &str, v: &Value) { std::fs::write(l.room().unwrap().join(file), v.to_string()).unwrap(); }
    }
    impl Drop for Home { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }
    fn emails(l: &Logins, agent: &str) -> Vec<(String, bool)> {
        l.frame()["lists"][agent].as_array().unwrap().iter().map(|a| (a["email"].as_str().unwrap_or("").to_owned(), a["used"] == true)).collect()
    }
    fn two(a: bool) -> Vec<(String, bool)> { vec![("a@x.y".into(), a), ("b@x.y".into(), !a)] }

    #[test]
    fn a_second_chatgpt_account_waits_beside_the_first() {
        let h = Home::new("codex");
        h.set(".codex/auth.json", &codex("a@x.y", "A", "ra1"));
        let mut l = h.open();
        let a = l.current("codex").unwrap().to_owned();
        h.room(&l, "auth.json", &codex("b@x.y", "B", "rb1"));
        let b = l.signed_in("codex", T + 1_000).unwrap();
        assert_eq!((emails(&l, "codex"), l.first("codex")), (two(false), Some(a.as_str())));
        assert_eq!(h.get(".codex/auth.json")["tokens"]["refresh_token"], "rb1");
        assert!(!h.root.join("state/accounts/sign-in").exists());

        // The agent renews its token: that is what comes back when it is in use again.
        h.set(".codex/auth.json", &codex("b@x.y", "B", "rb2"));
        l.use_it("codex", &a, T + 200_000).unwrap();
        assert_eq!(h.get(".codex/auth.json")["tokens"]["refresh_token"], "ra1");
        let mut l = h.open();
        assert_eq!(emails(&l, "codex"), two(true));
        l.use_it("codex", &b, T + 400_000).unwrap();
        assert_eq!(h.get(".codex/auth.json")["tokens"]["refresh_token"], "rb2");

        // Nothing of a token in what the apps get, and the files are the user's alone.
        assert!(!l.frame().to_string().contains("rb2") && !format!("{}", brief(&l.get("codex", &b).unwrap())).contains("rb2"));
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(h.root.join(format!("state/accounts/{b}.json"))).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(h.root.join("home/.codex/auth.json")).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn claude_keeps_its_other_sign_ins_and_settings() {
        let h = Home::new("claude");
        h.set(".claude/.credentials.json", &claude("A", "ra"));
        h.set(".claude.json", &profile("A", "a@x.y"));
        let mut l = h.open();
        let a = l.current("claude").unwrap().to_owned();
        let room = l.room().unwrap();
        std::fs::write(room.join(".credentials.json"), json!({ "claudeAiOauth": claude("B", "rb")["claudeAiOauth"] }).to_string()).unwrap();
        std::fs::write(room.join(".claude.json"), profile("B", "b@x.y").to_string()).unwrap();
        l.signed_in("claude", T + 1_000).unwrap();
        assert_eq!(emails(&l, "claude"), two(false));
        let (creds, config) = (h.get(".claude/.credentials.json"), h.get(".claude.json"));
        assert_eq!((&creds["claudeAiOauth"]["refreshToken"], &creds["mcpOAuth"]["linear"]["accessToken"]), (&json!("rb"), &json!("keep")));
        assert_eq!((&config["oauthAccount"]["emailAddress"], &config["numStartups"]), (&json!("b@x.y"), &json!(3)));
        // A profile that is another account's says nothing about this one.
        h.set(".claude.json", &profile("A", "a@x.y"));
        l.sync(T + 100_000);
        assert_eq!(emails(&l, "claude"), two(false));
        l.use_it("claude", &a, T + 200_000).unwrap();
        assert_eq!(h.get(".claude/.credentials.json")["claudeAiOauth"]["refreshToken"], "ra");
    }

    #[test]
    fn an_agent_that_writes_the_last_account_back_does_not_undo_the_change() {
        let h = Home::new("race");
        h.set(".codex/auth.json", &codex("a@x.y", "A", "ra1"));
        let mut l = h.open();
        let a = l.current("codex").unwrap().to_owned();
        h.room(&l, "auth.json", &codex("b@x.y", "B", "rb1"));
        let b = l.signed_in("codex", T + 1_000).unwrap();
        h.set(".codex/auth.json", &codex("a@x.y", "A", "ra2"));
        l.sync(T + 20_000);
        assert_eq!((l.current("codex"), &h.get(".codex/auth.json")["tokens"]["refresh_token"]), (Some(b.as_str()), &json!("rb1")));
        // What it wrote is the newest of that account.
        l.use_it("codex", &a, T + 100_000).unwrap();
        assert_eq!(h.get(".codex/auth.json")["tokens"]["refresh_token"], "ra2");
        // Much later it is the user's doing, in a terminal.
        h.set(".codex/auth.json", &codex("b@x.y", "B", "rb9"));
        l.sync(T + 900_000);
        assert_eq!(l.current("codex"), Some(b.as_str()));
    }

    #[test]
    fn the_next_account_is_one_with_something_left() {
        let h = Home::new("next");
        h.set(".codex/auth.json", &codex("a@x.y", "A", "ra"));
        let mut l = h.open();
        let a = l.current("codex").unwrap().to_owned();
        assert!(l.next("codex", T + 5).is_none() && l.next("grok", T + 5).is_none());
        h.room(&l, "auth.json", &codex("b@x.y", "B", "rb"));
        let b = l.signed_in("codex", T + 1_000).unwrap();
        l.ran_out("codex", &b, Some(T + 9_000), T + 2_000);
        assert!(!l.free("codex", T + 2_000) && l.free("codex", T + 9_000));
        assert_eq!(l.next("codex", T + 2_000).unwrap().id, a);
        // It said so itself, or a limit without an end.
        l.use_it("codex", &a, T + 3_000).unwrap();
        l.hear("codex", &[json!({ "mins": 300, "pct": 100, "resetsAt": T / 1000 + 20 }), json!({ "mins": 10_080, "pct": 40, "resetsAt": T / 1000 + 90 })], T + 3_000);
        assert!(l.next("codex", T + 4_000).is_none());
        assert_eq!((l.back("codex"), l.next("codex", T + 9_000).map(|n| n.id)), (Some(T + 9_000), Some(b)));
        l.hear("codex", &[json!({ "mins": 300, "pct": 3, "resetsAt": T / 1000 + 40 })], T + 21_000);
        assert!(l.free("codex", T + 21_000));
        l.ran_out("codex", &a, None, T + 21_000);
        assert!(!l.free("codex", T + 22_000) && l.free("codex", T + 21_000 + UNKNOWN_MS));
        // All of it is there after a restart.
        assert_eq!(h.open().get("codex", &a).unwrap().out, Some(T + 21_000 + UNKNOWN_MS));
    }

    #[test]
    fn removing_one_leaves_the_others() {
        let h = Home::new("remove");
        h.set(".codex/auth.json", &codex("a@x.y", "A", "ra"));
        let mut l = h.open();
        let a = l.current("codex").unwrap().to_owned();
        h.room(&l, "auth.json", &codex("b@x.y", "B", "rb"));
        let b = l.signed_in("codex", T + 1_000).unwrap();
        l.remove("codex", &b, T + 2_000).unwrap();
        assert_eq!((emails(&l, "codex"), h.get(".codex/auth.json")["tokens"]["refresh_token"].clone()), (vec![("a@x.y".into(), true)], json!("ra")));
        l.remove("codex", &a, T + 3_000).unwrap();
        assert!(l.of("codex").is_empty() && l.current("codex").is_none() && !h.root.join("home/.codex/auth.json").exists());
        assert!(h.open().of("codex").is_empty());
        assert!(l.use_it("codex", &a, T + 4_000).is_err());
    }

    #[test]
    fn the_projects_claude_account_is_one_of_them() {
        let h = Home::new("project");
        h.set(".claude/.credentials.json", &claude("A", "ra"));
        h.set(".claude.json", &profile("A", "a@x.y"));
        std::fs::create_dir_all(h.root.join("home/.lizard-studio")).unwrap();
        h.set(".lizard-studio/agent-env.json", &json!({ "CLAUDE_CODE_OAUTH_TOKEN": "t" }));
        let mut l = h.open();
        assert_eq!(l.current("claude"), Some(PROJECT));
        let own = l.next("claude", T + 5).unwrap().id;
        l.use_it("claude", &own, T + 1_000).unwrap();
        assert_eq!(h.open().current("claude"), Some(own.as_str()));
        assert!(l.remove("claude", PROJECT, T + 2_000).is_err());
        l.use_it("claude", PROJECT, T + 2_000).unwrap();
        assert_eq!((l.current("claude"), &h.get(".claude/.credentials.json")["claudeAiOauth"]["refreshToken"]), (Some(PROJECT), &json!("ra")));
        // Signed out of its own: nothing but the project's is left.
        l.use_it("claude", &own, T + 3_000).unwrap();
        l.remove("claude", &own, T + 4_000).unwrap();
        assert_eq!(l.current("claude"), Some(PROJECT));
    }

    #[test]
    fn a_broken_file_is_not_replaced() {
        let h = Home::new("broken");
        h.set(".claude/.credentials.json", &claude("A", "ra"));
        h.set(".claude.json", &profile("A", "a@x.y"));
        let l = h.open();
        let file = h.root.join("home/.claude.json");
        std::fs::write(&file, "{ half").unwrap();
        assert!(l.put("claude", None).is_err());
        assert_eq!(std::fs::read_to_string(file).unwrap(), "{ half");
    }
}
