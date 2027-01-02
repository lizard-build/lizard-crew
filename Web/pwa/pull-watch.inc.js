  // ---- a chat that looks after its pull request (docs/pull-watch.md) -----------------------------
  // build.sh puts this into Studio's chat.js, inside its scope. A switch under the pull request in the
  // panel (bar.inc.js botPullDraw). While it is on, the host looks at GitHub (host/src/pull_watch.rs)
  // and gives the chat a prompt when checks fail, someone reviews it or it conflicts. Which pull
  // request it is stands in the chat's line of the list: `watch: { repo, number }`.
  const botWatchOf = (chat) => inboxLine(chat)?.watch || null;
  const botWatchRepo = (p) => /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(p?.url || "")?.[1];
  const botWatchMay = (chat, p) => !!globalThis.__botSupports?.("watch") && !!inboxLine(chat) && !chat.incognito && !chat.sessionObserver && !botEnded(p) && !!botWatchRepo(p);
  let botWatchBox = null;
  function botWatchRow(chat, p) {
    if (!botWatchMay(chat, p)) return null;
    if (!botWatchBox) {
      const r = botWatchBox = botPullRow("button", "bot-pull-watch");
      r.node.type = "button";
      r.node.setAttribute("role", "switch");
      r.mark.innerHTML = inboxIcon("watch");
      r.name.textContent = "Auto-fix checks and reviews";
      r.knob = el("span", "settings-switch");
      r.knob.append(el("span", "settings-switch-knob"));
      r.side.append(r.knob);
      r.node.addEventListener("click", () => {
        const now = chats.get(activeId), pull = now && botPullOf(now);
        if (!pull || !botWatchMay(now, pull)) return;
        globalThis.__botWatch?.(now.sessionId, botWatchOf(now)?.number === pull.number ? null : { repo: botWatchRepo(pull), number: pull.number });
        botWatchDraw(now);
      });
    }
    const on = botWatchOf(chat)?.number === p.number;
    botWatchBox.node.setAttribute("aria-checked", String(on));
    botWatchBox.knob.classList.toggle("on", on);
    botWatchBox.node.title = `When a check fails, someone reviews it or it conflicts with ${p.base}, this chat goes on by itself, also with the app closed`;
    return botWatchBox.node;
  }
  // The list said something new about the chat on screen.
  function botWatchDraw(chat) {
    if (chat?.tasksDrawerOpen && chat.tasksView !== "transcript" && botPullOf(chat)) renderTasksDrawer(chat);
  }
