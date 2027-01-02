// Another agent in the same chat (Web/pwa/handoff.inc.js, host/src/handoff.rs): the chat stays, the
// next message goes to the new agent with what was said so far, and the older part stays above it.
// pwa.mjs runs this as "handoff" (a phone with --width 390) with the stand-ins of Claude, ChatGPT
// and Grok.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export default async function handoff({ step, evaluate, waitFor, screenshot, sleep, type, desk, reload, state, macPanel }) {
  const must = (ok, why) => { if (!ok) throw new Error(typeof why === "string" ? why : JSON.stringify(why)); };
  const room = `document.querySelector(".chat-messages:not(.hidden)")`;
  const idle = `!document.getElementById("send-btn").classList.contains("busy")`;
  // The chat as it reads: the user's words as "> …", the line between two agents as "— …", a reply by its text.
  const readsIn = (run) => run(`[...${room}.children].filter((n) => n.matches(".msg") && n.getClientRects().length && n.innerText.trim()).map((n) =>
    n.matches(".bot-over") ? "— " + n.innerText.trim() : n.matches(".msg-user") ? "> " + n.querySelector(".bubble").innerText.trim() : n.innerText.trim().split("\\n")[0])`);
  const reads = () => readsIn(evaluate);
  const mine = (l) => l.filter((x) => /^[>—] /.test(x)).join("|");
  const until = async (test, why, ms = 10000) => {
    for (let i = 0; ; i += 150) { const now = await reads(); if (test(now)) return now; if (i > ms) throw new Error(why + ": " + JSON.stringify(now)); await sleep(150); }
  };
  const send = async (text, wait = true) => {
    await waitFor(idle);
    await evaluate(`document.getElementById("composer-input").focus()`);
    await type(text);
    await evaluate(`document.getElementById("send-btn").click()`);
    await until((l) => l.includes("> " + text), "the message is there");
    if (!wait) return;
    // The words of a reply come out one by one a little after its turn.
    await sleep(200);
    await waitFor(idle, 20000);
    for (let was = ""; ;) { const now = (await reads()).join("|"); if (now === was) break; was = now; await sleep(400); }
  };
  // Who the next message goes to: the field says it while it is not the one the chat was with.
  const model = `document.getElementById("model-btn").textContent.trim()`;
  const field = `document.getElementById("composer-input").placeholder`;
  const openModels = async () => {
    if (!desk) await evaluate(`document.querySelector(".phone-more").click()`);
    await evaluate(`document.getElementById("model-btn").click()`);
    await waitFor(`document.querySelectorAll("#model-menu .bot-over-pick button").length >= 3`);
    await sleep(250);
  };
  const press = (agent) => evaluate(`[...document.querySelectorAll("#model-menu .bot-over-pick button")].find((e) => e.textContent === ${JSON.stringify(agent)}).click()`);
  const closeSheet = () => desk ? null : evaluate(`document.querySelector(".phone-sheet").hidden || document.querySelector(".phone-more").click()`);
  const pick = async (agent, back) => {
    await openModels();
    await press(agent);
    await closeSheet();
    await waitFor(back ? `!${field}.startsWith("Continue with")` : `${field} === ${JSON.stringify("Continue with " + agent)}`);
  };
  // Without "hi": a claude the host starts for a folder's commands, whose stand-in keeps that word.
  const titles = () => evaluate(`window.__botChatTitles().map((c) => c.title).filter((t) => t !== "hi")`);
  const lines = (file) => { try { return readFileSync(join(state, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const toChatGPT = () => lines("codex.log").filter((m) => m.method === "turn/start").map((m) => m.params.input.find((p) => p.type === "text").text);
  const toClaude = () => lines("claude.log").filter((m) => "prompt" in m).map((m) => m.prompt);
  const active = `document.querySelector(".chat-menu-item.active")?.dataset.chatId`;

  await step("a pick changes only who gets the next message, and can be taken back", async () => {
    await waitFor("window.__botConnected() && window.__botSupports('handoff')", 20000);
    await send("build the first page");
    await send("make the title blue");
    const before = { all: await titles(), id: await evaluate(active), said: await reads() };
    await openModels();
    await screenshot("menu");
    // The sheet's next row starts below the last agent.
    const over = desk ? null : await evaluate(`(() => { const last = [...document.querySelectorAll("#model-menu .bot-over-pick button")].at(-1), next = last.closest(".phone-sheet-row").nextElementSibling;
      const a = last.getBoundingClientRect().bottom, b = next.getBoundingClientRect().top; return b + 1 < a ? { last: a, next: b } : null; })()`);
    must(!over, over);
    await press("ChatGPT");
    await closeSheet();
    await waitFor(`${field} === "Continue with ChatGPT" && /GPT/.test(${model})`);
    await screenshot("picked");
    const after = { all: await titles(), id: await evaluate(active), said: await reads() };
    must(JSON.stringify(before) === JSON.stringify(after), { before, after });
    await pick("Claude Code", true);
    must(await evaluate(`/Opus|Default/.test(${model})`), "the model is not Claude's");
    await send("and bigger");
    must(!/<handoff>/.test(toClaude().at(-1)) && !(await reads()).some((l) => l.startsWith("—")), "a pick taken back left a trace");
    must(lines("claude.log").filter((l) => l.start && l.resume).length === 0, "Claude started again");
  });
  await step("the pick is still there after a reload", async () => {
    await pick("ChatGPT");
    await sleep(600);
    await reload();
    await waitFor(`${field} === "Continue with ChatGPT"`);
    await until((l) => mine(l) === "> build the first page|> make the title blue|> and bigger", "the chat after a reload", 20000);
  });
  await step("the next message goes to the new agent, with what was said so far", async () => {
    await waitFor("window.__botConnected()", 20000);
    await send("now the footer");
    const now = await until((l) => l.at(-1) === "Hello!", "ChatGPT's reply");
    must(mine(now) === "> build the first page|> make the title blue|> and bigger|— Continued with ChatGPT|> now the footer", now);
    await screenshot("continued");
    const got = toChatGPT();
    must(got.length === 1 && /<handoff>\{/.test(got[0]) && ["build the first page", "make the title blue", "and bigger"].every((t) => got[0].includes(t)) && got[0].trim().endsWith("now the footer"), got);
    await send("and the menu");
    must(toChatGPT().at(-1) === "and the menu" || !/<handoff>/.test(toChatGPT().at(-1)), toChatGPT().at(-1));
  });
  await step("it is one chat in the list, under its old name", async () => {
    await waitFor(`window.__botChatTitles().filter((c) => c.title === "build the first page").length === 1`);
    must((await titles()).join() === "build the first page,Old chat from the Mac", await titles());
  });
  await step("a reload reads both conversations as one", async () => {
    await reload();
    const now = await until((l) => l.length >= 10, "both conversations", 20000);
    must(mine(now) === "> build the first page|> make the title blue|> and bigger|— Continued with ChatGPT|> now the footer|> and the menu", now);
    must(now.filter((l) => l === "Hello!").length === 2, now);
    await screenshot("reloaded");
  });
  await step("while the agent works, the chat says so and offers to stop it", async () => {
    await waitFor("window.__botConnected()", 20000);
    await send("hang on", false);
    await waitFor(`${room}.innerText.includes("Thinking")`, 10000);
    await openModels();
    await press("Grok");
    await closeSheet();
    await waitFor(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Stop and switch" && b.getClientRects().length)`, 4000);
    await sleep(300);
    await screenshot("still-working");
    await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Stop and switch").click()`);
    await waitFor(`${field} === "Continue with Grok"`, 20000);
    await send("your turn");
    const now = await until((l) => l.at(-1)?.startsWith("grok says"), "Grok's reply");
    must(mine(now).endsWith("> hang on|— Continued with Grok|> your turn"), now);
    await screenshot("third-agent");
  });
  await step("back to the first agent, and an edit of the first message there takes the block along", async () => {
    await pick("Claude Code");
    await send("back to you");
    let got = toClaude().at(-1);
    must(/<handoff>\{/.test(got) && got.includes("your turn") && got.includes("build the first page") && /handoffs\/[^\s`]+\.md/.test(got), got);
    const old = /handoffs\/([^\s`]+\.md)/.exec(got)[1];
    const kept = readFileSync(join(state, "handoffs", old), "utf8");
    must(["build the first page", "now the footer", "hang on", "your turn"].every((t) => kept.includes(t)), kept.slice(0, 1500));
    await evaluate(`[...${room}.querySelectorAll(".msg-user .bubble.editable")].at(-1).click()`);
    await waitFor(`${room}.querySelector(".msg-edit")`, 4000);
    await screenshot("edit");
    await evaluate(`(() => { const t = ${room}.querySelector(".msg-edit"); t.value = "back to you, please"; t.dispatchEvent(new Event("input")); t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); })()`);
    const now = await until((l) => l.includes("> back to you, please") && /^You said: back to you, please/.test(l.at(-1)), "the edited message");
    await sleep(1500);
    must(mine(now).endsWith("> your turn|— Continued with Claude Code|> back to you, please") && !now.includes("> back to you"), now);
    got = toClaude().at(-1);
    must(/<handoff>\{/.test(got) && got.includes("build the first page") && got.trim().endsWith("back to you, please"), got);
    await send("thanks");
    must(toClaude().at(-1) === "thanks", toClaude().at(-1));
  });
  await step("all four parts read as one chat after a reload, and it is still one in the list", async () => {
    await reload();
    await waitFor("window.__botConnected()", 20000);
    const all = "> build the first page|> make the title blue|> and bigger|— Continued with ChatGPT|> now the footer|> and the menu|> hang on|— Continued with Grok|> your turn|— Continued with Claude Code|> back to you, please|> thanks";
    for (let i = 0; i < 40 && mine(await reads()) !== all; i++) {
      await evaluate(`(() => { const r = ${room}; r.scrollTop = 0; r.dispatchEvent(new Event("scroll")); })()`);
      await sleep(250);
    }
    must(mine(await reads()) === all, await reads());
    await screenshot("whole");
    must((await titles()).join() === "build the first page,Old chat from the Mac", await titles());
  });
  await step("another device sees the same chat, and a change of agent there and here", async () => {
    const mac = await macPanel();
    try {
      await mac.waitFor(`document.getElementById("panel-startup")?.hidden && !!document.querySelector("textarea") && window.__botConnected()`, 30000);
      await mac.waitFor(`[...document.querySelectorAll(".chat-menu-item")].some((r) => r.querySelector(".chat-menu-row-title")?.textContent === "build the first page")`, 20000);
      await mac.evaluate(`[...document.querySelectorAll(".chat-menu-item")].find((r) => r.querySelector(".chat-menu-row-title")?.textContent === "build the first page").click()`);
      await mac.waitFor(`${room}.innerText.includes("thanks")`, 15000);
      await pick("ChatGPT");
      await send("from the first device");
      await mac.waitFor(`${room}.innerText.includes("from the first device") && ${room}.innerText.includes("Hello!")`, 15000);
      const there = await readsIn(mac.evaluate);
      await mac.screenshot("other-device");
      must(mine(there).endsWith("> thanks|— Continued with ChatGPT|> from the first device"), there);
      must(await mac.evaluate(`/GPT/.test(${model})`), "the other device still shows the old agent's model");
      await mac.evaluate(`document.getElementById("composer-input").focus()`);
      await mac.type("from the other one");
      await mac.evaluate(`document.getElementById("send-btn").click()`);
      await until((l) => l.at(-2) === "> from the other one" && l.at(-1) === "Hello!", "the other device's message");
      must(!/<handoff>/.test(toChatGPT().at(-1)), toChatGPT().at(-1));
      must((await titles()).filter((t) => t === "build the first page").length === 1, await titles());
    } finally { await mac.close(); }
  });
  await step("a chat begun here goes on with one agent after another, each message once", async () => {
    const replies = { ChatGPT: () => "Hello!", "Claude Code": (t) => `You said: ${t}. This is a test reply from the fake Claude.`, Gemini: () => "gemini says hello" };
    // No reload in between: the older conversation is on screen and is not asked for again.
    for (const agents of [["ChatGPT", "Claude Code", "Gemini", "Claude Code"], ["Claude Code", "ChatGPT"]]) {
      await evaluate(`document.getElementById("new-chat-btn").click()`);
      await waitFor(`!${room}?.querySelector(".msg")`);
      await sleep(500);
      const all = [];
      for (const [i, agent] of agents.entries()) {
        const text = `part ${i + 1}`;
        if (i) { await pick(agent); all.push("— Continued with " + agent); }
        await send(text);
        all.push("> " + text, replies[agent](text));
        await until((l) => l.at(-1) === all.at(-1), agent + "'s reply");
        await sleep(600);
        must((await reads()).join("|") === all.join("|"), await reads());
      }
      await reload();
      await waitFor("window.__botConnected()", 20000);
      await until((l) => l.join("|") === all.join("|"), "the chat after a reload", 20000);
    }
  });
}
