  // ---- the chat list by what each chat needs (docs/chat-list.md) --------------------------------
  // build.sh puts this into Studio's chat.js, inside its scope. What waits for the user stands on
  // top, then what works, then the rest by time. Done and Snooze take a chat out of the list until
  // it has news; the host keeps those marks (host/src/chat_book.rs), so every app shows one list.
  // app.js lays the groups out (__botListGroups), for the first frame too.
  const INBOX_SIGN = {
    done: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    snooze: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.2V12l3.1 1.9"/>',
    watch: '<path d="M2.6 12S6 5.6 12 5.6 21.4 12 21.4 12 18 18.4 12 18.4 2.6 12 2.6 12Z"/><circle cx="12" cy="12" r="2.7"/>',
    back: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  };
  const inboxIcon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${INBOX_SIGN[name]}</svg>`;
  const inboxMarks = () => !!globalThis.__botSupports?.("chatMarks");
  const inboxLine = (c) => c?.sessionId && globalThis.__botChatBook?.chats.get(c.sessionId) || null;
  let inboxView = "", inboxStamp = "", inboxWaited = new Set();

  // Until the host has spoken, what the list said last time (app.js keeps it).
  function botGroupOf(c) {
    if (c.incognito) return "top";
    const book = globalThis.__botChatBook, saved = globalThis.__botListSaved;
    const line = book?.listed ? inboxLine(c) : saved?.line(c), dot = botDotOf(c);
    const wait = dot === "wait" || !globalThis.__botStates?.live && saved?.is("wait", c);
    if (wait) return "wait";
    if (line?.snoozed > Date.now()) return "snoozed"; // its work goes on out of sight
    if (dot === "run" || !globalThis.__botStates?.live && saved?.is("run", c)) return "run";
    if (line?.done) return "done";
    if (line?.limit?.at) return "rest"; // it goes on by itself
    if (line?.back || dot === "unseen" && botHostState(c)?.failed) return "wait";
    // The one being read stays where it was pressed.
    return c.id === activeId && inboxWaited.has(c.id) ? "wait" : "rest";
  }
  // renderChatMenuList's hook (build.sh): the rows it shows, with a heading before each group.
  // A search or a bookmark filter shows what it found as one list.
  function botListed(rows, found) {
    inboxStamp = botInboxStamp(rows);
    if (found) return rows;
    const groups = globalThis.__botListGroups(rows, (r) => botGroupOf(r.chat || r.item), inboxView);
    inboxWaited = new Set(groups.parts.wait.map((r) => (r.chat || r.item).id));
    if (globalThis.__botChatBook?.listed && globalThis.__botStates?.live) globalThis.__botListSaved?.keep(groups.parts, inboxLine);
    // The last chat of a list of its own left it.
    if (inboxView && !groups.parts[inboxView].length) { inboxView = ""; return botListed(rows, found); }
    return groups.list;
  }
  const botInboxStamp = (rows) => rows.map((r) => { const c = r.chat || r.item; return c.id + botGroupOf(c)[0] + (inboxLine(c)?.snoozed || "") + (inboxLine(c)?.limit?.at || "") + (inboxLine(c)?.watch?.number || ""); }).join();
  // updateTabDots' hook (dots.inc.js): a chat that began or ended something changes its group.
  function botRegroup() {
    if (!mounted || !els.chatMenuList || !chatMenuIsOpen() || inboxStamp === botInboxStamp(chatMenuEntries())) return;
    renderChatMenuList();
  }

  // The headings, the way back from a list of its own, and the line under the list.
  const inboxNodes = new Map();
  function botListHead(entry) {
    let node = inboxNodes.get(entry.head);
    if (!node) {
      node = entry.back ? el("button", "bot-list-head bot-list-back") : el("div", "bot-list-head");
      if (entry.back) {
        node.type = "button";
        node.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
        node.setAttribute("aria-label", entry.label + ". Back to all chats");
        node.onclick = () => botShowList("");
      } else node.setAttribute("role", "heading");
      node.append(el("span", null, entry.label));
      inboxNodes.set(entry.head, node);
    }
    return node;
  }
  function botListFoot(entry) {
    let node = inboxNodes.get("foot");
    if (!node) inboxNodes.set("foot", node = el("div", "bot-list-foot"));
    const stamp = JSON.stringify(entry.foot);
    if (node.dataset.stamp !== stamp) {
      node.dataset.stamp = stamp;
      node.replaceChildren(...entry.foot.map(([view, label, n]) => {
        const b = el("button", null, label);
        b.type = "button";
        b.dataset.view = view;
        b.append(el("span", null, String(n)));
        b.onclick = () => botShowList(view);
        return b;
      }));
    }
    return node;
  }
  function botShowList(view) {
    inboxView = view;
    renderChatMenuList();
    if (els.chatMenuList) els.chatMenuList.scrollTop = 0;
  }

  // ---- Done and Snooze ---------------------------------------------------------------------------
  const inboxTarget = (id) => chats.get(id) || history.find((h) => h.id === id);
  const botCanMark = (c) => inboxMarks() && !!c?.sessionId && !c.incognito && !botIsBot(c.id) && !!inboxLine(c);
  function botMarkChat(c, mark, until) {
    if (!botCanMark(c)) return;
    globalThis.__botMarkChat(c.sessionId, mark, until);
    renderChatMenuList();
  }
  function botSetAside(c, mark, until) {
    const was = { ...inboxLine(c) };
    botMarkChat(c, mark, until);
    globalThis.__botPhone?.toast(mark === "done" ? "Moved to Done" : "Snoozed until " + botSnoozeEnd(until), "success", { action: "Undo", ms: 5000,
      run: () => botMarkChat(c, was.snoozed ? "snoozed" : was.done ? "done" : "", was.snoozed) });
  }
  function botSnoozeEnd(at) {
    const day = botDay(at), week = at - Date.now() < 7 * 864e5;
    return (day === "Today" ? "" : day === "Tomorrow" ? "tomorrow, " : week ? new Date(at).toLocaleDateString("en-US", { weekday: "short" }) + ", " : day + ", ") + botHour(at);
  }
  // The times to choose from: the evening only while it is ahead, mornings at nine.
  function botSnoozeTimes(now = new Date()) {
    const at = (days, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();
    const monday = (8 - now.getDay()) % 7 || 7, hour = now.getTime() + 3600e3;
    return [["In an hour", hour], now.getHours() < 17 && ["This evening", at(0, 19)], ["Tomorrow", at(1, 9)], monday > 1 && ["Next week", at(monday, 9)]]
      .filter(Boolean).map(([label, time]) => ({ label, at: time, when: botSnoozeEnd(time).replace(/^tomorrow, /, "") }));
  }
  // The row's menu (phone.js openRowMenu): what it offers for this chat, each { icon, label, run } or
  // { icon, label, more: [...] }.
  globalThis.__botRowMarks = (id) => {
    const c = inboxTarget(id), line = inboxLine(c);
    if (!botCanMark(c)) return [];
    const snooze = { icon: inboxIcon("snooze"), label: "Snooze", more: botSnoozeTimes().map((t) => ({ label: t.label, when: t.when, run: () => botSetAside(c, "snoozed", t.at) })) };
    if (line.snoozed || line.done) return [{ icon: inboxIcon("back"), label: "Back to chats", run: () => botMarkChat(c, "") }, ...(line.done ? [] : [{ icon: inboxIcon("done"), label: "Done", run: () => botSetAside(c, "done") }])];
    const run = botDotOf(c) === "run";
    return [...(run ? [] : [{ icon: inboxIcon("done"), label: "Done", run: () => botSetAside(c, "done") }]), snooze];
  };
  // On a computer the two stand at the end of the row under the mouse (botPaintRows).
  function botRowSigns(row, c) {
    if (!document.body.classList.contains("lizard-desk") || c.incognito) return;
    const signs = el("span", "bot-row-signs");
    const sign = (name, label, run) => {
      const b = el("button");
      b.type = "button";
      b.title = label;
      b.setAttribute("aria-label", label);
      b.innerHTML = inboxIcon(name);
      for (const type of ["pointerdown", "mousedown"]) b.addEventListener(type, (e) => e.stopPropagation());
      b.onclick = (e) => { e.stopPropagation(); run(e); };
      signs.append(b);
    };
    const line = inboxLine(c);
    if (line?.done || line?.snoozed > Date.now()) sign("back", "Back to chats", () => botMarkChat(c, ""));
    else {
      sign("snooze", "Snooze", (e) => globalThis.__botRowMenu?.(row, e, "Snooze"));
      sign("done", "Done", () => botSetAside(c, "done"));
    }
    row.append(signs);
  }
  // When a snoozed chat comes back, in the list of the snoozed ones, and when one that waits for
  // its plan goes on. An eye: it looks after its pull request.
  function botRowUntil(row, c) {
    const line = inboxLine(c), until = line?.snoozed > Date.now() ? line.snoozed : line?.limit?.at;
    if (!until) {
      if (!line?.watch) return;
      const eye = el("span", "bot-row-until bot-row-watch");
      eye.title = "Looks after #" + line.watch.number;
      eye.innerHTML = inboxIcon("watch");
      row.querySelector(".chat-menu-row-title")?.after(eye);
      return;
    }
    const plan = until !== line.snoozed, time = el("span", "bot-row-until", plan ? botLimitsReset(line.limit.until / 1000) : botSnoozeEnd(until));
    if (plan) { time.title = "Continues " + botStopWhen(line.limit.until); time.prepend(el("span", "bot-row-clock")); time.firstChild.innerHTML = inboxIcon("snooze"); }
    row.querySelector(".chat-menu-row-title")?.after(time);
  }
  const botRowStamp = (c) => { const line = inboxLine(c); return [botCanMark(c), line?.done, line?.snoozed, line?.limit?.at, line?.watch?.number]; };
  // Opened, so its return is no news any more. Each app hears it.
  window.addEventListener("rk-chat-view", () => {
    const c = chats.get(window.RKChat?.getVisibleChatId?.());
    if (c && !globalThis.__botHidden?.() && !document.body.dataset.page && inboxLine(c)?.back && botCanMark(c)) globalThis.__botMarkChat(c.sessionId, "");
  });
  // A snooze ends while the list is open: the host says so, and this covers a line that is down.
  setInterval(() => { if (!document.hidden) botRegroup(); }, 30000);
  // Every chat's name, for the search: one put aside has no row.
  globalThis.__botChatTitles = () => chatMenuEntries().filter((r) => !r.chat?.incognito).map((r) => ({ id: (r.chat || r.item).id, title: r.title }));
