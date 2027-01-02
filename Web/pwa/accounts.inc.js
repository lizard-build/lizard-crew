  // ---- several accounts of one agent (docs/accounts.md) -----------------------------------------
  // build.sh puts this into Studio's chat.js, inside its scope. The host keeps the list
  // (host/src/logins.rs): one account of each agent is in use, in every chat. Here are its rows in
  // Settings → Agents, signing in to one more, and the line in a chat that went on with another one.
  let botLists = null;      // { claude: [{ id, email, plan, used, until, project }], codex, grok }; an older host has none
  let botListsAuto = true;  // a chat at its limit goes on with the next account by itself
  let botListsError = "";

  const botListOfAgent = (id) => globalThis.__botSupports?.("accounts") && botLists?.[id] || [];
  const botAccountName = (a) => a.email || (a.project ? "Account from Lizard" : "Signed in");
  function botTakeLists(msg) {
    botLists = msg.lists || null;
    botListsAuto = msg.auto !== false;
    botListsError = "";
    const own = botListOfAgent("claude");
    if (botLists) globalThis.__botClaudeOwn = own.length > 1 && own.some((a) => a.used && !a.project);
  }
  function botAccountError(msg) {
    botListsError = msg.message || "";
    if (settingsOpen() && settingsTab === "agents") renderSettings();
    else if (botListsError) globalThis.__botPhone?.toast(botListsError, "error");
  }

  // The agent's accounts in Settings, or null: one sign-in, as before.
  function botSetAccounts(id) {
    const list = botListOfAgent(id);
    if (!list.length) return null;
    const rows = list.flatMap((a) => {
      const out = a.until > Date.now(), name = botAccountName(a), side = el("span", "bot-acc-side");
      side.append(a.used ? el("span", "bot-set-value", "In use") : botSetButton("Use", () => botUseAccount(id, a)));
      if (!a.project) {
        const x = el("button", "bot-acc-x");
        x.type = "button";
        x.setAttribute("aria-label", "Remove " + name);
        x.dataset.key = "x:" + a.id;
        x.innerHTML = ICON("trash", 15);
        x.addEventListener("click", () => botAsk("account:" + a.id));
        side.append(x);
      }
      const row = botSetRow(name, { sub: [a.plan && botPlanName(a.plan), out && "No usage left until " + botLimitsReset(a.until / 1000)].filter(Boolean).join(" · "), side });
      row.classList.add("bot-acc");
      const next = a.used && list.find((b) => b !== a && !(b.until > Date.now())) || a.used && list.find((b) => b !== a);
      return [row, botSetAsk === "account:" + a.id && botSetConfirm(`Remove ${name} from this computer?` + (next ? ` Chats go on with ${botAccountName(next)}.` : a.used ? ` ${harnessLabel(id)} is signed out then.` : ""), "Remove",
        () => { post({ type: "accountRemove", agent: id, account: a.id }); renderSettings(); }, true)];
    });
    if (botListsError) rows.push(botSetRow("", { sub: el("span", "bot-set-sub bad", botListsError) }));
    return botSetGroup(list.length > 1 ? "Accounts" : "Account", ...rows, botSetRow("Add account", { key: "add-account", open: () => botAgentSignIn(id, true) }),
      list.length > 1 && botSetSwitch("Switch when a plan runs out", "Chats go on with the next account", botListsAuto, (on) => { botListsAuto = on; post({ type: "accountAuto", on }); renderSettings(); }),
      botSetSandboxes(id));
  }
  function botUseAccount(id, a) {
    if (!post({ type: "accountUse", agent: id, account: a.id })) return;
    for (const b of botLists[id]) b.used = b === a;
    renderSettings();
  }
  // The next sign-in of this page adds an account (Web/bot/worker.js reads it). Grok's card asks for a
  // key too: one more account is a sign-in.
  function botSignInToOneMore(chat) {
    globalThis.__botNewAccount = { agent: chat.harness, at: Date.now() };
    startLogin(chat);
    if (chat.harness === "grok") chat.loginCard?.querySelector(".rc-actions .login-open")?.click();
  }

  // ---- in a chat ------------------------------------------------------------------------------
  // A ChatGPT conversation is its account's (host/src/switch.rs): with another one in use the next
  // message takes the chat on in a new conversation, as with another agent (handoff.inc.js).
  const botOtherAccount = (chat) => chat?.harness === "codex" && !chat.botFrom && !chat.incognito && inboxLine(chat)?.account || "";
  // Its messages can't be edited meanwhile.
  const botAccountPaint = (chat) => chat?.messagesEl?.classList.toggle("bot-foreign", !!botOtherAccount(chat));
  window.addEventListener("rk-chat-view", () => botAccountPaint(chats.get(activeId)));
  // Claude and Grok go on in the same conversation: the host says so in the prompt.
  function botAccountSeen(chat, content) {
    const to = botHidden(content, "account")?.to;
    if (to) botOverLine(chat, to).dataset.account = "1";
  }
