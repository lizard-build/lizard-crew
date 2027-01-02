#!/usr/bin/env node
// What wakes a computer that sleeps (host/src/bots/cloud.rs): the host sets a schedule of its own
// sandbox before each pause. (docs/limits.md, docs/bots.md)
//
//   node Web/test/alarm.mjs [--host <bin>] [words of a test's name]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, Host, HOUR, MIN, run, sleep } from "./host.mjs";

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

await run(tests);
