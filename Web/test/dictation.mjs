// Dictation as the user meets it: the microphone beside the send button, words in the box while they
// are said, an agent that puts them in order after stop, and ↶. pwa.mjs runs this alone as "dictation"
// (a phone with --width 390). The sound and the speech recognition are stand-ins; the host is the
// real one with the fake claude, which answers a tidy prompt with TIDY below (fake-claude.mjs).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

import speech from "./dictation-worker.mjs";

export default async function dictation({ step, evaluate, waitFor, screenshot, sleep, type, cdp, front, desk, state, home, openSettingsAt }) {
  await speech(step);
  const SAID = "So um deploy it. No, wait, tell Mike first.", TIDY = "First tell Mike, then deploy it.";
  const input = `document.getElementById("composer-input")`, mic = `document.getElementById("mic-btn")`;
  const value = () => evaluate(`${input}.value`);
  const messages = `document.querySelector(".chat-messages:not(.hidden)")`;
  const press = async (expr) => {
    const at = await evaluate(`(() => { const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!at) throw new Error("nothing to press: " + expr);
    await front();
    if (desk) for (const t of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type: t, x: at.x, y: at.y, button: "left", clickCount: 1 });
    else { await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] }); await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
  };
  const hears = (done, open) => evaluate(`__speech.onmessage({ data: { type: "words", done: ${JSON.stringify(done)}, open: ${JSON.stringify(open)} } })`);
  const starts = async () => { await evaluate(`__speech && (__speech.got = [])`); await press(mic); await waitFor(`${mic}.classList.contains("on") && __speech?.got.includes("sound")`, 5000); };
  const is = async (want) => { const v = await value(); if (v !== want) throw new Error(`the box has ${JSON.stringify(v)}, not ${JSON.stringify(want)}`); };
  const escape = () => cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  const empty = async (text = "") => { await waitFor(`!document.querySelector(".dict-layer")`, 4000); await evaluate(`${input}.value = ${JSON.stringify(text)}; ${input}.dispatchEvent(new Event("input", { bubbles: true }))`); };
  const log = () => readFileSync(join(state, "claude.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

  await evaluate(`(() => {
    window.__speech = null;
    const Real = window.Worker;
    window.Worker = class { constructor(url, o) {
      if (!String(url).includes("dictation-worker")) return new Real(url, o);
      this.got = []; window.__speech = this;
    }
    postMessage(m) { this.got.push(m.type); if (m.type === "drop") clearTimeout(this.due); if (m.type === "end" && !window.__hangs) this.due = setTimeout(() => this.onmessage({ data: { type: "text", text: window.__said ?? ${JSON.stringify(SAID)}, lang: "en" } }), window.__late || 150); }
    terminate() { window.__ended = this; } };
    window.__locks = [];
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => { const l = { on: true, async release() { this.on = false; } }; __locks.push(l); return l; } } });
    window.__mic = "yes";
    // As iOS does after a while off screen: the audio of so many starts does not run, and resume() never answers.
    // And as WebKit has it, the contexts of one rate share an output, which iOS stops without a word: until
    // all of them let go of it, each says that it runs, and none does (__stopsOutput).
    const Audio = window.AudioContext, open = window.__open = new Set(), dead = new Set();
    window.__held = 0;
    const alone = (rate) => { if (![...open].some((a) => a.sampleRate === rate)) dead.delete(rate); };
    window.__stopsOutput = () => { for (const a of open) { dead.add(a.sampleRate); a.stuck(); } };
    window.AudioContext = class extends Audio {
      constructor(o) { super(o); this.held = false; this.take(); }
      take() {
        window.__audio = this;
        if (window.__held > 0) { window.__held--; this.held = true; } else this.held = false;
        if (this.held) super.suspend();
        else { alone(this.sampleRate); open.add(this); if (dead.has(this.sampleRate)) this.stuck(); }
      }
      stuck() { this.deaf = true; super.suspend(); }
      get state() { return this.deaf ? "running" : super.state; }
      get currentTime() { return this.held || this.deaf ? this.still ??= super.currentTime : super.currentTime; }
      resume() {
        this.still = undefined;
        if (!open.has(this)) this.take();
        return this.held ? new Promise(() => {}) : this.deaf ? Promise.resolve() : super.resume();
      }
      leave() { open.delete(this); this.deaf = this.held = false; alone(this.sampleRate); }
      suspend() { this.leave(); return super.suspend(); }
      close() { this.leave(); return super.close(); }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      if (window.__mic === "no") throw new DOMException("no", "NotAllowedError");
      if (window.__takes) await new Promise((go) => setTimeout(go, window.__takes));
      const a = new Audio(), o = a.createOscillator(), to = a.createMediaStreamDestination();
      o.connect(to); o.start();
      return window.__stream = to.stream;
    };
  })()`);

  await step("who has dictated once finds it ready", async () => {
    await evaluate(`localStorage.setItem("lizardBot.speechHere", "1"); document.dispatchEvent(new Event("visibilitychange"))`);
    await waitFor(`__speech?.got.join() === "warm"`, 4000);
  });

  await step("the microphone is left of the send button", async () => {
    const r = await evaluate(`(() => { const m = ${mic}.getBoundingClientRect(), s = document.getElementById("send-btn").getBoundingClientRect(), at = document.elementFromPoint(m.x + m.width / 2, m.y + m.height / 2);
      return { gap: s.left - m.right, level: Math.abs(m.y + m.height / 2 - s.y - s.height / 2), wide: m.width, hit: !!at?.closest("#mic-btn"), name: ${mic}.getAttribute("aria-label") }; })()`);
    if (r.gap < 0 || r.gap > 14 || r.level > 2 || r.wide < (desk ? 24 : 36) || !r.hit || r.name !== "Dictate") throw new Error(JSON.stringify(r));
    return JSON.stringify(r);
  });

  await step("words stand in the box as they are said", async () => {
    await evaluate(`${input}.focus()`);
    await type("Hi.");
    await starts();
    await evaluate(`__speech.onmessage({ data: { type: "loading", part: 0.4 } })`);
    const hint = await evaluate(`${input}.placeholder`);
    if (hint !== "Listening…") throw new Error("the box says " + hint);
    await hears(["So", "um"], ["deploy"]);
    await is("Hi. So um deploy");
    const seen = await evaluate(`(() => { const p = document.querySelector(".dict-page"); return { text: p.textContent, open: [...p.querySelectorAll(".dict-word.open")].map((e) => e.textContent), light: document.querySelectorAll(".dict-haze, .dict-glow").length, stop: ${mic}.getAttribute("aria-label") }; })()`);
    if (seen.text !== "Hi. So um deploy" || seen.open.join() !== "deploy" || seen.light !== 2 || seen.stop !== "Stop") throw new Error(JSON.stringify(seen));
    // A word that stays is not drawn anew.
    await evaluate(`window.__so = document.querySelector(".dict-word")`);
    await hears(["So", "um", "deploy", "it."], ["No,"]);
    if (!await evaluate(`window.__so === document.querySelector(".dict-word")`)) throw new Error("the first word was drawn again");
    // The words lie exactly over the box's own.
    const off = await evaluate(`(() => { const w = [...document.querySelectorAll(".dict-word")].pop().getBoundingClientRect(), b = ${input}.getBoundingClientRect(); return w.top < b.top - 1 || w.bottom > b.bottom + 1; })()`);
    if (off) throw new Error("the words are not over the box");
    await sleep(500);
    await screenshot("dictation-on");
  });

  await step("an agent puts them in order after stop", async () => {
    await press(mic);
    await waitFor(`${input}.value === ${JSON.stringify("Hi. " + SAID)}`, 3000);
    await waitFor(`${input}.value === ${JSON.stringify("Hi. " + TIDY)}`, 8000);
    await waitFor(`!!document.querySelector(".dict-back")`, 2000);
    await sleep(600);
    const over = await evaluate(`(() => { const r = document.querySelector(".dict-back").getBoundingClientRect(); return [...document.querySelectorAll("button")].filter((e) => !e.matches(".dict-back") && e.checkVisibility({ visibilityProperty: true, opacityProperty: true })).filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top; }).map((e) => e.id || e.className); })()`);
    if (over.length) throw new Error("↶ lies on " + over.join());
    await sleep(300);
    await screenshot("dictation-tidy");
    await waitFor(`!document.querySelector(".dict-layer, .dict-haze, .dict-glow")`, 4000);
    if (await evaluate(`__stream.getTracks().some((t) => t.readyState === "live")`)) throw new Error("the microphone is still on");
    if (log().filter((l) => l.tidy).length !== 1) throw new Error("claude was asked more than once");
    const all = log(), asked = all.findIndex((l) => l.tidy), up = all.find((l) => l.start && l.pid === all[asked]?.pid);
    if (!up || up.model !== "claude-sonnet-5-6" && up.model !== "sonnet" || up.effort !== "low") throw new Error("not the light claude: " + JSON.stringify(up));
    if (all[asked].at - up.at < 300) throw new Error("claude was not up before the words");
    if (!all[asked].tidy.includes("<dictated>\n" + SAID)) throw new Error("claude was asked " + all[asked].tidy);
    const kept = join(home, ".claude/projects");
    if (existsSync(kept) && readdirSync(kept, { recursive: true }).some((f) => /tidy.*jsonl$/.test(f))) throw new Error("the words are kept as a session");
    return `${up.model}, up ${all[asked].at - up.at} ms before the words`;
  });

  await step("↶ brings back what was said", async () => {
    await press(`document.querySelector(".dict-back")`);
    await waitFor(`${input}.value === ${JSON.stringify("Hi. " + SAID)} && !document.querySelector(".dict-back:not(.going)")`, 2000);
    await waitFor(`!document.querySelector(".dict-layer")`, 3000);
  });

  await step("Escape leaves the draft as it was", async () => {
    await evaluate(`${input}.value = "Draft"; ${input}.dispatchEvent(new Event("input", { bubbles: true })); ${input}.focus(); ${input}.setSelectionRange(5, 5)`);
    await starts();
    await hears(["never", "mind"], []);
    await is("Draft never mind");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await is("Draft");
    if (await evaluate(`${mic}.classList.contains("on") || !!document.querySelector(".dict-layer")`)) throw new Error("it still listens");
  });

  await step("what the user types meanwhile stays, and ends it", async () => {
    await starts();
    await hears(["one", "two"], []);
    await type("!");
    await waitFor(`!${mic}.classList.contains("on") && !document.querySelector(".dict-layer")`, 2000);
    await is("Draft one two!");
  });

  await step("stopped before the microphone is up, it says nothing", async () => {
    await press(mic);
    await press(mic);
    await waitFor(`${mic}.getAttribute("aria-label") === "Dictate" && !document.querySelector(".dict-layer")`, 8000);
    if (await evaluate(`document.body.innerText.includes("did not start")`)) throw new Error("it says the microphone did not start");
    await evaluate(`${input}.value = "Draft one two!"; ${input}.dispatchEvent(new Event("input", { bubbles: true }))`);
  });

  await step("audio that does not start is started again", async () => {
    await evaluate(`window.__held = 1`);
    await starts();
    await hears(["three"], []);
    await is("Draft one two! three");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await is("Draft one two!");
  });

  await step("audio that never starts: there is a word about it, and the next time works", async () => {
    await evaluate(`window.__held = 99`);
    await press(mic);
    await waitFor(`${mic}.classList.contains("on")`, 2000);
    await hears([], []);
    if (await evaluate(`${input}.placeholder.includes("Listening")`)) throw new Error("it says it listens, and hears nothing");
    await waitFor(`document.body.innerText.includes("No sound from the microphone")`, 12000);
    await evaluate(`window.__held = 0`);
    await waitFor(`!${mic}.classList.contains("on") && !document.querySelector(".dict-layer")`, 2000);
    await is("Draft one two!");
    await starts();
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  });

  // iOS has stopped the page's output. What was open then must not make the microphone deaf.
  await step("the microphone hears after the page's output was stopped", async () => {
    await starts();
    await escape();
    if (await evaluate(`__open.size`)) throw new Error("its audio stays open after the recording");
    await evaluate(`__stopsOutput()`);
    const at = Date.now();
    await starts();
    await escape();
    return `${Date.now() - at} ms`;
  });

  await step("also when another sound of the page holds on to that output", async () => {
    await evaluate(`window.__other = new AudioContext(); __stopsOutput()`);
    const at = Date.now();
    await starts();
    const ms = Date.now() - at;
    await hears(["four"], []);
    await is("Draft one two! four");
    if (await evaluate(`__audio.sampleRate === __other.sampleRate`)) throw new Error("it is on the output that stands still");
    await escape();
    await evaluate(`__other.close()`);
    if (ms > 2000) throw new Error(`it took ${ms} ms`);
    // The next time it is quick again.
    await starts();
    await escape();
    return `${ms} ms`;
  });

  await step("nor when the finish sound has rung before", async () => {
    const turn = `document.querySelector('[data-key="s:Completion sound"]').click()`, ring = async () => { await openSettingsAt("General"); await waitFor(`!!document.querySelector('[data-key="s:Completion sound"]')`, 2000); await evaluate(turn); };
    await ring();
    if (await evaluate(`__open.size`) !== 1) throw new Error("the finish sound does not ring");
    await evaluate(`document.getElementById("settings-close").click()`);
    await evaluate(`__stopsOutput()`);
    await starts();
    if (await evaluate(`__open.size`) !== 1) throw new Error("the finish sound is still open");
    await escape();
    // Left alone, it goes by itself.
    await ring();
    await sleep(200);
    await evaluate(turn);
    await evaluate(`document.getElementById("settings-close").click()`);
    if (await evaluate(`__open.size`) !== 1) throw new Error("the finish sound did not ring again");
    await waitFor(`!__open.size`, 4000);
  });

  await step("stopped before any sound, the host's log says what was there instead", async () => {
    await evaluate(`window.__held = 9`);
    await press(mic);
    await sleep(900);
    await press(mic);
    await evaluate(`window.__held = 0`);
    await waitFor(`!document.querySelector(".dict-layer")`, 8000);
    await empty("Draft one two!");
    const line = readFileSync(join(state, "host.log"), "utf8").split("\n").findLast((l) => l.includes("speech: microphone:")) || "";
    if (!/stopped before any sound, granted in \d+: \d+ suspended 0\.0 s, \d+ suspended 0\.0 s, 0 pieces/.test(line)) throw new Error("the log has: " + line);
  });

  await step("audio that came to a stop does not keep the last words", async () => {
    await starts();
    await evaluate(`(__audio.held = true, __audio.stuck())`);
    await press(mic);
    await waitFor(`${input}.value.includes(${JSON.stringify(TIDY)})`, 9000);
    await waitFor(`!document.querySelector(".dict-layer")`, 4000);
    await evaluate(`${input}.value = "Draft one two!"; ${input}.dispatchEvent(new Event("input", { bubbles: true }))`);
  });

  const lit = `document.querySelector(".composer-box").classList.contains("dict-lit")`;

  await step("the light comes with the sound, not before", async () => {
    await evaluate(`window.__takes = 900`);
    await press(mic);
    await waitFor(`${mic}.classList.contains("on")`, 1000);
    await sleep(300);
    if (await evaluate(lit)) throw new Error("the light is on, and nothing is heard yet");
    await waitFor(lit, 4000);
    await evaluate(`window.__takes = 0`);
    await escape();
  });

  await step("the screen stays on while it listens, and no longer", async () => {
    await evaluate(`window.__locks = []`);
    await starts();
    if (await evaluate(`__locks.length !== 1 || !__locks[0].on`)) throw new Error("the screen may lock");
    await press(mic);
    await waitFor(`!__locks[0].on`, 1000);
    await waitFor(`${input}.value.includes(${JSON.stringify(TIDY)})`, 9000);
    await empty("Draft one two!");
  });

  await step("sound that is lost comes back, and the words stay", async () => {
    await starts();
    await hears(["before"], []);
    await evaluate(`(__audio.held = true, __audio.stuck())`);
    await sleep(400);
    await evaluate(`__speech.got = []`);
    await waitFor(`__speech.got.includes("sound") && ${lit}`, 9000);
    await is("Draft one two! before");
    if (!await evaluate(`${mic}.classList.contains("on")`)) throw new Error("it stopped");
    await escape();
  });

  await step("sound that does not come back: the words stay, and there is a word about it", async () => {
    await starts();
    await hears(["before"], []);
    await evaluate(`window.__held = 99; (__audio.held = true, __audio.stuck())`);
    // The box has words in it, so what it would say when empty stands over it.
    await waitFor(`document.querySelector(".dict-note:not([hidden])")?.textContent === "One moment…"`, 5000);
    await screenshot("dictation-note");
    await waitFor(`document.body.innerText.includes("The microphone stopped.")`, 12000);
    await waitFor(`${input}.value.includes(${JSON.stringify(TIDY)}) && !document.querySelector(".dict-note")`, 9000);
    await evaluate(`window.__held = 0`);
    await empty("Draft one two!");
  });

  await step("last words that never come do not hold the microphone", async () => {
    await evaluate(`window.__hangs = true`);
    await starts();
    await hears(["three"], []);
    await press(mic);
    await waitFor(`${mic}.getAttribute("aria-label") === "Dictate"`, 1000);
    await waitFor(`${mic}.getAttribute("aria-label") === "Stop waiting" && ${mic}.classList.contains("on")`, 4000);
    await press(mic);
    await waitFor(`!document.querySelector(".dict-layer, .dict-note") && ${mic}.getAttribute("aria-label") === "Dictate" && window.__ended === __speech`, 1000);
    await is("Draft one two! three");
    await evaluate(`window.__hangs = false`);
    await starts();
    await escape();
    await empty("Draft one two!");
  });

  await step("a model still on its way says so over a draft", async () => {
    await evaluate(`window.__hangs = true`);
    await starts();
    await press(mic);
    await evaluate(`__speech.onmessage({ data: { type: "loading", part: 0.42 } })`);
    await waitFor(`document.querySelector(".dict-note:not([hidden])")?.textContent === "Almost ready, 42%"`, 1000);
    await evaluate(`window.__hangs = false; __speech.onmessage({ data: { type: "failed", why: "halt", net: true } })`);
    await waitFor(`document.body.innerText.includes("The speech model did not load.") && !document.querySelector(".dict-note")`, 2000);
    await is("Draft one two!");
  });

  await step("when no words were heard it says so", async () => {
    await evaluate(`window.__said = ""`);
    await starts();
    await sleep(2600);
    await press(mic);
    await waitFor(`document.body.innerText.includes("No words heard.")`, 3000);
    await evaluate(`window.__said = undefined`);
    await empty("Draft one two!");
  });

  if (!desk) await step("off screen the recording ends, and its words are in the box", async () => {
    await starts();
    await hears(["three"], []);
    await evaluate(`Object.defineProperty(document, "hidden", { get: () => true, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); delete document.hidden`);
    await waitFor(`!${mic}.classList.contains("on") && __speech.got.includes("end")`, 2000);
    await waitFor(`${input}.value.includes(${JSON.stringify(TIDY)})`, 9000);
    await empty("Draft one two!");
  });

  await step("a long text gets the time it needs", async () => {
    await evaluate(`window.__said = ${JSON.stringify("This one is said very slowly. " + "It goes on and on. ".repeat(40))}`);
    await starts();
    await press(mic);
    await waitFor(`${input}.value.includes("It goes on")`, 3000);
    await sleep(6500);
    await waitFor(`${input}.value === "Draft one two! ${TIDY}"`, 4000);
    await evaluate(`window.__said = undefined`);
    await empty("Draft one two!");
  });

  await step("without the user's yes there is a word about it", async () => {
    await evaluate(`window.__mic = "no"`);
    await press(mic);
    await waitFor(`document.body.innerText.includes("may not use the microphone")`, 3000);
    await is("Draft one two!");
    await evaluate(`window.__mic = "yes"`);
  });

  const send = `document.getElementById("send-btn")`, waits = `${send}.classList.contains("dict-waits")`;
  const clean = async () => {
    await is("");
    if (await evaluate(`${waits} || !!document.querySelector(".dict-layer, .dict-back")`)) throw new Error("the box still has words over it");
  };
  const says = async (text) => {
    await evaluate(`window.__said = ${JSON.stringify(text)}; ${input}.value = ""; ${input}.dispatchEvent(new Event("input", { bubbles: true }))`);
    await starts();
    await hears(["So", "um"], []);
  };
  const said = `${messages}?.querySelector(".msg-user.said .bubble")`, last = `[...${messages}?.querySelectorAll(".msg-user") || []].pop()?.querySelector(".bubble")`;
  const idle = () => waitFor(`!${send}.classList.contains("busy") && !${messages}?.querySelector(".said")`, 12000);
  const prompts = () => log().filter((l) => l.prompt).map((l) => l.prompt);
  const top = `Math.round(${last}.getBoundingClientRect().top)`;
  await step("sent while it listens, it stands in the chat at once and its words are put in order there", async () => {
    const before = prompts().length;
    await says("So um deploy it slowly.");
    const at = Date.now();
    await press(send);
    await waitFor(`${said}?.textContent === "So um"`, 1000);
    const ms = Date.now() - at;
    await clean();
    await waitFor(`${said}?.textContent === "So um deploy it slowly."`, 1000);
    const r = await evaluate(`(() => { const b = ${said}.getBoundingClientRect(), c = document.querySelector(".composer-box").getBoundingClientRect(); return { in: b.top > 0 && b.bottom <= c.top && b.right <= innerWidth, early: ${messages}.querySelector(".said-foot").getAnimations()[0].currentTime < 1400 && getComputedStyle(${messages}.querySelector(".said-foot")).visibility !== "hidden" }; })()`);
    if (!r.in || r.early) throw new Error(JSON.stringify(r));
    await sleep(700);
    await screenshot("dictation-sent");
    if (prompts().length !== before) throw new Error("the agent has it before its words are in order");
    await waitFor(`getComputedStyle(${messages}.querySelector(".said-foot")).visibility === "visible"`, 2000);
    await sleep(400);
    await screenshot("dictation-sent-waits");
    const was = await evaluate(top);
    await waitFor(`!${said} && ${last}.textContent.trim() === ${JSON.stringify(TIDY)}`, 8000);
    const is = await evaluate(top);
    await screenshot("dictation-sent-turns");
    if (Math.abs(is - was) > 2) throw new Error(`the message moved from ${was} to ${is}`);
    await idle();
    if (prompts().at(-1) !== TIDY || prompts().length !== before + 1) throw new Error("the agent was asked " + JSON.stringify(prompts().slice(before)));
    await waitFor(`!${messages}.querySelector(".dict-page, .said-was, .said-grows") && ${last}.textContent.trim() === ${JSON.stringify(TIDY)}`, 3000);
    return `in the chat after ${ms} ms`;
  });

  await step("what is written and sent meanwhile goes after it", async () => {
    const before = prompts().length;
    await says("This one slowly.");
    await press(send);
    await waitFor(`!!${said}`, 1000);
    await evaluate(`${input}.focus()`);
    await type("And then this.");
    await is("And then this.");
    await press(send);
    await waitFor(`${last}.textContent.includes("And then this.")`, 2000);
    await is("");
    await waitFor(`!${said}`, 8000);
    for (let i = 0; i < 60 && prompts().length < before + 2; i++) await sleep(200);
    if (prompts().slice(before).join("|") !== TIDY + "|And then this.") throw new Error(JSON.stringify(prompts().slice(before)));
    await idle();
  });

  await step("with no word yet the button says that it waits", async () => {
    await evaluate(`window.__late = 900; window.__said = "Fine."; ${input}.value = ""; ${input}.dispatchEvent(new Event("input", { bubbles: true }))`);
    await starts();
    await press(send);
    await waitFor(waits, 500);
    await sleep(300);
    const ring = await evaluate(`getComputedStyle(${send}, "::after").animationName`);
    if (ring !== "dict-waits") throw new Error("no ring: " + ring);
    await screenshot("dictation-ring");
    await waitFor(`${last}?.textContent.trim() === "Fine." || ${last}?.textContent.trim() === ${JSON.stringify(TIDY)}`, 3000);
    await clean();
    await evaluate(`window.__late = 0`);
    await idle();
  });

  await step("stopped first and sent then, it goes the same way", async () => {
    await says("Stopped, slowly.");
    await press(mic);
    await waitFor(`${input}.value === "Stopped, slowly."`, 2000);
    await press(send);
    await waitFor(`${said}?.textContent === "Stopped, slowly."`, 1000);
    await clean();
    await waitFor(`!${said} && ${last}.textContent.trim() === ${JSON.stringify(TIDY)}`, 8000);
    await idle();
  });

  const now = async () => { await waitFor(`getComputedStyle(${messages}.querySelector(".said-now")).visibility === "visible"`, 3000); await press(`${messages}.querySelector(".said-now")`); };
  await step("Send now sends it as it was said", async () => {
    await says("One slowly said.");
    await press(send);
    await waitFor(`${said}?.textContent === "One slowly said."`, 2000);
    await now();
    await waitFor(`!${said} && ${last}.textContent.trim() === "One slowly said."`, 1000);
    await idle();
    if (prompts().at(-1) !== "One slowly said.") throw new Error("the agent was asked " + prompts().at(-1));
    // The last words are not even out yet.
    await evaluate(`window.__late = 5000`);
    await says("Late.");
    await hears(["Not", "all"], ["of"]);
    await press(send);
    await waitFor(`${said}?.textContent === "Not all of"`, 1000);
    await now();
    await waitFor(`!${said} && ${last}.textContent.trim() === "Not all of"`, 1000);
    await evaluate(`window.__late = 0`);
    await idle();
  });

  await step("the microphone is free for the next one", async () => {
    await evaluate(`window.__late = 700`);
    await says("The first slowly.");
    await press(send);
    await waitFor(`!!${said}`, 1000);
    await evaluate(`__speech.got = []`);
    await press(mic);
    await waitFor(`${mic}.getAttribute("aria-label") === "Stop" && __speech.got.includes("sound")`, 4000);
    if (await evaluate(`${said}?.textContent`) !== "The first slowly.") throw new Error("the first one lost its last words");
    await hears(["The", "second"], []);
    await is("The second");
    await waitFor(`!${said} && ${last}.textContent.trim() === ${JSON.stringify(TIDY)}`, 8000);
    await is("The second");
    await escape();
    await evaluate(`window.__late = 0`);
    await empty();
    await idle();
  });

  await step(desk ? "another chat in front: it is put in order all the same" : "off screen it goes as it was said", async () => {
    await says("Two slowly said.");
    await press(send);
    await waitFor(`${said}?.textContent === "Two slowly said."`, 2000);
    await evaluate(`window.__was = ${messages}`);
    const before = prompts().length;
    if (desk) await evaluate(`document.querySelector(".desk-nav [data-desk=desk-new], #new-chat-btn").click()`);
    else await evaluate(`Object.defineProperty(document, "hidden", { get: () => true, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); delete document.hidden`);
    await waitFor(`!__was.querySelector(".said") && [...__was.querySelectorAll(".msg-user")].pop().textContent.trim() === ${JSON.stringify(desk ? TIDY : "Two slowly said.")}`, desk ? 8000 : 2000);
    for (let i = 0; i < 20 && prompts().length === before; i++) await sleep(200);
    if (prompts().at(-1) !== (desk ? TIDY : "Two slowly said.")) throw new Error("the agent was asked " + prompts().at(-1));
    await clean();
  });
}
