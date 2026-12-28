/* R3-M0 DOM-free probe: uses only public standard props / injected services. */
window.__ModuleLoader__.load({
  id: "@local/dsh-r3m0-probe",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const hh = (...args) => { try { return h(...args); } catch (e) { return null; } };
    const NS = "r3m0.probe";
    const TYPE_ID = "r3m0-probe.type";
    const KIND = "r3m0-probe";

    const diag = {
      at: new Date().toISOString(),
      moduleLoaded: true,
      renders: 0,
      windows: [],
      renderSamples: [],
      propsSeen: {},
      actions: {},
      errors: [],
    };
    window.__R3M0__ = diag;

    function jsonSafe(value) {
      const seen = new WeakSet();
      return JSON.stringify(value, (key, val) => {
        if (typeof val === "function") return "[function " + (val.name || "") + "]";
        if (val && typeof val === "object") {
          if (seen.has(val)) return "[circular]";
          seen.add(val);
        }
        return val;
      });
    }
    function summarizeEntry(entry) {
      try {
        const event = entry.event || {};
        return {
          entryType: entry.type,
          eventType: event.type,
          seq: event.seq,
          time: event.time,
          dataKeys: event.data && typeof event.data === "object" ? Object.keys(event.data) : [],
          data: event.type === "user/message" || event.type === "assistant/message" || event.type === "turn/end" ? event.data : undefined,
        };
      } catch (e) { return { error: String(e) }; }
    }
    function summarizeWindow(w) {
      let entries = [];
      try { entries = [...w.entries]; } catch (e) { return { error: String(e) }; }
      const types = {};
      for (const e of entries) { const t = e.type + ":" + (e.event && e.event.type); types[t] = (types[t] || 0) + 1; }
      return {
        hasMore: w.hasMore,
        revision: w.revision,
        changeKind: w.change && w.change.kind,
        entryCount: entries.length,
        types,
        tail: entries.slice(-8).map(summarizeEntry),
      };
    }

    let latest = { inputActions: undefined, sessionId: undefined, t: undefined, theme: undefined, useSession: undefined, sessionSnap: undefined };
    let bindingSub = null;
    let bindingSessionId = null;
    let subscribed = false;

    function recordWindow(tag) {
      try {
        const sid = latest.sessionId;
        const b = sid ? ctxRef && ctxRef.sessions && ctxRef.sessions.binding(sid) : undefined;
        if (!b) { diag.windows.push({ tag, at: Date.now(), binding: false, sessionId: sid }); return; }
        diag.windows.push({ tag, at: Date.now(), binding: true, sessionId: sid, bindingSessionId: b.sessionId, snapshot: summarizeWindow(b.eventSource.getSnapshot()), hasGetSnapshot: typeof b.eventSource.getSnapshot === "function", hasSubscribe: typeof b.eventSource.subscribe === "function" });
        if (diag.windows.length > 60) diag.windows.splice(0, diag.windows.length - 60);
      } catch (e) { diag.errors.push("recordWindow: " + String(e)); }
    }

    let ctxRef = null;

    function ensureSubscription() {
      try {
        const sid = latest.sessionId;
        if (!sid || !ctxRef || !ctxRef.sessions) return;
        const b = ctxRef.sessions.binding(sid);
        if (!b) return;
        if (subscribed && bindingSessionId === sid) return;
        if (bindingSub) { try { bindingSub(); } catch (e) { /* ignore */ } bindingSub = null; }
        bindingSessionId = sid;
        subscribed = true;
        diag.subscribeInfo = {
          sessionId: sid,
          bindingSessionId: b.sessionId,
          sameId: b.sessionId === sid,
          hasGetSnapshot: typeof b.eventSource.getSnapshot === "function",
          hasSubscribe: typeof b.eventSource.subscribe === "function",
          initial: summarizeWindow(b.eventSource.getSnapshot()),
        };
        bindingSub = b.eventSource.subscribe(() => {
          try {
            const snap = summarizeWindow(b.eventSource.getSnapshot());
            diag.windows.push({ tag: "subscribe", at: Date.now(), sessionId: sid, snapshot: snap });
            if (diag.windows.length > 60) diag.windows.splice(0, diag.windows.length - 60);
          } catch (e) { diag.errors.push("subscribe: " + String(e)); }
        });
        diag.unsubscribeIsFunction = typeof bindingSub === "function";
        recordWindow("after-subscribe");
      } catch (e) { diag.errors.push("ensureSubscription: " + String(e)); }
    }

    function ProbeTab(props) {
      const p = props || {};
      diag.renders += 1;
      for (const k of Object.keys(p)) { if (!(k in diag.propsSeen)) diag.propsSeen[k] = typeof p[k]; }
      let themeScheme = null;
      let themeActive = null;
      try {
        if (typeof p.useTheme === "function") {
          themeScheme = p.useTheme((s) => s.active.colorScheme);
          themeActive = p.useTheme((s) => s.active);
        }
      } catch (e) { diag.errors.push("useTheme: " + String(e)); }
      let sessionSnap = null;
      let running;
      try {
        if (typeof p.useSession === "function") {
          sessionSnap = p.useSession((s) => s);
          running = sessionSnap && sessionSnap.running;
        }
      } catch (e) { diag.errors.push("useSession: " + String(e)); }
      let inputState = null;
      try {
        if (typeof p.useInput === "function") inputState = p.useInput((s) => s);
      } catch (e) { diag.errors.push("useInput: " + String(e)); }
      let tProbe = null; let tTitle = null;
      try {
        if (typeof p.t === "function") { tProbe = p.t("probe"); tTitle = p.t("title"); }
      } catch (e) { diag.errors.push("t: " + String(e)); }

      latest = {
        inputActions: p.inputActions,
        sessionId: p.sessionId,
        t: p.t,
        theme: themeScheme,
        useSession: p.useSession,
        sessionSnap,
        props: p,
      };
      diag.latest = {
        sessionId: p.sessionId,
        themeScheme,
        themeActive: themeActive ? { id: themeActive.id, colorScheme: themeActive.colorScheme, keys: Object.keys(themeActive) } : null,
        tProbe, tTitle,
        inputActionsKeys: p.inputActions && typeof p.inputActions === "object" ? Object.keys(p.inputActions) : null,
        inputActionsFns: p.inputActions ? Object.fromEntries(Object.keys(p.inputActions).map((k) => [k, typeof p.inputActions[k]])) : null,
        hasUseTheme: typeof p.useTheme === "function",
        hasT: typeof p.t === "function",
        hasUseSession: typeof p.useSession === "function",
        hasUseConversation: typeof p.useConversation === "function",
        hasUseInput: typeof p.useInput === "function",
        hasUseProjection: typeof p.useProjection === "function",
        hasUseAccess: typeof p.useAccess === "function",
        sessionRunning: running,
        sessionSnapshotKeys: sessionSnap && typeof sessionSnap === "object" ? Object.keys(sessionSnap) : null,
        hasUseInput: typeof p.useInput === "function",
        inputDraft: inputState && typeof inputState.draft === "string" ? inputState.draft : null,
        inputPhase: inputState ? inputState.phase : null,
        inputStateKeys: inputState && typeof inputState === "object" ? Object.keys(inputState) : null,
      };
      if (diag.renderSamples.length < 30) {
        diag.renderSamples.push({ at: Date.now(), sessionId: p.sessionId, themeScheme, tProbe, inputActionsKeys: p.inputActions ? Object.keys(p.inputActions) : null });
      }

      React.useEffect(() => {
        recordWindow("render-effect");
        const timer = setInterval(() => {
          recordWindow("poll");
          ensureSubscription();
        }, 500);
        return () => {
          clearInterval(timer);
          if (bindingSub) { try { bindingSub(); } catch (e) { /* ignore */ } bindingSub = null; subscribed = false; bindingSessionId = null; }
        };
      }, [p.sessionId]);

      return hh("div", { "data-r3m0-probe": "root", "data-r3m0-session": p.sessionId || "", "data-r3m0-theme": themeScheme || "", style: { padding: "12px", font: "12px/1.6 ui-monospace, monospace", color: "inherit" } },
        hh("div", { "data-r3m0-probe": "title", style: { fontWeight: 700, fontSize: "13px", marginBottom: "6px" } }, "R3-M0 探针 · " + (tTitle || "NO_T")),
        hh("div", { "data-r3m0-probe": "version" }, "module=" + (typeof window.__DSH_VERSION__ === "string" ? window.__DSH_VERSION__ : "n/a") + " react=" + (React.version || "n/a")),
        hh("div", { "data-r3m0-probe": "theme" }, "useTheme.colorScheme=" + String(themeScheme)),
        hh("div", { "data-r3m0-probe": "locale" }, "t('probe')=" + String(tProbe) + " / t('title')=" + String(tTitle)),
        hh("div", { "data-r3m0-probe": "session" }, "sessionId=" + String(p.sessionId)),
        hh("div", { "data-r3m0-probe": "input" }, "inputActions=" + String(p.inputActions && typeof p.inputActions === "object" ? Object.keys(p.inputActions).join(",") : "missing")),
        hh("div", { "data-r3m0-probe": "props" }, "props=" + Object.keys(p).join(",")),
      );
    }

    return {
      name: "r3m0-probe",
      inject: ["slots", "sidebarRightTabs", "sidebarRight", "sessions", "theme", "locale"],
      apply(ctx) {
        ctxRef = ctx;
        diag.ctxServices = {
          sessions: !!(ctx.sessions && typeof ctx.sessions.binding === "function"),
          theme: !!(ctx.theme && typeof ctx.theme.setTheme === "function"),
          locale: !!(ctx.locale && typeof ctx.locale.register === "function"),
          slots: !!ctx.slots,
          sidebarRight: !!(ctx.sidebarRight && typeof ctx.sidebarRight.openTab === "function"),
          sidebarRightTabs: !!(ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === "function"),
        };
        diag.localeSnapshot = (() => { try { const s = ctx.locale.getSnapshot(); return { active: s.active, revision: s.revision, locales: s.locales && s.locales.map((x) => x.id) }; } catch (e) { return String(e); } })();
        diag.themeSnapshot = (() => { try { const s = ctx.theme.getTheme(); return { preference: s.preference, active: s.active && s.active.id, colorScheme: s.active && s.active.colorScheme, revision: s.revision }; } catch (e) { return String(e); } })();

        diag.actions = {
          setDraft(text) { try { const a = latest.inputActions; if (!a) return { ok: false, error: "no inputActions" }; a.setDraft(String(text)); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
          capture() { try { const a = latest.inputActions; if (!a) return { ok: false, error: "no inputActions" }; const span = a.captureInsertion(); return { ok: true, span, spanKeys: span && Object.keys(span) }; } catch (e) { return { ok: false, error: String(e) }; } },
          insert(text, span) { try { const a = latest.inputActions; if (!a) return { ok: false, error: "no inputActions" }; return { ok: true, result: a.insertText(String(text), span) }; } catch (e) { return { ok: false, error: String(e) }; } },
          insertQuote(text, summary) { try { const a = latest.inputActions; if (!a) return { ok: false, error: "no inputActions" }; return { ok: true, result: a.insertQuote(String(text), summary) }; } catch (e) { return { ok: false, error: String(e) }; } },
          submit() { try { const a = latest.inputActions; if (!a) return { ok: false, error: "no inputActions" }; a.submit(); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
          setTheme(id) { try { ctx.theme.setTheme(String(id)); return { ok: true, snapshot: ctx.theme.getTheme().active }; } catch (e) { return { ok: false, error: String(e) }; } },
          setLocale(id) { try { ctx.locale.setLocale(String(id)); return { ok: true, snapshot: ctx.locale.getSnapshot().active }; } catch (e) { return { ok: false, error: String(e) }; } },
          getInputSnapshot() { try { const s = latest.props && latest.props.useInput ? null : null; return null; } catch (e) { return String(e); } },
          bindingSnapshot() {
            try {
              const sid = latest.sessionId;
              const b = sid && ctx.sessions.binding(sid);
              if (!b) return { binding: false, sessionId: sid };
              return { binding: true, sessionId: sid, bindingSessionId: b.sessionId, hasGetSnapshot: typeof b.eventSource.getSnapshot === "function", hasSubscribe: typeof b.eventSource.subscribe === "function", snapshot: summarizeWindow(b.eventSource.getSnapshot()) };
            } catch (e) { return { binding: false, error: String(e) }; }
          },
          readInput() { return { sessionId: latest.sessionId, theme: latest.theme, t: latest.t ? latest.t("probe") : null }; },
          captureAndHold() { try { const a = latest.inputActions; const span = a.captureInsertion(); diag.heldSpan = span; return { ok: true, span }; } catch (e) { return { ok: false, error: String(e) }; } },
        };
        diag.timeouts = [];

        ctx.effect(() => ctx.locale.register(NS, {
          zh: { title: "R3-M0 探针", probe: "探针文案-中文" },
          en: { title: "R3-M0 Probe", probe: "probe-copy-en" },
        }), "r3m0-probe: dictionaries");

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: KIND,
          title: () => "R3-M0",
          guide: [{ id: "r3m0", order: 0, title: () => "R3-M0", description: () => "DOM-free API probe" }],
        }), "r3m0-probe: tab type");

        ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register(
          { name: "sidebar.right.pane.tab", key: TYPE_ID, locale: NS },
          ProbeTab,
        )), "r3m0-probe: body");

        ctx.effect(() => {
          let stopped = false;
          const tick = () => {
            if (stopped) return;
            try {
              const sb = ctx.sidebarRight;
              const sid = sb && sb.mounted && typeof sb.mounted.getSnapshot === "function" ? sb.mounted.getSnapshot() : undefined;
              if (sid) { sb.openTab(KIND); diag.autoOpened = true; }
            } catch (e) { diag.errors.push("auto-open: " + String(e)); }
          };
          const timer = setInterval(tick, 500);
          tick();
          return () => { stopped = true; clearInterval(timer); };
        }, "r3m0-probe: auto-open");
      },
    };
  },
});
