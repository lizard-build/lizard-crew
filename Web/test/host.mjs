// A real host for the tests that need no browser (alarm.mjs, watch.mjs), over its WebSocket. `curl` is
// a stand-in that plays Lizard's API and writes each call down; the agents and `gh` are those of bin/.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const args = process.argv.slice(2);
const at = args.indexOf("--host");
const BIN = resolve(at >= 0 ? args.splice(at, 2)[1] : join(ROOT, "host/target/debug/lizard-bot-host"));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
export const check = (ok, what) => { if (!ok) throw new Error(what); };
export const MIN = 60_000, HOUR = 60 * MIN;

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

export class Host {
  constructor(env = {}) {
    this.env = env;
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
      LIZARD_BOT_ROOT: this.dir, LIZARD_BOTS_DIR: join(this.dir, "bots"), FAKE_CLAUDE_LOG: join(this.dir, "claude.log"), FAKE_CODEX_LOG: join(this.dir, "codex.log"), PATH: [join(this.dir, "fake"), join(ROOT, "Web/test/bin"), process.env.PATH].join(":"), ...this.env } });
    this.out = ""; this.child.stderr.on("data", (d) => (this.out += d));
    for (let i = 0; i < 500; i++) { try { if ((await fetch(`http://127.0.0.1:${this.port}/health`)).ok) return this; } catch {} await sleep(10); }
    throw new Error("no host");
  }
  async end() { const gone = new Promise((r) => this.child.once("exit", r)); this.child.kill("SIGTERM"); await gone; }
  calls(from = 0) { const f = join(this.dir, "calls"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(from) : []; }
  // What an agent's stand-in wrote down.
  notes(file) { const f = join(this.dir, file); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; }
  async app() {
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}/bot?k=k&client=phone`), app = { ws, got: [], send: (m) => ws.send(JSON.stringify(m)) };
    ws.onmessage = (e) => app.got.push(JSON.parse(e.data)); await new Promise((r) => (ws.onopen = r));
    app.until = async (f, what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const m = app.got.find(f); if (m) return m; } throw new Error("never came: " + what); };
    return app;
  }
  // A chat with one turn; comes back with its conversation's id.
  async chat(a, text = "hello", id = "t1", agent = "claude") {
    const turns = () => a.got.filter((m) => m.id === id && m.data?.type === "result"), n = turns().length;
    if (!n) a.send({ type: "start", id, agent, cwd: join(this.dir, "w"), model: agent === "claude" ? "opus" : "gpt-5.5", effort: "high", permissionMode: "default", lazy: true });
    a.send({ type: "prompt", id, agent, text, promptId: "p-" + text });
    await a.until(() => turns().length > n, "the reply to " + text);
    const last = turns().pop().data.session_id, line = () => a.got.filter((m) => m.type === "chatList").flatMap((m) => m.chats).find((c) => c.tab === id);
    return last || (await a.until(line, "its line"), line().sessionId);
  }
  // A chat put off until then.
  async snooze(until) {
    const a = await this.app(), sid = await this.chat(a);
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

// Runs them side by side, each with a host of its own.
export async function run(tests, env) {
  const names = Object.keys(tests).filter((n) => !args.length || n.includes(args.join(" ")));
  let bad = 0;
  await Promise.all(names.map(async (name) => {
    const h = new Host(env);
    try { await h.start(); await tests[name](h); console.log("ok   " + name); }
    catch (e) { bad++; console.log(`FAIL ${name}\n     ${e.message}`); }
    finally { try { await h.end(); } catch {} rmSync(h.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }));
  console.log(bad ? `${bad} of ${names.length} failed` : `all ${names.length} passed`);
  process.exit(bad ? 1 : 0);
}
