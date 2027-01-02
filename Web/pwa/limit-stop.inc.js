  // ---- a chat that stopped at its plan's limit (docs/limits.md) ----------------------------------
  // build.sh puts this into Studio's chat.js, inside its scope. The host marks such a chat (`limit`
  // in its line of the list: { agent, window, until, at }, host/src/limit_stop.rs), so every app
  // shows the same card at the end of it, also after a reload: the chat goes on by itself once the
  // limit is over (`at`), or now with another account (`next`, docs/accounts.md) or another agent that
  // has something left of its plan.
  function botStopOf(chat) {
    const limit = chat?.sessionId && !chat.incognito && inboxLine(chat)?.limit;
    return limit && globalThis.__botSupports?.("later") && limit.agent === chat.harness && !chat.turnRunning && !chat.sessionObserver ? limit : null;
  }
  // "5-hour limit". Claude names it; of the others it is the window that is used up.
  function botStopName(limit) {
    if (BOT_LIMITS[limit.window]) return BOT_LIMITS[limit.window];
    const out = (botLimits.agents.find((a) => a.agent === limit.agent)?.windows || []).filter((w) => w.pct >= 100).sort((a, b) => (b.resetsAt || 0) - (a.resetsAt || 0))[0];
    return out ? describeWindow(out.mins).toLowerCase() : "usage limit";
  }
  // "at 14:30", "on Mon 10:00", "on Jan 30".
  const botStopWhen = (until) => { const t = botLimitsReset(until / 1000); return (/^\d/.test(t) ? "at " : "on ") + t; };
  // The agent to go on with: signed in, and the most left of its plan.
  function botStopOther(chat) {
    if (!botOverMay(chat)) return null;
    const used = (id) => { const w = botLimitsView().agents.find((a) => a.agent === id)?.windows; return w?.length ? Math.max(...w.map((x) => x.pct)) : 50; };
    return botOverOthers(chat).map((h) => ({ h, used: used(h.id) })).filter((o) => o.used < 100).sort((a, b) => a.used - b.used)[0]?.h || null;
  }

  function botStopPaint(chat) {
    if (!chat?.messagesEl) return;
    let limit = botStopOf(chat);
    // The host goes on with the next account (`with`): most often before anyone could read it here.
    const soon = limit?.with ? limit.at + 2000 - Date.now() : 0;
    if (soon > 0) limit = null;
    const other = limit && botStopOther(chat), over = !limit?.with && limit?.until <= Date.now();
    const stamp = limit ? JSON.stringify([limit, botStopName(limit), other?.id, over]) : "", old = chat.botStopCard;
    clearTimeout(chat.botStopTimer);
    if (limit?.until && !over) chat.botStopTimer = setTimeout(() => botStopPaint(chat), Math.min(limit.until - Date.now() + 500, 864e5));
    if (!limit) { botStopGone(chat); if (soon > 0) chat.botStopTimer = setTimeout(() => botStopPaint(chat), soon + 50); return; }
    // The page of the chat may have come in since: under the card, and with the agent's own words.
    if (old?.isConnected && botRowBy(old, "nextElementSibling")) old.remove();
    botStopSaid(chat, true);
    if (old?.isConnected && old.dataset.stamp === stamp) return;
    const name = botStopName(limit), who = botNameOf(chat), model = /_(opus|sonnet)$/.test(limit.window || "");
    const acts = [];
    if (limit.at) acts.push(["Cancel", () => botStopLater(chat, false)]);
    else if (over) acts.push(["Continue", () => botStopSay(chat)]);
    else {
      if (model) acts.push(["Switch model", () => { if (chat.id === activeId && !menuIsOpen(els.modelMenu)) toggleModelMenu(); }]);
      if (limit.next) acts.push(["Continue with " + limit.next.name, () => botStopAccount(chat, limit.next)]);
      if (limit.until) acts.push(["Continue " + botStopWhen(limit.until), () => botStopLater(chat, true)]);
    }
    if (other && !over) acts.push(["Continue with " + other.label, () => botStopSwitch(chat, other.id)]);
    const card = botTrouble(limit.with ? { icon: "history", title: `Continues with ${limit.next?.name || "the next account"}`, text: `The plan of the last account has nothing left.` }
      : limit.at ? { icon: "history", title: "Continues " + botStopWhen(limit.at), text: `${who} can work again then. You can close the app.` }
      : over ? { icon: "history", title: `The ${name} is over`, text: "" }
      : { icon: "history", title: `You reached the ${name}`, text: limit.until ? `It resets ${botStopWhen(limit.until)}.` : "" });
    card.classList.add("bot-stop");
    card.classList.toggle("bot-many", acts.length > 2);
    card.dataset.stamp = stamp;
    if (acts.length) {
      const row = el("div", "bot-stop-acts");
      for (const [label, run] of acts) {
        const b = el("button", "bot-btn", label);
        b.type = "button";
        b.addEventListener("click", run);
        row.append(b);
      }
      card.append(row);
    }
    chat.botLimitCard?.remove();
    chat.botLimitCard = null;
    if (old?.isConnected) old.replaceWith(card);
    else append(chat, card);
    chat.botStopCard = card;
  }
  function botStopGone(chat) {
    clearTimeout(chat.botStopTimer);
    chat.botStopCard?.remove();
    chat.botStopCard = null;
    botStopSaid(chat, false);
  }
  // What the agent itself said of it, right above the card: once is enough.
  const BOT_STOP_WORDS = /usage limit|(?:hit|reached) your\b[^\n]*limit/i;
  function botStopSaid(chat, hide) {
    if (!hide) { for (const row of chat.messagesEl.querySelectorAll(":scope > .bot-stop-said")) row.classList.remove("bot-stop-said"); return; }
    for (const row of [...chat.messagesEl.children].filter((n) => n.matches(".msg, .sys-note")).slice(-3)) {
      const limit = row.matches(".sys-note") ? BOT_STOP_WORDS.test(row.textContent) : row.querySelector(".bot-trouble[data-limit]") && !row.querySelector(".tool-card, .tool-group");
      if (limit) row.classList.add("bot-stop-said");
    }
  }

  function botStopLater(chat, on) {
    globalThis.__botLater?.(chat.sessionId, on);
    botStopPaint(chat);
    botRegroup();
  }
  function botStopAccount(chat, next) {
    globalThis.__botGoOnWith?.(chat.sessionId, next);
    botStopPaint(chat);
    botRegroup();
  }
  function botStopSay(chat) {
    if (chat.turnRunning || !connected || !hostReady || chat.sessionFailure) return;
    botStopGone(chat);
    deliverPrompt(chat, "Continue", { entry: { text: "Continue", contexts: [], attachments: [] } });
  }
  function botStopSwitch(chat, id) {
    if (chat.turnRunning || !connected || !hostReady) return;
    if (inboxLine(chat)?.limit?.at) globalThis.__botLater?.(chat.sessionId, false);
    botChooseHarness(chat, id);
    if (botOverWaits(chat)) botStopSay(chat);
  }
  window.addEventListener("rk-chat-view", () => botStopPaint(chats.get(activeId)));
