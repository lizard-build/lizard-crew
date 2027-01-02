// The gauge over Settings (at the foot of a phone's chat list) and its panel (Web/pwa/limits.inc.js): what Claude, ChatGPT and Grok
// have used of their plans, asked by a real host from the stand-ins for the three.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOUR = 3600, now = Math.floor(Date.now() / 1000), iso = (s) => new Date(s * 1000).toISOString();

// Three agents signed in to plans, and what they say. Claude's stand-in always is.
export function signIn(home, env) {
  const put = (path, text, mode = 0o600) => { mkdirSync(dirname(join(home, path)), { recursive: true }); writeFileSync(join(home, path), text, { mode }); };
  put("usage.json", JSON.stringify({
    claude: { five_hour: { utilization: 82, resets_at: iso(now + 2 * HOUR) }, seven_day: { utilization: 54, resets_at: iso(now + 50 * HOUR) }, seven_day_opus: null },
    grok: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: iso(now - 72 * HOUR), end: iso(now + 96 * HOUR) }, creditUsagePercent: 9.4 },
  }));
  put(".grok/auth.json", JSON.stringify({ "https://auth.x.ai::1": { key: "k", email: "me@example.com" } }));
  put(".codex/auth.json", JSON.stringify({ tokens: { id_token: "h." + Buffer.from(JSON.stringify({ email: "me@example.com" })).toString("base64url") + ".s" } }));
  put(".local/bin/grok", '#!/bin/sh\nexec node "' + join(dirname(fileURLToPath(import.meta.url)), "fake-acp.mjs") + '" grok "$@"\n', 0o755);
  env.FAKE_CODEX_RESET = String(now + 3 * HOUR);
}

export default async function limits({ step, evaluate, waitFor, screenshot, sleep, type, cdp, front, desk, reload }) {
  const gauge = `document.querySelector(".lim-gauge")`, panel = `document.querySelector(".lim-panel")`;
  const must = (ok, why) => { if (!ok) throw new Error(typeof why === "string" ? why : JSON.stringify(why)); };
  const says = () => evaluate(`(() => { const b = ${gauge}; return b && !b.hidden && { text: b.querySelector("b").textContent, tone: b.dataset.tone, tip: b.getAttribute("aria-label"), used: b.querySelector("em").style.getPropertyValue("--used"), arc: getComputedStyle(b.querySelector(".lim-arc circle:last-child")).strokeDasharray }; })()`);
  const isOpen = `!!${panel}?.getClientRects().length && !${panel}.classList.contains("is-closing")`;
  const press = async (expr) => {
    const p = await evaluate(`(() => { const e = ${expr}, r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, on = document.elementFromPoint(x, y); return { x, y, free: e.contains(on), on: on?.outerHTML.slice(0, 120) }; })()`);
    must(p.free, expr + " is under " + p.on);
    await tap(p.x, p.y);
  };
  const tap = async (x, y) => {
    await front();
    if (desk) for (const t of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type: t, x, y, button: t === "mouseMoved" ? "none" : "left", clickCount: 1 });
    else { await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
    await sleep(desk ? 300 : 500);
  };
  // On a phone the gauge is at the foot of the chat list.
  const menu = async () => {
    if (desk) return;
    if (!await evaluate(`document.body.classList.contains("chat-menu-open")`)) { await press(`[...document.querySelectorAll("#menu-btn, .bot-page-menu")].find((b) => b.getClientRects().length && getComputedStyle(b).visibility !== "hidden")`); await sleep(450); }
  };
  const open = async () => { await menu(); await press(gauge); must(await evaluate(isOpen), "the panel is not open"); };
  const rows = () => evaluate(`[...${panel}.querySelectorAll(".lim-row")].map((r) => [...r.children].map((c) => c.getAttribute("aria-valuenow") || c.textContent.replace(/\\s/g, " ")).join("|"))`);
  const fits = () => evaluate(`(() => { const p = ${panel}.getBoundingClientRect(), all = [...${panel}.querySelectorAll(".lim-row > *, .lim-head > *")];
    return { box: [p.left, innerHeight - p.bottom, p.width, p.height].map(Math.round), inside: p.left >= 0 && p.right <= innerWidth && p.top >= 0 && p.bottom <= innerHeight,
      wide: all.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > p.right - 13).map((e) => e.className + ":" + e.textContent) }; })()`);
  const send = async (text) => {
    if (!desk && await evaluate(`document.body.classList.contains("chat-menu-open")`)) { await evaluate(`document.getElementById("menu-btn").click()`); await sleep(450); }
    await evaluate(`document.querySelector('#rail [data-go="chats"]').click()`);
    if (!desk) { await evaluate(`document.body.classList.contains("chat-menu-open") && document.getElementById("menu-btn").click()`); await sleep(450); }
    await evaluate(`document.getElementById("composer-input").focus()`);
    await type(text);
    await evaluate(`document.getElementById("send-btn").click()`);
  };

  await step("the gauge shows the fullest limit of the three agents", async () => {
    await waitFor(`${gauge}?.querySelector("b").textContent === "82%" && ${panel}.querySelectorAll(".lim-agent").length === 3 && !${panel}.textContent.includes("–")`, 20000).catch(async () => { throw new Error(JSON.stringify([await says(), await rows().catch(String)])); });
    const s = await says();
    must(s.tone === "near" && s.tip === "Claude, 5 hours: 82%" && s.used === "0.82", s);
    // It moves there in 0.4 s.
    await sleep(600);
    must(Math.abs(parseFloat((await says()).arc) - 0.82 * (desk ? 75 : 66)) < 0.1, await says());
    await menu();
    const at = await evaluate(`(() => { const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }; return [box(${gauge}), box(${desk ? `document.querySelector('#rail [data-go="settings"]')` : `document.querySelector(".phone-new-hat.in-chats")`}), box(document.querySelector(".chat-menu-foot"))]; })()`);
    if (desk) must(at[0][0] === at[1][0] && at[0][2] === 36 && at[0][3] === 40 && at[1][1] - at[0][1] - at[0][3] === 8 && at[1][1] > 800, at);
    else must(at[0][1] === at[1][1] && at[0][2] === 48 && at[0][3] === 48 && at[0][0] >= at[1][0] + 58 && at[0][0] + 48 === at[2][0] + at[2][2] - 14, at);
    await screenshot("limits-gauge");
  });
  await step("its panel has each agent's windows, and closes on Escape, a press beside it and a second press", async () => {
    await open();
    const got = await rows(), f = await fits();
    await screenshot("limits-panel");
    must(got.length === 4 && /^Claude\|5 hours\|82\|82%\|\d+:\d\d/.test(got[0]) && /^\|Week\|54\|54%\|[A-Z][a-z]{2} \d/.test(got[1]) && /^ChatGPT\|5 hours\|12\|12%\|\d/.test(got[2]) && /^Grok\|Week\|9\|9%\|[A-Z]/.test(got[3]), got);
    must(f.inside && !f.wide.length && (!desk || f.box[0] === 60 && f.box[1] === 16), f);
    if (desk) { for (const t of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type: t, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await sleep(250); must(!await evaluate(isOpen), "Escape left it open"); await open(); }
    await tap(desk ? 900 : 200, 300);
    must(!await evaluate(isOpen), "a press beside it left it open");
    if (!desk) return;
    await open();
    await press(gauge);
    must(!await evaluate(isOpen), "a second press left it open");
  });
  await step("a reply of Claude's moves it, and a limit that is out says when it is back", async () => {
    await send("usage 20k 93 54");
    await waitFor(`${gauge}.querySelector("b").textContent === "93%" && ${gauge}.dataset.tone === "high"`, 15000);
    await sleep(1500);
    await send("usage 20k 100 54");
    await waitFor(`/^\\d+:\\d\\d$/.test(${gauge}.querySelector("b").textContent)`, 15000);
    must(/^Claude, 5 hours: 100%, resets \d+:\d\d/.test((await says()).tip), await says());
    if (desk) { const w = await evaluate(`[${gauge}.querySelector("b").getBoundingClientRect().width, ${gauge}.clientWidth]`); must(w[0] <= w[1], w); }
    await menu();
    await screenshot("limits-out");
  });
  await step("after a reload the last numbers are there; a 24-hour clock fits too", async () => {
    await cdp("Emulation.setLocaleOverride", { locale: "en-GB" });
    await reload();
    await waitFor(`/^\\d+:\\d\\d$/.test(${gauge}?.querySelector("b").textContent)`, 15000);
    await waitFor("window.__botConnected()", 20000);
    await open();
    const f = await fits();
    await screenshot("limits-24h");
    must(f.inside && !f.wide.length && (!desk || f.box[2] === 360 && f.box[3] === 158), f);
    must(!/[AP]M/.test(await evaluate(`${panel}.textContent`)), await rows());
    await cdp("Emulation.setLocaleOverride", {});
  });
}
