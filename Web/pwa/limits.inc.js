  // ---- the plans' limits: the gauge and its panel --------------------------------------------
  // build.sh puts this into Studio's chat.js, inside its scope. The host says how much of each
  // plan is used (host/src/limits.rs): `{ type: "limits", agents: [{ agent, windows: [{ mins, pct,
  // resetsAt }] }] }`, with no windows until an agent has told them. The gauge shows the fullest
  // window of all and whose it is: over Settings on a computer, at the foot of the chat list on a
  // phone. An older host says nothing, and there is no gauge.
  const BOT_LIMITS_KEY = "botLimits";
  const BOT_PLANS = { claude: "Claude", codex: "ChatGPT", grok: "Grok" };
  // A circle open at the bottom, for the number (--arc in sections.css: how much of it is there).
  const BOT_DIAL = '<svg class="lim-arc" viewBox="0 0 100 100" aria-hidden="true">' + '<circle cx="50" cy="50" r="45.5" pathLength="100"/>'.repeat(2) + "</svg>";
  const BOT_12H = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
  const botLimits = { agents: [], heard: false, drawn: "", button: null, panel: null };

  function botLimitsHear(msg) {
    botLimits.heard = true;
    botLimitsTake(msg.agents);
    try { chrome.storage.local.set({ [BOT_LIMITS_KEY]: botLimits.agents }); } catch (_) {}
    // The usage panel over the composer has Claude's numbers from its replies; these may be newer.
    const claude = botLimits.agents.find((a) => a.agent === "claude")?.windows || [];
    const window = (mins) => { const w = claude.find((w) => w.mins === mins); return w && { utilization: w.pct / 100, resetsAt: w.resetsAt }; };
    absorbRateLimitWindows({ unifiedWindows: { five_hour: window(300), seven_day: window(10080) } });
  }
  function botLimitsTake(agents) {
    botLimits.agents = (Array.isArray(agents) ? agents : []).filter((a) => BOT_PLANS[a?.agent] && Array.isArray(a.windows));
    botLimitsPaint();
  }

  // "16:40" today, "Mon 10:00" this week, "Jan 30" later. `short`: for the gauge, only the time or the day.
  function botLimitsReset(at, short) {
    const when = new Date(Math.round(at / 60) * 60000), midnight = (d) => new Date(d).setHours(0, 0, 0, 0);
    const days = Math.round((midnight(when) - midnight(Date.now())) / 86400000);
    if (days > 6) return when.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }), day = when.toLocaleDateString("en-US", { weekday: "short" });
    if (short) return days > 0 ? day : time.replace(/\s*[AP]M$/i, "");
    return days > 0 ? day + " " + time : time;
  }
  function botLimitsView() {
    // A window past its reset no longer means anything.
    const agents = botLimits.agents.map(({ agent, windows }) => ({ agent, name: BOT_PLANS[agent],
      windows: windows.filter((w) => !w.resetsAt || w.resetsAt * 1000 > Date.now()).map((w) => ({
        name: botUseLabel(describeWindow(w.mins)).name, pct: w.pct, at: w.resetsAt || 0,
        reset: w.resetsAt ? botLimitsReset(w.resetsAt) : "", short: w.resetsAt ? botLimitsReset(w.resetsAt, true) : "" })) }));
    // The fullest. Of two that are out, the one that lasts longer.
    const top = agents.flatMap((a) => a.windows.map((w) => ({ ...w, agent: a.agent, who: a.name }))).sort((a, b) => b.pct - a.pct || b.at - a.at)[0];
    return { agents, top: top || null };
  }

  function botLimitsPaint() {
    const view = botLimitsView(), { agents, top } = view, drawn = JSON.stringify(view);
    if (botLimits.drawn === drawn) return;
    botLimits.drawn = drawn;
    if (!agents.length) {
      if (botLimits.button) { closeMenu(botLimits.panel); botLimits.button.hidden = true; }
      return;
    }
    const { button, panel } = botLimits.button ? botLimits : botLimitsMake();
    button.hidden = false;
    const out = top?.pct >= 100 && top.short, tone = top ? botUseTone(top.pct) : "";
    const tip = !top ? "Limits" : `${top.who}, ${top.name}: ${top.pct}%` + (out ? ", resets " + top.reset : "");
    const [dial, number, label] = button.children;
    button.setAttribute("aria-label", tip);
    dial.innerHTML = BOT_DIAL + HARNESS_ICON(top?.agent || agents[0].agent, 13);
    dial.style.setProperty("--used", Math.min(1, (top?.pct || 0) / 100));
    dial.firstChild.lastChild.style.display = top?.pct ? "" : "none";
    button.dataset.tone = tone;
    number.textContent = !top ? "–" : out ? top.short : top.pct + "%";
    label.textContent = tip;
    panel.querySelectorAll(".lim-agent").forEach((n) => n.remove());
    for (const a of agents) {
      const box = el("div", "lim-agent");
      (a.windows.length ? a.windows : [null]).forEach((w, i) => {
        const row = el("div", "lim-row"), who = el("span", "lim-who"), bar = botUseBar(w ? a.name + ", " + w.name : a.name);
        if (!i) { who.innerHTML = HARNESS_ICON(a.agent, 14); who.append(a.name); }
        botUseFill(bar, w?.pct);
        row.append(who, el("span", "", w?.name || ""), bar, el("b", w ? botUseTone(w.pct) : "", w ? w.pct + "%" : "–"), el("small", "", w?.reset || ""));
        box.appendChild(row);
      });
      panel.appendChild(box);
    }
  }

  function botLimitsMake() {
    const button = el("button", "lim-gauge"), panel = el("section", "lim-panel hidden");
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    button.append(el("em"), el("b"), el("span"));
    button.lastChild.setAttribute("aria-hidden", "true");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Limits");
    panel.classList.toggle("lim-12h", !!BOT_12H);
    const head = el("div", "lim-head");
    head.append(el("h2", "", "Limits used"), el("small", "", "Resets"));
    panel.appendChild(head);
    button.onclick = () => {
      if (menuIsOpen(panel)) return closeMenu(panel);
      // Newer numbers come while it is open.
      if (botLimits.heard && connected) post({ type: "limits" });
      button.setAttribute("aria-expanded", "true");
      openMenu(panel);
    };
    registerMenu(panel, () => button.setAttribute("aria-expanded", "false"));
    document.addEventListener("pointerdown", (e) => { if (!panel.contains(e.target) && !button.contains(e.target)) closeMenu(panel); }, true);
    addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !menuIsOpen(panel)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu(panel);
    }, true);
    if (document.body.classList.contains("lizard-phone")) document.querySelector(".chat-menu-foot").append(button);
    else botRail.querySelector('[data-go="settings"]').before(button);
    document.body.appendChild(panel);
    return Object.assign(botLimits, { button, panel });
  }

  // The last numbers, until the host is there.
  function botLimitsStart() {
    try { chrome.storage.local.get([BOT_LIMITS_KEY], (r) => { if (!botLimits.heard) botLimitsTake(r?.[BOT_LIMITS_KEY]); }); } catch (_) {}
    setInterval(botLimitsPaint, 60000);
  }

