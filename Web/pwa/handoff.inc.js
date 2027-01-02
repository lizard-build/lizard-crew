  // ---- Lizard Crew: another agent in the same chat (Web/pwa/handoff.inc.js) --------------------
  // build.sh puts this into Studio's chat.js, inside its scope. Studio opened a new, empty chat for
  // another agent. Here the chat stays: the pick only changes who gets the next message, and until
  // that goes out the old agent's conversation is untouched (pick it again, and nothing happened).
  // With that message the chat leaves its conversation: the host hands the new agent the first
  // task and the last messages (host/src/handoff.rs, docs/handoff.md), and the older conversation
  // stays above, read through the host by a cursor of its own (`earlier`).
  //
  // chat.botFrom, while the chat is between the two: { agent, sessionId, cwd, name, face, model,
  // effort, mode } of the one it leaves; `gone`: that one is closed; `sent`: the message is out.
  // chat.sessionId stays the old conversation's until the new one has an id.
  const botOverHost = () => !!globalThis.__botSupports?.("handoff");
  const botNameOf = (chat) => harnessLabel(botFace(chat)) || "Claude";
  const botOverWaits = (chat) => !!chat?.botFrom && !chat.botFrom.gone;
  // What goes to the old agent while the pick waits; the rest is the new one's.
  const BOT_OVER_OLD = new Set(["loadTranscript", "interrupt", "permissionResult", "chatTasks", "stopTask", "taskTranscript", "taskNews", "close", "stop", "remoteControl"]);
  function botAgentFor(chat, msg) {
    const from = chat.botFrom;
    return from && (from.gone ? msg.type === "loadTranscript" && msg.sessionId === from.sessionId : BOT_OVER_OLD.has(msg.type)) ? from.agent : chat.harness;
  }
  // Whose conversation a chat (or a past one) holds.
  const botAgentOf = (chat) => chat.botFrom && chat.botFrom.sessionId === chat.sessionId ? chat.botFrom.agent : chat.harness || "claude";

  const botOverMay = (chat) => !!chat && botOverHost() && chat.where === "cloud" && !chat.incognito && !chat.sessionObserver && !botIsBot(chat.id)
    && !chat.empty && !chatHasEmptyView(chat) && !!chat.sessionId;
  const botOverOthers = (chat) => botMenuHarnesses().filter((h) => h.id !== botFace(chat) && (h.id === "pi" ? botSideModels("pi").length : harnessReady[h.id]));
  // The model menu's last part: the other agents, in a chat that has messages (an empty one has the
  // agent button). Those that are not set up yet are in Settings.
  function botOverMenu(chat) {
    els.modelMenu.classList.toggle("bot-over-menu", botOverMay(chat));
    if (!botOverMay(chat)) return;
    const rows = el("div", "bot-over-pick");
    for (const other of botOverOthers(chat)) {
      const row = el("button", "branch-item"), mark = el("span", "branch-item-ic");
      row.type = "button";
      mark.innerHTML = HARNESS_ICON(other.id, 15);
      row.append(mark, el("span", "branch-item-name", other.label));
      row.addEventListener("click", () => { hideModelMenu(); botChooseHarness(chat, other.id); });
      rows.append(row);
    }
    if (rows.firstChild) els.modelMenu.append(el("div", "bot-over-head", "Continue with"), rows);
  }
  const botOverHint = (chat) => botOverWaits(chat) ? "Continue with " + botNameOf(chat) : "";

  // True when the chat itself goes on with the other agent. `id` is what the user picked ("pi" is a
  // Claude Code chat to the host), `harness` and `model` what runs it.
  function botHandOver(chat, id, harness, model) {
    if (!botOverMay(chat)) return false;
    if (id === botFace(chat)) return true;
    if (chat.turnRunning || chat.rewindPending) {
      const name = botNameOf(chat);
      globalThis.__botPhone?.toast(`${name} is still working.`, "info", { action: "Stop and switch", ms: 6000, run: () => {
        if (chats.get(chat.id) !== chat) return;
        if (chat.turnRunning) post({ type: "interrupt", id: chat.id });
        const since = Date.now(), then = () => {
          if (chats.get(chat.id) !== chat || Date.now() - since > 20000) return;
          if (chat.turnRunning || chat.rewindPending) return setTimeout(then, 150);
          botHandOver(chat, id, harness, model);
        };
        then();
      } });
      return true;
    }
    const was = chat.botFrom;
    if (was && !was.gone && was.face === id) botOverBack(chat);
    else {
      chat.botFrom = was ? { ...was, gone: false, sent: false, next: null, close: was.gone ? chat.harness : was.close }
        : { agent: chat.harness, sessionId: chat.sessionId, cwd: chat.cwd, name: botNameOf(chat), face: botFace(chat),
          model: chat.model, effort: chat.effort, mode: chat.mode, close: chat.harness };
      const last = lastFor(harness);
      chat.harness = harness;
      chat.model = model || last.model || defaultModelFor(harness);
      chat.effort = last.effort || (harness === "codex" || botAcp(harness) ? null : DEFAULT_EFFORT);
      chat.mode = botMode(harness, chat.mode);
      chat.slashCommands = [];
      chat.skills = [];
      chat.plugins = [];
      clampEffort(chat);
      if (harness !== DEFAULT_HARNESS) post({ type: "prewarm", agent: harness, cwd: chat.cwd || undefined });
    }
    lastHarness = chat.harness;
    // What stopped the other one (a limit, a sign-in) does not hold this one.
    chat.sessionFailure = null;
    chat.lastHostError = null;
    chat.restartPending = false;
    if (chat.loginCard) { chat.loginCard.remove(); chat.loginCard = null; }
    savePrefs();
    if (chat.id === activeId) { syncComposer(); setRunningUI(false); updateSetup(); }
    updateTabDots();
    if (chat.queue.length) dispatchNextQueued(chat);
    return true;
  }
  // The pick is taken back: the chat is as it was.
  function botOverBack(chat) {
    const from = chat.botFrom;
    if (!from || from.gone) return;
    chat.botFrom = null;
    chat.harness = from.agent;
    chat.model = from.model || chat.model;
    chat.effort = from.effort;
    chat.mode = from.mode;
    chat.slashCommands = [];
    chat.skills = [];
  }
  // /clear: nothing is handed over.
  function botOverReset(chat) {
    if (botOverWaits(chat) && chat.started) { post({ type: "close", id: chat.id, agent: chat.botFrom.close }); chat.started = false; }
    chat.botFrom = null;
  }

  // deliverPrompt's first line: the message goes out, so the old agent lets go of the chat. A
  // conversation of another ChatGPT account is left the same way (accounts.inc.js).
  function botLeaveAgent(chat) {
    const to = botOtherAccount(chat);
    if (to) chat.botFrom = { agent: chat.harness, sessionId: chat.sessionId, cwd: chat.cwd, name: botNameOf(chat), face: botFace(chat), model: chat.model, effort: chat.effort, mode: chat.mode, close: chat.harness, to };
    const from = chat.botFrom;
    if (!from || from.gone || !post({ type: "close", id: chat.id, agent: from.close })) return;
    from.gone = true;
    chat.started = false;
    botTurnOver(chat);
  }
  // The rows here belong to the conversation the chat leaves: no edit reaches them any more, and
  // the live state starts from nothing.
  function botTurnOver(chat) {
    for (const row of chat.messagesEl.children) {
      if (row.dataset.turnIndex) delete row.dataset.turnIndex;
      if (row.dataset.messageId) delete row.dataset.messageId;
      if (row.codexEdit) row.codexEdit = null;
      for (const b of row.querySelectorAll(":scope > .bubble.editable")) b.classList.remove("editable");
    }
    for (const map of [chat.permCards, chat.toolCards, chat.streamBlocks, chat.streamedMsgIds, chat.streamedText, chat.emittedToolIds, chat.agents, chat.bgTasks, chat.bgShell, chat.agentTask, chat.previews, chat.previewServer]) map?.clear();
    if (chat.messagesEl) botTasksReset(chat);
    Object.assign(chat, { turnIndexCounter: 0, toolGroup: null, currentAssistantId: null, currentAssistantBody: null, streamMsgId: null, backgroundTurnIds: null, backgroundQueueKey: null,
      codexHasSubmittedTurn: false, tabsContextSent: false, suppressEvents: false, lastEventTs: 0, usageProbe: null, botEdit: null, botRevision: null, botStale: null,
      ctxBase: 0, ctxTokens: 0, ctxWindow: null, ctxWindowModel: null, codexContextKnown: false, codexContextWindow: null, codexContextModel: null });
    if (chat.id === activeId) syncComposer();
  }
  // What the message carries for the host.
  function botOverOut(chat) {
    const from = chat.botFrom;
    return from ? { agent: from.agent, sessionId: from.sessionId, cwd: from.cwd, name: from.name, to: from.to || botNameOf(chat) } : undefined;
  }
  function botOverSent(chat) {
    const from = chat.botFrom;
    if (!from) return;
    from.sent = true;
    if (from.next) { chat.sessionId = from.next; botOverDone(chat); }
  }
  // The new agent's conversation has an id (its `init`). True while it is not the chat's yet:
  // ChatGPT opens one before the message is out.
  function botOverHeard(chat, sid) {
    const from = chat.botFrom;
    if (!from || sid === from.sessionId) return false;
    from.next = sid;
    if (!from.sent) return true;
    chat.sessionId = sid;
    botOverDone(chat);
    return false;
  }
  const botOverCursor = (from, cursor) => cursor?.kind === "earlier" ? cursor
    : { kind: "earlier", agent: from.agent, sessionId: from.sessionId, cwd: from.cwd || null, cursor: cursor || null };
  function botOverDone(chat) {
    const from = chat.botFrom;
    chat.botFrom = null;
    // The page that was still on its way is the older conversation's: it is asked for again, by name.
    // A chat begun here never asks for one: its messages are on screen, above the line.
    const top = chat.messagesEl.querySelector(":scope > .msg");
    const due = !chat.historyLoaded && !chat.botKept && (!!chat.historyRequest || chat.historyError || !top || top.classList.contains("bot-over"));
    if (chat.historyRequest) { clearTimeout(chat.historyRequest.timer); chat.historyRequest = null; }
    chat.botKept = null;
    if (chat.historyCursor || due) chat.historyCursor = botOverCursor(from, chat.historyCursor);
    Object.assign(chat, { historyLoaded: true, historyError: false });
    historyNav(chat);
    savePrefs();
  }

  // ---- the line between two agents ------------------------------------------------------------
  const botOverInfo = (content) => botHidden(content, "handoff");
  // The first line of a hidden block in a prompt.
  function botHidden(content, name) {
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "";
    const m = new RegExp("\u200b\u200b\u200b<" + name + ">(\\{[^\\n]*\\})\\n").exec(text);
    if (!m) return null;
    try { return JSON.parse(m[1]); } catch { return null; }
  }
  function botOverLine(chat, to) {
    const row = el("div", "msg bot-over");
    row.append(el("span", "", `Continued with ${to || "another agent"}`));
    append(chat, row);
    return row;
  }
  // The message before or after a row: a phone keeps other elements between them (.phone-room).
  function botRowBy(row, way) {
    do row = row?.[way]; while (row && !row.classList.contains("msg"));
    return row;
  }
  // Above the message as it goes out (deliverPrompt): once, whatever becomes of that message.
  const botOverLines = new WeakMap();
  function botOverDraw(chat, silent) {
    const from = chat.botFrom;
    if (!from || silent) return;
    const old = botOverLines.get(from), next = botRowBy(old, "nextElementSibling");
    if (old?.isConnected && next?.classList.contains("msg-user")) return;
    old?.remove();
    botOverLines.set(from, botOverLine(chat, from.to || botNameOf(chat)));
  }
  // From a prompt as the host has it (history, a replay): the line comes above its bubble.
  function botOverSeen(chat, content) {
    const info = botOverInfo(content);
    if (info) botOverLine(chat, info.to);
    else botAccountSeen(chat, content);
  }
  // Which agent wrote a page that comes in (receiveHistoryPage), and whether its turns are this
  // conversation's to edit.
  function botPageOf(chat, request) {
    const at = !request.initial && chat.historyCursor?.kind === "earlier" ? chat.historyCursor : null;
    return { harness: at ? at.agent : botAgentOf(chat), botEarlier: !!at || !!chat.botFrom?.gone };
  }
  // The first message after that line: an edit of it starts the conversation anew, and the new one
  // needs the block again.
  const botOverFirst = (row) => !!botRowBy(row, "previousElementSibling")?.matches(".bot-over:not([data-account])") || undefined;
  const botOverFirstAt = (chat, turnIndex) => botOverFirst([...chat.messagesEl.children].find((r) => r.dataset?.turnIndex === String(turnIndex)));

  // ---- the same chat on another device ----------------------------------------------------------
  // __botPromptElsewhere: the chat left its conversation there. Or the old agent got a message
  // there while a pick waited here: the chat went on with it.
  function botOverElsewhere(chat, msg) {
    const info = botOverInfo(msg.text);
    if (!info) { if (botOverWaits(chat)) { botOverBack(chat); if (chat.id === activeId) syncComposer(); } return; }
    // The list was first (botOverListed): the chat is the new conversation's already. ChatGPT opens
    // its conversation before the message goes out, so its id can be here first: without its agent.
    const heard = chat.sessionId !== info.sessionId ? chat.sessionId : null;
    // From ChatGPT to ChatGPT (another account) the agent says nothing: botTurned does.
    if (msg.turnIndex || heard && (info.agent === msg.agent ? chat.botTurned === heard : !msg.agent || msg.agent === chat.harness)) return;
    chat.botFrom = { agent: info.agent, sessionId: info.sessionId, cwd: info.cwd, name: info.name, gone: true, sent: true };
    botTakeAgent(chat, msg.agent);
    botTurnOver(chat);
    if (heard) botOverDone(chat);
  }
  function botTakeAgent(chat, agent, spec) {
    if (!agent || agent === chat.harness) return;
    chat.harness = agent;
    chat.model = spec?.model || lastFor(agent).model || defaultModelFor(agent);
    chat.effort = spec?.effort || lastFor(agent).effort || null;
    chat.mode = botMode(agent, spec?.permissionMode || chat.mode);
    chat.slashCommands = [];
    chat.skills = [];
    clampEffort(chat);
    if (chat.id === activeId) syncComposer();
  }
  // botApplyChatBook: the list says the chat's conversation is another one now (`e`: its line).
  // True when its rows have to be read again: nothing here said the agent changed.
  function botOverListed(chat, e) {
    if (chat.botFrom?.gone) { botOverDone(chat); return false; }
    botOverBack(chat);
    if (!e?.from) return false;
    botTakeAgent(chat, e.agent, e.spec);
    botTurnOver(chat);
    chat.botTurned = chat.sessionId;
    return true;
  }
  // The host's snapshot after a reconnect made the chat anew (`old`: as it was here).
  function botOverKept(old, chat, state) {
    const from = old?.botFrom;
    if (!from) return;
    if (from.gone && state.agent === old.harness && state.submitted && state.sessionId && state.sessionId !== from.sessionId) { chat.botFrom = null; return; }
    // The old agent still has it there: it did not hear that the chat left.
    if (from.gone && state.agent !== old.harness) from.gone = from.sent = false;
    chat.botFrom = from;
    chat.sessionId = from.sessionId;
    for (const key of ["harness", "model", "effort", "mode"]) chat[key] = old[key];
  }
