// The chat list by what each chat needs (Web/pwa/inbox.inc.js, host/src/inbox.rs): the groups, Done
// and Snooze, and what brings a chat back. pwa.mjs runs this as "list" (a phone with --width 390)
// on a real host with the stand-in claude.
export default async function list({ step, evaluate, waitFor, screenshot, sleep, type, cdp, front, desk, reload, opened }) {
  const must = (ok, why) => { if (!ok) throw new Error(typeof why === "string" ? why : JSON.stringify(why)); };
  // The list as it reads: a heading as "# name", a chat by its title, the line under it as "= …".
  const reads = () => evaluate(`[...document.querySelector(".chat-menu-list").children].filter((n) => n.getClientRects().length).map((n) => n.matches(".bot-list-head") ? "# " + n.textContent.trim()
    : n.matches(".bot-list-foot") ? "= " + [...n.children].map((b) => b.firstChild.data + " " + b.lastChild.textContent).join(", ") : n.querySelector(".chat-menu-row-title")?.textContent)`);
  const row = (title) => `[...document.querySelectorAll(".chat-menu-item")].find((r) => r.querySelector(".chat-menu-row-title")?.textContent === ${JSON.stringify(title)})`;
  const drawer = async (open = true) => {
    if (desk || await evaluate(`document.body.classList.contains("chat-menu-open")`) === open) return;
    await evaluate(`document.getElementById("menu-btn").click()`);
    await waitFor(`document.body.classList.contains("chat-menu-open") === ${open}`, 4000);
    await sleep(450);
  };
  const until = async (test, why, ms = 8000) => {
    for (let i = 0; ; i += 150) { const now = await reads(); if (test(now)) return now; if (i > ms) throw new Error(why + ": " + JSON.stringify(now)); await sleep(150); }
  };
  const send = async (text, reply) => {
    await drawer(false);
    await evaluate(`document.getElementById("composer-input").focus()`);
    await type(text);
    await evaluate(`document.getElementById("send-btn").click()`);
    if (reply) await waitFor(`document.querySelector(".chat-messages:not(.hidden)").innerText.includes(${JSON.stringify(reply)}) && !document.getElementById("send-btn").classList.contains("busy")`, 20000);
  };
  const fresh = async () => { await evaluate(`document.getElementById("new-chat-btn").click()`); await sleep(desk ? 100 : 500); };
  const menu = async (title) => {
    await drawer();
    const p = await evaluate(`(() => { const r = ${row(title)}.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; })()`);
    await front();
    if (desk) for (const t of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type: t, ...p, button: "right", clickCount: 1 });
    else {
      await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
      await sleep(600);
      await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await waitFor(`document.querySelector(".phone-row-menu")`, 3000);
    return evaluate(`[...document.querySelectorAll(".phone-row-menu-item")].map((b) => b.querySelector("span").textContent)`);
  };
  const pick = async (label) => {
    await evaluate(`[...document.querySelectorAll(".phone-row-menu-item")].find((b) => b.querySelector("span").textContent === ${JSON.stringify(label)}).click()`);
    await sleep(150);
  };

  await step("a list with nothing to say has no headings", async () => {
    await waitFor("window.__botConnected() && window.__botSupports('chatMarks')", 20000);
    await send("first words", "first words");
    await fresh();
    await send("second words", "second words");
    await drawer();
    const now = await until((l) => l.length === 3, "the three chats");
    must(now.join() === "second words,first words,Old chat from the Mac", now);
  });
  await step("what asks stands on top, then what works, then the rest", async () => {
    await fresh();
    await send("ask me something");
    await waitFor(`document.querySelector(".ask-question, .perm-title")`, 10000);
    await fresh();
    await send("slow work");
    await drawer();
    const now = await until((l) => l.includes("# Working"), "the groups");
    must(now.join("|") === "# Needs you|ask me something|# Working|slow work|# Recent|second words|first words|Old chat from the Mac", now);
    await screenshot("groups");
    await until((l) => !l.includes("# Working") && l.indexOf("slow work") > l.indexOf("# Recent"), "a finished chat goes to the rest", 15000);
  });
  await step("Done takes a chat out of the list, and its line brings it up", async () => {
    const items = await menu("first words");
    await screenshot("menu");
    must(items.join() === "Rename,Done,Snooze,Delete", items);
    await pick("Done");
    let now = await until((l) => l.includes("= Done 1") && !l.includes("first words"), "Done");
    await screenshot("done");
    await evaluate(`document.querySelector('.bot-list-foot [data-view="done"]').click()`);
    now = await reads();
    await screenshot("done-list");
    must(now.join("|") === "# Done|first words", now);
    must((await menu("first words")).join() === "Rename,Back to chats,Delete", "the menu of a done chat");
    await evaluate(`document.querySelector(".phone-row-menu").click()`);
    await sleep(300);
    await evaluate(`document.querySelector(".bot-list-back").click()`);
    await until((l) => l[0] === "# Needs you", "back to all chats");
  });
  await step("Snooze offers times, and the chat waits under its own line", async () => {
    await menu("second words");
    await pick("Snooze");
    const times = await evaluate(`[...document.querySelectorAll(".phone-row-menu-item")].map((b) => b.textContent)`);
    await screenshot("snooze");
    must(times.length >= 3 && /^In an hour.*\d/.test(times[0]) && times.some((t) => /^Tomorrow.*9/.test(t)), times);
    await pick("Tomorrow");
    const now = await until((l) => l.some((x) => x === "= Snoozed 1, Done 1"), "Snoozed");
    must(!now.includes("second words"), now);
    await evaluate(`document.querySelector('.bot-list-foot [data-view="snoozed"]').click()`);
    must(/tomorrow/i.test(await evaluate(`${row("second words")}.querySelector(".bot-row-until").textContent`)), "no time on it");
    await screenshot("snoozed-list");
    await evaluate(`document.querySelector(".bot-list-back").click()`);
  });
  await step("the host keeps them: after a reload the first frame has the same groups", async () => {
    await cdp("Page.reload", {});
    let first = null;
    for (let i = 0; i < 300 && !first?.length; i++) { await sleep(20); first = await evaluate(`[...(document.querySelector("#first-list") || document.querySelector(".chat-menu-list"))?.children || []].map((n) => n.textContent)`).catch(() => null); }
    must(!first.some((t) => /first words|second words/.test(t)) && first.some((t) => /Needs you/.test(t)), first);
    await waitFor(opened, 20000);
    await waitFor("window.__botConnected() && window.__botChatBook.listed && window.__botStates.live", 20000);
    await drawer();
    const now = await until((l) => l.includes("= Snoozed 1, Done 1"), "the marks after a reload");
    must(now[0] === "# Needs you" && !now.includes("first words"), now);
  });
  await step("words to a done chat bring it back, and so does the end of a snooze", async () => {
    await evaluate(`document.querySelector('.bot-list-foot [data-view="done"]').click()`);
    await evaluate(`${row("first words")}.click()`);
    await sleep(600);
    await send("once more", "once more");
    await drawer();
    await until((l) => l.includes("first words") && l.includes("= Snoozed 1"), "a done chat with news");
    // The host's clock: the snooze ends now.
    const sid = await evaluate(`[...window.__botChatBook.chats.values()].find((c) => c.snoozed).sessionId`);
    await evaluate(`window.__botMarkChat(${JSON.stringify(sid)}, "snoozed", Date.now() + 2500)`);
    const now = await until((l) => l.indexOf("second words") > 0 && l.indexOf("second words") < l.indexOf("# Recent"), "a chat back from its snooze", 40000);
    must(!now.some((l) => l.startsWith("=")), now);
    await screenshot("back");
    // It stays where it is while it is read, and goes to the rest after.
    await evaluate(`${row("second words")}.click()`);
    await sleep(700);
    await drawer();
    const read = await reads();
    must(read.indexOf("second words") < read.indexOf("# Recent"), read);
    await evaluate(`${row("first words")}.click()`);
    await sleep(700);
    await drawer();
    await until((l) => l.indexOf("second words") > l.indexOf("# Recent"), "a chat that was read");
  });
  if (desk) await step("the two buttons show under the mouse", async () => {
    const at = async (title) => { const p = await evaluate(`(() => { const r = ${row(title)}.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; })()`); await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }); await sleep(150); };
    await at("second words");
    await screenshot("hover");
    must(await evaluate(`[...${row("second words")}.querySelectorAll(".bot-row-signs button")].map((b) => b.getClientRects().length && b.title).join()`) === "Snooze,Done", "the buttons");
    await evaluate(`${row("second words")}.querySelector(".bot-row-signs button:last-child").click()`);
    await until((l) => l.includes("= Done 1"), "Done with the button");
    await evaluate(`document.querySelector(".phone-toast-action").click()`);
    await until((l) => !l.some((x) => x.startsWith("=")) && l.includes("second words"), "Undo");
  });
}
