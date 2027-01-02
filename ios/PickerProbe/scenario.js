  async sim() {
    let bad = 0, good = 0;
    const check = (ok, what, got) => { ok ? good++ : bad++; console.log(`SIM ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : " " + JSON.stringify(got)?.slice(0, 700)}`); };
    const spot = async (q) => JSON.parse(await evaluate(`(() => { const r = (${q}).getBoundingClientRect(), x = r.x + Math.min(r.width / 2, 120), y = r.y + r.height / 2, at = document.elementFromPoint(x, y); return JSON.stringify({ x, y, free: !!at && ((${q}) === at || (${q}).contains(at)) }); })()`));
    const tap = async (q, op = "tap") => { const p = await spot(q); check(p.free, "a finger reaches " + q.slice(0, 70), p); await act({ op, x: p.x, y: p.y }); await sleep(700); };
    const el = (s) => `document.querySelector(${JSON.stringify(s)})`, room = `document.querySelector(".chat-messages:not(.hidden)")`;
    const reads = () => evaluate(`[...${room}.children].filter((n) => n.matches(".msg") && n.getClientRects().length && n.innerText.trim()).map((n) => n.matches(".bot-over") ? "— " + n.innerText.trim() : n.matches(".msg-user") ? "> " + n.querySelector(".bubble").innerText.trim() : n.innerText.trim().split("\\n")[0])`);
    const list = () => evaluate(`[...document.querySelector(".chat-menu-list").children].filter((n) => n.getClientRects().length).map((n) => n.matches(".bot-list-head") ? "# " + n.textContent.trim() : n.matches(".bot-list-foot") ? "= " + [...n.children].map((b) => b.firstChild.data + " " + b.lastChild.textContent).join(", ") : n.querySelector(".chat-menu-row-title")?.textContent)`);
    // The driver sometimes types the first letter only, while the keyboard comes up: what is missing is typed again.
    const write = async (text) => {
      await tap(el("#composer-input")); await sleep(900);
      for (let i = 0; i < 4; i++) {
        const has = await evaluate(`(() => { const c = document.getElementById("composer-input"); return c.value ?? c.innerText; })()`), got = String(has).replace(/\n$/, "");
        if (got === text) return;
        if (!text.startsWith(got)) throw new Error("typed " + JSON.stringify(got));
        await act({ op: "type", text: text.slice(got.length) }); await sleep(700);
      }
    };
    const send = async (text, reply) => {
      await write(text); await tap(el("#send-btn"));
      await waitFor(`${room}.innerText.includes(${JSON.stringify(reply)}) && !document.getElementById("send-btn").classList.contains("busy")`, 30000); await sleep(900);
    };
    const row = (t) => `[...document.querySelectorAll(".chat-menu-item")].find((r) => r.querySelector(".chat-menu-row-title")?.textContent === ${JSON.stringify(t)})`;
    const item = (t) => `[...document.querySelectorAll(".phone-row-menu-item")].find((b) => b.querySelector("span").textContent === ${JSON.stringify(t)})`;
    const pick = (t) => `[...document.querySelectorAll("#model-menu .bot-over-pick button")].find((b) => b.textContent === ${JSON.stringify(t)})`;
    try {
      await waitFor(opened, 480000); await sleep(1500);
      // A chat at its plan's limit: the card, and its time in the list.
      await write("plan out 5400"); await tap(el("#send-btn"));
      const stop = (t) => `[...${room}.querySelectorAll(".bot-stop button")].find((b) => b.textContent.startsWith(${JSON.stringify(t)}))`, says = () => evaluate(`${room}.querySelector(".bot-stop")?.innerText.replace(/\\s+/g, " ")`);
      await waitFor(`${stop("Continue at")}?.getClientRects().length > 0`, 30000); await sleep(900); await screenshot("limit"); console.log("SIM card", await says());
      check(await evaluate(`!!${stop("Continue with ChatGPT")}`), "the other agent is offered", await says());
      await tap(stop("Continue at")); await sleep(500); await screenshot("limit-continues"); check(/^Continues at/.test(await says()), "it goes on by itself then", await says());
      await tap(el("#menu-btn")); await sleep(700); await screenshot("limit-list");
      check(await evaluate(`/\\d:\\d\\d/.test(document.querySelector(".bot-row-until")?.textContent || "")`), "the list says when", await evaluate(`document.querySelector(".chat-menu-list").innerText`));
      await tap(row("plan out 5400")); await sleep(900); await tap(stop("Cancel")); await sleep(500); check(await evaluate(`!!${stop("Continue at")}`), "Cancel takes it back", await says());
      // A pull request with a failed check: the switch in its panel.
      const { execFileSync: run } = await import("node:child_process"), site = join(work, "site"), git = (...a) => run("git", ["-C", site, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
      mkdirSync(site, { recursive: true }); for (const [f, t] of [["a.txt", "one\ntwo\n"], ["b.txt", "x\n"]]) writeFileSync(join(site, f), t);
      git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "one"); git("remote", "add", "origin", "https://github.com/acme/site.git"); git("update-ref", "refs/remotes/origin/main", "main"); git("checkout", "-qb", "fix/header");
      const ago = (min) => new Date(Date.now() - min * 60000).toISOString().replace(/\.\d+/, ""), job = (name, how) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion: how, startedAt: ago(20), completedAt: ago(2), detailsUrl: "https://github.com/acme/site/runs/" + name });
      const pr = { number: 7, title: "Cut the header to one line", url: "https://github.com/acme/site/pull/7", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, updatedAt: ago(10), mergedAt: null, closedAt: null, baseRefName: "main", headRefName: "fix/header", headRefOid: "0".repeat(40), additions: 64, deletions: 17,
        commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [job("build", "SUCCESS"), job("web", "FAILURE")] } } } }] }, mergeCommit: null };
      writeFileSync(join(home, "gh.json"), JSON.stringify({ usual: { pullRequests: { nodes: [] }, ref: null }, repository: { viewerPermission: "ADMIN", defaultBranchRef: { name: "main" }, releases: { nodes: [] }, pullRequests: { nodes: [pr] }, pullRequest: pr } }));
      await tap(el("#new-chat-btn")).catch(() => {}); await sleep(900);
      await send("work in site", "Changed two files there.");
      await waitFor(`document.querySelector(".bot-bar-title")?.textContent === "web failed"`, 30000); await screenshot("bar");
      await tap(el(".bot-bar-say")); await sleep(900); await screenshot("panel-off");
      const sw = `document.querySelector("#tasks-drawer-body .bot-pull-watch")`, on = () => evaluate(`${sw}?.getAttribute("aria-checked")`);
      const fit = await evaluate(`(() => { const n = ${sw}.querySelector(".bot-pull-name"), r = ${sw}.getBoundingClientRect(); return [n.scrollWidth - n.clientWidth, Math.round(r.height), Math.round(r.right), innerWidth]; })()`); check(fit[0] <= 0 && fit[1] >= 44 && fit[2] <= fit[3], "the switch fits and is big enough", fit);
      await tap(sw); await sleep(400); check(await on() === "true", "a tap turns it on", await on()); await screenshot("panel-on");
      await waitFor(`${room}.innerText.includes("Pull request #7: web failed")`, 60000); await sleep(1500); await screenshot("went-on");
      check(!await evaluate(`/Lizard Crew watches/.test(${room}.innerText)`), "the rest of the prompt is out of sight", await reads());
      if (await evaluate(`!document.getElementById("tasks-drawer").classList.contains("hidden")`)) { await tap(el(".bot-bar-say")); await sleep(600); }
      await tap(el("#menu-btn")); await sleep(700); await screenshot("list"); check(await evaluate(`!!document.querySelector(".bot-row-watch")?.getClientRects().length`), "an eye in the list", await list());
    } catch (e) { check(false, e.message); await screenshot("stopped"); }
    const errors = await evaluate("window.__errors").catch((e) => [e.message]); check(!errors.length, "no errors on the page", errors);
    console.log(bad ? `SIM ${bad} bad, ${good} good` : `SIM all ${good} good`);
  },
