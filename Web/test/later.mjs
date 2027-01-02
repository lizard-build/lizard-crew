// A chat that stopped at its plan's limit (Web/pwa/limit-stop.inc.js, host/src/limit_stop.rs): the
// card at its end, going on by itself when the limit is over, and going on with another agent.
// pwa.mjs runs this as "later" (a phone with --width 390) on a real host with the stand-ins.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export default async function later({ step, evaluate, waitFor, screenshot, sleep, type, desk, reload, state, restart }) {
  const must = (ok, why) => { if (!ok) throw new Error(typeof why === "string" ? why : JSON.stringify(why)); };
  const room = `document.querySelector(".chat-messages:not(.hidden)")`;
  const seen = (e) => `(${e})?.getClientRects().length > 0`;
  // The card as it reads: its title, its text, its buttons; and how many of them are on screen.
  const card = () => evaluate(`(() => { const all = [...${room}.querySelectorAll(".bot-trouble")].filter((c) => c.getClientRects().length), c = all.find((c) => c.matches(".bot-stop"));
    return { n: all.length, last: !!c && ![...${room}.querySelectorAll(".msg")].some((m) => m.getClientRects().length && m.getBoundingClientRect().top > c.getBoundingClientRect().top),
      says: c ? [c.querySelector(".bot-trouble-title").textContent, c.querySelector(".bot-trouble-text")?.textContent || "", ...[...c.querySelectorAll("button")].map((b) => "[" + b.textContent + "]")].join(" ").replace(/\\u202f/g, " ") : "" }; })()`);
  const until = async (test, why, ms = 12000) => {
    for (let i = 0; ; i += 150) { const now = await card(); if (test(now)) return now; if (i > ms) throw new Error(why + ": " + JSON.stringify(now)); await sleep(150); }
  };
  const press = (label) => evaluate(`[...${room}.querySelectorAll(".bot-stop button")].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click()`);
  const send = async (text) => {
    await evaluate(`document.getElementById("composer-input").focus()`);
    await type(text);
    await evaluate(`document.getElementById("send-btn").click()`);
  };
  const words = () => evaluate(`[...${room}.querySelectorAll(".msg-user .bubble")].map((b) => b.innerText.trim())`);
  const fresh = async () => { await evaluate(`document.getElementById("new-chat-btn").click()`); await sleep(desk ? 100 : 500); };
  const lines = (file) => { try { return readFileSync(join(state, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const toClaude = () => lines("claude.log").filter((m) => "prompt" in m).map((m) => m.prompt);
  const inList = (title) => evaluate(`(() => { const r = [...document.querySelectorAll(".chat-menu-item")].find((r) => r.querySelector(".chat-menu-row-title")?.textContent === ${JSON.stringify(title)});
    return r && { time: r.querySelector(".bot-row-until")?.title || "", group: (() => { let n = r; while (n && !n.matches(".bot-list-head")) n = n.previousElementSibling; return n?.textContent || ""; })() }; })()`);
  const drawer = async (open) => {
    if (desk || await evaluate(`document.body.classList.contains("chat-menu-open")`) === open) return;
    await evaluate(`document.getElementById("menu-btn").click()`);
    await sleep(500);
  };
  const AT = /at \d{1,2}:\d\d( [AP]M)?/;

  await step("a chat that met the limit says when it is over and offers two ways on", async () => {
    await waitFor("window.__botConnected() && window.__botSupports('later')", 20000);
    await send("plan out 5400");
    const c = await until((c) => c.says, "no card");
    must(c.n === 1 && c.last && /^You reached the 5-hour limit It resets at .*\. \[Continue at .*\] \[Continue with (ChatGPT|Grok|Gemini)\]$/.test(c.says) && AT.test(c.says), c);
    // It fits: nothing of it is cut off.
    const wide = await evaluate(`[...${room}.querySelectorAll(".bot-stop, .bot-stop *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth || e.getBoundingClientRect().right > innerWidth).map((e) => e.className + ":" + e.textContent)`);
    must(!wide.length, wide);
    await screenshot("limit");
  });
  await step("the card is the same after a reload", async () => {
    const was = await card();
    await reload();
    const c = await until((c) => c.says, "no card after the reload", 20000);
    must(JSON.stringify(c) === JSON.stringify(was), { was, c });
  });
  await step("Continue at … holds on this page, after a reload and across a restart of the host; Cancel takes it back", async () => {
    await press("Continue at");
    let c = await until((c) => /^Continues /.test(c.says), "the card did not turn");
    must(c.n === 1 && AT.test(c.says) && /You can close the app\. \[Cancel\] \[Continue with /.test(c.says), c);
    await screenshot("continues");
    await drawer(true);
    const row = await inList("plan out 5400");
    must(row && /^Continues at /.test(row.time) && !/need|wait/i.test(row.group), row);
    await screenshot("list");
    await drawer(false);
    await sleep(300);
    await restart();
    await reload();
    await waitFor("window.__botConnected()", 20000);
    c = await until((c) => /^Continues /.test(c.says), "forgotten", 20000);
    await press("Cancel");
    c = await until((c) => /^You reached /.test(c.says), "Cancel did nothing");
    await sleep(400);
    must(/\[Continue at /.test((await card()).says), await card());
  });
  await step("the user's next message takes the card away", async () => {
    await send("and now");
    await until((c) => !c.says, "the card stayed");
    await waitFor(`${room}.innerText.includes("You said: and now") || ${room}.innerText.split("and now").length > 2`, 10000);
  });
  await step("when the limit is over the chat goes on by itself", async () => {
    await fresh();
    await send("plan out 7");
    await until((c) => /\[Continue at /.test(c.says), "no card");
    await press("Continue at");
    await until((c) => /^Continues /.test(c.says), "the card did not turn");
    await waitFor(`[...${room}.querySelectorAll(".msg-user .bubble")].some((b) => b.innerText.trim() === "Continue")`, 15000);
    await until((c) => !c.says, "the card stayed");
    await sleep(1500);
    must((await words()).join("|") === "plan out 7|Continue" && toClaude().filter((t) => t === "Continue").length === 1, [await words(), toClaude()]);
    await screenshot("went-on");
  });
  await step("with no app there, after a restart of the host, too", async () => {
    await fresh();
    await send("plan out 12");
    await until((c) => /\[Continue at /.test(c.says), "no card");
    await press("Continue at");
    await until((c) => /^Continues /.test(c.says), "the card did not turn");
    await sleep(500);
    await evaluate(`location.href = "about:blank"`);
    await restart();
    for (let i = 0; toClaude().filter((t) => t === "Continue").length < 2; i++) { must(i < 220, toClaude()); await sleep(200); }
    await sleep(800);
    must(lines("claude.log").filter((l) => l.start && l.resume).length >= 1, "the conversation was not resumed");
  });
  await step("once it is over and nobody asked for it, the card says so", async () => {
    await restart.open();
    await waitFor("window.__botConnected() && window.__botSupports('later')", 20000);
    await fresh();
    await send("plan out 4");
    await until((c) => /\[Continue at /.test(c.says), "no card");
    const c = await until((c) => / is over/.test(c.says), "it never ended");
    must(c.says === "The 5-hour limit is over  [Continue]", c);
    await press("Continue");
    await waitFor(`[...${room}.querySelectorAll(".msg-user .bubble")].some((b) => b.innerText.trim() === "Continue")`, 8000);
    await until((c) => !c.says, "the card stayed");
  });
  await step("Continue with another agent sends the work on at once", async () => {
    await fresh();
    await send("plan out 900");
    const c = await until((c) => /\[Continue with /.test(c.says), "no card"), name = /\[Continue with ([^\]]+)\]/.exec(c.says)[1];
    await press("Continue with");
    await waitFor(`${room}.querySelector(".bot-over")?.textContent === ${JSON.stringify("Continued with " + name)}`, 10000);
    await until((c) => !c.says, "the card stayed");
    await waitFor(`!document.getElementById("send-btn").classList.contains("busy")`, 20000);
    must((await words()).join("|") === "plan out 900|Continue", await words());
    await screenshot("other-agent");
  });
  await step("ChatGPT's limit has the same card", async () => {
    await evaluate(`document.querySelector(".phone-more")?.getClientRects().length && document.querySelector(".phone-more").click()`);
    await evaluate(`document.getElementById("model-btn").click()`);
    await sleep(400);
    const gpt = `[...document.querySelectorAll("#model-menu .bot-over-pick button")].find((e) => e.textContent === "ChatGPT")`;
    if (await evaluate(`!!${gpt}`)) await evaluate(`${gpt}.click()`);
    await evaluate(`document.querySelector(".phone-sheet")?.hidden === false && document.querySelector(".phone-more").click(); document.body.click()`);
    await sleep(300);
    await send("plan out 5400 again");
    const c = await until((c) => c.says, "no card");
    must(c.n === 1 && /^You reached the 5-hour limit It resets at .*\. \[Continue at .*\] \[Continue with /.test(c.says), c);
    must(!await evaluate(`[...${room}.querySelectorAll(".sys-note")].some((n) => n.getClientRects().length && /usage limit/i.test(n.textContent))`), "its own words are there too");
    await screenshot("chatgpt");
  });
}
