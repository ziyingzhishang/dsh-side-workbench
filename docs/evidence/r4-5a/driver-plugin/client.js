/* R3-2 真机驱动器：只用公开标准 props / ctx 服务；自身不自动打开，避免与 workbench 抢占右侧栏。 */
window.__ModuleLoader__.load({
  id: "@local/dsh-r45a-driver",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const DRV_KIND = "r45a-driver";
    const DRV_ID = "@local/dsh-r45a-driver/tab";
    const held = { inputActions: null };
    const diag = {
      moduleLoaded: true,
      renders: 0,
      latest: null,
      ctxServices: {},
      errors: [],
      mountSeq: [],
    };
    function jsonSafe(value) {
      return JSON.stringify(value, (key, val) => {
        if (typeof val === "function") return "[function]";
        return val;
      });
    }
    function contentText(content) {
      if (typeof content === "string") return content;
      if (!Array.isArray(content)) return "";
      return content.map((b) => (typeof b === "string" ? b : (b && b.type === "text" && typeof b.text === "string" ? b.text : ""))).filter(Boolean).join("\n");
    }
    function pickInput(snapshot) {
      if (!snapshot || typeof snapshot !== "object") return null;
      const out = { keys: Object.keys(snapshot) };
      try {
        if (typeof snapshot.draft === "string") out.draft = snapshot.draft;
        if (typeof snapshot.draftRev === "number") out.draftRev = snapshot.draftRev;
        if (typeof snapshot.phase === "string") out.phase = snapshot.phase;
        if (Array.isArray(snapshot.queue)) out.queue = snapshot.queue.length;
        if (Array.isArray(snapshot.attachmentIds)) out.attachmentIds = snapshot.attachmentIds.length;
        if (Array.isArray(snapshot.attachments)) out.attachments = snapshot.attachments.length;
      } catch (error) { out.error = String(error); }
      return out;
    }
    function DriverTab(props) {
      const p = props || {};
      diag.renders += 1;
      diag.mountSeq.push({ at: Date.now(), sessionId: p.sessionId || null });
      if (p.inputActions && typeof p.inputActions === "object") held.inputActions = p.inputActions;
      let themeScheme = null;
      let input = null;
      let tProbe = null;
      try { if (typeof p.useTheme === "function") themeScheme = p.useTheme((s) => s && s.active && s.active.colorScheme) || null; } catch (e) { diag.errors.push("useTheme: " + String(e)); }
      try { if (typeof p.useInput === "function") input = pickInput(p.useInput((s) => s)); } catch (e) { diag.errors.push("useInput: " + String(e)); }
      try { if (typeof p.t === "function") tProbe = p.t("brand"); } catch (e) { diag.errors.push("t: " + String(e)); }
      diag.latest = {
        sessionId: p.sessionId || null,
        propsKeys: Object.keys(p),
        inputActionsFns: p.inputActions ? Object.fromEntries(Object.keys(p.inputActions).map((k) => [k, typeof p.inputActions[k]])) : null,
        hasUseInput: typeof p.useInput === "function",
        themeScheme,
        input,
        tProbe,
        at: Date.now(),
      };
      return h("div", { "data-r45a-driver": "root" },
        h("div", { "data-r45a-driver": "session" }, "sessionId=" + String(p.sessionId || "")),
        h("div", { "data-r45a-driver": "theme" }, "scheme=" + String(themeScheme)),
        h("div", { "data-r45a-driver": "input" }, "draft=" + String(input && input.draft || "").slice(0, 40))
      );
    }
    return {
      name: "r45a-driver",
      inject: ["slots", "sidebarRightTabs", "sidebarRight", "sessions", "theme", "locale"],
      apply(ctx) {
        diag.ctxServices = {
          sessions: !!(ctx.sessions && typeof ctx.sessions.binding === "function"),
          theme: !!(ctx.theme && typeof ctx.theme.setTheme === "function"),
          locale: !!(ctx.locale && typeof ctx.locale.setLocale === "function"),
          slots: !!ctx.slots,
          sidebarRight: !!(ctx.sidebarRight && typeof ctx.sidebarRight.openTab === "function"),
          sidebarRightTabs: !!(ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === "function"),
        };
        function snap() {
          return {
            diag,
            theme: (() => { try { const s = ctx.theme.getTheme(); return { active: s.active && s.active.id, colorScheme: s.active && s.active.colorScheme, preference: s.preference, revision: s.revision }; } catch (e) { return { error: String(e) }; } })(),
            locale: (() => { try { const s = ctx.locale.getSnapshot(); return { active: s.active, revision: s.revision }; } catch (e) { return { error: String(e) }; } })(),
          };
        }
        window.__R45A_DRIVER__ = {
          actions: {
            setTheme(id) { try { ctx.theme.setTheme(String(id)); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
            setLocale(id) { try { ctx.locale.setLocale(String(id)); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
            openDriver() { try { ctx.sidebarRight.openTab(DRV_KIND); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
            openWorkbench() { try { ctx.sidebarRight.openTab("workbench"); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
            openFiles() { try { ctx.sidebarRight.openTab("files"); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
            setDraft(text) { try { if (!held.inputActions) return { ok: false, error: "no inputActions" }; held.inputActions.setDraft(String(text)); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
            submit() { try { if (!held.inputActions) return { ok: false, error: "no inputActions" }; held.inputActions.submit(); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } },
            capture() { try { if (!held.inputActions) return { ok: false, error: "no inputActions" }; return { ok: true, span: held.inputActions.captureInsertion() }; } catch (e) { return { ok: false, error: String(e) }; } },
            events() {
              try {
                const sid = diag.latest && diag.latest.sessionId;
                const b = sid && ctx.sessions.binding(sid);
                if (!b || !b.eventSource) return { ok: false, error: "no binding" };
                const windowSnapshot = b.eventSource.getSnapshot();
                const out = [];
                for (const entry of (windowSnapshot && windowSnapshot.entries) || []) {
                  if (!entry || entry.type !== "event") continue;
                  const ev = entry.event || {};
                  const d = ev.data && typeof ev.data === "object" ? ev.data : {};
                  if (ev.type === "user/message" || ev.type === "assistant/message" || ev.type === "turn/end" || ev.type === "turn/start") {
                    let text = "";
                    if (ev.type === "user/message") text = contentText(d.content);
                    else if (ev.type === "assistant/message") text = contentText(d.message && d.message.content);
                    else if (ev.type === "turn/end") text = d.reason && d.reason.kind === "error" ? JSON.stringify(d.reason.error || {}) : ((d.reason && d.reason.kind) || "");
                    out.push({ type: ev.type, time: typeof ev.time === "number" ? ev.time : null, turn: Number.isInteger(d.turn) ? d.turn : null, sourceKind: d.source && d.source.kind || null, text: String(text).slice(0, 4000) });
                  }
                }
                return { ok: true, sessionId: sid, count: out.length, events: out };
              } catch (error) { return { ok: false, error: String(error) }; }
            },
            snapshot() { return snap(); },
            serialize() { return jsonSafe(snap()); },
          },
        };
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: DRV_ID,
          kind: DRV_KIND,
          title: () => "R4-5a Driver",
        }), "r45a-driver: tab type");
        ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register(
          { name: "sidebar.right.pane.tab", key: DRV_ID }, DriverTab,
        )), "r45a-driver: body");
      },
    };
  },
});
