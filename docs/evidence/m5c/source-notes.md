# M5c 源码与官方文档核对摘录

核对日期：2026-12-24。对象：本机安装的 DeepSeek Harness Desktop **0.4.0-alpha.1**。

这不是完整源码镜像，只是本报告结论对应的出处和短摘录。行号以该次安装为准；升级 DSH 后应先重跑核对。

## 1. 右栏（sidebar-right）

包：`@deepseek-ai/dsh-client-ui-sidebar-right@0.4.0-alpha.1`，路径 `app.asar` 内 `dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/`。

| 结论 | 出处 | 原文要点 |
| --- | --- | --- |
| 每会话一个右栏，可停靠亦可同窗浮窗；不是 OS 窗口 | `README.zh.md:37`（概述）、`src/client/service.ts:299` | 右栏是 dockkit 的产品侧装配；`float(tabId, rect?)` 把停靠 tab 浮出为浮窗。文档称其为“浮窗”，并说“独立浮窗及 float/dock 操作保持可用”。 |
| 打开页签默认展开停靠列 | `README.zh.md:95` | “页 tab 始终只在目标分栏内去重……再退而落到活跃停靠格；……面板展开，因为用户看不到的内容不算打开”。`openTab(kind, options?)` 声明在 `src/client/service.ts:248`。 |
| `float` 后“停靠列的展开状态”不由这次 float 改变 | `README.zh.md:103` | 针对资源的 `destination: 'float'`：“新开和移动都不改变该列的展开状态”。本轮用“先 openTab 再 float”的路径，实测右栏保持展开（截图 04）。 |
| 页面类型直接以浮窗打开的方式存在 | `README.zh.md:97` | “`openContent(kind, content, { key?, destination? })`……默认在侧栏打开，使用 `float` 可直接打开浮窗。”本轮未实测此路径。 |
| 同一窗内最多左右两格；拖动调宽；全屏形态存在 | `README.zh.md:131`、`:39` | “产品最多保留左右两格，默认均分，分隔条限定在 20%～80%”；“窗口低于 768px 时打开右栏自动全屏”。本轮只实测 1440×1000 的单格停靠。 |
| 恢复的是布局，不是业务数据 | `README.zh.md:76` | 每个 Session 的布局、标签身份、选中项、分栏比例、浮窗矩形等以 JSON 保存到 localStorage；导航参数、资源内容和活动连接不属于布局状态。 |
| 无会话就没有右栏 | `README.zh.md:154` | “状态按会话 id 键控，因此 hero 画面右侧什么都不显示。”本轮空白会话已创建 Session，所以右栏是存在的；该条只用于解释“无 session”场景。 |
| 可开/收起/全屏/分栏/浮动的公开方法 | `src/client/service.ts:239-299` | `openContent`、`openTab`、`toggleExpanded()`、`enterFullscreen()`、`float(tabId, rect?)` 等属于 `ISidebarRight`。 |

## 2. 会话面板（session-panel）

包：`@deepseek-ai/dsh-client-ui-session-panel@0.4.0-alpha.1`。

| 结论 | 出处 | 原文要点 |
| --- | --- | --- |
| 默认包，但只存在于 Chat 视图 | `README.zh.md:28`、`:41` | “`@deepseek-ai/dsh-web-app` 套件默认加载本包”；“轨迹等其他视图不显示面板。没有 Chat 视图显示该会话时，开关不可用”。 |
| 停靠宽度 300–360 / 最小 300，窄了改浮层 | `README.zh.md:33` | 停靠需正文末端留白至少 348px；停靠时面板宽 300–360px，最小宽度 300px；留白不够时“以更强的阴影浮在正文上方，宽 280px”。 |
| 可注册 `conversation.session.panel.section` | `README.zh.md:53` | 分栏组件收到 `presentation`（`docked` 或 `overlay`）和 `dismissOverlay()`；`label` 必填；属于 Chat 视图面板。 |
| 实现内幕：面板是 Chat aside 占位组件 | `README.zh.md:183` 附近“理解实现”节 | “面板是 `dsh-client-ui-chat` 中 `conversation.chat.aside` 的占位组件，因此只渲染在 Chat 视图中。” |
| 本轮为何没在 Hero 看到开关 | 运行时 `out/result.json` 的 `sessionPanelObservation` | 空白新会话为 Hero 态；我们的按钮候选（aria-label/title 含“会话面板”）为 0，注册 section 后无面板正文。因此只按文档核对，不计 PASS。 |

## 3. 输入区与对话壳（conversation）

包：`@deepseek-ai/dsh-client-ui-conversation@0.4.0-alpha.1`。

| 结论 | 出处 | 原文要点 |
| --- | --- | --- |
| `inputActions` 是标准 props | `README.zh.md:14` | “通过 `ctx.uiSession` 提供 `useConversation`、`useInput` 和 `inputActions` 标准 props。” |
| `conversation.input.dock` 的 fixed 后代注意事项 | `README.zh.md:133` | composer 保持合成层，成为 fixed 定位后代的包含块；“向 `conversation.composer`、……`conversation.input.dock` 以及其他 `conversation.input.*` slot 贡献的内容，必须把 fixed 浮层 portal 到 document body，例如使用 `Tooltip` 或 `Menu` 的 `portal`，或 `createPortal`。” |
| 运行时实际收到的 `inputActions` 方法 | `out/result.json` 的 `dock.props.inputActions` 相关检查 | `addAttachments`, `captureInsertion`, `insertQuote`, `insertText`, `persistDraft`, `pruneAttachments`, `removeAttachment`, `setDraft`, `submit`。探针只调用了 `captureInsertion` 与 `insertText`。 |

## 4. Electron 桌面壳：为什么没有原生多窗

来源：本机安装的 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` 解出的 `lib/main.js` 与 `lib/preload-app.cjs`；包根 `package.json` 为 `@deepseek-ai/dsh-desktop@0.4.0-alpha.1`。核对时的摘录文件哈希：

- `lib/main.js`: `80057f5168328e6307017d57c21632b899a7a1a5bfb91b419038a3662af16440`
- `lib/preload-app.cjs`: `e5e5ac2916ff556ad53de4eb0000d82b58a3af85f0368c6b2585187d56f05ff0`

| 结论 | 位置 | 摘录/说明 |
| --- | --- | --- |
| 仅一个主窗工厂，主窗只创建一次 | `lib/main.js:26810` 定义 `createWindow(preload, show = false, primary = false)`；`:28241` 是唯一 `createWindow(appPreload, false, true)` 调用，在 `createMainWindow()` 内 | `mainWindow` 在该工厂中赋值；其他 `new BrowserWindow` 出现在欢迎页/更新对话框等固定产品界面，不是插件可调用的审阅窗 API。 |
| `window.open` 被拒绝，外部链接只进系统浏览器 | `lib/main.js:26851`（主窗创建函数内） | `window.webContents.setWindowOpenHandler(({ url }) => { if (["http:", "https:"].includes(new URL(url).protocol)) shell.openExternal(url); return { action: "deny" }; });` |
| 应用是单实例 | `lib/main.js:21261` `claimDesktopSingleInstance()`；`:21265` `second-instance` | `application.requestSingleInstanceLock(...)` 失败即 `application.quit()`；`second-instance` 只调用 `focusOwner(data)`，即聚焦/唤起主窗，不创建第二窗。 |
| 桌面桥没有暴露通用“开窗/窗口注册表” | `lib/preload-app.cjs:2486` `createProductApi()`、`:2574-2606` 的 `exposeInMainWorld` | 暴露的是文件动作、浏览器桥、快捷键、主题、更新、平台页等；`dshPlatform.open(page, bounds)` 对应的是产品内受支持的平台 WebContentsView 页面，不是任意插件 UI 的独立审阅窗。 |
| 插件上下文不能直接创建 BrowserWindow | `lib/main.js:26835` 附近的 webPreferences | 主窗 `nodeIntegration: false, contextIsolation: true, sandbox: true`。插件在渲染页面内运行，拿不到 Electron 主进程模块。 |

**归因限制**：以上是“不修改 DSH 桌面壳、不带外挂启动参数/不绕过单实例”的正常插件路径。理论上可以 fork 桌面应用、改主进程和 preload 加窗口 IPC，或让用户在系统浏览器手动另开页面；前者不是本项目当前权限/维护边界内的方案，后者没有官方状态同步、认证与窗口生命周期保证，不应当作可行路径报。即使 fork，也属于 A 方案高成本路线，应明确写成上游需求。

## 5. 与本报告证据的对应

- 运行时页面目标数来自 `run.mjs` 对 CDP `/json/list` 的 `type === 'page'` 计数；结果见 `out/result.json` 的 `pageTargetCountAfterDocked=1`、`pageTargetCount=1`。
- 右栏几何与 `isFloating` 来自 `useTabInfo()` 驱动的正文 DOM：`out/result.json` 的 `dockedTabSettled` 与 `floatTab`。
- 输入区插槽可见性、props 与编辑器草稿来自同一结果文件的 P1–P6 和 `domAfterInsert`。
- 原始运行日志：`run-final.log`。
