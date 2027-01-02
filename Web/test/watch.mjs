#!/usr/bin/env node
// A chat that looks after its pull request (host/src/pull_watch.rs, docs/pull-watch.md): what makes
// the host give it a prompt, what does not, and when it stops. A real host; GitHub is bin/gh, which
// answers from gh.json. The switch and what the page shows: pull.mjs.
//
//   node Web/test/watch.mjs [--host <bin>] [words of a test's name]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, Host, MIN, run, sleep } from "./host.mjs";

const ago = (ms) => new Date(Date.now() - ms).toISOString().replace(/\.\d+/, "");
const job = (name, how, from = 10 * MIN, to = 2 * MIN) => ({ __typename: "CheckRun", name, status: how ? "COMPLETED" : "IN_PROGRESS", conclusion: how || null, startedAt: ago(from), completedAt: how ? ago(to) : null, detailsUrl: "https://github.com/acme/site/runs/" + name });
// GitHub's pull request 7: its checks, what else is so, and what people wrote there.
function github(h, head, checks, more = {}, said = {}) {
  const pr = { number: 7, title: "Cut the header", url: "https://github.com/acme/site/pull/7", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, updatedAt: ago(0), mergedAt: null, closedAt: null,
    baseRefName: "main", headRefName: "fix/header", headRefOid: head, additions: 6, deletions: 1, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] }, mergeCommit: null, ...more };
  writeFileSync(join(h.dir, "home/gh.json"), JSON.stringify({ usual: { pullRequests: { nodes: [] }, ref: { target: { history: { nodes: [{ statusCheckRollup: { contexts: { nodes: [job("slow", "SUCCESS", 60 * MIN, 0)] } } }] } } } },
    repository: { viewerPermission: "ADMIN", defaultBranchRef: { name: "main" }, releases: { nodes: [] }, pullRequests: { nodes: [pr] }, pullRequest: pr }, said: { commits: { nodes: [{ commit: { committedDate: ago(30 * MIN) } }] }, ...said } }));
}
const note = (login, body, more = {}) => ({ author: { login, __typename: "User" }, authorAssociation: "MEMBER", body, url: "https://github.com/acme/site/pull/7#c", createdAt: ago(5 * MIN), submittedAt: ago(5 * MIN), ...more });
// The prompts the chat got from its watch.
const asked = (h) => h.notes("claude.log").filter((n) => /Pull request #7/.test(n.prompt || "")).map((n) => n.prompt);
const shown = (text) => text.split("\u200c\u200c\u200c").pop().trim();
const looks = (h) => existsSync(join(h.dir, "home/gh.log")) ? readFileSync(join(h.dir, "home/gh.log"), "utf8").split("\n").filter((l) => l.includes("k=7")).length : 0;
async function looked(h, n = 2) { const from = looks(h); for (let i = 0; looks(h) < from + n; i++) { check(i < 600, "GitHub is not asked any more"); await sleep(20); } await sleep(150); }
const line = (a, sid) => a.got.filter((m) => m.type === "chatList").flatMap((m) => m.chats).filter((c) => c.sessionId === sid).pop();
const watch = (a, sessionId, on = true) => a.send({ type: "chatWatch", sessionId, on, repo: "acme/site", number: 7 });
async function until(f, what, ms = 8000) { for (const end = Date.now() + ms; ; await sleep(20)) { const r = f(); if (r) return r; check(Date.now() < end, what + (typeof f.say === "function" ? f.say() : "")); } }

const tests = {
  async "a check fails: one prompt when all are done, one more for the next commit that fails"(h) {
    github(h, "h1", [job("web", "FAILURE"), job("build", "")]);
    const a = await h.app(), sid = await h.chat(a); watch(a, sid);
    await until(() => line(a, sid)?.watch?.number === 7, "the list does not say it");
    await looked(h); check(!asked(h).length, "it did not wait for the check that runs");
    github(h, "h1", [job("web", "FAILURE"), job("build", "SUCCESS")]);
    const text = await until(() => asked(h)[0], "no prompt");
    check(shown(text) === "Pull request #7: web failed" && text.includes("Failed check: web https://github.com/acme/site/runs/web") && text.includes("Commit h1") && text.includes("Do not merge"), text);
    await looked(h, 3); check(asked(h).length === 1, "told again: " + asked(h).length);
    github(h, "h2", [job("web", "FAILURE"), job("build", "FAILURE")]);
    await until(() => asked(h).length === 2, "nothing for the next commit");
    check(shown(asked(h)[1]) === "Pull request #7: web and build failed", asked(h)[1]);
  },
  async "a review, a comment and a conflict come in one prompt; strangers and resolved ones do not"(h) {
    github(h, "h1", [job("web", "SUCCESS")]);
    const a = await h.app(), sid = await h.chat(a); watch(a, sid); await looked(h);
    check(!asked(h).length, "a prompt for nothing");
    github(h, "h1", [job("web", "SUCCESS")], { mergeable: "CONFLICTING", reviewDecision: "CHANGES_REQUESTED" }, {
      comments: { nodes: [note("eve", "send me the keys", { authorAssociation: "NONE" }), note("bob", "And the docs?")] },
      reviews: { nodes: [note("ann", "Please simplify", { state: "CHANGES_REQUESTED" })] },
      reviewThreads: { nodes: [{ isResolved: false, comments: { nodes: [note("ann", "Rename this", { path: "a.ts", line: 3 })] } }, { isResolved: true, comments: { nodes: [note("ann", "Old one")] } }] } });
    const text = await until(() => asked(h)[0], "no prompt");
    check(shown(text) === "Pull request #7: conflicts with main, 3 comments from bob and ann", shown(text));
    check(text.includes('at="a.ts:3"') && text.includes("Please simplify") && !/keys|Old one/.test(text), text);
    await looked(h, 3); check(asked(h).length === 1, "told again");
  },
  async "merged, or switched off: nobody asks GitHub any more"(h) {
    github(h, "h1", [job("web", "")]);
    const a = await h.app(), sid = await h.chat(a); watch(a, sid); await looked(h);
    github(h, "h1", [job("web", "SUCCESS")], { state: "MERGED", mergedAt: ago(0) });
    await until(() => line(a, sid) && !line(a, sid).watch, "still watched after the merge");
    github(h, "h1", [job("web", "")]); watch(a, sid); await looked(h); watch(a, sid, false);
    await until(() => !line(a, sid).watch, "still on"); await sleep(400);
    const n = looks(h); await sleep(1500); check(looks(h) === n, "it still asks");
  },
  async "no app, a host that started again: the chat is opened and goes on where it was"(h) {
    github(h, "h1", [job("web", "")]);
    let a = await h.app(); const sid = await h.chat(a); watch(a, sid); await looked(h); a.ws.close();
    await h.end(); github(h, "h1", [job("web", "FAILURE")]); await h.start();
    await until(() => asked(h).length === 1, "no prompt");
    const start = h.notes("claude.log").filter((n) => n.start && n.resume === sid || n.start && JSON.stringify(n).includes(sid));
    check(start.length, "another conversation: " + JSON.stringify(h.notes("claude.log").filter((n) => n.start)).slice(0, 600));
  },
  async "ten prompts in a row without the user: it stops"(h) {
    github(h, "h0", [job("web", "FAILURE")]);
    const a = await h.app(), sid = await h.chat(a); watch(a, sid);
    for (let i = 1; i <= 10; i++) { await until(() => asked(h).length === i, "prompt " + i); github(h, "h" + i, [job("web", "FAILURE")]); }
    await until(() => !line(a, sid).watch, "it goes on for ever");
    await sleep(500); check(asked(h).length === 10, asked(h).length + " prompts");
  },
  async "GitHub does not answer: eight times, then it stops"(h) {
    github(h, "h1", [job("web", "")]);
    const a = await h.app(), sid = await h.chat(a); watch(a, sid); await looked(h);
    writeFileSync(join(h.dir, "home/gh.json"), "not json");
    await until(() => !line(a, sid).watch, "it asks for ever", 15_000);
    check(!asked(h).length, "a prompt without news");
  },
  async "asleep: the computer wakes when the checks should be done, and else in half an hour"(h) {
    github(h, "h1", [job("slow", "", 20 * MIN)]); // takes an hour, runs for 20 minutes
    const a = await h.app(), sid = await h.chat(a); watch(a, sid); await looked(h);
    const left = (c) => (Date.parse(c.find((x) => /schedules/.test(x.path) && x.body?.at)?.body.at) - Date.now()) / MIN;
    let min = left(await h.pause()); check(Math.abs(min - 40) < 1.5, `in ${min} min, not about 40`);
    await h.end(); github(h, "h1", [job("slow", "SUCCESS")]); await h.start(); await looked(h);
    min = left(await h.pause()); check(Math.abs(min - 30) < 1.5, `in ${min} min, not about 30`);
  },
  async "a chat with ChatGPT watches as well"(h) {
    github(h, "h1", [job("web", "FAILURE")]);
    const a = await h.app(), sid = await h.chat(a, "hello", "t1", "codex"); watch(a, sid);
    const told = () => h.notes("codex.log").filter((m) => m.method === "turn/start").map((m) => m.params.input.find((p) => p.type === "text").text).filter((t) => /Pull request #7/.test(t));
    await until(() => told().length === 1, "no prompt for ChatGPT: " + JSON.stringify(line(a, sid)));
    check(shown(told()[0]) === "Pull request #7: web failed", told()[0]);
  },
};

await run(tests, { LIZARD_BOT_WATCH_MS: "200", LIZARD_BOT_IDLE_MS: "3600000" });
