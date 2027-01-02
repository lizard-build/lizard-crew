  async sim() {
    let bad = 0, good = 0;
    const check = (ok, what, got) => { ok ? good++ : bad++; console.log(`SIM ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : " " + JSON.stringify(got)?.slice(0, 700)}`); };
    const spot = async (q) => JSON.parse(await evaluate(`(() => { const r = (${q}).getBoundingClientRect(), x = r.x + Math.min(r.width / 2, 120), y = r.y + r.height / 2, at = document.elementFromPoint(x, y); return JSON.stringify({ x, y, free: !!at && ((${q}) === at || (${q}).contains(at)) }); })()`));
    const tap = async (q, op = "tap") => { const p = await spot(q); check(p.free, "a finger reaches " + q.slice(0, 70), p); await act({ op, x: p.x, y: p.y }); await sleep(700); };
    const el = (s) => `document.querySelector(${JSON.stringify(s)})`, room = `document.querySelector(".chat-messages:not(.hidden)")`;
    const reads = () => evaluate(`[...${room}.children].filter((n) => n.matches(".msg") && n.getClientRects().length && n.innerText.trim()).map((n) => n.matches(".bot-over") ? "— " + n.innerText.trim() : n.matches(".msg-user") ? "> " + n.querySelector(".bubble").innerText.trim() : n.innerText.trim().split("\\n")[0])`);
    const list = () => evaluate(`[...document.querySelector(".chat-menu-list").children].filter((n) => n.getClientRects().length).map((n) => n.matches(".bot-list-head") ? "# " + n.textContent.trim() : n.matches(".bot-list-foot") ? "= " + [...n.children].map((b) => b.firstChild.data + " " + b.lastChild.textContent).join(", ") : n.querySelector(".chat-menu-row-title")?.textContent)`);
    const send = async (text, reply) => {
      await tap(el("#composer-input")); await act({ op: "type", text }); await sleep(300); await tap(el("#send-btn"));
      await waitFor(`${room}.innerText.includes(${JSON.stringify(reply)}) && !document.getElementById("send-btn").classList.contains("busy")`, 30000); await sleep(900);
    };
    const row = (t) => `[...document.querySelectorAll(".chat-menu-item")].find((r) => r.querySelector(".chat-menu-row-title")?.textContent === ${JSON.stringify(t)})`;
    const item = (t) => `[...document.querySelectorAll(".phone-row-menu-item")].find((b) => b.querySelector("span").textContent === ${JSON.stringify(t)})`;
    const pick = (t) => `[...document.querySelectorAll("#model-menu .bot-over-pick button")].find((b) => b.textContent === ${JSON.stringify(t)})`;
    try {
      await waitFor(opened, 480000); await sleep(1500);
      await send("build the first page", "You said: build the first page");
      await screenshot("first");
      // The sheet with the models and the other agents.
      await tap(el(".phone-more")); await tap(el("#model-btn"));
      await waitFor(`document.querySelectorAll("#model-menu .bot-over-pick button").length >= 2`, 40000).catch(async () => console.log("SIM menu", JSON.stringify(await evaluate(`document.getElementById("model-menu").innerText`)), JSON.stringify(await evaluate(`[window.__botConnected(), window.__botSupports("handoff")]`)), hostLog.slice(-1500)));
      await sleep(600); await screenshot("sheet");
      const box = await evaluate(`(() => { const s = ${el(".phone-sheet")}.getBoundingClientRect(), c = ${el(".composer-box")}.getBoundingClientRect(); return { sheet: [Math.round(s.top), Math.round(s.bottom)], composer: [Math.round(c.top), Math.round(c.bottom)], kb: document.documentElement.style.getPropertyValue("--kb"), h: innerHeight }; })()`);
      check(box.sheet[1] <= box.composer[0], "the sheet ends above the message box", box); console.log("SIM box", JSON.stringify(box));
      const lap = await evaluate(`(() => { const last = [...document.querySelectorAll("#model-menu .bot-over-pick button")].at(-1), next = last.closest(".phone-sheet-row").nextElementSibling; return [last.getBoundingClientRect().bottom, next.getBoundingClientRect().top]; })()`);
      check(lap[1] + 1 >= lap[0], "the next row starts below the last agent", lap);
      if (!(await spot(pick("ChatGPT"))).free) { await act({ op: "drag", x: 200, y: 500, x2: 200, y2: 260, v: 400, hold: 0.1 }); await sleep(900); await screenshot("sheet-scrolled"); }
      await tap(pick("ChatGPT")); await sleep(300);
      if (!(await evaluate(`${el(".phone-sheet")}.hidden`))) await tap(el(".phone-more"));
      check(await evaluate(`${el("#composer-input")}.placeholder`) === "Continue with ChatGPT", "the field names who is next", await evaluate(`${el("#composer-input")}.placeholder`));
      await screenshot("picked");
      await send("now the footer", "Hello!"); await sleep(800); await screenshot("continued");
      const said = await reads();
      check(JSON.stringify(said) === JSON.stringify(["> build the first page", "You said: build the first page. This is a test reply from the fake Claude.", "— Continued with ChatGPT", "> now the footer", "Hello!"]), "each message is there once", said);
      // The list: Snooze and Done with a long press.
      await tap(el("#menu-btn")); await sleep(700); await screenshot("list"); console.log("SIM list", JSON.stringify(await list()));
      await tap(row("build the first page"), "press"); await sleep(300); await screenshot("row-menu");
      await tap(item("Snooze")); await screenshot("snooze");
      const times = await evaluate(`[...document.querySelectorAll(".phone-row-menu-item")].map((b) => b.querySelector("span").textContent)`); check(times.length >= 3, "Snooze offers times", times);
      await tap(item(times[0])); await sleep(700); await screenshot("snoozed");
      const l1 = await list(); check(l1.some((x) => /^= .*Snoozed 1/.test(x)), "the chat waits under its own line", l1);
      await tap(row("Old chat from the Mac"), "press"); await sleep(300); await tap(item("Done")); await sleep(700); await screenshot("done");
      const l2 = await list(); check(l2.some((x) => /^= .*Done 1/.test(x)), "Done takes a chat out of the list", l2);
    } catch (e) { check(false, e.message); await screenshot("stopped"); }
    const errors = await evaluate("window.__errors").catch((e) => [e.message]); check(!errors.length, "no errors on the page", errors);
    console.log(bad ? `SIM ${bad} bad, ${good} good` : `SIM all ${good} good`);
  },
