/* ==========================================================================
 * 共享案台 M1 · 两个最小真机探针
 *
 * 探针 1：正式右侧栏页面标签能否在 DSH 重启后恢复。正文只显示「打开时固定
 * 的标签标题」与「本次插件加载标识」；不读文件、不连 Host、不做预览与指认。
 *
 * 判读 1：插件每次加载都会生成新的 LOAD_TAG；标签标题在打开时被固定进布局记录。
 * 重启后若旧标签恢复，标题仍是旧 LOAD_TAG，而正文显示新的 LOAD_TAG，两者不同。
 * 若从引导页重新打开，新标签标题会等于本次 LOAD_TAG。由此区分「恢复」与「重开」。
 *
 * 探针 2：页面标签正文只嵌一个 iframe，指向 Host 起的同源外框服务。外框和
 * 成果 fixture 同 origin；选取、描边与「未改写」审计都在外框自己那里发生。
 * 该服务每次加载使用随机端口，不承诺重启后同源稳定（那是 M2）。
 * ========================================================================== */
window.__ModuleLoader__.load({
  id: "@local/dsh-workbench",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    const NS = "dshWorkbenchProbe1";
    const KIND = "workbench-probe1";
    const ID = "@local/dsh-workbench/probe1";
    const SLOT = "sidebar.right.pane.tab";
    const LOAD_TAG = "P1-" + Math.random().toString(36).slice(2, 8).toUpperCase();
    const loadTitle = `M1 探针 1 · ${LOAD_TAG}`;

    function ProbeBody(props) {
      const info = props.useTabInfo ? props.useTabInfo() : null;
      const captured = info && info.tab && typeof info.tab.title === "string"
        ? info.tab.title
        : "（未取到标签标题）";
      const restored = captured !== loadTitle;
      const stateText = restored
        ? "已恢复：标签标题来自上次加载，本次加载标识已不同。"
        : "本次加载中新打开：重启 DSH 后再看，标签应仍在且本次加载标识会变化。";

      const row = (label, value) => h("div", {
        style: { display: "flex", gap: "10px", alignItems: "baseline", margin: "8px 0" },
      },
        h("dt", { style: { color: "var(--dsw-alias-label-secondary, #666)", minWidth: "170px" } }, label),
        h("dd", { style: { margin: 0, fontWeight: 600, wordBreak: "break-all" } }, value));

      return h("section", {
        "data-side-workbench-probe": "1",
        "data-side-workbench-probe-state": restored ? "restored" : "fresh",
        lang: "zh-CN",
        style: {
          boxSizing: "border-box",
          padding: "22px",
          minHeight: "100%",
          background: "var(--dsw-alias-bg-base, #fff)",
          color: "var(--dsw-alias-label-primary, #1f2328)",
          fontFamily: "system-ui, -apple-system, 'PingFang SC', sans-serif",
          lineHeight: 1.55,
        },
      },
        h("p", {
          style: { margin: "0 0 6px", fontSize: "12px", letterSpacing: ".06em", color: "var(--dsw-alias-label-tertiary, #777)" },
        }, "共享案台 M1 · 最小真机探针"),
        h("h1", { style: { margin: "0 0 12px", fontSize: "20px" } }, "探针 1：页面标签重启恢复"),
        h("div", {
          role: "status",
          style: {
            padding: "10px 12px",
            borderRadius: "8px",
            marginBottom: "18px",
            background: restored
              ? "var(--dsw-alias-state-success-bg, #eaf7ef)"
              : "var(--dsw-alias-state-info-bg, #eef4fb)",
            border: "1px solid " + (restored
              ? "var(--dsw-alias-state-success-border, #b9dfc7)"
              : "var(--dsw-alias-state-info-border, #c6d8ed)"),
          },
        }, stateText),
        h("dl", { style: { margin: 0 } },
          row("打开时固定的标签标题", captured),
          row("本次插件加载标识", LOAD_TAG)),
        h("p", {
          style: { marginTop: "22px", fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #777)" },
        }, "只验证右侧栏页签布局恢复；不验证页面内表单、滚动位置、预览内容或文件读取。"),
        h("p", {
          style: { marginTop: "10px", fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #777)" },
        }, "重启后请先看这个标签是否直接还在；不要先从引导页重新打开，否则测到的是新开。"));
    }

    const P2_NS = "dshWorkbenchProbe2";
    const P2_KIND = "workbench-probe2";
    const P2_ID = "@local/dsh-workbench/probe2";

    /**
     * 页面标签正文只负责拿一个 Host URL 并嵌外框。
     * 不在 DSH origin 里直接碰成果 DOM——那个 iframe 对 DSH 是跨源的，这是有意的。
     */
    function Probe2Body() {
      const [attempt, setAttempt] = React.useState(0);
      const [view, setView] = React.useState({ phase: "loading", url: null, error: null });

      React.useEffect(() => {
        let cancelled = false;
        setView({ phase: "loading", url: null, error: null });
        fetch("/api/dsh-workbench/probe2/open", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
          .then(async (response) => {
            let data = null;
            try { data = await response.json(); } catch { /* 非 JSON 错误体按 HTTP 状态报 */ }
            if (!response.ok || !data || data.ok !== true || typeof data.url !== "string") {
              throw new Error(data && data.error ? data.error : `HTTP ${response.status}`);
            }
            return data;
          })
          .then((data) => {
            if (!cancelled) setView({ phase: "ready", url: data.url, error: null });
          })
          .catch((error) => {
            if (!cancelled) {
              setView({
                phase: "error",
                url: null,
                error: error && error.message ? error.message : String(error),
              });
            }
          });
        return () => { cancelled = true; };
      }, [attempt]);

      if (view.phase === "ready") {
        return h("iframe", {
          src: view.url,
          title: "探针 2 · 同源外框选取",
          "data-side-workbench-probe": "2",
          "data-probe-phase": "ready",
          style: {
            display: "block",
            width: "100%",
            height: "100%",
            minHeight: "420px",
            border: 0,
            background: "#101318",
          },
        });
      }

      const failed = view.phase === "error";
      return h("section", {
        "data-side-workbench-probe": "2",
        "data-probe-phase": view.phase,
        lang: "zh-CN",
        style: {
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "flex-start",
          gap: "10px",
          width: "100%",
          height: "100%",
          minHeight: "420px",
          padding: "22px",
          background: "#101318",
          color: "#edf1f6",
          fontFamily: "system-ui, -apple-system, 'PingFang SC', sans-serif",
          fontSize: "13px",
          lineHeight: 1.55,
        },
      },
        h("p", { style: { margin: 0, color: "#ff8f5a", fontSize: "11px", letterSpacing: ".06em" } }, "共享案台 M1 · 探针 2"),
        h("h1", { style: { margin: 0, fontSize: "19px" } }, "同源外框选取"),
        h("p", { role: "status", style: { margin: 0, color: failed ? "#ffb9b9" : "#a8b1be" } },
          failed ? `无法启动探针 2 服务：${view.error}` : "正在启动同源外框…"),
        failed
          ? h("button", {
              type: "button",
              onClick: () => setAttempt((n) => n + 1),
              style: {
                border: "1px solid #ff8f5a",
                borderRadius: "7px",
                background: "transparent",
                color: "#ffc4a6",
                cursor: "pointer",
                fontSize: "12px",
                padding: "5px 11px",
              },
            }, "重试")
          : null);
    }

    return {
      name: "dsh-workbench",
      inject: ["slots", "sidebarRightTabs"],
      apply(ctx) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: ID,
          kind: KIND,
          title: () => loadTitle,
          guide: [{
            id: "probe1",
            order: 0,
            title: () => "探针 1 · 页面标签",
            description: () => "M1 第一条：重启后是否仍在",
          }],
        }), "dsh-workbench: probe 1 type");

        ctx.effect(() => ctx.slots.inject(SLOT, () => ctx.slots.register(
          { name: SLOT, key: ID },
          ProbeBody,
        )), "dsh-workbench: probe 1 body");

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: P2_ID,
          kind: P2_KIND,
          title: () => "M1 探针 2 · 同源外框",
          guide: [{
            id: "probe2",
            order: 1,
            title: () => "探针 2 · 同源外框",
            description: () => "M1 第二条：外框内选取与描边",
          }],
        }), "dsh-workbench: probe 2 type");

        ctx.effect(() => ctx.slots.inject(SLOT, () => ctx.slots.register(
          { name: SLOT, key: P2_ID },
          Probe2Body,
        )), "dsh-workbench: probe 2 body");
      },
      __probe1: { NS, KIND, ID, SLOT, loadTitle, ProbeBody },
      __probe2: { NS: P2_NS, KIND: P2_KIND, ID: P2_ID, SLOT, Probe2Body },
    };
  },
});
