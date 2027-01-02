//! Where a chat's work stands on GitHub, for the line over the composer: `pull`.
//!
//! The panel names the repository the chat works in (`root`, from `gitDiff`) and, when it saw one,
//! the pull request the chat opened (`known`: `{repo, number}`), which outlives the folder: agents
//! work in worktrees and remove them after the merge. The answer is about the pull request of the
//! branch that is checked out, else about the known one: its checks, the checks of the merge
//! commit, and the release that came of it.
//!
//! GitHub is asked through `gh`, as the agents do, so it needs no key of ours. Without `gh`, its
//! sign-in or a GitHub remote the answer is `ok: false`, and the line says what it can without it.

use crate::util::{ms_of_iso, now_ms, str_of};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::process::Command;

/// How long an answer serves: several devices ask about the same pull request.
const FRESH: Duration = Duration::from_secs(5);
/// How long checks usually take changes slowly.
const USUAL_FRESH: Duration = Duration::from_secs(3600);
const TIMEOUT: Duration = Duration::from_secs(20);

const CHECKS: &str = "statusCheckRollup{contexts(first:100){nodes{__typename ... on CheckRun{name status conclusion startedAt completedAt detailsUrl} ... on StatusContext{context state createdAt targetUrl}}}}";
const TIMES: &str = "statusCheckRollup{contexts(first:60){nodes{... on CheckRun{name conclusion startedAt completedAt}}}}";

/// Which pull request.
enum Of<'a> {
    Branch(&'a str),
    Number(u64),
}

/// Answers `{type: "pull", id, root, known?}` with `{type: "pull", id, root, now, ok, repo, branch,
/// main, can, pull}`: `main` is the default branch, `can` says whether the user may merge there.
pub async fn reply(id: &str, msg: &Value) -> Value {
    let root = str_of(msg, "root").unwrap_or("");
    let mut out = json!({ "type": "pull", "id": id, "root": root, "ok": false, "pull": null });
    if std::path::Path::new(root).is_dir() {
        if let (Some(branch), Some(repo)) = tokio::join!(crate::git::branch_of(root), crate::git::origin_of(root)) {
            if let Some(repo) = github_repo(&repo) {
                out["branch"] = json!(branch);
                if let Some(found) = find(&repo, Of::Branch(&branch), FRESH).await {
                    let pull = (str_of(&found, "main") != Some(branch.as_str())).then(|| found["pull"].clone()).unwrap_or(Value::Null);
                    for key in ["main", "can"] { out[key] = found[key].clone(); }
                    out["ok"] = json!(true);
                    out["repo"] = json!(repo);
                    if let Some(head) = str_of(&pull, "head") {
                        out["local"] = json!(crate::git::unpushed(root, head).await);
                        out["pull"] = pull;
                    }
                }
            }
        }
    }
    if out["pull"].is_null() {
        let known = &msg["known"];
        if let (Some(repo), Some(number)) = (str_of(known, "repo").filter(|r| is_repo(r)), known["number"].as_u64()) {
            if let Some(found) = find(repo, Of::Number(number), FRESH).await.filter(|f| !f["pull"].is_null()) {
                // Of another branch than the one that is checked out, or of no folder at all.
                out["known"] = json!(true);
                out["ok"] = json!(true);
                out["pull"] = found["pull"].clone();
                if out["repo"].is_null() { out["repo"] = json!(repo); }
                if out["can"].is_null() { out["can"] = found["can"].clone(); }
            }
        }
    }
    out["now"] = json!(now_ms());
    out
}

/// Something a person or a bot wrote on a pull request.
#[derive(Clone, Debug, Default)]
pub struct Word {
    pub author: String,
    pub body: String,
    pub at: u64,
    pub url: String,
    /// The file and the line it is about.
    pub place: String,
    pub kind: &'static str,
    pub review: bool,
    /// From the account `gh` is signed in with: the user's, and the agent's too.
    pub own: bool,
    /// From someone who may change the repository. Of a bot, only what it says about the code: many
    /// write a line about a preview after every push.
    pub trusted: bool,
}

/// A pull request for its watch (pull_watch.rs): as the panel gets it, with `pushedAt`, and what
/// was written there.
pub async fn look(repo: &str, number: u64) -> Option<(Value, Vec<Word>)> {
    let (owner, name) = repo.split_once('/')?;
    let k = number.to_string();
    const WHO: &str = "author{login __typename} authorAssociation body url";
    let query = format!("query($o:String!,$n:String!,$k:Int!){{viewer{{login}} repository(owner:$o,name:$n){{isPrivate pullRequest(number:$k){{\
        commits(last:1){{nodes{{commit{{committedDate}}}}}} comments(last:30){{nodes{{{WHO} createdAt}}}} reviews(last:20){{nodes{{{WHO} state submittedAt}}}} \
        reviewThreads(last:50){{nodes{{isResolved comments(last:10){{nodes{{{WHO} createdAt path line}}}}}}}}}}}}}}");
    let vars = [("o", owner), ("n", name), ("k", k.as_str())];
    let (found, said) = tokio::join!(find(repo, Of::Number(number), Duration::ZERO), gh(&query, &vars));
    let (mut pull, said) = (found?["pull"].take(), said?);
    let p = &said["repository"]["pullRequest"];
    if !pull.is_object() || !p.is_object() { return None; }
    pull["pushedAt"] = json!(nodes(&p["commits"]).next().and_then(|c| ms(&c["commit"], "committedDate")));
    Some((pull, words(p, str_of(&said["viewer"], "login").unwrap_or(""), said["repository"]["isPrivate"] == json!(true))))
}

fn words(p: &Value, viewer: &str, private: bool) -> Vec<Word> {
    let word = |c: &Value, kind: &'static str, at: &str| {
        let (author, bot) = (str_of(&c["author"], "login").unwrap_or("someone"), str_of(&c["author"], "__typename") == Some("Bot"));
        let team = private || matches!(str_of(c, "authorAssociation"), Some("OWNER" | "MEMBER" | "COLLABORATOR"));
        Word {
            author: author.to_owned(), body: str_of(c, "body").unwrap_or("").trim().to_owned(), at: ms(c, at).unwrap_or(0), url: str_of(c, "url").unwrap_or("").to_owned(),
            place: str_of(c, "path").map(|f| c["line"].as_u64().map_or_else(|| f.to_owned(), |l| format!("{f}:{l}"))).unwrap_or_default(),
            kind, review: kind != "comment", own: author == viewer, trusted: if bot { kind != "comment" } else { team },
        }
    };
    let mut all: Vec<Word> = nodes(&p["comments"]).map(|c| word(c, "comment", "createdAt")).collect();
    for r in nodes(&p["reviews"]) {
        let asks = str_of(r, "state") == Some("CHANGES_REQUESTED");
        let mut w = word(r, if asks { "review that asks for changes" } else { "review" }, "submittedAt");
        // A bot's summary of a review says nothing its lines do not.
        if str_of(&r["author"], "__typename") == Some("Bot") { w.trusted = asks; }
        all.push(w);
    }
    all.extend(nodes(&p["reviewThreads"]).filter(|t| t["isResolved"] != json!(true)).flat_map(|t| nodes(&t["comments"])).map(|c| word(c, "comment on a line", "createdAt")));
    // An approval without a word asks for nothing.
    all.retain(|w| w.at > 0 && (!w.body.is_empty() || w.kind == "review that asks for changes"));
    all.sort_by_key(|w| w.at);
    if all.len() > 20 { all.drain(..all.len() - 20); }
    all
}

/// The failed checks (name, address) once none of them runs any more, and when the last one failed.
pub fn failed(pull: &Value) -> Option<(Vec<(String, String)>, u64)> {
    let all = pull["checks"].as_array()?;
    if all.iter().any(|c| matches!(str_of(c, "state"), Some("run" | "wait"))) { return None; }
    let bad: Vec<&Value> = all.iter().filter(|c| str_of(c, "state") == Some("bad") && c["cancelled"] != json!(true)).collect();
    let of = |c: &Value, key| str_of(c, key).unwrap_or("").to_owned();
    (!bad.is_empty()).then(|| (bad.iter().map(|c| (of(c, "name"), of(c, "url"))).collect(), bad.iter().filter_map(|c| c["end"].as_u64().or(c["start"].as_u64())).max().unwrap_or(0)))
}

/// Every check passed, and there are some.
pub fn passed(pull: &Value) -> bool {
    pull["conflicts"] != json!(true) && pull["checks"].as_array().is_some_and(|all| !all.is_empty() && all.iter().all(|c| str_of(c, "state") == Some("ok")))
}

/// When the checks that run are done, by the time they usually take (ten minutes when nobody
/// knows); None when none runs.
pub fn ends(pull: &Value, now: u64) -> Option<u64> {
    pull["checks"].as_array()?.iter().filter(|c| matches!(str_of(c, "state"), Some("run" | "wait")))
        .map(|c| c["start"].as_u64().unwrap_or(now) + c["usual"].as_u64().unwrap_or(600_000) + 20_000).max()
}

/// The repository's pull request, with how long its checks usually take while some still run.
async fn find(repo: &str, of: Of<'_>, fresh: Duration) -> Option<Value> {
    let (owner, name) = repo.split_once('/')?;
    let (key, pick, var) = match of {
        Of::Branch(b) => (format!("{repo} {b}"), "pullRequests(headRefName:$b,first:5,orderBy:{field:CREATED_AT,direction:DESC}){nodes{...P}}", ("b", b.to_owned())),
        Of::Number(n) => (format!("{repo}#{n}"), "pullRequest(number:$k){...P}", ("k", n.to_string())),
    };
    let kind = if var.0 == "k" { "$k:Int!" } else { "$b:String!" };
    let query = format!("query($o:String!,$n:String!,{kind}){{repository(owner:$o,name:$n){{viewerPermission defaultBranchRef{{name}} \
        releases(first:10,orderBy:{{field:CREATED_AT,direction:DESC}}){{nodes{{tagName url isDraft tagCommit{{oid}}}}}} {pick}}}}} \
        fragment P on PullRequest{{number title url state isDraft isCrossRepository mergeable mergeStateStatus reviewDecision updatedAt mergedAt closedAt baseRefName headRefName headRefOid additions deletions \
        commits(last:1){{nodes{{commit{{{CHECKS}}}}}}} mergeCommit{{oid {CHECKS}}}}}");
    let answer = cached(key, fresh, || async move { gh(&query, &[("o", owner), ("n", name), (var.0, &var.1)]).await }).await?;
    let mut found = shape(&answer["repository"])?;
    let runs = |list: &Value| list.as_array().is_some_and(|l| l.iter().any(|c| matches!(str_of(c, "state"), Some("run" | "wait"))));
    if runs(&found["pull"]["checks"]) || runs(&found["pull"]["after"]) {
        let base = str_of(&found["pull"], "base").unwrap_or("").to_owned();
        if let Some(times) = usual(owner, name, &base).await { add_usual(&mut found["pull"], &times); }
    }
    Some(found)
}

/// How long each check took when it passed: on the last merged pull requests, and on the branch
/// they go to.
async fn usual(owner: &str, name: &str, base: &str) -> Option<Value> {
    let query = format!("query($o:String!,$n:String!,$r:String!){{repository(owner:$o,name:$n){{\
        pullRequests(states:MERGED,first:8,orderBy:{{field:UPDATED_AT,direction:DESC}}){{nodes{{commits(last:1){{nodes{{commit{{{TIMES}}}}}}}}}}} \
        ref(qualifiedName:$r){{target{{... on Commit{{history(first:10){{nodes{{{TIMES}}}}}}}}}}}}}}}");
    let reference = format!("refs/heads/{base}");
    cached(format!("{owner}/{name} usual {base}"), USUAL_FRESH, || async move {
        let answer = gh(&query, &[("o", owner), ("n", name), ("r", &reference)]).await?;
        let repo = &answer["repository"];
        let pulls: Vec<&Value> = nodes(&repo["pullRequests"]).flat_map(|p| nodes(&p["commits"])).map(|c| &c["commit"]).collect();
        let main: Vec<&Value> = nodes(&repo["ref"]["target"]["history"]).collect();
        Some(json!({ "pulls": medians(&pulls), "main": medians(&main) }))
    }).await
}

fn medians(commits: &[&Value]) -> Value {
    let mut times: HashMap<&str, Vec<u64>> = HashMap::new();
    for check in commits.iter().flat_map(|c| nodes(&c["statusCheckRollup"]["contexts"])) {
        let took = ms(check, "completedAt").zip(ms(check, "startedAt")).and_then(|(end, start)| end.checked_sub(start));
        if let (Some("SUCCESS"), Some(name), Some(took)) = (str_of(check, "conclusion"), str_of(check, "name"), took) { times.entry(name).or_default().push(took); }
    }
    Value::Object(times.into_iter().map(|(name, mut all)| { all.sort_unstable(); (name.to_owned(), json!(all[all.len() / 2])) }).collect::<Map<_, _>>())
}

fn add_usual(pull: &mut Value, times: &Value) {
    for (list, first, second) in [("checks", "pulls", "main"), ("after", "main", "pulls")] {
        for check in pull[list].as_array_mut().into_iter().flatten() {
            let Some(name) = str_of(check, "name").map(str::to_owned) else { continue };
            if let Some(took) = times[first].get(&name).or_else(|| times[second].get(&name)) { check["usual"] = took.clone(); }
        }
    }
}

fn nodes(list: &Value) -> impl Iterator<Item = &Value> { list["nodes"].as_array().into_iter().flatten() }
fn ms(v: &Value, key: &str) -> Option<u64> { str_of(v, key).and_then(ms_of_iso) }

/// GitHub's answer in the panel's words. None when there is no such repository for this user.
fn shape(repo: &Value) -> Option<Value> {
    repo.as_object()?;
    let pull = Some(&repo["pullRequest"]).filter(|p| p.is_object())
        // A branch of the same name in someone's fork is not this one.
        .or_else(|| nodes(&repo["pullRequests"]).find(|p| p["isCrossRepository"] != json!(true)));
    let can = matches!(str_of(repo, "viewerPermission"), Some("ADMIN" | "MAINTAIN" | "WRITE"));
    let Some(p) = pull else { return Some(json!({ "main": repo["defaultBranchRef"]["name"], "can": can, "pull": null })) };
    let merge = &p["mergeCommit"];
    // The first release with this merge: the list has the newest first.
    let release = str_of(merge, "oid").and_then(|oid| nodes(&repo["releases"]).filter(|r| r["isDraft"] != json!(true) && str_of(&r["tagCommit"], "oid") == Some(oid)).last());
    let state = match str_of(p, "state") {
        Some("MERGED") => "merged",
        Some("CLOSED") => "closed",
        _ if p["isDraft"] == json!(true) => "draft",
        _ => "open",
    };
    let review = match str_of(p, "reviewDecision") { Some("REVIEW_REQUIRED") => "needed", Some("CHANGES_REQUESTED") => "changes", _ => "" };
    Some(json!({ "main": repo["defaultBranchRef"]["name"], "can": can, "pull": {
        "number": p["number"], "title": p["title"], "url": p["url"], "state": state, "base": p["baseRefName"], "branch": p["headRefName"], "head": p["headRefOid"],
        "add": p["additions"], "del": p["deletions"], "review": review,
        "conflicts": str_of(p, "mergeable") == Some("CONFLICTING"), "blocked": str_of(p, "mergeStateStatus") == Some("BLOCKED"),
        "updatedAt": ms(p, "updatedAt"), "endedAt": ms(p, "mergedAt").or_else(|| ms(p, "closedAt")),
        "checks": checks(nodes(&p["commits"]).next().map_or(&Value::Null, |c| &c["commit"])), "after": checks(merge),
        "release": release.map(|r| json!({ "name": r["tagName"], "url": r["url"] })),
    }}))
}

/// A commit's checks, one for each name: a workflow that runs for the push and for the pull request
/// has every job twice, and the one in the worst state counts. What was skipped is left out.
/// `state`: `bad`, `run`, `wait` or `ok`.
fn checks(commit: &Value) -> Vec<Value> {
    let rank = |c: &Value| match (str_of(c, "state"), c["cancelled"] == json!(true)) { (_, true) => 0, (Some("bad"), _) => 4, (Some("run"), _) => 3, (Some("wait"), _) => 2, _ => 1 };
    let mut list: Vec<Value> = Vec::new();
    for c in nodes(&commit["statusCheckRollup"]["contexts"]) {
        let (name, state, start, end, url) = if let Some(name) = str_of(c, "context") {
            let state = match str_of(c, "state") { Some("SUCCESS") => "ok", Some("FAILURE" | "ERROR") => "bad", _ => "run" };
            (name, state, ms(c, "createdAt"), None, &c["targetUrl"])
        } else {
            let Some(name) = str_of(c, "name") else { continue };
            let state = match (str_of(c, "status"), str_of(c, "conclusion")) {
                (Some("COMPLETED"), Some("SUCCESS")) => "ok",
                (Some("COMPLETED"), None | Some("SKIPPED" | "NEUTRAL" | "STALE")) => continue,
                (Some("COMPLETED"), _) => "bad",
                (Some("IN_PROGRESS"), _) => "run",
                _ => "wait",
            };
            (name, state, ms(c, "startedAt").filter(|_| state != "wait"), ms(c, "completedAt"), &c["detailsUrl"])
        };
        let mut check = json!({ "name": name, "state": state, "start": start, "end": end, "url": url });
        if str_of(c, "conclusion") == Some("CANCELLED") { check["cancelled"] = json!(true); }
        match list.iter_mut().find(|k| str_of(k, "name") == Some(name)) {
            Some(old) => if rank(&check) > rank(old) || rank(&check) == rank(old) && check["end"].as_u64() > old["end"].as_u64() { *old = check; },
            None => list.push(check),
        }
    }
    list
}

/// `owner/name` of a GitHub remote, in any of the ways git writes one. A password in it is not read.
fn github_repo(url: &str) -> Option<String> {
    let rest = url.trim().split_once("github.com").filter(|(before, _)| before.is_empty() || before.ends_with(['@', '/', '.']))?.1;
    let rest = rest.strip_prefix(":22").or_else(|| rest.strip_prefix(":443")).unwrap_or(rest);
    let path = rest.strip_prefix([':', '/'])?.trim_matches('/');
    let repo = path.strip_suffix(".git").unwrap_or(path);
    is_repo(repo).then(|| repo.to_owned())
}

pub fn is_repo(repo: &str) -> bool {
    let word = |w: &str| !w.is_empty() && w.len() <= 100 && w.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
    repo.split_once('/').is_some_and(|(owner, name)| word(owner) && word(name))
}

type Kept = Arc<tokio::sync::Mutex<Option<(Instant, Value)>>>;

/// The last answer for `key` while it is fresh; who asks meanwhile waits for the same one. A failure
/// is not kept.
async fn cached<F: std::future::Future<Output = Option<Value>>>(key: String, fresh: Duration, ask: impl FnOnce() -> F) -> Option<Value> {
    static KEPT: LazyLock<Mutex<HashMap<String, Kept>>> = LazyLock::new(Mutex::default);
    let slot = {
        let mut all = KEPT.lock().unwrap_or_else(|e| e.into_inner());
        if all.len() > 300 { all.clear(); }
        all.entry(key).or_default().clone()
    };
    let mut slot = slot.lock().await;
    if let Some((_, answer)) = slot.as_ref().filter(|(at, _)| at.elapsed() < fresh) { return Some(answer.clone()); }
    let answer = ask().await?;
    *slot = Some((Instant::now(), answer.clone()));
    Some(answer)
}

/// `data` of a GraphQL answer. gh fails when GitHub left a part out (checks this user may not
/// read), and prints the rest all the same.
async fn gh(query: &str, vars: &[(&str, &str)]) -> Option<Value> {
    let mut cmd = Command::new("gh");
    cmd.args(["api", "graphql", "-f", &format!("query={query}")]).env("GH_PROMPT_DISABLED", "1").env("NO_COLOR", "1").stdin(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
    // -F makes a number of what looks like one; a branch may be called 59.
    for (name, value) in vars { cmd.args([if *name == "k" { "-F" } else { "-f" }, &format!("{name}={value}")]); }
    let out = tokio::time::timeout(TIMEOUT, cmd.output()).await.ok()?.ok()?;
    let mut answer: Value = serde_json::from_slice(&out.stdout).ok()?;
    Some(answer["data"].take()).filter(|d| d["repository"].is_object())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(name: &str, status: &str, conclusion: Option<&str>, start: &str, end: Option<&str>) -> Value {
        json!({ "__typename": "CheckRun", "name": name, "status": status, "conclusion": conclusion, "startedAt": start, "completedAt": end, "detailsUrl": format!("https://github.com/o/n/runs/{name}") })
    }
    fn commit(list: Vec<Value>) -> Value { json!({ "statusCheckRollup": { "contexts": { "nodes": list } } }) }
    fn words(list: &[Value]) -> Vec<String> { list.iter().map(|c| format!("{} {}", str_of(c, "name").unwrap(), str_of(c, "state").unwrap())).collect() }
    const T0: &str = "2027-01-01T16:15:00Z";
    const T4: &str = "2027-01-01T16:19:00Z";
    const T9: &str = "2027-01-01T16:24:00Z";

    #[test]
    fn reads_the_remotes_of_github() {
        for url in ["https://github.com/lizard-build/lizard-crew.git\n", "https://github.com/lizard-build/lizard-crew", "git@github.com:lizard-build/lizard-crew.git",
            "ssh://git@github.com:22/lizard-build/lizard-crew.git", "ssh://git@ssh.github.com:443/lizard-build/lizard-crew.git", "https://x-access-token:abc@github.com/lizard-build/lizard-crew/"] {
            assert_eq!(github_repo(url).as_deref(), Some("lizard-build/lizard-crew"), "{url}");
        }
        for url in ["https://gitlab.com/a/b.git", "https://notgithub.com/a/b", "/srv/git/github.com", "https://github.com/a", "https://github.com/a/b/c", "git@github.com:a/b$(id).git"] {
            assert_eq!(github_repo(url), None, "{url}");
        }
    }

    #[test]
    fn counts_a_job_once_and_leaves_out_what_was_skipped() {
        let list = checks(&commit(vec![
            run("host", "COMPLETED", Some("SUCCESS"), T0, Some(T4)), run("host", "COMPLETED", Some("SUCCESS"), T0, Some(T9)),
            run("web", "COMPLETED", Some("SUCCESS"), T0, Some(T4)), run("web", "IN_PROGRESS", None, T0, None),
            run("release", "COMPLETED", Some("SKIPPED"), T0, Some(T0)), run("build", "QUEUED", None, T0, None),
            run("lint", "COMPLETED", Some("CANCELLED"), T0, Some(T9)), run("lint", "COMPLETED", Some("SUCCESS"), T0, Some(T4)),
            run("docs", "COMPLETED", Some("CANCELLED"), T0, Some(T4)), run("e2e", "COMPLETED", Some("TIMED_OUT"), T0, Some(T9)),
            json!({ "__typename": "StatusContext", "context": "vercel", "state": "PENDING", "createdAt": T0, "targetUrl": null }),
        ]));
        assert_eq!(words(&list), ["host ok", "web run", "build wait", "lint ok", "docs bad", "e2e bad", "vercel run"]);
        assert_eq!(list[0]["end"], json!(ms_of_iso(T9)), "the longer one of two that passed");
        assert!(list[2]["start"].is_null(), "what waits has not begun");
        assert_eq!(list[4]["cancelled"], json!(true));
        assert!(checks(&json!({ "statusCheckRollup": null })).is_empty() && checks(&Value::Null).is_empty());
    }

    #[test]
    fn tells_where_a_merged_pull_request_went() {
        let mut after = commit(vec![run("web", "IN_PROGRESS", None, T4, None)]);
        after["oid"] = json!("m1");
        let pull = json!({ "number": 59, "title": "Menus", "url": "https://github.com/o/n/pull/59", "state": "MERGED", "isDraft": false, "mergeable": "UNKNOWN", "mergeStateStatus": "UNKNOWN", "reviewDecision": null,
            "updatedAt": T9, "mergedAt": T4, "closedAt": T4, "baseRefName": "main", "headRefName": "feat/menus", "headRefOid": "h1", "additions": 64, "deletions": 17,
            "commits": { "nodes": [{ "commit": commit(vec![run("web", "COMPLETED", Some("SUCCESS"), T0, Some(T4))]) }] }, "mergeCommit": after });
        let release = |name: &str, oid: &str, draft: bool| json!({ "tagName": name, "url": format!("https://github.com/o/n/releases/{name}"), "isDraft": draft, "tagCommit": { "oid": oid } });
        let repo = json!({ "viewerPermission": "WRITE", "defaultBranchRef": { "name": "main" }, "pullRequests": { "nodes": [pull] },
            "releases": { "nodes": [release("v4", "m2", false), release("v3", "m1", false), release("v2", "m1", false), release("v1", "m1", true)] } });
        let mut found = shape(&repo).unwrap();
        let p = &mut found["pull"];
        assert_eq!((str_of(p, "state"), p["number"].as_u64(), p["endedAt"].as_u64()), (Some("merged"), Some(59), ms_of_iso(T4)));
        assert_eq!((words(p["checks"].as_array().unwrap()), words(p["after"].as_array().unwrap())), (vec!["web ok".to_owned()], vec!["web run".to_owned()]));
        assert_eq!(p["release"]["name"], json!("v2"), "the first release that has it");
        add_usual(p, &json!({ "pulls": { "web": 100 }, "main": { "web": 200 } }));
        assert_eq!((p["checks"][0]["usual"].as_u64(), p["after"][0]["usual"].as_u64()), (Some(100), Some(200)));
        assert_eq!(found["can"], json!(true));
    }

    #[test]
    fn what_was_written_counts_by_who_wrote_it() {
        let by = |login: &str, kind: &str, team: &str, more: Value| {
            let mut c = json!({ "author": { "login": login, "__typename": kind }, "authorAssociation": team, "body": "b", "url": "u", "createdAt": T4, "submittedAt": T4 });
            for (k, v) in more.as_object().unwrap() { c[k] = v.clone(); }
            c
        };
        let p = json!({
            "comments": { "nodes": [by("me", "User", "OWNER", json!({})), by("eve", "User", "NONE", json!({})), by("preview", "Bot", "NONE", json!({}))] },
            "reviews": { "nodes": [by("bob", "User", "MEMBER", json!({ "state": "APPROVED", "body": "" })), by("bob", "User", "MEMBER", json!({ "state": "CHANGES_REQUESTED", "body": "" })), by("ai", "Bot", "NONE", json!({ "state": "COMMENTED" }))] },
            "reviewThreads": { "nodes": [
                { "isResolved": false, "comments": { "nodes": [by("ai", "Bot", "NONE", json!({ "path": "a.rs", "line": 12 }))] } },
                { "isResolved": true, "comments": { "nodes": [by("bob", "User", "MEMBER", json!({ "path": "b.rs", "line": null }))] } }] } });
        let list = |private| super::words(&p, "me", private).into_iter().map(|w| format!("{} {} {}{}{}", w.author, w.kind, w.place, if w.trusted { "yes" } else { "no" }, if w.own { " own" } else { "" })).collect::<Vec<_>>();
        assert_eq!(list(false), ["me comment yes own", "eve comment no", "preview comment no", "bob review that asks for changes yes", "ai review no", "ai comment on a line a.rs:12yes"]);
        assert_eq!(list(true)[1], "eve comment yes", "in a private repository everyone was let in");
    }

    #[test]
    fn knows_when_the_checks_are_over() {
        let c = |state: &str, start: u64, usual: u64| json!({ "name": "x", "state": state, "start": start, "usual": usual });
        assert_eq!(ends(&json!({ "checks": [c("ok", 1, 9), c("run", 1000, 60_000), c("run", 1000, 5_000)] }), 2000), Some(81_000));
        assert_eq!(ends(&json!({ "checks": [c("ok", 1, 9)] }), 2000), None);
        assert!(passed(&json!({ "checks": [c("ok", 1, 9)] })) && !passed(&json!({ "checks": [] })) && !passed(&json!({ "checks": [c("run", 1, 9)] })));
    }

    #[test]
    fn a_repository_without_a_pull_request_still_has_a_main_branch() {
        let found = shape(&json!({ "viewerPermission": "READ", "defaultBranchRef": { "name": "trunk" }, "pullRequests": { "nodes": [] } })).unwrap();
        assert_eq!(found, json!({ "main": "trunk", "can": false, "pull": null }));
        assert!(shape(&Value::Null).is_none());
        let of = |fork: bool, number: u64| json!({ "number": number, "state": "OPEN", "isCrossRepository": fork });
        let forks = json!({ "pullRequests": { "nodes": [of(true, 9), of(false, 8)] } });
        assert_eq!(shape(&forks).unwrap()["pull"]["number"], json!(8), "the one from a fork has a branch of the same name");
    }

    #[test]
    fn says_what_stands_in_the_way() {
        let of = |more: Value| {
            let mut p = json!({ "number": 1, "state": "OPEN", "isDraft": false, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN" });
            for (k, v) in more.as_object().unwrap() { p[k] = v.clone(); }
            let found = shape(&json!({ "pullRequest": p })).unwrap()["pull"].clone();
            (str_of(&found, "state").unwrap().to_owned(), found["conflicts"] == json!(true), found["blocked"] == json!(true), str_of(&found, "review").unwrap().to_owned())
        };
        assert_eq!(of(json!({})), ("open".into(), false, false, String::new()));
        assert_eq!(of(json!({ "isDraft": true })).0, "draft");
        assert_eq!(of(json!({ "state": "CLOSED" })).0, "closed");
        assert!(of(json!({ "mergeable": "CONFLICTING" })).1);
        assert_eq!(of(json!({ "mergeStateStatus": "BLOCKED", "reviewDecision": "REVIEW_REQUIRED" })), ("open".into(), false, true, "needed".into()));
    }

    #[test]
    fn the_usual_time_is_the_middle_of_those_that_passed() {
        let took = |min: u32, how: &str| commit(vec![run("web", "COMPLETED", Some(how), T0, Some(&format!("2027-01-01T16:{:02}:00Z", 15 + min)))]);
        let all = [took(20, "SUCCESS"), took(2, "FAILURE"), took(22, "SUCCESS"), took(40, "SUCCESS")];
        assert_eq!(medians(&all.iter().collect::<Vec<_>>()), json!({ "web": 22 * 60_000 }));
    }

    #[tokio::test]
    async fn an_answer_serves_all_who_ask_while_it_is_fresh_and_a_failure_none() {
        use std::sync::atomic::{AtomicU32, Ordering};
        let asked = AtomicU32::new(0);
        let ask = |fresh, answer: Option<Value>| cached("test key".into(), fresh, || async { asked.fetch_add(1, Ordering::SeqCst); tokio::task::yield_now().await; answer });
        assert_eq!(ask(FRESH, None).await, None);
        let both = tokio::join!(ask(FRESH, Some(json!(1))), ask(FRESH, Some(json!(2))));
        assert_eq!(both, (Some(json!(1)), Some(json!(1))));
        assert_eq!(ask(Duration::ZERO, Some(json!(3))).await, Some(json!(3)));
        assert_eq!(asked.load(Ordering::SeqCst), 3);
    }
}
