// The line over the composer follows a pull request, from the changes to the release: what it says,
// its one button, and the panel with every check. pwa.mjs runs this alone as "pull" (a phone with
// --width 390). GitHub is a stand-in (bin/gh) that answers from gh.json, which each step writes.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export default async function pull({ step, evaluate, waitFor, screenshot, sleep, type, cdp, front, work, home, desk, reload }) {
  const input = `document.getElementById("composer-input")`, messages = `document.querySelector(".chat-messages:not(.hidden)")`;
  const idle = `!document.getElementById("send-btn").classList.contains("busy")`;
  const git = (...a) => execFileSync("git", ["-C", site, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const click = async (selector) => {
    const at = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}), r = e?.getBoundingClientRect(); return r?.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
    if (!at) throw new Error("nothing to press: " + selector);
    await front();
    if (desk) for (const t of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type: t, x: at.x, y: at.y, button: "left", clickCount: 1 });
    else { await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] }); await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
    await sleep(350);
  };
  const send = async (text, reply) => {
    await waitFor(idle, 15000);
    await evaluate(`${input}.focus()`);
    await type(text);
    await evaluate(`document.getElementById("send-btn").click()`);
    await waitFor(`${messages}?.innerText.includes(${JSON.stringify(reply)}) && ${idle}`, 20000);
  };
  // What the line says: its title, the rest, the button and how far it is filled.
  const line = `(() => { const bar = document.getElementById("git-status-bar"), of = (s) => { const e = bar.querySelector(s); return e && !e.classList.contains("hidden") ? e.textContent : ""; }; if (bar.classList.contains("hidden") || !bar.querySelector(".bot-bar-say")) return null;
    return { title: of(".bot-bar-title"), sub: of(".bot-bar-sub"), act: of(".bot-bar-act"), mark: bar.querySelector(".bot-bar-mark").dataset.kind, fill: bar.querySelector(".bot-bar-fill").classList.contains("hidden") ? 0 : parseFloat(bar.querySelector(".bot-bar-fill").style.width) }; })()`;
  const says = async (title, sub, act, ms = 9000) => {
    const ok = `(() => { const l = ${line}; return l?.title === ${JSON.stringify(title)} && ${sub instanceof RegExp ? `${sub}.test(l.sub)` : `l.sub === ${JSON.stringify(sub)}`} && l.act === ${JSON.stringify(act)}; })()`;
    await waitFor(ok, ms).catch(async () => { throw new Error(`not "${title}", "${sub}", "${act}" but ${JSON.stringify(await evaluate(line))}`); });
    return evaluate(line);
  };
  const rows = `[...document.querySelectorAll("#tasks-drawer-body .bot-pull-row")].filter((r) => r.getClientRects().length).map((r) => [...r.children].map((c) => c.textContent.trim()).filter(Boolean).join(" | "))`;
  const panel = async (open) => {
    if (await evaluate(`document.getElementById("tasks-drawer").classList.contains("hidden")`) === open) await click(".bot-bar-say");
    await waitFor(`document.getElementById("tasks-drawer").classList.contains("hidden") === ${!open}`, 3000);
  };
  const nothingCut = async () => {
    const r = await evaluate(`(() => { const d = document.documentElement, t = document.querySelector(".bot-bar-title"); return { wide: d.scrollWidth - d.clientWidth, title: t.scrollWidth - t.clientWidth }; })()`);
    if (r.wide > 0 || r.title > 0) throw new Error("it does not fit: " + JSON.stringify(r));
  };

  // GitHub's side of it.
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString().replace(/\.\d+/, "");
  const check = (name, how, from, to) => ({ __typename: "CheckRun", name, status: how ? "COMPLETED" : "IN_PROGRESS", conclusion: how || null, startedAt: ago(from), completedAt: how ? ago(to) : null, detailsUrl: `https://github.com/acme/site/actions/runs/1/job/${name}` });
  const rollup = (list) => ({ statusCheckRollup: { contexts: { nodes: list } } });
  const passed = [check("build", "SUCCESS", 26, 21.8), check("host", "SUCCESS", 26, 23.5)];
  const github = (pr, releases = []) => writeFileSync(join(home, "gh.json"), JSON.stringify({
    usual: { pullRequests: { nodes: [] }, ref: { target: { history: { nodes: [{ statusCheckRollup: { contexts: { nodes: [check("web", "SUCCESS", 30, 9), check("build", "SUCCESS", 30, 26)] } } }] } } } },
    repository: { viewerPermission: "ADMIN", defaultBranchRef: { name: "main" }, releases: { nodes: releases }, pullRequests: { nodes: pr && !pr.gone ? [pr] : [] }, ...(pr ? { pullRequest: pr } : {}) },
  }));
  const pr = (checks, more) => ({ number: 7, title: "Cut the header to one line", url: "https://github.com/acme/site/pull/7", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, updatedAt: ago(10), mergedAt: null, closedAt: null,
    baseRefName: "main", headRefName: "fix/header", headRefOid: "0".repeat(40), additions: 64, deletions: 17, commits: { nodes: [{ commit: rollup(checks) }] }, mergeCommit: null, ...more });
  const asked = () => existsSync(join(home, "gh.log")) ? readFileSync(join(home, "gh.log"), "utf8").trim().split("\n") : [];
  // The host keeps an answer for 5 s: the next state has to be a new question.
  const next = async (...a) => { github(...a); await sleep(5200); };

  const site = join(work, "site");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "a.txt"), "one\ntwo\n");
  writeFileSync(join(site, "b.txt"), "x\n");
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "one"); git("remote", "add", "origin", "https://github.com/acme/site.git"); git("update-ref", "refs/remotes/origin/main", "main"); git("checkout", "-qb", "fix/header");

  await step("pull: changes on a branch offer to open a pull request", async () => {
    github(null);
    await send("work in site", "Changed two files there.");
    const l = await says("site", "fix/header", "Open PR");
    await screenshot("1-changes");
    if (l.mark !== "git" || l.fill) throw new Error(JSON.stringify(l));
    await nothingCut();
    return asked()[0];
  });
  await step("pull: its button asks the agent, and the checks show with the time they usually take", async () => {
    github(pr([...passed, check("web", "", 12)]));
    await click(".bot-bar-act");
    await waitFor(`${messages}.innerText.includes("The pull request is open.") && ${idle}`, 15000);
    const sent = await evaluate(`[...${messages}.querySelectorAll(".msg-user")].pop().innerText.trim()`);
    if (!/^Open a pull request/.test(sent)) throw new Error("it sent " + sent);
    const l = await says("Checks, 2 of 3", "#7, web 12m of about 21m", "");
    await sleep(1200);
    await screenshot("2-checks");
    if (l.mark !== "run" || Math.abs(l.fill - 57) > 3) throw new Error(JSON.stringify(l));
    await nothingCut();
    return `${l.title}, ${l.sub}, filled to ${l.fill}%`;
  });
  await step("pull: the panel has the pull request and every check, each a link", async () => {
    await panel(true);
    await waitFor(`${rows}.length >= 5`, 3000);
    const r = await evaluate(rows), head = await evaluate(`(() => { const t = document.getElementById("tasks-drawer-title"); return t.textContent + " " + (t.dataset.of || ""); })()`);
    await screenshot("3-panel");
    const want = ["#7 | Cut the header to one line | Open", "Auto-fix checks and reviews", "build | 4m 12s", "host | 2m 30s", "web | 12m of about 21m"];
    if (JSON.stringify(r.slice(0, 5)) !== JSON.stringify(want)) throw new Error(JSON.stringify(r));
    if (r.length !== (desk ? 5 : 6) || !desk && !/^Changes \| \+\d/.test(r[5])) throw new Error("the changed lines: " + JSON.stringify(r));
    if (head !== "site fix/header") throw new Error(head);
    const links = await evaluate(`[...document.querySelectorAll("#tasks-drawer-body a.bot-pull-row")].map((a) => a.href)`);
    if (links[0] !== "https://github.com/acme/site/pull/7" || !links[3].endsWith("/job/web")) throw new Error(JSON.stringify(links));
    await panel(false);
    return r.join("; ");
  });
  await step("pull: while checks run it asks by itself, and a failed one offers Fix", async () => {
    const before = asked().length;
    await next(pr([...passed, check("web", "FAILURE", 20, 1)]));
    await says("web failed", "#7, after 19m", "Fix", 26000);
    await screenshot("4-failed");
    await nothingCut();
    await panel(true);
    if (!(await evaluate(rows)).includes("web | 19m 0s")) throw new Error(JSON.stringify(await evaluate(rows)));
    await screenshot("4-failed-panel");
    await panel(false);
    return asked().length - before + " questions";
  });
  await step("pull: a switch in the panel has the chat fix what fails by itself", async () => {
    const sw = `document.querySelector("#tasks-drawer-body .bot-pull-watch")`, on = `${sw}?.getAttribute("aria-checked") === "true"`, mine = `[...document.querySelectorAll(".chat-menu-item")].some((r) => r.querySelector(".bot-row-watch"))`;
    const bubbles = () => evaluate(`[...${messages}.querySelectorAll(".msg-user .bubble")].map((b) => b.innerText.trim()).filter((t) => t.startsWith("Pull request #7"))`);
    await panel(true);
    await waitFor(`${sw}?.getClientRects().length && !(${on})`, 3000);
    await screenshot("4-watch-off");
    await click("#tasks-drawer-body .bot-pull-watch");
    await waitFor(on, 3000);
    await waitFor(`${messages}.innerText.includes("Pull request #7: web failed")`, 12000).catch(async () => { throw new Error("no prompt: " + JSON.stringify(await bubbles())); });
    await waitFor(idle, 20000);
    await sleep(400);
    await screenshot("4-watch-on");
    const said = await bubbles();
    if (said.length !== 1 || said[0] !== "Pull request #7: web failed") throw new Error(JSON.stringify(said));
    if (await evaluate(`/Lizard Crew watches|pull-request-news/.test(${messages}.innerText)`)) throw new Error("the rest of the prompt is on screen");
    if (!desk) { await evaluate(`document.getElementById("menu-btn").click()`); await sleep(600); await screenshot("4-watch-list"); }
    if (!await evaluate(mine)) throw new Error("no eye in the list");
    // Another page, or this one again: it is still on, and the prompt reads the same.
    await reload();
    await waitFor(`${messages}?.innerText.includes("Pull request #7: web failed")`, 15000);
    if (await evaluate(`/Lizard Crew watches|pull-request-news/.test(${messages}.innerText)`)) throw new Error("after a reload the rest of the prompt is on screen");
    await says("web failed", "#7, after 19m", "Fix", 15000);
    await panel(true);
    await waitFor(on, 5000);
    await click("#tasks-drawer-body .bot-pull-watch");
    await waitFor(`!(${on})${desk ? ` && !(${mine})` : ""}`, 5000);
    await sleep(900);
    if (await evaluate(on)) throw new Error("it went on again");
    await panel(false);
    return said[0];
  });
  await step("pull: work that is not on GitHub yet offers Push", async () => {
    await next(pr([...passed, check("web", "SUCCESS", 22, 1)], { headRefOid: git("rev-parse", "HEAD") }));
    writeFileSync(join(site, "a.txt"), "one\ntwo\nthree\n");
    await send("hello", "You said: hello");
    await says("Changes not pushed", "#7", "Push");
    await screenshot("5-push");
    git("checkout", "--", "a.txt");
  });
  await step("pull: new work on another branch offers a pull request of its own", async () => {
    await next({ ...pr([...passed, check("web", "SUCCESS", 22, 1)]), gone: true });
    git("checkout", "-qb", "fix/two");
    writeFileSync(join(site, "a.txt"), "one\ntwo\nfour\n");
    await send("hello, two", "You said: hello, two");
    await says("site", "fix/two", "Open PR");
    await panel(true);
    const r = await evaluate(rows);
    if (!r[0].startsWith("#7 |")) throw new Error(JSON.stringify(r));
    await panel(false);
    git("checkout", "--", "a.txt");
    git("checkout", "-q", "fix/header");
    await next(pr([...passed, check("web", "SUCCESS", 22, 1)], { headRefOid: git("rev-parse", "HEAD") }));
  });
  await step("pull: all passed, it is ready, and Merge asks the agent to merge", async () => {
    await send("hello again", "You said: hello again");
    const l = await says("Ready to merge", "#7, 3 checks passed", "Merge");
    await screenshot("6-ready");
    if (l.mark !== "ok") throw new Error(JSON.stringify(l));
    await nothingCut();
    const after = { oid: "m1", ...rollup([check("build", "SUCCESS", 6, 2.3), check("host", "SUCCESS", 6, 3.6), check("web", "", 6)]) };
    await next(pr([...passed, check("web", "SUCCESS", 30, 9)], { state: "MERGED", mergedAt: ago(6), closedAt: ago(6), mergeCommit: after }));
    await click(".bot-bar-act");
    await waitFor(`[...${messages}.querySelectorAll(".msg-user")].pop().innerText.trim().startsWith("Merge #7")`, 5000);
  });
  await step("pull: merged, it follows the build on main", async () => {
    const l = await says("Building main, 2 of 3", "#7 merged, web 6m of about 21m", "");
    await sleep(1200);
    await screenshot("7-main");
    if (Math.abs(l.fill - 29) > 3) throw new Error(JSON.stringify(l));
    await nothingCut();
    return `filled to ${l.fill}%`;
  });
  await step("pull: the work in the background is under the checks, and one that runs is named", async () => {
    await send("start two agents", "Both agents work now.");
    await panel(true);
    await waitFor(`document.querySelectorAll("#tasks-drawer-body .task-card.running").length === 2`, 5000);
    const heads = await evaluate(`[...document.querySelectorAll("#tasks-drawer-body > *")].map((e) => e.className.split(" ")[0] + (e.classList.contains("task-section") ? " " + e.innerText.trim() : ""))`);
    await sleep(600);
    await screenshot("8-panel-tasks");
    if (heads[0] !== "bot-pull" || heads[1] !== "task-section Background tasks 2") throw new Error(JSON.stringify(heads));
    if (!(await evaluate(rows))[0].endsWith("Merged, building main")) throw new Error(JSON.stringify(await evaluate(rows)));
    await panel(false);
    await waitFor(`${messages}.innerText.includes("The first agent counted 42 lines.")`, 12000);
  });
  await step("pull: the folder is gone after the merge, and the line still follows it", async () => {
    const after = { oid: "m1", ...rollup([...passed, check("web", "FAILURE", 20, 1)]) };
    rmSync(site, { recursive: true });
    mkdirSync(site);
    await next({ ...pr([...passed], { state: "MERGED", mergedAt: ago(20), closedAt: ago(20), mergeCommit: after }), gone: true });
    await send("hello there", "You said: hello there");
    await says("web failed on main", "#7 merged, after 19m, 1 task running", "Fix", 26000);
    await screenshot("9-main-failed");
    return asked().pop();
  });
  await step("pull: released, it says in which version, once the background is quiet", async () => {
    const after = { oid: "m1", ...rollup([...passed, check("web", "SUCCESS", 22, 1)]) };
    await next({ ...pr([...passed], { state: "MERGED", mergedAt: ago(22), closedAt: ago(22), mergeCommit: after }), gone: true }, [{ tagName: "v1.3.0", url: "https://github.com/acme/site/releases/v1.3.0", isDraft: false, tagCommit: { oid: "m2" } }, { tagName: "v1.2.0", url: "https://github.com/acme/site/releases/v1.2.0", isDraft: false, tagCommit: { oid: "m1" } }]);
    await send("so, hello", "You said: so, hello");
    await says("Read the docs", /^\d+s$|^\dm$/, "", 12000);
    await panel(true);
    await click("#tasks-drawer-body .task-card.running .task-card-stop");
    await says("Released", "#7 in v1.2.0", "");
    await panel(false);
    await screenshot("10-released");
  });
  await step("pull: a reload shows it again", async () => {
    await reload();
    await says("Released", "#7 in v1.2.0", "", 15000);
    // The same without the page that has the pull request: the device kept which one it is.
    const kept = await evaluate(`Object.values(JSON.parse(localStorage.getItem("botPulls") || "{}")).map((k) => k.repo + "#" + k.number).join()`);
    if (kept !== "acme/site#7") throw new Error("kept: " + kept);
  });
  await step("pull: without gh the line says what the computer knows, and offers nothing", async () => {
    rmSync(join(home, "gh.json"));
    rmSync(site, { recursive: true });
    mkdirSync(site);
    writeFileSync(join(site, "a.txt"), "one\n");
    writeFileSync(join(site, "b.txt"), "x\n");
    git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "one"); git("remote", "add", "origin", "https://github.com/acme/site.git"); git("checkout", "-qb", "fix/footer");
    await sleep(5200);
    await reload();
    await send("work in .", "Changed two files there.");
    await says("site", "fix/footer", "");
    await sleep(1500);
    await says("site", "fix/footer", "");
  });
}
