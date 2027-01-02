  // ---- Lizard Crew: one line over the composer (Web/pwa/bar.inc.js) -----------------------------
  // build.sh puts this into Studio's chat.js, inside its scope. The line says one thing, the one
  // that matters most now (botBarSay): what failed, what goes on and how long it usually takes,
  // what waits for the user, with one button for that. A press on it opens all there is: the pull
  // request with its checks, and the background work (tasks.inc.js). The changed lines stay on the
  // right and open Diffs.
  //
  // What GitHub knows comes from the host (host/src/pulls.rs, `pulls` in `ready`): asked when the
  // chat's changes are told, then again while something there goes on, only for the chat on screen.
  // chat.botPull is the last answer, `got` when it came. chat.botPullKnown is the pull request this
  // chat opened itself: its folder may be gone by the time it is merged.
  let botPullsHost = false;
  const BOT_DAY = 86400000;
  // GitHub's times are compared with the host's clock, not with this device's.
  const botPullNow = (pull) => pull.now + Date.now() - pull.got;
  // The answer's pull request, as long as it says something: a day after its end it is history, and
  // so is a merged one when the folder has new work. Until GitHub answers about another repository
  // nothing is said of it.
  function botPullOf(chat) {
    const told = chat.botPull, p = told?.pull;
    if (!p) return null;
    if (chat.botRepo && !told.known && told.root !== chat.botRepo.root) return null;
    const over = botEnded(p);
    if (over && botPullNow(told) - (p.endedAt || 0) > BOT_DAY) return null;
    return over && (told.local || told.known) && botChanged(chat) && !botAfter(p).some((c) => c.state !== "ok") ? null : p;
  }
  // What runs on the branch it was merged into. A newer merge cancels the run of this one.
  const botAfter = (p) => p.state === "merged" ? (p.after || []).filter((c) => !c.cancelled) : [];
  const botChanged = (chat) => (chat.isRepo || !!chat.botRepo) && chat.diffFiles.length > 0;
  const botUnfinished = (list) => list.filter((c) => c.state === "run" || c.state === "wait");

  // ---- asking --------------------------------------------------------------------------------------
  function botPullAsk(chat) {
    clearTimeout(chat.botPullTimer);
    const root = chat.botRepo?.root || "", known = chat.botPullKnown ||= botPullsKept()[chat.sessionId], now = Date.now();
    if (!botPullsHost || !root && !known) return;
    // While the chats come back after a connection, post() sends nothing and says it did.
    if (backgroundRestoring || sharedRendering) return botPullSoon(chat, 300);
    // Out of sight it is asked when it is seen again (botPullSeen).
    if (document.hidden || chat.id !== activeId) { chat.botPullAt = 0; return; }
    if (now - (chat.botPullAsked || 0) < 25000) { chat.botPullAgain = true; return; }
    if (!post({ type: "pull", id: chat.id, root, ...(known ? { known: { repo: known.repo, number: known.number } } : {}) })) return;
    Object.assign(chat, { botPullAsked: now, botPullAt: now, botPullAgain: false });
    botPullSoon(chat, 26000); // no answer came
  }
  function botPullSoon(chat, ms) {
    clearTimeout(chat.botPullTimer);
    chat.botPullTimer = setTimeout(() => { if (chats.get(chat.id) === chat) botPullAsk(chat); }, ms);
  }
  function botPullSeen(chat) {
    if (chat && Date.now() - (chat.botPullAt || 0) > 15000) botPullAsk(chat);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) botPullSeen(chats.get(activeId)); });
  function botPullTold(chat, msg) {
    const again = chat.botPullAgain || msg.root !== (chat.botRepo?.root || "");
    clearTimeout(chat.botPullTimer);
    Object.assign(chat, { botPullAsked: 0, botPullAgain: false });
    // GitHub did not answer: what it said last stays for a while.
    if (msg.ok || !(chat.botPull?.ok && chat.botPull.root === msg.root && Date.now() - chat.botPull.got < 600000)) chat.botPull = { ...msg, got: Date.now() };
    if (again) botPullAsk(chat); else { const ms = botPullPause(chat); if (ms) botPullSoon(chat, ms); }
    syncTasks(chat);
  }
  // How long until GitHub has something new to say: 0 for never.
  function botPullPause(chat) {
    const told = chat.botPull, p = told?.pull, now = told && botPullNow(told);
    if (!p) return 0;
    if (!botEnded(p)) return botUnfinished(p.checks).length || now - p.updatedAt < 180000 ? 20000 : 60000;
    const since = now - Math.max(p.endedAt || 0, ...botAfter(p).map((c) => c.end || 0));
    return p.state !== "merged" ? 0 : botUnfinished(botAfter(p)).length || since < 180000 ? 20000 : since < 1800000 && !p.release ? 60000 : 0;
  }
  const botEnded = (p) => p.state === "merged" || p.state === "closed";

  // The pull requests chats opened, by session: a long chat comes back with its last page only, and
  // that may begin after the pull request.
  const BOT_PULLS = "botPulls";
  function botPullsKept() { try { return JSON.parse(localStorage.getItem(BOT_PULLS)) || {}; } catch (_) { return {}; } }
  function botPullKeep(chat, known) {
    if (!known || known.at < (chat.botPullKnown?.at || 0)) return;
    chat.botPullKnown = known;
    if (!chat.sessionId || chat.incognito || chat.historyPage) return;
    const all = Object.entries({ ...botPullsKept(), [chat.sessionId]: known }).sort((a, b) => b[1].at - a[1].at).slice(0, 60);
    try { localStorage.setItem(BOT_PULLS, JSON.stringify(Object.fromEntries(all))); } catch (_) { }
  }
  // A tool's result: the chat opened a pull request, or changed something on GitHub.
  function botPullHeard(chat, id, name, text, isError) {
    const command = name === "Bash" ? chat.toolCards.get(id)?.botInput?.command || "" : "";
    const opens = /\bgh\s+pr\s+create\b/.test(command) || /create_pull_request$/.test(name || "");
    const url = opens && !isError && [...String(text || "").matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)].pop();
    if (url) botPullKeep(chat, { repo: url[1], number: +url[2], at: chat.historyPage ? chat.replayTurnStart || 0 : Date.now() });
    // GitHub needs a moment to see a push, and its checks another.
    if (!chat.historyPage && (opens || /\bgit\b[^\n|;&]*\bpush\b|\bgh\s+(pr|run|workflow|api)\b/.test(command))) botPullSoon(chat, 2500);
  }
  function botPullReset(chat) {
    clearTimeout(chat.botPullTimer);
    Object.assign(chat, { botPull: null, botPullKnown: null, botPullAsked: 0, botPullAt: 0, botPullAgain: false });
  }

  // ---- what the line says -----------------------------------------------------------------------------
  // "45s", "12m", "1h 5m": how long, in one look. `exact` keeps the seconds: "4m 12s".
  function botTook(ms, exact) {
    const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60);
    return s < 60 ? s + "s" : m < 60 ? m + "m" + (exact ? ` ${s % 60}s` : "") : `${Math.floor(m / 60)}h ${m % 60}m`;
  }
  const botSum = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const botCheckRan = (c, now) => c.start ? Math.max(0, (c.end || now) - c.start) : 0;
  const botCheckTime = (c, now) => c.state === "wait" ? "waiting" : botTook(botCheckRan(c, now)) + (c.usual ? " of about " + botTook(c.usual) : "");
  // The check everything waits for, and how far all of it is: by the time it usually takes, else
  // by how many are done.
  function botFar(list, now) {
    const left = (c) => c.usual ? Math.max(0, c.usual - botCheckRan(c, now)) : 0;
    const last = botUnfinished(list).sort((a, b) => left(b) - left(a) || (a.start || Infinity) - (b.start || Infinity))[0], done = list.length - botUnfinished(list).length;
    return { last, done, part: Math.min(0.96, Math.max(0.03, last.usual ? botCheckRan(last, now) / last.usual : done / list.length)) };
  }
  function botPullSay(chat, told, p) {
    const now = botPullNow(told), nr = "#" + p.number, open = !botEnded(p), after = botAfter(p), list = open ? p.checks : after, bad = list.filter((c) => c.state === "bad");
    if (bad.length) {
      const names = bad.map((c) => c.name).join(", "), one = bad.length === 1 && bad[0], stopped = one?.cancelled, where = open ? "" : " on " + p.base;
      return { mark: "bad", title: (one ? `${one.name} ${stopped ? "was cancelled" : "failed"}` : botSum(bad.length, "check") + " failed") + where,
        sub: `${nr}${open ? "" : " merged"}, ${!one ? names : botCheckRan(one, now) ? "after " + botTook(botCheckRan(one, now)) : "at once"}`,
        act: stopped ? { label: "Run again", text: `The check ${names} on ${nr} was cancelled. Run it again.` }
          : { label: "Fix", text: open ? `Fix the failed check${one ? "" : "s"} on ${nr}: ${names}` : `${nr} is merged, and ${names} failed on ${p.base}. Fix it.` } };
    }
    if (botUnfinished(list).length) {
      const far = botFar(list, now), count = list.length > 1 ? `, ${far.done} of ${list.length}` : "";
      return { mark: "run", title: (open ? "Checks" : "Building " + p.base) + count, sub: `${nr}${open ? "" : " merged"}, ${far.last.name} ${botCheckTime(far.last, now)}`, part: far.part };
    }
    const passed = list.length ? botSum(list.length, "check") + " passed" : "no checks";
    if (!open) return p.state === "closed" ? { calm: true, mark: "off", title: "Closed", sub: nr + ", not merged" }
      : p.release ? { calm: true, mark: "ok", title: "Released", sub: `${nr} in ${p.release.name}` } : { calm: true, mark: "ok", title: "Merged", sub: list.length ? `${nr}, ${p.base} passed` : `${nr} into ${p.base}` };
    if (p.conflicts) return { mark: "bad", title: "Conflicts with " + p.base, sub: nr, act: { label: "Fix", text: `Resolve the conflicts of ${nr} with ${p.base}` } };
    // While a turn runs the agent is at it.
    if (told.local && !chat.turnRunning) return { mark: "git", title: "Changes not pushed", sub: nr, act: { label: "Push", text: `Commit and push the changes to ${nr}` } };
    if (p.review === "changes") return { mark: "git", title: "Changes requested", sub: nr, act: { label: "Fix", text: `Address the review of ${nr}` } };
    if (!list.length && now - p.updatedAt < 90000) return { mark: "run", title: "Waiting for checks", sub: nr };
    if (p.state === "draft") return { calm: true, mark: "git", title: "Draft", sub: `${nr}, ${passed}` };
    if (p.review === "needed") return { calm: true, mark: "git", title: "Waiting for review", sub: `${nr}, ${passed}` };
    if (told.local || p.blocked || !told.can) return { calm: true, mark: list.length ? "ok" : "git", title: list.length ? "Checks passed" : "Open", sub: p.blocked ? nr + ", merging is blocked" : nr };
    return { mark: "ok", title: "Ready to merge", sub: `${nr}, ${passed}`, act: { label: "Merge", text: "Merge " + nr, main: true } };
  }
  // The one thing: what needs the user or has an end to wait for, then what works in the
  // background, then how the last thing ended, unless that was before the last prompt. Null when
  // there is nothing to say.
  function botBarSay(chat) {
    const repo = chat.botRepo, told = chat.botPull, p = botPullOf(chat), changed = botChanged(chat);
    const pull = p && botPullSay(chat, told, p), place = repo ? repo.root.split("/").pop() : folderLabel(chat.cwd);
    const tasks = [...botTaskAll(chat), ...chat.previews.values()], runs = tasks.filter((t) => t.status === "running").sort((a, b) => b.startedAt - a.startedAt);
    const also = (say) => runs.length && say.mark !== "run" ? { ...say, sub: [say.sub, botSum(runs.length, "task") + " running"].filter(Boolean).join(", ") } : say;
    // One of another branch makes way for the work of this one, unless it goes on or failed.
    const aside = !!told?.known && changed && pull?.mark !== "run" && pull?.mark !== "bad";
    if (pull && !pull.calm && !aside) return also(pull);
    const branch = repo ? repo.branch : chat.isRepo ? chat.branch || "" : "", edits = { mark: branch ? "git" : "folder", title: place, sub: branch };
    if ((!pull || aside) && !chat.turnRunning && changed && told?.ok && told.can && told.branch && told.branch === branch && branch !== told.main && told.root === repo?.root) return also({ ...edits, act: { label: "Open PR", text: "Open a pull request" } });
    if (runs.length) {
      const one = runs.length === 1 && runs[0], agent = one?.kind === "agent";
      return { mark: "run", sign: agent ? (one.tool ? botSign(one.tool) : "think") : one?.kind === "preview" || one?.told?.port ? "web" : "run", tasks: runs.length,
        title: one ? one.label : runs.length + " tasks running", sub: one ? botTook(Date.now() - (botHostBehind || 0) - one.startedAt) : place };
    }
    if (pull && !aside) return pull;
    if (changed) return edits;
    const last = tasks.filter((t) => botTaskOver(t) && !t.old).sort((a, b) => (b.completedAt || b.startedAt) - (a.completedAt || a.startedAt))[0];
    return last ? { mark: { error: "bad", stopped: "stop" }[last.status] || "ok", title: last.label, sub: { error: "failed", stopped: "stopped" }[last.status] || "completed" } : null;
  }

  // ---- the line ---------------------------------------------------------------------------------------
  let botBar = null, botBarTimer = 0;
  function botBarMake() {
    const b = botBar = { fill: el("i", "bot-bar-fill"), say: el("button", "bot-bar-say"), mark: el("span", "bot-bar-mark"), title: el("b", "bot-bar-title"), sub: el("span", "bot-bar-sub"), act: el("button", "bot-bar-act"), more: el("button", "bot-bar-more"), icon: "" };
    b.say.type = b.act.type = b.more.type = "button";
    b.more.innerHTML = ICON("caret-down", 14);
    b.more.title = "Show everything";
    b.more.setAttribute("aria-label", "Show everything");
    b.say.append(b.mark, b.title, b.sub);
    for (const press of [b.say, b.more]) press.addEventListener("click", () => {
      const chat = chats.get(activeId);
      if (chat && (chat.tasksDrawerOpen || botPullOf(chat) || taskTotals(chat).total)) toggleTasksDrawer(); else toggleDiffDrawer();
    });
    b.act.addEventListener("click", () => {
      // What was drawn, not what the line would say by now: Fix must not turn into Merge.
      const chat = chats.get(activeId), act = b.does;
      if (!act || b.of !== chat?.id || chat.turnRunning) return;
      if (chat.tasksDrawerOpen) closeTasksDrawer();
      b.act.classList.add("hidden");
      botSay(chat, act.text);
    });
    els.gitBar.replaceChildren(b.fill, b.say, els.gitStatusBadge, b.act, b.more);
    els.tasksWrap = null; // Studio's button for the tasks
  }
  function botBarIcon(box, kind) {
    if (box.dataset.kind === kind) return;
    box.dataset.kind = kind;
    box.innerHTML = { ok: () => ICON("check", 15), bad: () => ICON("x", 15), git: () => ICON("git-branch", 15), folder: () => ICON("folder", 15), stop: () => ICON("stop", 13), off: () => ICON("x", 15) }[kind]();
  }
  // True when there is a line to show.
  function botBarDraw(chat) {
    if (!botBar) botBarMake();
    const say = botBarSay(chat), b = botBar;
    clearInterval(botBarTimer);
    if (!say) return false;
    const runs = say.mark === "run";
    if (runs) {
      if (b.mark.dataset.kind !== "run") { b.mark.dataset.kind = "run"; b.mark.replaceChildren((b.sign ||= botWork.make({ size: 20, colors: BOT_BOARD_COLORS })).canvas); }
      botWork.show(b.sign, say.sign || "run");
      botBarTimer = setInterval(botBarTick, 1000);
    } else botBarIcon(b.mark, say.mark);
    botText(b.title, say.title);
    botText(b.sub, say.sub || "");
    b.say.classList.toggle("bot-bar-timed", say.tasks === 1);
    b.say.title = [say.title, say.sub].filter(Boolean).join(", ");
    b.fill.classList.toggle("hidden", !say.part);
    if (say.part) b.fill.style.width = (say.part * 100).toFixed(1) + "%";
    const act = !chat.turnRunning && !chat.queue.length && say.act;
    b.act.classList.toggle("hidden", !act);
    b.act.classList.toggle("main", !!act?.main);
    Object.assign(b, { does: act, of: chat.id });
    if (act) { botText(b.act, act.label); b.act.title = act.text; }
    for (const press of [b.say, b.more]) press.setAttribute("aria-expanded", String(!!(chat.tasksDrawerOpen || chat.diffDrawerOpen)));
    return true;
  }
  function botBarTick() {
    const chat = chats.get(activeId);
    if (!chat || document.hidden) return;
    botBarDraw(chat);
    if (chat.tasksDrawerOpen && chat.tasksView !== "transcript" && botPullOf(chat)) renderTasksDrawer(chat);
  }
  // A turn began or ended: the button goes and comes.
  function botBarTurn() {
    const chat = chats.get(activeId);
    if (chat && botBar) syncGitBar(chat, true);
  }
  // Whose work the panels show: the repository, then its branch.
  function botBarWhere(chat, told) {
    const repo = chat.botRepo;
    if (told?.known) return { name: /^https:\/\/[^/]+\/[^/]+\/([^/]+)/.exec(told.pull.url)?.[1] || "", branch: told.pull.branch };
    return repo ? { name: repo.root.split("/").pop(), branch: repo.branch } : { name: folderLabel(chat.cwd), branch: chat.isRepo ? chat.branch || "" : "" };
  }
  function botBarName(chat) {
    const head = els.gitDrawerHead?.querySelector(".git-diff-drawer-title"), { name, branch } = botBarWhere(chat);
    if (head) head.dataset.of = [name, branch].filter(Boolean).join(" · ");
  }
  // Pictures and renames change no line: "+0 -0" said nothing changed.
  function botBarStat(chat) {
    const plain = !chat.diffInsertions && !chat.diffDeletions;
    els.gitStatAdd.classList.toggle("bot-plain", plain);
    els.gitStatDel.classList.toggle("hidden", plain);
    if (plain) els.gitStatAdd.textContent = botSum(chat.diffFiles.length, "file");
  }

  // ---- the pull request in the panel --------------------------------------------------------------------
  let botPullBox = null;
  function botPullRow(tag, cls) {
    const r = { node: el(tag, "bot-pull-row " + cls), mark: el("span", "bot-bar-mark"), name: el("span", "bot-pull-name"), side: el("span", "bot-pull-side") };
    r.node.append(r.mark, r.name, r.side);
    return r;
  }
  function botPullLink(node, url) {
    if (/^https:\/\//.test(url || "")) { if (node.getAttribute("href") !== url) node.href = url; } else node.removeAttribute("href");
  }
  // The rows over the background work: the pull request, each check with its time, and on a phone,
  // where the line has no room for them, the changed lines.
  function botPullDraw(chat) {
    const p = botPullOf(chat), changed = botChanged(chat);
    if (!p && !changed) return [];
    if (!botPullBox) {
      const box = botPullBox = { node: el("div", "bot-pull"), pull: botPullRow("a", "bot-pull-head"), diff: botPullRow("button", "bot-pull-diff"), checks: new Map(), more: el("div", "bot-pull-more") };
      box.pull.node.target = "_blank";
      box.pull.node.rel = "noopener";
      box.pull.mark.className = "bot-pull-nr";
      box.diff.node.type = "button";
      box.diff.name.textContent = "Changes";
      botBarIcon(box.diff.mark, "git");
      box.diff.add = el("span", "git-stat-add");
      box.diff.del = el("span", "git-stat-del");
      box.diff.side.append(box.diff.add, box.diff.del);
      box.diff.node.addEventListener("click", toggleDiffDrawer);
    }
    const { node, pull, diff, checks, more } = botPullBox, want = [];
    if (p) {
      const now = botPullNow(chat.botPull), all = botEnded(p) ? botAfter(p).length ? botAfter(p) : p.checks : p.checks;
      botText(pull.mark, "#" + p.number);
      botText(pull.name, p.title || "");
      botText(pull.side, p.state === "merged" ? (botUnfinished(botAfter(p)).length ? "Merged, building " + p.base : p.release ? "Released in " + p.release.name : "Merged") : { draft: "Draft", closed: "Closed" }[p.state] || "Open");
      botPullLink(pull.node, p.url);
      want.push(pull.node);
      const watch = botWatchRow(chat, p);
      if (watch) want.push(watch);
      // Many that passed would push the rest out of sight.
      const passed = all.filter((c) => c.state === "ok"), shown = all.length > 8 ? all.filter((c) => c.state !== "ok").concat(passed.slice(0, Math.max(0, 8 - (all.length - passed.length)))) : all;
      for (const name of checks.keys()) if (!shown.some((c) => c.name === name)) checks.delete(name);
      for (const c of shown) {
        let r = checks.get(c.name);
        if (!r) {
          checks.set(c.name, r = botPullRow("a", "bot-check"));
          r.node.target = "_blank";
          r.node.rel = "noopener";
        }
        r.node.classList.toggle("bad", c.state === "bad");
        if (c.state === "ok" || c.state === "bad") botBarIcon(r.mark, c.state);
        else {
          if (r.mark.dataset.kind !== "ring") { r.mark.dataset.kind = "ring"; r.mark.innerHTML = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke-width="2.2" aria-hidden="true"><circle cx="8" cy="8" r="6.3"/><circle class="far" cx="8" cy="8" r="6.3" stroke-linecap="round" pathLength="100" transform="rotate(-90 8 8)"/></svg>'; }
          r.mark.querySelector(".far").setAttribute("stroke-dasharray", `${c.state === "wait" ? 0 : Math.round(Math.min(0.96, c.usual ? botCheckRan(c, now) / c.usual : 0.25) * 100)} 100`);
        }
        botText(r.name, c.name);
        botText(r.side, c.state === "run" || c.state === "wait" ? botCheckTime(c, now) : c.cancelled ? "Cancelled" : c.start && c.end ? botTook(botCheckRan(c, now), true) : c.state === "bad" ? "Failed" : "Passed");
        botPullLink(r.node, c.url);
        want.push(r.node);
      }
      if (shown.length < all.length) { botText(more, `${all.length - shown.length} more passed`); want.push(more); }
    }
    if (changed) {
      botText(diff.add, els.gitStatAdd.textContent);
      botText(diff.del, els.gitStatDel.classList.contains("hidden") ? "" : els.gitStatDel.textContent);
      want.push(diff.node);
    }
    botPut(node, want);
    node.classList.toggle("only-diff", !p);
    return [node];
  }
