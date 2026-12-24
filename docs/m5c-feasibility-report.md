# 共享案台 M5c · 主窗接入与多窗体可行性探查

- 日期：2026-12-24
- 状态：**探查完成，等待用户定实施边界**；本轮未改生产插件、未扩 M5b 原型。
- 基线：DSH Desktop `0.4.0-alpha.1`（本机已安装版本）；仓库 `7f42c21`。
- 追问：批准继续推进 M5c，按“先只读探查，不改生产”的边界回答两件事：DSH 主窗能否承载评审批次与逐条确认/重开？DSH 能否受控打开独立审阅窗并与主窗可靠同步？

## 0. 结论（先看这里）

1. **原 A 方案的“第二个 OS 独立审阅窗”在当前 DSH 不是可用的插件能力。** 0.4.0-alpha.1 的公开插件面只有窗口内插槽、页签与同窗浮窗；Electron 主进程只创建一扇主窗口，渲染进程的 `window.open` 被主进程拒绝（http/https 只交给系统浏览器），第二次启动触发单实例锁并聚焦既有主窗口。要做原生第二窗，必须由 DSH 上游修改桌面壳与桥接协议，不是本项目改插件能解决的。
2. **单窗替代方案可行，且有直接运行证据。** 在同一扇 DSH 主窗里，右侧栏可以用自定义页签承载一件真正的 React 工作台（不只文字摘要）；`conversation.input.dock` 也可在主窗输入区上方承载一条交互组件。两者都在主窗常规 DOM 内，不创建 iframe 或第二页面目标。本轮的隔离探针 **10/10 项通过**，见 [`evidence/m5c/out/result.json`](evidence/m5c/out/result.json) 与 [`evidence/m5c/run-final.log`](evidence/m5c/run-final.log)。
3. **建议把目标从“双 OS 窗并列”收敛为“单窗评审工作台”：**
   - **主承载面**：右栏自定义页签「评审工作台」，停靠时成果与批注在右侧工作；需要专注时由官方的右栏全屏形态覆盖窗口，做完再回会话。**不要把右栏浮窗当默认**（见 §3.3 的残留展开问题）。
   - **主窗会话仍留在左边**：聊天、批次消息与 AI 回应继续走原会话；右栏工作台与聊天在同一页面里共享内存状态。
   - **输入区上方只放批次条**：待发送数量、当前状态、打开工作台入口等紧凑信息；完整成果/批注编辑不塞进输入区。
4. **这证明的是“宿主能承载”，不是“完整评审流程已跑通”。** 真实 AI 发送、流式回应、批次/回复对应、跨版本聚合、刷新恢复、窄屏布局与可访问性仍属于生产或下一阶段要做的部分；本轮不把它们报成已落地。

## 1. 原 A 方案与 0.4.0 实际能力的对账

| 需求 | 0.4.0-alpha.1 的事实 | 判断 |
| --- | --- | --- |
| 从插件受控打开第二扇 DSH OS 窗 | Electron 主进程只有一个 `createWindow` 调用点 `createMainWindow()`；`window.open` 无论什么 URL 都被 `setWindowOpenHandler` 拒绝，http/https 走 `shell.openExternal`；再次启动应用被 `requestSingleInstanceLock` 拒绝并聚焦原主窗。没有插件可见的“创建审阅窗 / 枚举窗口 / 向其他 DSH 窗发消息”服务。 | **不可作为受支持能力交付；需 DSH 上游改壳。** |
| 把审阅面拖到第二屏、与主窗并排 | 右栏浮窗是同一 Electron `BrowserWindow` 里的 DOM 浮层，页面目标仍为 1；不能获得原生窗框、不能移到另一块屏，也不能脱离主窗独立缩放。 | **A 的原体验不可得。** |
| 主窗内给成果+批注一个较大的独立工作面 | 右栏自定义页签可停靠，本轮 1440×1000 实测正文宽 647px；支持全屏形态（源码/文档确认）。 | **可以；是单窗方案的主承载。** |
| 主窗输入区上方放批次入口/逐条确认 | `conversation.input.dock` 是普通 React 插槽，收到 `sessionId`、`inputActions` 等；能渲染按钮、局部状态与可访问名称。 | **可以；适合紧凑批次条，不适合完整编辑区。** |
| Chat 旁再添一个 300–360px 的会话面板分组 | `conversation.session.panel.section` 可用，但只存在于 Chat 视图、窄屏会覆盖正文，Hero/Trajectory 下开关不可用；本轮空白会话下未挂载，只做了源码核对。 | **只适合摘要/辅助信息，不当主工作台。** |
| 与原生多窗做跨窗同步 | 当前根本没有第二个 DSH 窗，无法验证“同窗共享状态”之外的多窗同步；布局的 localStorage 只保存布局，不是批注事实源。 | **没有可交付路径；不先造伪需求。** |

源码与官方包文档的具体行号见 [`evidence/m5c/source-notes.md`](evidence/m5c/source-notes.md)。其中 Electron 入口是安装包 `app.asar` 解出的 `lib/main.js` 与 `lib/preload-app.cjs`，不是仓库内推测。

## 2. 主窗可接入面核对

### 2.1 `conversation.input.dock`：输入区上方的紧凑主窗 UI（已实测）

探针注册一个 `section`，放在输入区上方、Hero 正标题下方。1440×1000 下实测宽 806px、高 70px，父节点为普通 `DIV`，不是 iframe；`top=449, bottom=519`，点击按钮时真实命中。

收到的 owner props 包括 `sessionId`、`inputActions` 及会话/输入相关 hooks。`inputActions` 实际暴露的方法有：
`addAttachments`、`captureInsertion`、`insertQuote`、`insertText`、`persistDraft`、`pruneAttachments`、`removeAttachment`、`setDraft`、`submit`。

本轮只做只读/草稿级验证：

- 用 CDP 真实鼠标事件点击 dock 里的「插入探针草稿」；
- `inputActions.insertText(marker, captureInsertion())` 返回 `true`；
- 主窗输入框（`contenteditable` 编辑器）中确实出现刚插入的标记，不是组件自报成功；
- 没有调用 `submit()`，没有发消息、没有调模型、没有写文件。

**判断**：可以做批次摘要、数量、状态、跳转工作台、空批注校验等紧凑交互；**不适合把成果页/逐条长批注全部放在这里**，因为会持续挤占对话输入区。官方文档特别提醒：该区域处于带合成层的 composer 内，fixed 浮层要 portal 到 `document.body`（如 Tooltip/Menu 的 portal 或 `createPortal`），否则会被裁切/定位错误。

### 2.2 右栏自定义页签：工作台的主承载面（已实测停靠 + 同窗浮动）

插件通过 `ctx.sidebarRightTabs.register({ id, kind, title })` 声明类型，通过 `sidebar.right.pane.tab` 注册正文，并用 `useTabInfo().panel.isFloating` 读取自己在停靠还是浮窗。探针是临时本地插件包，仅注册只读的演示内容，不改生产 `client-m2.js`。

**停靠路径**（默认）：

1. CDP 真实点击「打开并停靠探针页签」；
2. `sidebarRight.openTab(kind)` 未抛错，`active()` 返回 `{id: "tab2", kind: "m5c-probe-float", title: "M5c 浮动探针"}`；
3. 页签正文出现 `data-m5c-probe-tab="docked"`，`isFloating=false`；
4. 页面目标数始终为 1；
5. 滑入动画结束后，正文位于 `x=793, y=38, w=647`（1440px 宽视口内）。截图：下方 03。

**同窗浮动路径**：

1. 对同一个活动页签调用 `sidebarRight.float(tabId)`；
2. 未抛错；页签正文的 `isFloating` 由 `false` 变成 `true`，截图下方 04；
3. 页面目标数仍为 1，证明没有创建新的 OS 窗口；
4. 该浮窗正文落点 `x=160, y=158, w=380`，是主窗内的浮层，覆盖在左侧导航与对话区域之上。

![03 停靠的右侧栏工作台：主窗右侧出现 647px 宽的独立工作区，聊天仍在左侧](evidence/m5c/out/03-docked-review-tab.png)

![04 同窗浮动：同一个页签变为无原生窗框的浮层，页面目标仍只有一个](evidence/m5c/out/04-floating-review-pane.png)

**生产可用的设计空间（文档确认、未全部实测）**：官方右栏支持拖拽调整宽度、左右最多两格分栏、全屏形态；视口低于 768px 时打开右栏自动全屏。这意味着可以在“右栏停靠 ↔ 右栏全屏 ↔ 折叠回会话”之间做模式切换，而不用造第二个窗口。M5d 要在 1440/1024/640 下实际验证这些形态与 M5b 的响应式规则怎么拼。

### 2.3 `conversation.session.panel.section`：可注册，但不是这次的主面

`dsh-client-ui-session-panel` 0.4.0-alpha.1 的文档说明：它属于 Chat 视图的 `conversation.chat.aside`，只渲染在 Chat 中；停靠时面板宽 300–360px、最小 300px，需正文末端留白至少 348px，否则退化为 280px 的浮层；在 Hero/Trajectory 等其他视图没有 Chat aside，标题栏开关也不可用。会话标题栏开关通常位于第一个工具按钮。

本轮探针确实注册了 `conversation.session.panel.section`（`id: m5c-probe-panel`），但运行场景是**没有消息的空白新会话**，界面是 Hero 态：探测不到标题栏工具、没有 Chat aside，官方 `dsh.sessionPanel.pinned` 默认停靠也没有把该 section 渲染出来。因此：

- 空白新会话本身就不提供会话面板入口（与源码 `presentationOf` / Chat aside 的实现一致）；
- **本轮没有拿到会话面板的运行时渲染证据，不能把它计入通过项**；
- 即便在有内容的会话中可用，300–360px 的宽度也只适合批次状态/摘要等辅助内容，不适合成果+批注主工作台。

## 3. 对 M5 评审工作台的具体含义

### 3.1 主窗承载“批次与逐条确认/重开”：能力上成立

M5b 已证明批注对象与待确认/已解决/重新打开在普通 React 状态与 DOM 上是可用的，不需要任何 DSH 特有能力。右栏页签正文收到的是正常 React props 与 `useTabInfo()`，可实现：

- 批注卡片的确认、重新打开、选中、定位；
- 待发送批次摘要/数量、打开工作台、收起；
- 错误提示、`aria-live`、键盘焦点与按钮可用性。

这些是**普通组件实现工作**，不是宿主阻断项。但本轮没有把 M5b 工作台搬进右栏实测，因此“逐条确认/重开在真实 DSH 右栏中可用”属于 **M5d 的验收项**，不是今天的通过项。

### 3.2 状态同步反而比 A 方案简单

同一个 DSH 页面内的右侧工作台、输入区批次条与聊天共享同一 JS 内存上下文。建议仍以**批注对象**为唯一事实源：

- `notes`、`batches` 按 `sessionId` 归插件所有，UI 只订阅投影；
- `draft / waiting / resolved` 的转换只改一个 store，两处 UI 自动派生；
- 不把“已确认”写成另一份只在聊天卡片里保存的布尔值；
- 生产版本若要刷新/重开不丢，事实源必须落到插件 Host 存储（本轮不设计具体存储层）；`localStorage` 只能做偏好，不能拿侧栏布局充当批注数据。

因此单窗内**不需要** BroadcastChannel、窗口 ID、跨窗消息版本号、重连对齐这些多窗协议。若未来 DSH 上游真的提供第二原生窗，再把事实源迁到 Host/共享服务并按 sessionId 订阅，也不是从今天就必须背上的负担。

### 3.3 不建议默认用同窗浮窗冒充“独立审阅窗”

虽然浮窗可打开，但本轮实测暴露两个生产问题：

1. **残留的右栏展开**：按文档的 `openTab(kind)` 打开页签后，右栏会展开（因为“用户看不到的内容不算打开”）；再调用 `float(tabId)` 把页签浮出后，右栏并不会自动收起。截图 04 里右侧栏仍占约 647px，只是内容回到默认引导页。生产实现需要额外调用公开的 `toggleExpanded()` 收起（文档有该接口，本轮未单独测），或换用 `openContent(kind, content, { destination: 'float' })` 直接以浮窗打开并保持列状态（文档确认，本轮未测）。
2. **默认级联位置会盖住左侧导航**：在 1440×1000 下浮窗正文落在 `x=160`，左导航从 0 起，于是浮窗压住导航与部分会话；而且它没有原生窗框，不能拖到第二屏或独立最小化，最终仍是同一 OS 窗内的浮层。

所以：**停靠右栏是默认形态；全屏右栏是专注阅读形态；同窗浮窗只作为用户手动需要的轻量临时形态**。不把它命名为“独立审阅窗”，避免对 M5 A 方案的验收口径造成误解。

### 3.4 输入区 dock 与右栏的分工

| 位置 | 承担 | 不承担 |
| --- | --- | --- |
| 右栏「评审工作台」页签 | 成果阅读与定位、批注卡、批注编辑、确认/重开、批次内勾选/排除、打开/定位到某条 | 不替代聊天正文，不抢 AI 回复的历史位置 |
| 输入区 `conversation.input.dock`（可选） | 当前批次 N 条 / 待你确认 N 条 / 主按钮「打开评审工作台」；少量状态与帮助 | 长批注列表、成果渲染、复杂编辑表单 |
| 会话正文 | 用户与 AI 的对话、批次提交摘要、逐条回应文本 | 把全部批注原文只存在消息里；引用编号与 noteId 的对应仍由状态对象派生 |
| 会话面板 `session.panel.section` | 可选的只读汇总（不计入本轮实测） | 主工作台、唯一入口 |

“提交给 AI”的界面入口可以调用既有 composer/`inputActions.submit`，但**本轮没有验证 `submit()`**：测试会话未配置模型，也刻意没有发送；发送后真实轮次、流式回应、失败/取消、批次与回复的一一对应都是 M5d 的硬验收项，不能拿 `insertText` 成功替代。

## 4. 成本、风险与降级选择

| 路径 | 工程成本 | 风险 | 建议 |
| --- | --- | --- | --- |
| **B0（推荐）单窗：右栏工作台 + 输入区批次条，复用 M5b 状态/交互** | 中等。主要成本是把 M5b HTML/CSS/JS 交互迁为 DSH 插件 React 组件、按 sessionId 建事实源、接既有成果预览与批注数据、真实 composer/批次消息、补 1440/1024/640 与键盘/焦点测试。没有桌面壳改动。 | 中。右栏实测占 647px，1440 下聊天区域变小；需要紧凑单列适配或引导用户用全屏右栏专注。0.4.0-alpha.1 的扩展面是 alpha，升级需回归；AI 发送与回复映射仍待验证。 | **作为下一阶段 M5d 的边界候选；先做隔离插件验证，经用户批准再接生产。** |
| B1 单窗：只做 `input.dock` 批次条/回复卡 | 低到中（若只做紧凑批次摘要）；若把完整审阅塞进去则成本高、体验差。 | 高 UX 风险：输入区被长列表挤占，成果在聊天里无法并排阅读。 | 只作为 B0 的辅助条；不作为唯一主面。 |
| B2 单窗：右栏浮窗默认 | 低到中（在 B0 之上）。 | 高 UX/验收风险：浮窗盖导航、右栏残留展开、无原生窗框，用户会误以为“独立窗”但拖不到第二屏；跨屏不可得。 | 只保留为可选临时形态，不作为默认或验收主路径。 |
| A 原生双窗 | **高且受上游阻塞**。需要 DSH 桌面主进程新增窗口注册/允许的审阅路由/焦点与生命周期桥；preload 暴露受控 IPC；两窗口共享 host session 与批注 store；认证与 origin 分发；升级兼容。 | **很高**：改 Electron 壳不是插件边界，需 DSH 上游支持；窗口关闭/刷新/多实例/权限/内容安全都要重验；当前单实例锁与 `window.open` 拒绝是刻意限制，不能绕过。 | **本轮不建议，也不应作为 M5 的交付承诺。** 若必须保留“拖到第二屏”的体验，应先向 DSH 提上游需求，等有官方能力再做。 |

降级顺序：**B0 →（窄屏/专注）右栏全屏 → B1 仅批次条 → 暂不做真多窗**。若用户坚持 A，建议停在“需求已记录、不可交付”的结论，而不是 fork 应用壳硬改；否则后续每次 DSH 升级都可能把审阅窗打坏，成本会落在维护而非评审体验上。

## 5. 本轮实测证据与方法

### 5.1 方法

- 隔离 `DSH_HOME`（临时目录），用本机安装的 DSH `0.4.0-alpha.1` 启动本地 Web UI，并使用临时 profile 装载 `@local/m5c-probe`。
- 用本机 Google Chrome headless 通过 CDP 连接真实页面；按钮点击是 `Input.dispatchMouseEvent`（mouseMoved/Pressed/Released），不是 JS `.click()`。
- 探针只用 `insertText` 插入临时草稿标记，不提交。没有修改生产 `client-m2.js`、没有改动仓库现有原型与生产代码。
- 本轮结束时清理隔离运行目录；截图、结果和日志保存在 `docs/evidence/m5c/out/`，插件源码与脚本在 `docs/evidence/m5c/`。

### 5.2 10 项结果

| 项 | 结果 | 关键实测值 |
| --- | --- | --- |
| P1 | PASS | `conversation.input.dock` 自定义组件出现在主窗，`806×70`，普通 DOM 非 iframe |
| P2 | PASS | props 的 `sessionId` 与当前会话一致（`session-6a5795…`） |
| P3 | PASS | props 含 `inputActions`，方法含 `captureInsertion` / `insertText` / `setDraft` / `submit` 等 |
| P4 | PASS | dock 可见且在输入区上方：`top=449, bottom=519` |
| P5 | PASS | 真实点击按钮后 `insertText(marker, captureInsertion()) === true` |
| P6 | PASS | 主窗输入框 DOM 中实际出现探针标记（3 个候选输入元素中的目标编辑器） |
| P7 | PASS | `openTab` 后页签正文 `isFloating=false`；动画稳定后 `x=793, w=647`，在 1440 视口内 |
| P8 | PASS | 仅一个页面目标（停靠） |
| P9 | PASS | `float` 未抛错；正文 `isFloating=true`；落点 `x=160, y=158, w=380` |
| P10 | PASS | 停靠与浮动全程 `pageTargetCount=1`，没有新的 OS 窗口 |

补充观察（**不**计入 PASS）：

```json
"sessionPanelObservation": {
  "runtimeAvailableOnBlankSession": false,
  "toggleCandidates": [],
  "note": "空白新会话处于 Hero 态：未挂载会话标题栏工具区与 Chat aside，因此本轮没有运行时验证 conversation.session.panel.section；该候选仅基于 0.4.0-alpha.1 源码与 README 核对。"
}
```

- 运行结果：`M5C PROBE OK — 10/10 checks pass`（[`run-final.log`](evidence/m5c/run-final.log)）。
- 机器可读结果：[`evidence/m5c/out/result.json`](evidence/m5c/out/result.json)。
- 复现：`cd docs/evidence/m5c && node run.mjs`（默认使用安装包路径；需要本机已有 DSH Desktop 与 Google Chrome）。
- 初次验证的坑：右栏打开后先滑入约 160ms，立刻量 DOM 会得到视口外的初始坐标 `x=1441`，立即点浮窗按钮也会点空；脚本等待 900ms 并在几何稳定后才向下走。生产 E2E 不能把动画中间帧当最终布局。

### 5.3 截图与证据清单

| 文件 | 内容 |
| --- | --- |
| [`evidence/m5c/out/01-main-window-dock.png`](evidence/m5c/out/01-main-window-dock.png) | 主窗输入区上方出现探针 dock，主窗正常加载 |
| [`evidence/m5c/out/02-draft-inserted.png`](evidence/m5c/out/02-draft-inserted.png) | 真实点击后草稿标记写入主窗输入框 |
| [`evidence/m5c/out/03-docked-review-tab.png`](evidence/m5c/out/03-docked-review-tab.png) | 右栏停靠探针工作台，聊天仍存在；647px 右栏 |
| [`evidence/m5c/out/04-floating-review-pane.png`](evidence/m5c/out/04-floating-review-pane.png) | 同窗浮动，仍只有一个页面目标；右栏展开与遮挡问题可复现 |
| [`evidence/m5c/out/result.json`](evidence/m5c/out/result.json) | 10 项检查、DOM/几何/目标数与脱敏日志尾 |
| [`evidence/m5c/run.mjs`](evidence/m5c/run.mjs) | 可复现的 CDP 探针脚本 |
| [`evidence/m5c/plugin/`](evidence/m5c/plugin/) | 临时探针插件：客户端注册、package.json、patch、no-op host entry |
| [`evidence/m5c/source-notes.md`](evidence/m5c/source-notes.md) | 0.4.0 官方文档/源码行号与摘录 |

## 6. 没验证什么、不能当成已落地

- **只在 1440×1000 的 DSH 桌面壳 + headless Chrome 跑过**；没有系统级 GUI 真窗拖拽、第二屏、系统 DPI/字体或真实主题切换测试。1024/640 的右栏行为、拖拽调宽、分栏与全屏只有文档依据，未在本轮探针实测。
- **只验证了空白新会话**：没有 AI 模型配置，没有真实用户消息、流式回答、批次提交、失败重试或回复与 noteId 的映射。`insertText` 通过不等于 `submit` 或 AI 闭环通过。
- **右栏用页签演示正文验证了承载能力**，没有把 M5b 的 38 项交互整体放进右栏重跑；确认/重开、焦点、滚动、批注错位等要在 M5d 的真实宿主里重新验收。
- **会话面板 section 只做了注册尝试与文档/源码核对**，在 Hero 空白会话下没有渲染证据；不做主路径承诺。
- **没有改生产**：仓库只新增探查报告、源码摘录和 `docs/evidence/m5c/` 证据；生产插件、M5/M5b 原型、package/test 基线未动。
- **原生多窗不可用**是 0.4.0-alpha.1 的实测/源码结论，不是永久的产品判断；若 DSH 上游未来提供受支持的窗口 API，应重新评估 A 方案。

## 7. 建议的下一步与需要用户决定的事

**建议批准 B0：单窗评审工作台**，并把下一阶段（暂称 M5d）收敛为：

1. 在隔离的临时插件/工作台包里，把 M5b 的批注对象与交互迁到右栏自定义页签正文；成果预览/批注事实源按 `sessionId` 组织，不写回生产数据；
2. 加一条 `conversation.input.dock` 紧凑批次条，只放批次状态和打开工作台入口；验证与右栏状态同步；
3. 走真实 composer 提交（先验证 `submit` 后，再设计批次消息的结构与 noteId 对应）；同时记录 AI 回复/确认/重开如何在同一页更新；
4. 在 1440 / 1024 / 640 及全屏右栏形态下验收：布局、滚动、焦点、空态、错误态与无重复 ID 等；
5. 生产接线另行批准，不在本轮报告里默认开工。

**一个具体决定**：接受“单窗右栏工作台”替代原“双 OS 独立窗”的 A 方案，并按上面的 M5d 范围继续吗？若必须保留“可拖到第二屏”的原 A 体验，则当前结论是**需要 DSH 上游提供原生多窗能力，等待/放弃本轮**，不应以同窗浮窗冒充完成。
