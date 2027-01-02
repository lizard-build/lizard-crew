#!/usr/bin/env node
// What wakes a computer that sleeps (host/src/bots/cloud.rs): the host sets a schedule of its own
// sandbox before each pause. Talks to a real host over its WebSocket; `curl` is a stand-in that
// plays Lizard's API and writes each call down. (docs/limits.md, docs/bots.md)
//
//   node Web/test/alarm.mjs [--host <bin>] [words of a test's name]
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2), at = args.indexOf("--host");
const BIN = resolve(at >= 0 ? args.splice(at, 2)[1] : join(ROOT, "host/target/debug/lizard-bot-host"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const check = (ok, what) => { if (!ok) throw new Error(what); };
const MIN = 60_000, HOUR = 60 * MIN;

// Lizard's API. `platform` says which: "new" takes keepRunning, "old" has strict schedules without
// it, "closed" has none for this account, "full" has no room for one more.
const CURL = `#!${process.execPath}
const fs = require("fs"), a = process.argv.slice(2), dir = ${JSON.stringify("__DIR__")};
const method = a[a.indexOf("-X") + 1] || "GET", url = a.find((x) => x.startsWith("http")) || "";
let conf = ""; try { if (a.includes("-K")) conf = fs.readFileSync(0, "utf8"); } catch {}
const raw = /data-binary = (".*")/.exec(conf)?.[1], body = raw ? JSON.parse(JSON.parse(raw)) : a.includes("-d") ? JSON.parse(a[a.indexOf("-d") + 1]) : null;
const path = url.replace(/^https:\\/\\/[^/]+/, ""), platform = fs.readFileSync(dir + "/platform", "utf8");
const gone = fs.existsSync(dir + "/gone") ? fs.readFileSync(dir + "/gone", "utf8").split("\\n") : [];
fs.appendFileSync(dir + "/calls", JSON.stringify({ at: Date.now(), method, path, body }) + "\\n");
let code = 200, out = {};
if (/^\\/api\\/sandboxes\\/[^/]+\\/schedules$/.test(path) && method === "POST") {
  if (platform === "closed") [code, out] = [403, { error: "Sandbox schedules are not available on this account yet", code: "SCHEDULES_NOT_ENABLED" }];
  else if (platform === "full") [code, out] = [429, { error: "At most 50 schedules per account", code: "SCHEDULE_LIMIT" }];
  else if (platform === "old" && "keepRunning" in body) [code, out] = [400, { error: "Unrecognized key(s) in object: 'keepRunning'", code: "INVALID_SCHEDULE" }];
  else [code, out] = [201, { id: "sch_" + (path.includes("crew-alarm-1") ? "ring" : "own" + fs.readFileSync(dir + "/calls", "utf8").split("\\n").filter((l) => l.includes('"POST"') && l.includes("/schedules")).length) }];
} else if (path.startsWith("/api/sandbox-schedules/")) { if (gone.includes(path.split("/").pop())) [code, out] = [404, { error: "Schedule not found" }]; }
else if (path === "/api/sandboxes" && method === "POST") [code, out] = [201, { id: "crew-alarm-1", status: "running" }];
else if (/\\/exec$/.test(path)) out = { exitCode: 0, stdout: "", stderr: "" };
process.stdout.write(JSON.stringify(out) + (a.includes("-w") ? "\\n" + code : ""));
`;

class Host {
  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), "lizard-crew-alarm-"));
    for (const d of ["state", "home/.lizard", "w", "bin", "fake"]) mkdirSync(join(this.dir, d), { recursive: true });
    writeFileSync(join(this.dir, "state/key"), "k");
    writeFileSync(join(this.dir, "state/config.json"), JSON.stringify({ sandboxId: "sbx-own", projectId: "prj", api: "https://lizard.test" }));
    writeFileSync(join(this.dir, "home/.lizard/config.json"), JSON.stringify({ credentials: { accessToken: "test" } }));
    writeFileSync(join(this.dir, "bin/host-loop.sh"), "");
    writeFileSync(join(this.dir, "fake/curl"), CURL.replace("__DIR__", this.dir)); chmodSync(join(this.dir, "fake/curl"), 0o755);
    this.platform("new");
  }
  platform(name) { writeFileSync(join(this.dir, "platform"), name); }
  gone(id) { writeFileSync(join(this.dir, "gone"), id); }
  async start() {
    this.port = await port();
    this.child = spawn(BIN, ["serve", "--port", String(this.port), "--state", join(this.dir, "state")], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: join(this.dir, "home"),
      LIZARD_BOT_ROOT: this.dir, LIZARD_BOTS_DIR: join(this.dir, "bots"), PATH: [join(this.dir, "fake"), join(ROOT, "Web/test/bin"), process.env.PATH].join(":") } });
    this.out = ""; this.child.stderr.on("data", (d) => (this.out += d));
    for (let i = 0; i < 500; i++) { try { if ((await fetch(`http://127.0.0.1:${this.port}/health`)).ok) return this; } catch {} await sleep(10); }
    throw new Error("no host");
  }
  async end() { const gone = new Promise((r) => this.child.once("exit", r)); this.child.kill("SIGTERM"); await gone; }
  calls(from = 0) { const f = join(this.dir, "calls"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(from) : []; }
  async app() {
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}/bot?k=k&client=phone`), app = { ws, got: [], send: (m) => ws.send(JSON.stringify(m)) };
    ws.onmessage = (e) => app.got.push(JSON.parse(e.data)); await new Promise((r) => (ws.onopen = r));
    app.until = async (f, what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const m = app.got.find(f); if (m) return m; } throw new Error("never came: " + what); };
    return app;
  }
  // A chat put off until then.
  async snooze(until, id = "t1") {
    const a = await this.app();
    a.send({ type: "start", id, agent: "claude", cwd: join(this.dir, "w"), model: "opus", effort: "high", permissionMode: "default", lazy: true });
    a.send({ type: "prompt", id, agent: "claude", text: "hello " + id, promptId: "p-" + id });
    const sid = (await a.until((m) => m.id === id && m.data?.type === "result", "the reply")).data.session_id;
    a.send({ type: "chatMark", sessionId: sid, mark: "snoozed", until });
    await sleep(300); a.ws.close(); return sid;
  }
  // The user puts the computer to sleep; comes back with the calls made until then.
  async pause() {
    const from = this.calls().length, a = await this.app(); a.send({ type: "cloudPauseNow" });
    for (const end = Date.now() + 15_000; Date.now() < end; await sleep(30)) { const c = this.calls(from); if (c.some((x) => /sbx-own\/pause$/.test(x.path))) return c; }
    throw new Error("it never slept: " + JSON.stringify(this.calls(from)) + "\n" + this.out.slice(-800));
  }
}

const near = (iso, ms, slack = 5000) => Math.abs(Date.parse(iso) - ms) <= slack;
const POST = (c) => c.find((x) => x.method === "POST" && x.path === "/api/sandboxes/sbx-own/schedules");
const tests = {
  async "nothing due: it sleeps without an alarm"(h) {
    const c = await h.pause();
    check(!c.some((x) => /schedules/.test(x.path)), "it made an alarm for nothing: " + JSON.stringify(c));
  },
  async "a snoozed chat: a schedule of its own, 20 s ahead, before the pause"(h) {
    const until = Date.now() + 3 * HOUR; await h.snooze(until);
    const c = await h.pause(), s = POST(c);
    check(s, "no schedule: " + JSON.stringify(c));
    check(near(s.body.at, until - 20_000), `at ${s.body.at}, not 20 s before ${new Date(until).toISOString()}`);
    check(s.body.keepRunning === true && /^bash '.*\/bin\/wake\.sh'$/.test(s.body.command), "the wrong schedule: " + JSON.stringify(s.body));
    check(c.indexOf(s) < c.findIndex((x) => /\/pause$/.test(x.path)), "the pause came first");
    check(!c.some((x) => x.method === "POST" && x.path === "/api/sandboxes"), "it made a second sandbox");
    check(readFileSync(join(h.dir, "bin/wake.sh"), "utf8").includes("lizard-bot-loop"), "no wake.sh");
  },
  async "due in a minute: the alarm does not ring before it sleeps"(h) {
    await h.snooze(Date.now() + MIN);
    const s = POST(await h.pause());
    check(Date.parse(s.body.at) > Date.now() + 80_000, "too soon: " + s.body.at);
  },
  async "another time moves the schedule, nothing due turns it off, a host that restarted knows it"(h) {
    const sid = await h.snooze(Date.now() + 3 * HOUR); await h.pause();
    await h.end(); await h.start();
    const a = await h.app(), next = Date.now() + 5 * HOUR;
    a.send({ type: "chatMark", sessionId: sid, mark: "snoozed", until: next }); await sleep(300);
    let c = await h.pause(), p = c.find((x) => x.method === "PATCH");
    check(p?.path === "/api/sandbox-schedules/sch_own1" && p.body.enabled === true && near(p.body.at, next - 20_000) && !POST(c), "not moved: " + JSON.stringify(c));
    await h.end(); await h.start();
    c = await h.pause(); check(!c.some((x) => /schedules/.test(x.path)), "set again for the same time: " + JSON.stringify(c));
    await h.end(); await h.start();
    const b = await h.app(); b.send({ type: "chatMark", sessionId: sid, mark: null }); await sleep(300);
    c = await h.pause(); p = c.find((x) => x.method === "PATCH");
    check(p && p.body.enabled === false && !("at" in p.body), "not turned off: " + JSON.stringify(c));
  },
  async "its schedule was deleted: it makes a new one"(h) {
    const sid = await h.snooze(Date.now() + 3 * HOUR); await h.pause(); h.gone("sch_own1");
    await h.end(); await h.start();
    const a = await h.app(); a.send({ type: "chatMark", sessionId: sid, mark: "snoozed", until: Date.now() + 5 * HOUR }); await sleep(300);
    check(POST(await h.pause()), "no new schedule");
  },
  async "a Lizard without keepRunning: a sandbox that rings; later the schedule takes over and it goes"(h) {
    h.platform("old");
    const sid = await h.snooze(Date.now() + 3 * HOUR); let c = await h.pause();
    check(c.some((x) => x.method === "POST" && x.path === "/api/sandboxes"), "no alarm at all: " + JSON.stringify(c));
    h.platform("new"); await h.end(); await h.start();
    const a = await h.app(); a.send({ type: "chatMark", sessionId: sid, mark: "snoozed", until: Date.now() + 5 * HOUR }); await sleep(300);
    c = await h.pause();
    check(POST(c), "no schedule of its own: " + JSON.stringify(c));
    check(c.some((x) => x.method === "DELETE" && x.path === "/api/sandboxes/crew-alarm-1"), "the old alarm is still there: " + JSON.stringify(c));
  },
  async "a chat that waits for its plan: woken for it"(h) {
    const a = await h.app();
    a.send({ type: "start", id: "t1", agent: "claude", cwd: join(h.dir, "w"), model: "opus", effort: "high", permissionMode: "default", lazy: true });
    a.send({ type: "prompt", id: "t1", agent: "claude", text: "plan out 7200", promptId: "p-1" });
    const end = Date.now() + 7200_000, sid = (await a.until((m) => m.id === "t1" && m.data?.type === "result", "the limit")).data.session_id;
    await sleep(300); a.send({ type: "chatLater", sessionId: sid, on: true }); await sleep(300); a.ws.close();
    const s = POST(await h.pause()); check(s && Math.abs(Date.parse(s.body.at) - end) < 20_000, "no alarm for the end of the limit: " + JSON.stringify(s));
  },
  async "no schedules for this account: a sandbox that rings"(h) {
    h.platform("closed"); await h.snooze(Date.now() + 3 * HOUR); const c = await h.pause();
    check(c.some((x) => x.method === "POST" && x.path === "/api/sandboxes"), "no alarm at all: " + JSON.stringify(c));
  },
  async "no room for one more schedule: it still sleeps"(h) {
    h.platform("full"); await h.snooze(Date.now() + 3 * HOUR); const c = await h.pause();
    check(!c.some((x) => x.method === "POST" && x.path === "/api/sandboxes"), "a sandbox needs a schedule too: " + JSON.stringify(c));
  },
};

const names = Object.keys(tests).filter((n) => !args.length || n.includes(args.join(" ")));
let bad = 0;
await Promise.all(names.map(async (name) => {
  const h = new Host();
  try { await h.start(); await tests[name](h); console.log("ok   " + name); }
  catch (e) { bad++; console.log(`FAIL ${name}\n     ${e.message}`); }
  finally { try { await h.end(); } catch {} rmSync(h.dir, { recursive: true, force: true }); }
}));
console.log(bad ? `${bad} of ${names.length} failed` : `all ${names.length} passed`);
process.exit(bad ? 1 : 0);
