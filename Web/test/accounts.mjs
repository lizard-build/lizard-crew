#!/usr/bin/env node
// Several accounts of one agent (host/src/logins.rs, host/src/switch.rs, docs/accounts.md): signing in
// to one more, changing by hand, and a chat that goes on with the next one when a plan runs out. A
// real host with the stand-ins, whose accounts are in fake-accounts.mjs. The page: pwa.mjs accounts.
//
//   node Web/test/accounts.mjs [--host <bin>] [words of a test's name]
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check, Host, ROOT, run, sleep } from "./host.mjs";
import { signIn } from "./fake-accounts.mjs";

const A = "a@x.y", B = "b@x.y", AGENTS = ["claude", "codex", "grok"];
const home = (h, ...p) => join(h.dir, "home", ...p), read = (f) => JSON.parse(readFileSync(f, "utf8"));
const until = async (f, what, ms = 10_000) => { for (const end = Date.now() + ms; ; await sleep(20)) { const r = f(); if (r) return r; check(Date.now() < end, what + (f.say ? ": " + f.say() : "")); } };
const all = (a, type) => a.got.filter((m) => m.type === type);
const list = (a, agent) => (all(a, "agentAccounts").filter((m) => m.lists).pop()?.lists[agent] || []).map((x) => x.email + (x.used ? "*" : "")).join(" ");
const has = (a, agent, want) => until(Object.assign(() => list(a, agent) === want, { say: () => JSON.stringify(list(a, agent)) }), `the accounts of ${agent} are not "${want}"`);
const idOf = (a, agent, email) => all(a, "agentAccounts").filter((m) => m.lists).pop().lists[agent].find((x) => x.email === email)?.id;
const line = (a, sid) => all(a, "chatList").flatMap((m) => m.chats).filter((c) => c.sessionId === sid).pop();
const words = (text) => text.replace(/^\u200b{3}[^]*?\u200c{3}/, "").trim();
// What each agent was asked, in which conversation and as whom. ("hi" is the host's own question, which keeps a Claude ready.)
const prompts = { claude: (h) => h.notes("claude.log").filter((n) => "prompt" in n && n.prompt !== "hi").map((n) => ({ text: n.prompt, as: n.account })),
  codex: (h) => { let as; return h.notes("codex.log").flatMap((n) => n.started ? (as = n.started.account, []) : n.method === "turn/start" ? [{ text: n.params.input.find((p) => p.type === "text").text, as, sid: n.params.threadId }] : []); },
  grok: (h) => h.notes("grok.log").map((n) => ({ text: n.prompt, as: n.account, loaded: n.loaded })) };
const spend = (h, who) => writeFileSync(home(h, "spent.json"), JSON.stringify(Object.fromEntries(Object.entries(who).map(([email, s]) => [email, Math.floor(Date.now() / 1000) + s]))));

// A computer where each agent is signed in to the first account already.
async function signedIn(h, agents = AGENTS) {
  await h.end();
  for (const agent of agents) signIn(agent, A, undefined, home(h));
  if (agents.includes("claude")) writeFileSync(home(h, ".claude/.credentials.json"), JSON.stringify({ ...read(home(h, ".claude/.credentials.json")), mcpOAuth: { linear: { accessToken: "keep" } } }));
  mkdirSync(home(h, ".local/bin"), { recursive: true });
  writeFileSync(home(h, ".local/bin/grok"), `#!/bin/sh\nexec node "${join(ROOT, "Web/test/fake-acp.mjs")}" grok "$@"\n`, { mode: 0o755 });
  h.env = { ...h.env, FAKE_GROK_LOG: join(h.dir, "grok.log") };
  await h.start(); const a = await h.app(); a.host = h; a.send({ type: "agentAccounts" });
  for (const agent of agents) await has(a, agent, A + "*");
  return a;
}
// Signs in to one more as the app does.
async function add(h, a, agent, email) {
  if (agent === "grok") writeFileSync(home(h, "next-login"), email);
  a.got = a.got.filter((m) => m.type !== "authUrl" && m.type !== "authDone");
  a.send({ type: "authLogin", id: "settings", agent, account: "new" });
  const { url } = await a.until((m) => m.type === "authUrl", `${agent}'s link`);
  if (agent === "claude") a.send({ type: "authCode", id: "settings", code: email + "#s" });
  if (agent === "codex") a.send({ type: "authCode", id: "settings", code: decodeURIComponent(/redirect_uri=([^&]+)/.exec(url)[1]) + "?code=" + encodeURIComponent(email) + "&state=s" });
  const done = await a.until((m) => m.type === "authDone", `the end of ${agent}'s sign-in`); check(done.ok, JSON.stringify(done));
  await until(() => list(a, agent).includes(email + "*"), `${email} is not in use`);
}
const back = async (a, agent, email = A) => { a.send({ type: "accountUse", agent, account: idOf(a, agent, email) }); await until(Object.assign(() => list(a, agent).includes(email + "*"), { say: () => JSON.stringify([list(a, agent), all(a, "accountError"), all(a, "agentAccounts").length, readdirSync(join(a.host.dir, "state")).filter((f) => /log/.test(f)).map((f) => readFileSync(join(a.host.dir, "state", f), "utf8").slice(-1500))]) }), `${email} is not in use`); };
const live = { claude: (h) => read(home(h, ".claude/.credentials.json")).claudeAiOauth.refreshToken, codex: (h) => read(home(h, ".codex/auth.json")).tokens.refresh_token, grok: (h) => Object.values(read(home(h, ".grok/auth.json")))[0].refresh_token };

const tests = {
  async "one more account of each: in use at once, the first one waits and comes back"(h) {
    const a = await signedIn(h);
    for (const agent of AGENTS) {
      await add(h, a, agent, B); await has(a, agent, `${A} ${B}*`);
      check(live[agent](h) === "rt-" + B, `${agent} works as ${live[agent](h)}`);
      await back(a, agent); check(live[agent](h) === "rt-" + A, `${agent} did not go back: ${live[agent](h)}`);
    }
    const creds = read(home(h, ".claude/.credentials.json")); check(creds.mcpOAuth?.linear.accessToken === "keep", "the sign-ins of its connectors are gone");
    const dir = join(h.dir, "state/accounts"), files = readdirSync(dir); check(files.length === 6 && files.every((f) => (statSync(join(dir, f)).mode & 0o777) === 0o600), files.join());
    // Nothing of a sign-in reaches an app, and the list is there after a restart.
    check(!/[ra]t-|"k-/.test(JSON.stringify(a.got)), "a token went to the app");
    await h.end(); await h.start(); const b = await h.app(); b.send({ type: "agentAccounts" }); for (const agent of AGENTS) await has(b, agent, `${A}* ${B}`);
  },
  async "a sign-in given up, or with a wrong code: nothing changes"(h) {
    const a = await signedIn(h, ["claude", "codex"]);
    for (const agent of ["claude", "codex"]) {
      a.got = a.got.filter((m) => !/^auth/.test(m.type)); a.send({ type: "authLogin", id: "settings", agent, account: "new" }); await a.until((m) => m.type === "authUrl", "the link");
      a.send({ type: "authCancel", id: "settings" }); check(!(await a.until((m) => m.type === "authDone", "the end")).ok, "signed in?");
      a.got = a.got.filter((m) => !/^auth/.test(m.type)); a.send({ type: "authLogin", id: "settings", agent, account: "new" }); await a.until((m) => m.type === "authUrl", "the link");
      a.send({ type: "authCode", id: "settings", code: "nonsense" }); const no = await a.until((m) => m.type === "authDone", "the no"); check(!no.ok && /code|address/i.test(no.message), JSON.stringify(no));
      a.send({ type: "authCancel", id: "settings" }); await sleep(200);
      check(live[agent](h) === "rt-" + A && list(a, agent) === A + "*", "it changed: " + list(a, agent));
    }
  },
  async "the plan runs out: Claude and Grok go on in the same conversation with the next account"(h) {
    const a = await signedIn(h, ["claude", "grok"]);
    for (const [agent, tab] of [["claude", "t1"], ["grok", "t2"]]) {
      await add(h, a, agent, B); await back(a, agent);
      const sid = await h.chat(a, "hello", tab, agent); spend(h, { [A]: 3600 });
      a.send({ type: "prompt", id: tab, agent, text: "do the rest", promptId: "p2-" + tab });
      const got = () => prompts[agent](h); await until(Object.assign(() => got().at(-1).as === B, { say: () => JSON.stringify(got()) }), agent + " did not go on");
      const last = got().at(-1); check(words(last.text) === "Continue" && last.text.includes(`<account>{"to":"${B}"}`), "told: " + JSON.stringify(last.text));
      if (agent === "claude") check(h.notes("claude.log").filter((n) => n.start && !n.asks && n.account === B).some((n) => n.resume === sid), "not the same conversation"); else check(last.loaded, "not the same conversation");
      await has(a, agent, `${A} ${B}*`); await until(() => !line(a, sid)?.limit, "the list still says it stopped");
      await sleep(400); check(got().filter((p) => words(p.text) === "Continue").length === 1, "told more than once");
      const out = all(a, "agentAccounts").pop().lists[agent][0].until; check(out > Date.now() && (agent === "grok" || Math.abs(out - Date.now() - 3600_000) < 20_000), "the first is out until " + out);
    }
  },
  async "the plan runs out: ChatGPT goes on in a new conversation that knows the last one"(h) {
    const a = await signedIn(h, ["codex"]); await add(h, a, "codex", B); await back(a, "codex");
    const sid = await h.chat(a, "hello", "t1", "codex"); spend(h, { [A]: 3600 });
    a.send({ type: "prompt", id: "t1", agent: "codex", text: "do the rest", promptId: "p2" });
    const got = () => prompts.codex(h); await until(Object.assign(() => got().at(-1).as === B, { say: () => JSON.stringify(got()) }), "it did not go on");
    const last = got().at(-1); check(last.sid !== sid && words(last.text) === "Continue" && /<handoff>/.test(last.text) && last.text.includes("do the rest") && last.text.includes(B), JSON.stringify(last));
    check(!h.notes("codex.log").slice(h.notes("codex.log").findLastIndex((n) => n.started)).some((n) => n.params?.threadId === sid && n.method === "turn/start"), "the last account's conversation was used");
    const now = await until(() => line(a, last.sid), "the new conversation is not in the list"); check(now.tab === "t1" && !now.account, JSON.stringify(now));
    // The next message stays there.
    a.send({ type: "prompt", id: "t1", agent: "codex", text: "and more", promptId: "p3" }); await until(() => got().at(-1).text === "and more", "the next message"); check(got().at(-1).sid === last.sid, "in another conversation");
  },
  async "another ChatGPT chat of the last account says so, and is at home again when that one is back"(h) {
    const a = await signedIn(h, ["codex"]), sid = await h.chat(a, "hello", "t1", "codex");
    await until(() => line(a, sid), "no line"); check(!line(a, sid).account, "it is no other account's");
    await add(h, a, "codex", B); await until(Object.assign(() => line(a, sid).account === B, { say: () => JSON.stringify(line(a, sid)) }), "the list does not say it");
    await back(a, "codex"); await until(() => !line(a, sid).account, "still another account's");
  },
  async "all of them are out: the chat waits for the first that is back"(h) {
    const a = await signedIn(h, ["claude"]); await add(h, a, "claude", B); await back(a, "claude"); await h.chat(a);
    spend(h, { [A]: 3600, [B]: 6 }); a.send({ type: "prompt", id: "t1", agent: "claude", text: "do the rest", promptId: "p2" });
    const got = () => prompts.claude(h); await until(Object.assign(() => got().length >= 3, { say: () => JSON.stringify(got()) }), "the second was not tried");
    const stop = await until(() => { const l = all(a, "chatList").pop().chats.find((c) => c.tab === "t1")?.limit; return l && !l.with && l; }, "it does not say it stopped");
    check(!stop.next && stop.until - Date.now() < 7000, JSON.stringify(stop));
    a.send({ type: "chatLater", sessionId: all(a, "chatList").pop().chats.find((c) => c.tab === "t1").sessionId, on: true });
    await until(Object.assign(() => got().length >= 4, { say: () => JSON.stringify(got()) }), "it did not go on", 12_000); check(got().at(-1).as === B && words(got().at(-1).text) === "Continue", JSON.stringify(got().at(-1)));
  },
  async "not by itself: it says who is next, and goes on with that one when asked"(h) {
    const a = await signedIn(h, ["claude"]); await add(h, a, "claude", B); await back(a, "claude"); a.send({ type: "accountAuto", on: false });
    const sid = await h.chat(a); spend(h, { [A]: 3600 }); a.send({ type: "prompt", id: "t1", agent: "claude", text: "do the rest", promptId: "p2" });
    const stop = await until(() => line(a, sid)?.limit, "no stop"); check(stop.next?.name === B && !stop.with, JSON.stringify(stop));
    await sleep(500); check(prompts.claude(h).every((p) => p.as === A), "it went on by itself"); check(all(a, "agentAccounts").pop().auto === false, "auto");
    a.send({ type: "chatAccount", sessionId: sid, account: stop.next.id });
    await until(Object.assign(() => prompts.claude(h).at(-1).as === B, { say: () => JSON.stringify(prompts.claude(h)) }), "it did not go on"); await has(a, "claude", `${A} ${B}*`);
    // The words are the host's: the app whose button it was shows them too.
    check(a.got.some((m) => m.type === "promptElsewhere" && m.text.endsWith("Continue")), "the app that asked was not told");
  },
  async "changed by hand in the middle of a chat: the next message is the other account's"(h) {
    const a = await signedIn(h, ["claude"]), sid = await h.chat(a); await add(h, a, "claude", B);
    a.send({ type: "prompt", id: "t1", agent: "claude", text: "and now", promptId: "p2" }); await until(() => prompts.claude(h).at(-1).text === "and now", "the message"); check(prompts.claude(h).at(-1).as === B, JSON.stringify(prompts.claude(h)));
    check(h.notes("claude.log").filter((n) => n.start && n.account === B && !n.asks).some((n) => n.resume === sid), "another conversation");
  },
  async "removed: the one in use gives way to the next; the last one signs the agent out"(h) {
    const a = await signedIn(h, ["codex"]); await add(h, a, "codex", B);
    a.send({ type: "accountRemove", agent: "codex", account: idOf(a, "codex", B) }); await has(a, "codex", A + "*"); check(live.codex(h) === "rt-" + A, live.codex(h));
    a.send({ type: "accountRemove", agent: "codex", account: idOf(a, "codex", A) }); await has(a, "codex", ""); check(!existsSync(home(h, ".codex/auth.json")), "still signed in");
    a.send({ type: "accountUse", agent: "codex", account: "nobody" }); await a.until((m) => m.type === "accountError", "an error for an account that is not there");
  },
  async "Claude's account from the project is one of them"(h) {
    await h.end(); mkdirSync(home(h, ".lizard-studio"), { recursive: true }); writeFileSync(home(h, ".lizard-studio/agent-env.json"), JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: "t" })); await h.start();
    const a = await h.app(); a.send({ type: "agentAccounts" }); await until(() => all(a, "agentAccounts").pop()?.lists?.claude?.[0]?.project, "the project's is not in the list");
    await h.chat(a); check(prompts.claude(h).at(-1).as === "project", JSON.stringify(prompts.claude(h)));
    await add(h, a, "claude", B); await h.chat(a, "again"); check(prompts.claude(h).at(-1).as === B, JSON.stringify(prompts.claude(h)));
    a.send({ type: "accountUse", agent: "claude", account: "project" }); await until(() => all(a, "agentAccounts").pop().lists.claude.find((x) => x.project).used, "not in use"); await h.chat(a, "once more"); check(prompts.claude(h).at(-1).as === "project", JSON.stringify(prompts.claude(h)));
  },
  async "a bot's chat: the next one works as the next account"(h) {
    const a = await signedIn(h, ["claude"]); await add(h, a, "claude", B); await back(a, "claude"); await h.chat(a, "hello", "bot-b1-1"); spend(h, { [A]: 3600 });
    a.send({ type: "prompt", id: "bot-b1-1", agent: "claude", text: "do the rest", promptId: "p2" }); await has(a, "claude", `${A} ${B}*`);
  },
  async "a bot on ChatGPT: its next message goes on in a new conversation, with what was said"(h) {
    const a = await signedIn(h, ["codex"]); await add(h, a, "codex", B); await back(a, "codex");
    a.send({ type: "botSave", reqId: "q1", bot: { name: "Scout", job: "Look around.", agent: "codex" } }); const { id: made, error } = await a.until((m) => m.type === "botDone" && m.reqId === "q1", "the bot"); check(made, error);
    const bot = () => all(a, "bots").pop()?.bots.find((b) => b.id === made), got = () => prompts.codex(h);
    const say = async (text, chat = bot().chat) => { const n = got().length; a.send({ type: "start", id: chat, agent: "codex" }); a.send({ type: "prompt", id: chat, agent: "codex", text, promptId: text }); await until(Object.assign(() => got().length > n, { say: () => JSON.stringify(got()) }), `"${text}" did not go out`); return got().at(-1); };
    const first = await say("hello"); await until(() => bot().sid === first.sid && bot().last?.from === "bot", "no answer"); check(first.as === A, JSON.stringify(first));
    spend(h, { [A]: 3600 }); await say("do the rest"); await has(a, "codex", `${A} ${B}*`);
    const next = await say("and then?"); check(next.as === B && next.sid !== first.sid && words(next.text) === "and then?" && /<handoff>/.test(next.text) && next.text.includes("do the rest"), JSON.stringify(next));
    const now = await until(Object.assign(() => bot().sid === next.sid && bot().last?.from === "bot" && bot(), { say: () => JSON.stringify([bot(), next]) }), "the bot has another conversation");
    check(!JSON.stringify(now).includes("handoff"), JSON.stringify(now)); check(!now.chats?.length, "the older part is a past conversation");
    // It stays there, also after the host began anew, and the older part is above it.
    check((await say("more")).sid === next.sid && got().at(-1).text === "more", JSON.stringify(got().at(-1)));
    a.send({ type: "loadTranscript", id: now.chat, agent: "codex", sessionId: next.sid, cwd: now.folder, requestId: "r1", paged: true, recent: true });
    const page = await a.until((m) => m.type === "transcript" && m.requestId === "r1", "its page"); const cursor = page.nextCursor || page.cursor; check(cursor?.kind === "earlier" && cursor.sessionId === first.sid, JSON.stringify(page).slice(0, 600));
    a.send({ type: "loadTranscript", id: now.chat, agent: "codex", sessionId: next.sid, cwd: now.folder, requestId: "r2", paged: true, cursor });
    const older = await a.until((m) => m.type === "transcript" && m.requestId === "r2", "the page before"); check(JSON.stringify(older).includes("hello") && !JSON.stringify(older).includes("and then?"), JSON.stringify(older).slice(0, 600));
    check(!all(a, "chatList").flatMap((m) => m.chats).some((c) => [first.sid, next.sid].includes(c.sessionId)), "the bot's chat is in the list");
    // Home again with the first account: a third one, which begins with both.
    await back(a, "codex"); const third = await say("back"); check(third.as === A && ![first.sid, next.sid].includes(third.sid) && third.text.includes("hello") && third.text.includes("and then?"), JSON.stringify(third));
    // A routine's run is no message of an app's: it goes over as well, and is done.
    await until(() => bot().sid === third.sid && bot().last?.from === "bot", "no answer there");
    a.send({ type: "routineSave", reqId: "q2", botId: made, routine: { name: "Check", prompt: "look at the mail", trigger: { kind: "webhook" } } }); const { id: routine, error: no } = await a.until((m) => m.type === "botDone" && m.reqId === "q2", "the routine"); check(routine, no);
    a.send({ type: "accountUse", agent: "codex", account: idOf(a, "codex", B) }); await has(a, "codex", `${A} ${B}*`); const n = got().length;
    a.send({ type: "routineRun", reqId: "q3", botId: made, routineId: routine }); await until(() => got().length > n, "the routine did not run");
    const run = got().at(-1); check(run.as === B && run.sid !== third.sid && words(run.text).startsWith("<routine>") && run.text.includes("hello"), JSON.stringify(run));
    await until(Object.assign(() => ["ok", "quiet"].includes(bot().routines[0].runs[0]?.status) && bot().sid === run.sid, { say: () => JSON.stringify(bot()) }), "its run has no end");
  },
};
await run(tests, { FAKE_ACCOUNTS: "1", LIZARD_BOT_LATER_MS: "0" });
