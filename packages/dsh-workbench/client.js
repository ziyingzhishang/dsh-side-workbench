/* ==========================================================================
 * 共享案台 M1 · 探针 1：正式右侧栏页面标签能否在 DSH 重启后恢复
 *
 * 这是一个故意很小的探针，不是 M1 工作台：
 *   - 注册一个 sidebarRightTabs 页面 kind，引导页有入口；
 *   - 正文只显示「打开时固定的标签标题」与「本次插件加载标识」；
 *   - 不读文件、不连 Host、不做预览与指认。
 *
 * 判读：插件每次加载都会生成新的 LOAD_TAG；标签标题在打开时被固定进布局记录。
 * 重启后若旧标签恢复，标题仍是旧 LOAD_TAG，而正文显示新的 LOAD_TAG，两者不同。
 * 若从引导页重新打开，新标签标题会等于本次 LOAD_TAG。由此区分「恢复」与「重开」。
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
      },
      __probe1: { NS, KIND, ID, SLOT, loadTitle, ProbeBody },
    };
  },
});
