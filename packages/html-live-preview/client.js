/* ==========================================================================
 * @local/html-live-preview — Client 半区（plain JS 动态模块，无构建步骤）
 *
 * 存在理由（用户裁定 2026-12-09 · 路径 B）：
 *   内置 HTML 预览把文档塞进 sandbox="allow-scripts" 的 iframe（opaque origin：
 *   localStorage 抛 SecurityError、ES module 因 "null" 解析不了相对 specifier、
 *   相对资源没有 base），关闭开发者工具时更走 DOMPurify + CSP script-src 'none'，
 *   JS 完全不执行。官方口径这是刻意设计的沙箱，不是缺陷，故本插件不与其对抗，
 *   而是"接管渲染体"：注册更高优先级的 .html/.htm 预览，把正文换成指向
 *   http://127.0.0.1:<port>/… 的 iframe —— 真实 origin，脚本/存储/模块全部恢复。
 *
 * 数据流：
 *   tab.content.kind='bytes-complete' + resourceAddress
 *     → useResource(resourceAddress).value.absolutePath   （Host 已给绝对路径）
 *     → POST /api/html-live/resolve { path }
 *     → { url }  →  iframe src
 *
 * 只接管"预览体"，不动侧栏 tab 类型、文档树、资源依赖追踪等其余行为。
 * ========================================================================== */
window.__ModuleLoader__.load({
  id: "@local/html-live-preview",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    /** 与内置 HTML 预览同一批后缀：.html/.htm 全部接管。 */
    const EXTENSIONS = ["html", "htm"];
    const DEFINITION_ID = "@local/html-live-preview/html";
    const SLOT = "sidebar.right.tab.document";

    /**
     * 字典。键名扁平，用框架注入的 t 席位翻译：
     * t('frame') / t('loading') …（命名空间由 slot 的 locale 声明绑定）。
     */
    const NS = "htmlLivePreview";
    const DICT = {
      zh: {
        title: "HTML",
        frame: "HTML 实时预览（独立 origin）",
        loading: "正在启动本地预览服务…",
        resolving: "正在解析文件地址…",
        failed: "无法启动本地预览服务",
        retry: "重试",
        openExternal: "在浏览器打开",
        hint: "独立 origin：localStorage / ES module / 相对资源可用",
      },
      en: {
        title: "HTML",
        frame: "HTML live preview (isolated origin)",
        loading: "Starting the local preview server…",
        resolving: "Resolving the file address…",
        failed: "The local preview server could not be started",
        retry: "Retry",
        openExternal: "Open in browser",
        hint: "Isolated origin: localStorage / ES modules / relative assets work",
      },
    };

    const CSS = `
      .hlp-body { display: flex; flex-direction: column; height: 100%; width: 100%;
        background: var(--dsw-alias-bg-base, #fff); }
      .hlp-frame { flex: 1 1 auto; border: none; width: 100%; min-height: 240px; display: block;
        background: var(--dsw-alias-bg-base, #fff); }
      .hlp-status { color: var(--dsw-alias-label-secondary, inherit); padding: 12px;
        margin: 0; white-space: normal; font-size: 13px; }
      .hlp-err { color: var(--dsw-alias-state-error-primary, #c0392b); }
      .hlp-bar { display: flex; align-items: center; gap: 8px; padding: 4px 10px;
        border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
        font-size: 11px; color: var(--dsw-alias-label-tertiary, inherit); }
      .hlp-bar-dot { width: 6px; height: 6px; border-radius: 50%;
        background: var(--dsw-alias-state-success-primary, #2e9e5b); flex: none; }
      .hlp-bar-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .hlp-bar-actions { margin-left: auto; display: flex; gap: 6px; flex: none; }
      .hlp-btn { cursor: pointer; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.28));
        background: transparent; color: var(--dsw-alias-label-secondary, inherit);
        border-radius: 4px; font-size: 11px; padding: 1px 7px; line-height: 16px; }
      .hlp-btn:hover { color: var(--dsw-alias-label-primary, inherit); }
    `;

    const useCss = () => {
      const tagId = "@local/html-live-preview/client.css";
      if (typeof document === "undefined") return;
      if (document.querySelector(`style[data-plugin-css=${JSON.stringify(tagId)}]`) !== null) return;
      const tag = document.createElement("style");
      tag.dataset.plugin = "@local/html-live-preview";
      tag.dataset.pluginCss = tagId;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    };

    /* ====================== Host 侧 API ====================== */
    const API = {
      async resolve(path) {
        const res = await fetch("/api/html-live/resolve", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path }),
        });
        let body = null;
        try { body = await res.json(); } catch (e) { /* 非 JSON */ }
        if (!res.ok || !body || body.ok !== true) {
          const err = new Error((body && body.error) || ("HTTP " + res.status));
          err.status = res.status;
          throw err;
        }
        return body;
      },
    };

    /* ====================== 正文组件 ====================== */
    /**
     * props 由 slot 注入（t / useResource 等标准 props 由框架自动提供）：
     *   content: { kind:'bytes-complete', data } —— 本实现不使用其字节，
     *            改由 Host 以绝对路径直读磁盘，保证相对资源与实时性一致。
     *   resourceAddress: dsh-resource://file/session/<id>/<path>
     *   useResource: 标准 hook
     *   tab / useTabInfo
     */
    function LiveHtmlBody(props) {
      // t 是框架注入的本地化函数（标准 props），不是字典对象。
      const t = props.t || ((key) => key);
      const address = props.resourceAddress;
      const snapshot = props.useResource ? props.useResource(address) : undefined;
      const absolutePath = snapshot && snapshot.value ? snapshot.value.absolutePath : undefined;

      const [state, setState] = React.useState({ phase: "idle", url: undefined, error: undefined });
      const [nonce, setNonce] = React.useState(0);

      React.useEffect(() => {
        if (typeof absolutePath !== "string" || absolutePath.length === 0) return;
        let cancelled = false;
        setState({ phase: "resolving", url: undefined, error: undefined });
        API.resolve(absolutePath).then(
          (result) => {
            if (cancelled) return;
            setState({ phase: "ready", url: result.url, error: undefined });
          },
          (err) => {
            if (cancelled) return;
            setState({ phase: "failed", url: undefined, error: (err && err.message) || String(err) });
          },
        );
        return () => { cancelled = true; };
      }, [absolutePath, nonce]);

      if (snapshot && snapshot.status === "failed") {
        const message = (snapshot.failure && snapshot.failure.message) || t('failed');
        return h("p", { className: "hlp-status hlp-err", role: "alert" }, message);
      }

      if (state.phase === "failed") {
        return h("div", { className: "hlp-body" },
          h("p", { className: "hlp-status hlp-err", role: "alert" },
            t('failed') + "：" + state.error),
          h("p", { className: "hlp-status" },
            h("button", {
              type: "button",
              className: "hlp-btn",
              onClick: () => setNonce((n) => n + 1),
            }, t('retry'))));
      }

      const resolving = state.phase !== "ready";
      return h("div", { className: "hlp-body" },
        resolving
          ? h("p", { className: "hlp-status" }, state.phase === "idle" ? t('resolving') : t('loading'))
          : null,
        state.phase === "ready"
          ? h("div", { className: "hlp-bar" },
              h("span", { className: "hlp-bar-dot" }),
              h("span", { className: "hlp-bar-text", title: state.url }, t('hint')),
              h("span", { className: "hlp-bar-actions" },
                h("button", {
                  type: "button",
                  className: "hlp-btn",
                  onClick: () => { window.open(state.url, "_blank", "noopener"); },
                }, t('openExternal')),
                h("button", {
                  type: "button",
                  className: "hlp-btn",
                  onClick: () => setNonce((n) => n + 1),
                }, t('retry'))))
          : null,
        state.phase === "ready"
          ? h("iframe", {
              key: state.url,
              className: "hlp-frame",
              src: state.url,
              title: t('frame'),
              // 无 sandbox：这正是本插件的目的——拿回真实 origin。
              // 隔离由独立端口 + token 保证，而非 opaque origin。
              allow: "clipboard-read; clipboard-write; fullscreen",
              "data-html-live-preview": "true",
            })
          : null);
    }

    /* ====================== 插件装配 ====================== */
    return {
      name: "html-live-preview",
      // documentPreviews 是「另一个插件」ui-sidebar-documentpreview 用
      // ctx.reflect.provide('documentPreviews', …) 提供的**跨插件服务**。
      // 内置 HTML 渲染器与 provide 同处一个模块，故用 ctx.documentPreviews 无需
      // 声明；但本插件是独立模块，跨模块消费该服务**必须**在 inject 里显式声明，
      // 否则 Cordis 不会把服务挂到本 ctx 上 → ctx.documentPreviews 为 undefined，
      // register() 抛 TypeError，正文 slot 只留一个无对应 definition 的孤儿 key，
      // 最终静默回落到内置渲染器（沙箱 iframe）。
      // 该服务由始终加载的 web-app 核心插件提供，声明它不会导致插件卡在等待态。
      inject: ["slots", "locale", "documentPreviews"],
      apply(ctx) {
        useCss();

        // 本地化：与内置 HTML 预览同法，字典挂在 effect 里注册（服务就绪后再执行）。
        const t = ctx.locale.bind(NS);
        ctx.effect(() => ctx.locale.register(NS, DICT), "html-live-preview: dictionaries");

        // 1) 接管 .html/.htm 的预览定义：priority 'extension' 覆盖内置 'builtin'。
        //    注意：register 必须包在 ctx.effect 内 —— 裸调用在服务未就绪时抛错且不重试。
        ctx.effect(() => ctx.documentPreviews.register({
          id: DEFINITION_ID,
          extensions: EXTENSIONS,
          priority: "extension",
          title: () => t("title"),
          // 与内置一致：正文需要完整字节（本实现只取其地址信息）。
          loading: "bytes-complete",
          wrap: false,
        }), "html-live-preview: definition");

        // 2) 正文渲染器：同一 id 注册到文档正文 slot，替换内置 HTML 渲染体。
        ctx.effect(() => ctx.slots.inject(SLOT, () => ctx.slots.register(
          {
            name: SLOT,
            key: DEFINITION_ID,
            // 与内置一致：把本插件的 locale 命名空间绑给 slot，
            // t 由框架按 locale 注入，不再依赖自定义字典覆盖。
            locale: NS,
            // t 与 useResource 是框架自动注入的标准 props，此处不覆盖。
            inject: () => ({}),
          },
          LiveHtmlBody,
        )), "html-live-preview: body");

        // 清理全部交给 ctx.effect：Cordis 在 fiber 卸载时反向执行各 effect 的 disposer。
      },
      __testViews: { LiveHtmlBody, API, DICT },
    };
  },
});
