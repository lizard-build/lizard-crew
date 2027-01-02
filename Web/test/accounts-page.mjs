// Several accounts of one agent on the page (Web/pwa/accounts.inc.js, docs/accounts.md): Settings →
// Agents, signing in to one more, and a chat that goes on with the next account. pwa.mjs runs this
// as "accounts" (a phone with --width 390) on a real host with the stand-ins, each signed in to
// a@x.y. What the host does alone: accounts.mjs.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export default async function accounts({ step, evaluate, waitFor, screenshot, sleep, type, desk, reload, state, home, openSettingsAt }) {
  const must = (ok, why) => { if (!ok) throw new Error(typeof why === "string" ? why : JSON.stringify(why)); };
  const room = `document.querySelector(".chat-messages:not(.hidden)")`, body = `document.getElementById("settings-body")`;
  const until = async (read, test, why, ms = 15000) => { for (let i = 0; ; i += 150) { const now = await read(); if (test(now)) return now; if (i > ms) throw new Error(why + ": " + JSON.stringify(now)); await sleep(150); } };
  // The agent's page as it reads: each row with its name, its line and its buttons.
  const rows = () => evaluate(`[...${body}.querySelectorAll(".bot-set-list > *")].map((r) => r.matches(".bot-set-ask") ? "? " + r.querySelector(".bot-set-ask-text").textContent : [r.querySelector(".bot-set-name")?.textContent, r.querySelector(".bot-set-sub")?.textContent,
    ...[...r.querySelectorAll(".bot-set-value, .bot-set-btn, .bot-acc-x, [role=switch]")].map((b) => "[" + (b.getAttribute("role") === "switch" ? b.getAttribute("aria-checked") : b.matches(".bot-acc-x") ? "x" : b.textContent) + "]")].filter(Boolean).join(" ")).map((t) => t.replace(/\\u202f/g, " "))`);
  const page = async (agent) => {
    await openSettingsAt("Agents");
    if (await evaluate(`!document.querySelector('#settings-body [data-key="agent:${agent}"]')`)) await evaluate(`document.querySelector("#settings-body > .bot-own-back, .bot-set-back:not([hidden])").click()`);
    await sleep(150); await evaluate(`document.querySelector('#settings-body [data-key="agent:${agent}"]').click()`); await sleep(150);
  };
  const close = () => evaluate(`document.getElementById("settings-close").click()`);
  const press = (text, within = "") => evaluate(`[...${body}.querySelectorAll(".bot-set-list > *")].filter((r) => r.textContent.includes(${JSON.stringify(within)})).flatMap((r) => [...r.querySelectorAll("button"), r]).find((b) => b.matches("button") && (b.getAttribute("aria-label") || b.querySelector(".bot-set-name")?.textContent || b.textContent) === ${JSON.stringify(text)}).click()`);
  const fits = async () => {
    await sleep(350); // the sheet has opened
    const bad = await evaluate(`(() => { const all = ${body}.getBoundingClientRect(); return [...${body}.querySelectorAll("button, .bot-set-name, .bot-set-sub, .bot-set-value")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > all.right + 0.5 || r.left < all.left - 0.5 || !${desk} && e.matches("button:not(.settings-switch)") && r.height < 43.5); }).map((e) => e.outerHTML.slice(0, 120)); })()`);
    must(!bad.length, "cut off or too small: " + bad[0]);
  };
  // A new chat, with this agent.
  const fresh = async (agent = "Claude Code") => {
    await evaluate(`document.querySelector(".desk-nav [data-desk=desk-new], #new-chat-btn").click()`); await sleep(600);
    if (await evaluate(`document.getElementById("harness-btn").textContent.trim() === ${JSON.stringify(agent)}`)) return;
    await evaluate(`document.getElementById("harness-btn").click()`); await waitFor(`[...document.querySelectorAll("#harness-menu .branch-item-name")].some((e) => e.textContent === ${JSON.stringify(agent)})`); await sleep(250);
    await evaluate(`[...document.querySelectorAll("#harness-menu .branch-item-name")].find((e) => e.textContent === ${JSON.stringify(agent)}).click()`); await waitFor(`document.getElementById("harness-btn").textContent.trim() === ${JSON.stringify(agent)}`);
  };
  const send = async (text) => { await evaluate(`document.getElementById("composer-input").focus()`); await type(text); await evaluate(`document.getElementById("send-btn").click()`); };
  const idle = (text) => waitFor(`${room}.innerText.includes(${JSON.stringify(text)}) && !document.getElementById("send-btn").classList.contains("busy")`, 20000);
  // The chat as it reads: "> " what the user said, "— " the line of a change, the card of a limit.
  const reads = () => evaluate(`[...${room}.children].filter((n) => n.getClientRects().length && n.innerText.trim()).map((n) => n.matches(".bot-over") ? "— " + n.innerText.trim() : n.matches(".msg-user") ? "> " + n.querySelector(".bubble").innerText.trim() : n.matches(".bot-stop") ? "! " + [n.querySelector(".bot-trouble-title").textContent, ...[...n.querySelectorAll("button")].map((b) => "[" + b.textContent + "]")].join(" ") : n.matches(".msg") ? "< " + n.innerText.trim().split("\\n")[0] : "").filter(Boolean).map((t) => t.replace(/\\u202f/g, " "))`);
  const spend = (who) => writeFileSync(join(home, "spent.json"), JSON.stringify(Object.fromEntries(Object.entries(who).map(([email, s]) => [email, Math.floor(Date.now() / 1000) + s]))));
  const lines = (file) => { try { return readFileSync(join(state, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const use = async (agent, email) => { await page(agent); await until(rows, (r) => r.some((t) => t.startsWith(email)), "no " + email); if (!(await rows()).some((t) => t.startsWith(email) && t.includes("[In use]"))) await press("Use", email); await until(rows, (r) => r.some((t) => t.startsWith(email) && t.includes("[In use]")), email + " is not in use"); await sleep(400); await close(); };
  // One more account: the card in the chat, its page, the code from it.
  const add = async (agent, email) => {
    // A phone's Settings are in the list of chats, which covers the chat.
    if (!desk) { await evaluate(`document.getElementById("menu-btn").click()`); await waitFor(`document.body.classList.contains("chat-menu-open")`); await sleep(500); }
    await page(agent); await until(rows, (r) => r.includes("Add account"), "no way to add one");
    if (agent === "grok") writeFileSync(join(home, "next-login"), email);
    await press("Add account");
    await waitFor(`!!document.querySelector(".login-card .login-open") && /sign-in page|Open/.test(document.querySelector(".login-card").innerText)`, 15000);
    if (agent === "grok") { await idleCard(); return must(!/Key saved/.test(await evaluate(`${room}.innerText`)), "a key was saved?"); }
    await waitFor(`!!document.querySelector(".login-row:not(.hidden) .login-input")`, 15000); await sleep(600); await screenshot("sign-in-" + agent);
    must(await evaluate(`(() => { const e = document.querySelector(".login-row:not(.hidden) .login-input"), r = e.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e; })()`), "the sign-in card is out of reach");
    const port = agent === "codex" && lines("codex.log").filter((l) => l.login).pop()?.login;
    await evaluate(`(() => { document.querySelector(".login-row:not(.hidden) .login-input").value = ${JSON.stringify(agent === "codex" ? `http://localhost:${port}/auth/callback?code=${encodeURIComponent(email)}&state=s` : email + "#s")}; document.querySelector(".login-submit").click(); })()`);
    return idleCard();
  };
  const idleCard = () => waitFor(`[...document.querySelectorAll(".login-card")].some((c) => c.classList.contains("done")) || /Signed in/.test(${room}.innerText)`, 20000);

  await step("one account: it is in use, and one more can be added", async () => {
    await waitFor("window.__botConnected() && window.__botSupports('accounts')", 20000);
    await page("claude");
    const r = await until(rows, (r) => r.includes("Add account"), "no accounts");
    must(r[0] === "a@x.y Max plan [In use] [x]" && !r.some((t) => /Switch when/.test(t)), r);
    await fits(); await screenshot("one"); await close();
  });
  await step("one more of each: signed in, in use, and the first is still there", async () => {
    for (const agent of ["claude", "codex", "grok"]) {
      await add(agent, "b@x.y"); await page(agent);
      const r = await until(rows, (r) => r.some((t) => t.startsWith("b@x.y") && t.includes("[In use]")), agent + "'s second account"), plan = { claude: " Max plan", codex: " Pro plan", grok: "" }[agent];
      must(r[0] === `a@x.y${plan} [Use] [x]` && r[1] === `b@x.y${plan} [In use] [x]` && r[2] === "Add account" && r[3] === "Switch when a plan runs out Chats go on with the next account [true]", r);
      await fits(); await screenshot("two-" + agent); await close(); await fresh();
    }
    await openSettingsAt("Agents");
    await until(() => evaluate(`document.querySelector('#settings-body [data-key="agent:claude"]')?.innerText || ""`), (t) => t.includes("b@x.y · 2 accounts"), "the list of agents"); await close();
  });
  await step("the plan runs out: the same chat goes on with the next account, and says so", async () => {
    await use("claude", "a@x.y"); await fresh(); await send("hello there"); await idle("You said: hello there"); spend({ "a@x.y": 3600 }); await send("do the rest");
    const r = await until(reads, (r) => r.some((t) => t.startsWith("< You said: Continue")), "it did not go on", 25000);
    const at = r.indexOf("— Continued with b@x.y"); must(at > 0 && r[at + 1] === "> Continue" && r.indexOf("> do the rest") < at && !r.some((t) => t.startsWith("! ")) && r.filter((t) => t.startsWith("— ")).length === 1, r);
    await sleep(600); await screenshot("went-on"); await reload(); await waitFor(`${room}?.innerText.includes("You said: Continue")`, 20000); const again = await reads(); must(again.includes("— Continued with b@x.y") && again.indexOf("> Continue") === again.indexOf("— Continued with b@x.y") + 1, again);
    await page("claude"); const s = await until(rows, (r) => /No usage left until/.test(r[0]), "the first is not out"); must(/^a@x\.y Max plan · No usage left until \d/.test(s[0]) && s[1].includes("[In use]"), s); await fits(); await screenshot("out"); await close();
  });
  await step("not by itself: the card offers the next account first", async () => {
    await page("claude"); await evaluate(`[...${body}.querySelectorAll("[role=switch]")].find((b) => b.getAttribute("aria-label") === "Switch when a plan runs out").click()`); await until(rows, (r) => r.some((t) => /Switch when.*\[false\]/.test(t)), "still on"); await close();
    spend({}); await use("claude", "a@x.y"); await fresh(); await send("one thing"); await idle("You said: one thing"); spend({ "a@x.y": 3600 }); await send("the next thing");
    const r = await until(reads, (r) => r.some((t) => t.startsWith("! ")), "no card"), card = r.at(-1); must(/^! You reached the 5-hour limit \[Continue with b@x\.y\] \[Continue at .*\] \[Continue with (ChatGPT|Grok|Gemini)\]$/.test(card), r);
    const wide = await evaluate(`[...${room}.querySelectorAll(".bot-stop, .bot-stop *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth || e.getBoundingClientRect().right > innerWidth).map((e) => e.className + ":" + e.textContent)`); must(!wide.length, wide);
    await screenshot("card"); await evaluate(`[...${room}.querySelectorAll(".bot-stop button")].find((b) => b.textContent === "Continue with b@x.y").click()`);
    await idle("You said: Continue"); const s = await reads(); await screenshot("pressed"); must(s.includes("— Continued with b@x.y") && !s.some((t) => t.startsWith("! ")), s);
  });
  await step("ChatGPT: a chat of the last account goes on in a new conversation, above it the old one", async () => {
    spend({}); await use("codex", "a@x.y"); await fresh("ChatGPT"); await send("first of a"); await idle("Hello!"); await use("codex", "b@x.y"); await sleep(500);
    must(await evaluate(`${room}.classList.contains("bot-foreign")`), "its messages can still be edited");
    await send("then of b"); const r = await until(reads, (r) => r.filter((t) => /^< Hello/.test(t)).length === 2, "no reply", 25000);
    must(JSON.stringify(r) === JSON.stringify(["> first of a", "< Hello!", "— Continued with b@x.y", "> then of b", "< Hello!"]), r); await screenshot("chatgpt");
    const turns = []; let as; for (const l of lines("codex.log")) { if (l.started) as = l.started.account; if (l.method === "turn/start") turns.push([as, l.params.threadId]); } const [x, y] = turns.slice(-2); must(x[0] === "a@x.y" && y[0] === "b@x.y" && x[1] !== y[1], turns);
    await send("more of b"); await until(reads, (r) => r.filter((t) => /^< Hello/.test(t)).length === 3, "no third reply"); const was = await reads(); must(was.filter((t) => t.startsWith("— ")).length === 1, was);
    await reload(); await until(reads, (r) => JSON.stringify(r) === JSON.stringify(was), "another chat after the reload", 20000);
  });
  await step("ChatGPT: the plan runs out, and the chat goes on by itself", async () => {
    await page("codex"); await evaluate(`[...${body}.querySelectorAll("[role=switch]")].find((b) => b.getAttribute("aria-label") === "Switch when a plan runs out").click()`); await until(rows, (r) => r.some((t) => /Switch when.*\[true\]/.test(t)), "still off"); await close();
    await use("codex", "a@x.y"); await fresh("ChatGPT"); await send("start of it"); await idle("Hello!"); spend({ "a@x.y": 3600 }); await send("the rest of it");
    const r = await until(reads, (r) => r.at(-1) === "< Hello!" && r.includes("> Continue"), "it did not go on", 25000); must(r.filter((t) => t === "— Continued with b@x.y").length === 1 && r.indexOf("> Continue") === r.indexOf("— Continued with b@x.y") + 1 && !r.some((t) => t.startsWith("! ")), r);
    await send("and once more"); await until(reads, (r) => r.at(-1) === "< Hello!" && r.at(-2) === "> and once more", "the next message"); await reload(); const s = await until(reads, (r) => r.includes("> and once more") && r.includes("> start of it"), "after the reload", 20000); must(s.filter((t) => t.startsWith("— ")).length === 1, s); await screenshot("chatgpt-went-on");
  });
  await step("removed after a question; the other one is left", async () => {
    spend({}); await page("claude"); await until(rows, (r) => r.length > 3, "no list"); await evaluate(`${body}.querySelector('[aria-label="Remove b@x.y"]').click()`); await sleep(200);
    const ask = (await rows()).find((t) => t.startsWith("? ")); must(ask === "? Remove b@x.y from this computer? Chats go on with a@x.y.", await rows()); await fits(); await screenshot("remove");
    await evaluate(`[...${body}.querySelectorAll(".bot-set-ask button")].find((b) => b.textContent === "Remove").click()`);
    const r = await until(rows, (r) => !r.some((t) => t.startsWith("b@x.y")), "still there"); must(/^a@x\.y Max plan.* \[In use\] \[x\]$/.test(r[0]) && r[1] === "Add account", r); await close();
  });
}
