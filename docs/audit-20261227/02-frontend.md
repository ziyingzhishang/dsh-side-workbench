# 02 · 浏览器端架构与安全审查（前端）

> 审查对象：`dsh-side-workbench`（`/Users/xudong/Documents/deepseek-harness/dsh-side-workbench`）  
> 基线：commit `51a452a`（2026-12-27）  
> 审查日期：2026-12-27  
> 审查范围：浏览器运行时的信任边界、iframe 同源与隔离、`postMessage` 协议、CSP 与安全响应头、DOM/HTML 注入、capability URL 在浏览器内的暴露面、遗留 `html-live-preview` 的嵌入侧安全  
> 交付物：仅本报告；**未修改任何源码、配置或测试**  
> 结论口径：静态逐行审查 + 现有测试核对；未在真实浏览器中执行端到端利用。凡标「静态推演」的利用链，均需在修复前用浏览器自动化或回归用例确认。  
> 关联报告：M2 路由/Host capability 校验与浏览器侧交叉核对见本文 §5；同源根因、性能、存储以 03 号报告为准；官方规范对应关系以 05 号报告为准。本文只展开浏览器协议、CSP 与 DOM 渲染层的证据与利用链，避免重复计数。

---

## 0. 结论摘要

**总体判断：** Host 侧协议守卫（`event.source` + `event.origin` + `sessionId/artifactId` + revision）以及 M2 对壳的 CSP、历史快照沙箱总体设计是扎实的；真正的风险不在某一个校验缺失，而在于**「受信任的壳」与「不可信的产物」共享同一个浏览器 origin**。03 号报告的 P1-1 指的是这一架构根因；本文在浏览器协议层把它推进了一步：产物不只是能读取评审状态、点击既有按钮，而是可以**伪造一条从未由 AI 或用户产生的改稿建议，并把任意 edits 写回入口 HTML**。

此外还有若干独立问题：受信任评审壳用 `innerHTML` 拼接未转义的 `note.targetId`；两个受信任壳对入站消息只验 `source` 不验 `origin`、对出站消息使用 `targetOrigin='*'`；遗留 HTML 预览在响应头（包括无需鉴权的 `/health`）里暴露全局 token；壳 CSP 与 iframe 能力限制存在纵深缺口。

### 0.1 发现清单

| ID | 优先级 | 问题 | 类别 | 与其它报告的关系 |
|---|---|---|---|---|
| **F-01** | **P1** | 产物与评审壳同源：伪造 `create-note` + `sync` 消息并触发应用，可把任意 `edits` 写回当前入口 HTML | 架构 / 完整性 | **与 03 号 P1-1 同根**，本文补充浏览器协议级机制与任意编辑载荷，**不另计一个独立 P1** |
| **F-02** | **P2** | 受信任评审壳 `note-card` 模板中 `data-target-id="${note.targetId}"`、`note.id` 等动态字段未做 HTML 转义（同文件其它位置已转义） | DOM/HTML 注入 | 03 号将 XSS 逐条核对留给本文；当前 CSP 下不构成直接内联脚本执行，注入同源 iframe 的升级路径见正文 |
| **F-03** | **P2** | 外框壳与评审壳入站只校验 `event.source === window.parent`，不校验 `event.origin`；出站 `postMessage(..., '*')` | 协议 / 信任边界 | 03 号 P1-1 未覆盖；改 origin 隔离后必须一并修 |
| **F-04** | **P3** | 遗留 `html-live-preview` 把全局 token 写入所有响应头（含 `/health`），所有 mount 共享同一 origin | capability URL / 信息泄露 | 03 号 §4.7 已对遗留预览簇定 P2；本条只补响应头与同源共享的浏览器侧细节 |
| **F-05** | **P3** | 壳 CSP 缺少 `base-uri`/`form-action` 限制（`object-src` 仅回退到 `'self'`）；`frame-ancestors` 允许任意回环端口；产物 iframe 无 sandbox | 纵深防御 | 与 F-01/F-02 配合利用，不单独构成入侵 |

**已核对为良好的控制：**

- Host 接收壳/评审壳消息时同时校验 `event.source`、`event.origin`（精确 origin）、channel；`ready` 额外校验 revision：`client-m2.js:2242-2245`、`client-m2.js:1128-1131`、`client-m2.js:1134-1140`。
- 壳 CSP 为 `default-src 'self'`、`script-src 'self'`、`style-src 'self'`，没有 `unsafe-inline`/`unsafe-eval`；现有壳 HTML 没有内联脚本与内联样式属性，CSP 能兑现：`m2-server.js:64-69`、`shell.html`、`review.html`。
- 历史快照 iframe 使用 `sandbox="allow-same-origin"`（无 `allow-scripts`）并配 `HISTORY_CSP`（`script-src 'none'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'none'`、`connect-src 'none'`）：`shell.html:38`、`m2-server.js:47-48`。
- M2 所有响应带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`；文件服务做 Host/artifactId 绑定与 realpath 包含：`m2-server.js:115-117`、`m2-server.js:124-135`、`m2-server.js:199-210`、`m2-server.js:256-281`。
- 评审壳对多数入站消息校验 `sessionId/artifactId`；`sync` 的 `change` 字段仅允许有形状的 `baseRevision + edits`，并没有直接执行任意脚本的入口：`review-shell-core.js:185-202`、`review-shell-core.js:3-14`、`review-shell-core.js:794-830`。
- 现有 `host-assets` 测试 4/4 通过，验证了评审壳资源登记、CSP `frame-ancestors`、realpath 越界拒绝与 Host 错配 421。运行命令与结果见 §6。

### 0.2 修复顺序建议

1. **先修 F-01 的根因（origin 隔离）**；F-02/F-03 必须在同一个变更里收口，否则隔离后的壳仍暴露在错误来源消息和 HTML 注入下。
2. **F-01 的短期止血**（不能替代根因）：评审壳的「应用改稿」「撤销」「删除」等状态变更动作检查 `event.isTrusted` 并增加显式确认；Host 侧禁止把未经用户真实手势确认的写回请求继续下发。注意，这只阻断脚本合成的点击，用户在恶意界面诱导下的真实点击仍然有效。
3. **F-04/F-05** 作为加固项排入普通迭代；F-04 与 03 号 §4.7 的遗留预览整改合并处理。

### 0.3 无障碍与兼容性初筛（未实测）

两个壳都有 `lang="zh-CN"`、iframe `title`、ARIA 标签/角色、评审壳的菜单键盘导航（Escape/上下键）与焦点恢复、`focus-visible` 样式、`prefers-reduced-motion` 降级；这些是正面基础。但评审栏存在 9–11px 的绝对小字号、批注创建以指针操作产物为主，且本轮没有做屏幕阅读器、对比度、200% 缩放与全键盘走查，**不能给出无障碍合规结论**。兼容性方面，代码依赖现代 Chromium/WebKit 的容器查询、`ResizeObserver`、`CSS.escape`、`replaceChildren` 等，并依赖 `*.localhost` 子域被解析为回环地址；应声明最低浏览器版本并在发布前做目标浏览器矩阵验证。详见 §7。

---

## 1. 范围、方法与前提

### 1.1 审查材料

| 组件 | 文件 | 本次关注点 |
|---|---|---|
| Host/Client 胶水 | `packages/dsh-workbench/client-m2.js` | iframe 嵌入、消息守卫、评审快照缓存、写回转发、能力 URL 推导 |
| 外框壳 | `packages/dsh-workbench/m2-assets/m3-shell.js`、`shell.html` | 与 artifact 的同源关系、DOM API 使用、消息收发、选择器生成 |
| 评审壳 | `packages/dsh-review-workbench/src/review-shell-core.js`、`src/view.js`、`review-assets/review.html` | 消息协议、状态机、`innerHTML` 渲染、点击委托、iframe 加载 |
| 文件网关 | `packages/dsh-workbench/lib/m2-server.js` | Host/artifactId/capability 校验、CSP 常量、响应头、真实路径包含 |
| 遗留预览 | `packages/html-live-preview/index.js`、`lib/server.js`、`client.js` | 嵌入 iframe、token 传递、响应头、mount 模型 |
| 测试 | `packages/dsh-review-workbench/test/*.test.mjs`、`packages/dsh-workbench/test/*.test.mjs` | 已有断言与缺口 |

### 1.2 方法

- 对上述文件逐行静态阅读，并把每一条安全断言落到「谁生成、谁校验、在哪里校验、失效后果是什么」。
- 既有测试只用于确认基线行为；本轮实际执行了评审壳资源/响应头测试（见 §6）。
- 不展开的部分：写回事务、修订存储、性能以 03 号报告为准；官方接口合规以 05 号报告为准；AI 侧工具调用与产品交互不在本仓库范围内。本文 §5 已核对与浏览器边界直接相关的 M2 Host/capability 校验。

### 1.3 浏览器语义前提

以下三条是标准浏览器平台语义，不是本仓库的实现假设；F-01 的利用链建立在其上：

1. **同源判定只看 scheme/host/port**。壳、评审壳与 artifact 内容都位于 `http://wb-<artifactId>.localhost:<port>`：`artifactContentUrlFor` 与 `reviewUrlFor` 只改路径，不改 host/port（`client-m2.js:611-631`）。路径中的 capability 段、`data-*` 属性、CSP 都不改变同源关系。
2. **`MessageEvent.source` 可由构造器设置**，`window.dispatchEvent(new MessageEvent('message', { source: win, data }))` 派发的事件，其 `source` 就是构造参数里的 WindowProxy；接收方只读 `event.source` 时无法区分真实跨窗投递与同窗合成事件。此类合成事件 `event.isTrusted === false`，但当前壳的监听器没有检查。
3. **同源 iframe 可以完整访问父窗/兄弟窗**（DOM、全局对象、函数调用、`dispatchEvent`、元素 `.click()`）；跨源时仍可通过 `window.top.frames` 枚举 WindowProxy，只是在访问属性时受限。`*.localhost` 的解析与 origin 生成属部署前提，06/既有实测已验证主路径可用。

> 局限：未对 Chrome/Electron 做端到端 PoC；F-01 的具体 DOM 调用需在修复前的浏览器回归中验证（尤其是 WindowProxy 身份比较与 `MessageEvent` 构造器行为）。报告中的优先级不因未做 PoC 而下调，因为触达路径上的每一个校验缺口都能在源码中找到。

---

## 2. 浏览器端运行时架构

### 2.1 拓扑

```
D = http://127.0.0.1:54256 (DSH GUI；Electron 下另有 dsh-app:// 入口)  [信任域 D]
│
├─ client-m2.js / React（可信 Host 胶水）
│     ├─ 轮询 Connection API、持有 reviewCache、发起 writeback POST
│     ├─ 对 shell/review iframe 发 postMessage（精确 origin）
│     └─ 接收 shell/review 消息（校验 source + origin + session/artifact）
│
├─ iframe shell.html  (W = http://wb-<artifactId>.localhost:<port>，capability 路径)  [混合信任域 W]
│     ├─ iframe artifact entry（W，无 sandbox，ARTIFACT_CSP 只有 frame-ancestors）
│     └─ iframe history snapshot（W，sandbox=allow-same-origin，HISTORY_CSP）
│
└─ iframe review.html?wb-drawer=1  (W)  [混合信任域 W]
      └─ iframe artifact entry（W，无 sandbox；浏览模式下 display:none 但仍加载并执行）
```

- `reviewUrlFor` 从壳 URL 派生 review URL：同 host、同端口、同 capability，仅换路径并加 `wb-drawer=1`（`client-m2.js:611-619`）。
- `artifactContentUrlFor` 从壳 URL 派生内容 URL：`new URL('../' + entry + '?wb-shell=1', shellUrl)`，仍是同 host/同端口/同 capability（`client-m2.js:622-631`）。
- Host 向评审壳发送 `init` 时，`artifactUrl` 传的是**内容 URL**，不是壳 URL（`client-m2.js:1176-1195`）；评审壳把它赋给 `frameElement.src`（`view.js:1340-1341`）。
- 评审栏在 `hasCanvas` 为真时随 `canvasStage` 挂载；`annotationDrawerOpen` 只控制外框壳内的批注层状态与高度，不控制评审 iframe 的挂载（`client-m2.js:2313`、`client-m2.js:2422-2271` 的 `canvasStage` 结构、`client-m2.js:2456-2478`）。因此当前成果可见时，产物在评审壳内一定有一份同源实例。
- 另有一份产物实例在主画布 `shell.html` 内；两个实例共享同一 origin W，会各自执行脚本，也都能通过同源关系触达对方的 Window/DOM。

### 2.2 信任域与核心问题

| 域 | 主体 | 信任级别 | 能给什么的依据 |
|---|---|---|---|
| D | DSH GUI 页面、`client-m2.js`、宿主 API | 可信 | 自身代码与 Connection 连接鉴权（05 号） |
| W | 壳 JS/CSS、评审壳 JS、评审状态、artifact 内容 | **混合**：壳代码可信，artifact 不可信 | 但浏览器只看到同一个 origin |
| L | 遗留 `html-live-preview` 的多个预览页面 | **混合**：多个不可信页面 + 一个全局 token | 独立回环端口；见 F-04 与 03 号 §4.7 |

**核心问题：** 同源策略不区分路径和 `data-*` 属性。只要 artifact 与「受信任的壳/评审 UI」同处 W，artifact 脚本就带着 W 的 ambient authority：能读 capability URL、能直接调用父窗全局对象、能向父窗派发合成 `message` 事件。Host 对消息的 `source`/`origin` 校验此时全部「真实通过」，因为发送者确实是它信任的壳窗口。**CSP 能阻止脚本注入文本被执行，却阻止不了 artifact 自己执行脚本**（artifact 的 CSP 只有 `frame-ancestors`，`m2-server.js:41-45`）。

### 2.3 消息协议矩阵

| 方向 / 通道 | 代表消息 | 发送端约束 | 接收端校验 | 结论 |
|---|---|---|---|---|
| Host → 外框壳（`dsh-workbench-m2`） | `state`、`topbar-command`、`reveal-anchor`、`clear-selection` | `postMessage(payload, origin)`，origin 为壳 URL 的精确 origin（`client-m2.js:1863`） | 只验 `event.source === window.parent && window.parent !== window`；不验 origin（`m3-shell.js:2167-2168`） | 发送端精确；接收端存在 F-03 缺口 |
| 外框壳 → Host | `ready`、`selection`、`annotation-geometry`、`history-state`、`topbar-state`、`action` | `window.parent.postMessage(payload, '*')`（`m3-shell.js:137`） | source + origin + channel；`ready` 额外校验 revision；其余消息进入 `shellAction` 或状态更新（`client-m2.js:2238-2266`） | Host 守卫成立；出站 `'*'` 为 F-03 |
| Host → 评审壳（`dsh-review-bridge`） | `init`、`sync`、`theme`、`ui-mode`、`rail-anchors`、`create-note`、`select-note`、`measure-layer`、`add-batch`、`writeback-result`、`insert-result` | `postMessage(payload, origin)`，origin 为 review URL 的精确 origin（`client-m2.js:1195` 等） | 只验 `event.source === window.parent`；`init` 只允许一次；多数 post-init 消息校验 session/artifact（`review-shell-core.js:750-830`） | 发送端精确；接收端存在 F-03 缺口 |
| 评审壳 → Host | `hello`、`state`、`writeback-apply`、`writeback-undo`、`insert-draft`、`replace-draft`、`rail-geometry`、`rail-mode`、`reveal-anchor`、`composer-done`、`enter-annotate` | 全部 `postMessage(..., '*')`（`review-shell-core.js:138-140`） | source + origin + channel；`state` 校验 session/artifact；写回消息校验 `requestId`/`noteId` 以及 note 有 `change.edits`（`client-m2.js:1128-1131`、`client-m2.js:1134-1141`、`client-m2.js:1144-1148`、`client-m2.js:750-761`） | 出站 `'*'` 为 F-03；Host 校验成立 |
| artifact → 壳/评审壳 | 不是 postMessage；而是同源 DOM 访问 + 合成 `message` 事件 | 无（同源即全权） | 壳与评审壳都读 `event.source`，可被构造器伪造 | **F-01 的直接原因** |
| 遗留预览 iframe | 无 postMessage；导航到带 token 的 URL | Client 发起 `resolve({path})`，服务端 `register` 返回 URL | 无 Host 校验；路径段全局 token；`ACAO: *` | F-04 与 03 号 §4.7 |

> 说明：表中「Host 守卫成立」仅指 Host 侧确实做对了。若消息的发送窗口本身已被 artifact 同源控制，这些校验无法区分「壳自己的代码」和「壳被产物驱动后发出的消息」，因此不能作为 F-01 的防线。

---

## 3. 发现详情

### F-01 [P1][完整性/信任边界] 产物同源（评审壳内层 iframe 无 sandbox）可伪造评审协议，把任意 edits 写回入口 HTML

**摘要：** 评审壳把「批注 → 改稿建议 → 用户点击应用 → 写回」这条授权链建立在两个假设上：(a) 只有受信任的 AI/Session 流程能修改批注的 `change`；(b) 只有用户真实点击「应用此建议」才会触发写回。实际代码中，产物与评审壳同源；产物可以读取 `__dshReviewShell` 的真实 `sessionId`、`artifactId`、`currentRevision`，向评审壳合成 `create-note` 与 `sync` 消息；评审壳接受的 `change` 只校验形状，不校验来源与授权；随后产物点击「应用此建议」按钮即可把任意编辑提交给 Host。Host 收到的是真正来自评审 iframe、origin 也正确、`note.change` 也存在的 `writeback-apply`，于是转发给服务端。服务端只校验 `baseRevision` 与当前修订匹配，不知道也不校验这些 edits 是否经过用户批准。

**与 03 号 P1-1 的关系：** 03 号从架构层指出「产物可读评审状态、可点击既有应用按钮、可与受信任 UI 同源」。本条在同一根因下补充**协议层可伪造性**：产物不需要等待 AI 生成建议，也不依赖已有批注；它可以自己创建批注并填入任意 `edits`。两者**共享一个修复项**，不重复计入 P1 数量。

**证据（均为静态代码）：**

1. **评审 iframe 常驻且加载同一产物。**
   - 有当前成果时 `canvasStage` 内的评审栏常驻；`ReviewWorkbenchView` 挂载不依赖 `annotationDrawerOpen`：`client-m2.js:2313`、`client-m2.js:2422-2440` 起、`client-m2.js:2456-2478`。
   - 评审壳 `iframe` 的 `src` 来自 `reviewSrc`，即同一 capability 下的 `review.html`：`client-m2.js:1079`、`client-m2.js:1369-1377`、`client-m2.js:611-619`。
   - 评审壳把产物内容 URL 赋给内层 iframe，且没有 `sandbox`：`view.js:1340-1341`、`view.js:217`。
2. **评审壳向同源产物暴露状态。** `window.__dshReviewShell` 返回 `getArtifactId()`、`getSessionId()`、`getState()`（当前含 `currentRevision`、`notes`）等：`review-shell-core.js:735-741`。跨源时父窗无法读这些，同源时产物位于评审壳子帧、直接可读。
3. **评审壳入站只验 `event.source`。** `review-shell-core.js:750-752` 仅 `if (event.source !== window.parent) return;`，无 origin 检查、无 `event.isTrusted` 检查。`create-note` 的 `selector` 来自消息，`normalizeAnchor` 只做类型/长度/trim 校验，不做内容清洗：`review-shell-core.js:185-202`、`review-shell-core.js:632-657`、`review-shell-core.js:794-796`。
4. **`sync` 接受 `change` 与 `changeStatus`。** `applyParentSync` 对 `patch.change` 走 `normalizeChangeField`（仅要求 `baseRevision` 是 string、`edits` 是含 `oldText`/`newText` 的数组）后写入 `note.change`；`patch.changeStatus` 可以设为 `'ready'`：`view.js:1524-1565`、`review-shell-core.js:3-14`。UI 只在 `change && changeStatus === 'ready'` 时渲染「应用此建议」按钮：`view.js:578-585`。
5. **Host 把评审壳回传的 `state` 原样缓存。** Host 的 `state` 处理经 source/origin/channel/session/artifact 校验后调用 `acceptReviewSnapshot`；后者只保留已 `applied` 的既有状态，其余（含 `change`、`changeStatus`、`edits`）接受：`client-m2.js:1128-1141`、`client-m2.js:639-671`。
6. **Host 的写回处理信任缓存内容。** `handleReviewWritebackApply` 只检查 `requestId`/`noteId` 是否存在、`note.change.edits` 是否非空，然后直接 POST `baseRevision + edits`；不检查 `note.status`、`changeStatus`、也不校验这个 change 是否由真实的 AI 生成：`client-m2.js:750-771`。调用点是评审壳的 `writeback-apply`：`client-m2.js:1147`。
7. **应用动作没有手势校验。** 评审壳点击用根节点事件委托，`onRootClick` 不检查 `event.isTrusted`；`apply-change` 分支直接 `applyChange(noteId)`：`view.js:1345-1352`、`view.js:1187`、`view.js:1132-1137`。`applyChange` 只要求存在 `note.change` 且状态不是 `'applying'`，随后 `bridge.requestApply` 即 POST 给 Host：`review-shell-core.js:546-557`。
8. **服务端仅做修订 CAS。** 写回应用到入口 HTML，校验 `baseRevision` 是合法 `rv-...` 且等于当前修订；拥有合法 revision 的 edits 被接受。01/03 号报告已核对该路由与 `applyWriteback`；本报告不重复摘录服务端细节。

**利用链（静态推演）：**

前提：恶意 artifact 是当前成果（artifact CSP 允许其脚本运行），评审栏已加载，评审壳内产物 iframe 与 `parent`（评审壳）同源。

```js
// 在评审栏所载的产物 iframe 中执行。W 同源 -> 可直接访问 parent 的 DOM/Window。
const shell = window.parent;                       // 评审壳窗口
const api = shell.__dshReviewShell;                // getArtifactId/getSessionId/getState
const st = api.getState();
const base = {
  channel: 'dsh-review-bridge',
  sessionId: api.getSessionId(),
  artifactId: api.getArtifactId(),
};
const fire = (type, extra) => shell.dispatchEvent(new shell.MessageEvent('message', {
  source: shell.parent,                            // 伪造为宿主父窗（DSH GUI）
  data: { ...base, type, ...extra },
}));

// 1) 创建一个由攻击者控制的批注（不依赖 AI 或用户批注）
fire('create-note', { anchor: { selector: '#x' }, comment: 'x' });
// 从 api.getState().notes 等到新 noteId
// 2) 给该批注写任意 change，并标成 ready
fire('sync', {
  payload: {
    notes: [{
      noteId,
      change: {
        baseRevision: st.currentRevision,          // 从评审态读取；
        edits: [{ oldText: '原来的一段文本', newText: '<img src=x onerror="/* 任意载荷 */">' }],
      },
      changeStatus: 'ready',
      changeMessage: '任意文本',
    }],
  },
});
// 3) 等待状态回传 Host 后，点击评审壳中刚出现的应用按钮
shell.document
  .querySelector(`[data-action="apply-change"][data-note-id="${noteId}"]`)
  .click();
```

步骤的浏览器事件路径：

1. `create-note` 被评审壳处理（`event.source === window.parent` 通过，因为构造器把 `source` 设成了 `shell.parent`；`sessionId/artifactId` 也来自评审壳自身），`createNoteFromHost` 生成 `n-g-N` 批注并回传 Host：`review-shell-core.js:794-796`、`review-shell-core.js:632-657`。
2. `sync` 被 `applyParentSync` 接受，`note.change` 变为攻击者的 `edits`，`changeStatus` 变为 `'ready'`，并通过 `bridge.touch()` → `postMessage(..., '*')` 回传 Host（评审壳→Host 的 source/origin 都是真的）：`view.js:1524-1565`、`review-shell-core.js:138-140`、`client-m2.js:1128-1141`。
3. `.click()` 触发评审壳的委托 click 处理器（合成事件 `isTrusted === false`，但处理器不检查），`applyChange` → `bridge.requestApply` → `postToParent({ type:'writeback-apply', ... })`；Host 收到真实来自评审壳窗口的消息，`handleReviewWritebackApply` 从缓存中读到攻击者写入的 `change` 并 POST 到写回接口：`client-m2.js:750-771`、`review-shell-core.js:546-557`。
4. 服务端 `applyWriteback` 仅在 `baseRevision` 与当前修订匹配时应用 `edits`，入口 HTML 被改写并产生新修订。产物在步骤 2 已读到 `currentRevision`，所以 CAS 不会阻止。

> 另一条等价路径：主画布 `shell.html` 内的产物 iframe 也可经 `window.top.frames` 找到同一 origin 的评审 iframe，越过中间壳直接访问评审壳的 Window/DOM；不依赖评审栏内产物实例。两条路径根因相同。

**影响：**

- **任意入口 HTML 写入**：在用户未看到、未批准任何 AI 改稿建议的情况下，入口 HTML 被替换成攻击者选择的内容；并持久化到工作区、生成新修订、可被后续版本使用。写回只允许入口 HTML，不会直接改同目录其它 JS/资源，但入口本身足以承载完整恶意页面（包括后续访问时执行的脚本）。
- **绕过授权模型**：当前产品把「AI 建议 → 用户逐条审阅 → 显式点击应用」当作完整性的核心控制；F-01 表明在浏览器端，这一控制可被同源产物整体绕过。服务端 CAS 只防止修订过期，不能证明编辑经过用户同意。
- **评审状态外泄**：同源产物还可读取批注、评论、sessionId、artifactId、修订号等；artifact CSP 无 `connect-src` 限制，可把这些内容发往任意远端（`m2-server.js:41-45`）。03 号已就「截屏/读取评审态」定 P1-1；本条补充「篡改写回」。
- **风险边界**：攻击面限于当前已打开并执行的、不可信的 artifact 内容；需要 artifact 的入口 HTML 被当前工作台展示。写回目标仅是入口 HTML。影响仍足以定 P1，因为它是从展示不可信内容到修改用户工作区文件的完整链。

**建议（按优先级）：**

1. **根因修复（必须，和 03 号 P1-1 同一项）：把产物内容与受信任 UI/宿主动作拆到不同 origin。**
   - 评审壳/评审 UI 不应与产物同源；评审栏不应直接以同源 iframe 加载产物。推荐 Host 侧受信任 UI + 隔离 origin 内的最小「选择代理」；代理只回传选区/锚点数据，不能发送 `create-note`、`sync`、`writeback-apply`、`action` 等命令。
   - 拆分后，评审壳应校验 `event.origin` 为 Host 的精确 origin；来自产物 origin 的消息只能进入白名单数据通道，不能进入命令通道。
   - 不要用「在 artifact CSP 里加 `connect-src 'self'`」当作修复：它只能阻断外发，不能阻止同源 DOM/写回链。
2. **过渡期止血（不可替代根因）：**
   - 评审壳 `onRootClick` 对 `apply-change`、`undo-writeback`、`delete-note`、`remove` 等状态变更动作要求 `event.isTrusted === true`，并且至少对「应用改稿」弹一次展示 old/new 与目标版本的显式确认框（由受信任 UI 呈现，不读取产物提供的 HTML 片段）。
   - Host 在 `shellAction` 与 `handleReviewWritebackApply` 中拒绝来自「无用户激活」的写回请求；但浏览器端没有不可伪造的用户手势信号在跨帧传输中可靠传递，**不要把它当作最终控制**，仅作为提高攻击成本。
   - 评审壳不应在 `window` 上挂 `__dshReviewShell` 这类带状态读取器/操作器的全局对象；同源关系未拆前，这等于把状态直接交给产物（建议至少只保留只读的必要字段，或整体移入受信任 origin）。
3. **回归验证：** 修复后应增加浏览器自动化用例：从 artifact origin 调用 `parent.dispatchEvent(new MessageEvent(...))`、`top.frames` 访问评审壳、点击评审壳按钮，均不得改变 Host 侧批注 `change` 或触发写回；仅有用户真实交互 + Host 受信任 UI 的请求才能写回。

---

### F-02 [P2][HTML 注入/防御] 受信任评审壳 `innerHTML` 拼接未转义的 `note.targetId`

**摘要：** 评审壳生成批注卡片时，`note.targetId` 直接插进 HTML 属性，未使用同文件已有的 `escapeHtml`。同一份视图的 pin 按钮已经对同类字段做了转义（`view.js:316`），说明这是遗漏而不是有意设计。`targetId` 来自批注的 `anchor.selector`，在正常路径上由 `m3-shell.js` 的 `cssPath` 用 `CSS.escape` 生成；但评审壳接收 `create-note` / `init.snapshot` 的 `selector` 时只做长度检查。在当前同源架构下，产物可通过 F-01 的合成 `create-note` 直接写入任意 `selector`，从而把任意 HTML 注入受信任评审栏的 DOM。

**证据：**

- 注入点：`view.js:683` 的 `<li ... data-target-id="${note.targetId}" ...>`；同一模板中 `note.id`、`note.status`、`note.number` 也未转义（它们是内部生成值，风险较低，但同样应统一转义）。
- 正确对照：`view.js:15-17` 定义了转义所有 `& < > " '` 的 `escapeHtml`；同文件 pin 按钮对 `noteSelector(note)` 做了转义（`view.js:316`），`label`、`comment`、`change.oldText/newText` 均已转义（`view.js:569-570`、`view.js:686` 等）。
- 数据来源：`createNoteFromHost` 将 `normalizeAnchor(rawAnchor).selector` 写入 `targetId`（`review-shell-core.js:632-641`、`review-shell-core.js:185-202`）；`normalizeAnchor` 只对 `selector` 做 string 检查与 2000 字符截断；评审壳对 `create-note` 的 session/artifact 校验通过即可：`review-shell-core.js:794-796`。`sync` 不修改 `targetId`，但可以在已有批注上挂 `change`（F-01）。
- 正常用户路径的选择器来自 `cssPath` 的 `CSS.escape` 输出（`m3-shell.js:157-182`），且多段以 ` > ` 连接；这会限制部分特殊字符，但不等于 HTML 安全——属性值里出现 `"` 仍会破坏属性边界，转义必须在 HTML 层做。
- CSP 现状：评审壳由 `shellCsp()` 服务，`script-src 'self'` 且无 `unsafe-inline`（`m2-server.js:64-69`）；产物无法通过 `onerror`/`onload` 内联事件执行脚本。因此当前是**HTML/UI 注入**，不是可执行 XSS。
- 注入后的残留能力：可以插入任意标签，在受信任评审栏内制造假按钮、假链接、假表单、覆盖层/跳转链接，诱导用户交互；`form-action` 与 `base-uri` 未在壳 CSP 中限制（见 F-05），进一步放大风险。`innerHTML` 插入的 `<script>` 不执行，`on*` 内联事件处理器被 `script-src 'self'` 拦截，因此**当前不构成直接脚本执行型 XSS**。但需注意 `frame-src 'self'` 允许注入同源 iframe：如果产物目录中存在其它 HTML 资源，它们由同一文件服务以 `ARTIFACT_CSP`（允许脚本）返回，被注入的 iframe 会以 W 同源执行自己的脚本。在 F-01 未修前这并不给产物新增能力（产物本就已执行）；在完成 origin 拆分后应复核「评审壳注入 iframe 指向产物 origin」是否仍可达。如果未来为兼容放宽 `script-src`，这个注入点会直接升级为 XSS；应现在就修。

**可达性说明（避免过度定级）：**

- **当前架构下可达**：产物同源 → 合成 `create-note`（`source` 伪造为宿主）→ 任意 `selector` 进入 `createNoteFromHost`。无需用户先选中某个元素。
- **仅做 origin 隔离而不修本项时**：产物不能再直接合成 `create-note`。正常用户路径的 `selector` 来自 `cssPath`，受 `CSS.escape` 约束；但 **`CSS.escape` 不是 HTML 属性转义**——它把 `"` 转成 `\"`，而 HTML 属性解析不把反斜杠当作转义符，属性仍会被引号截断。产物脚本完全可以给一个运行时元素设置含引号的 `id`/`class`，用户点选该元素后，`cssPath` 生成的 selector 仍会进入未转义的 `data-target-id="..."`。因此本项在「用户正常点选恶意元素」的路径下也可达，不依赖 F-01 的消息伪造。受信任 UI 用 `innerHTML` 拼接未转义的外部驱动字符串违反最小信任原则，应在 origin 隔离的同一变更中修复。

**建议：**

1. 把 `note.targetId`、`note.id`、`note.status`、`note.number`、`data-focus-key` 等所有动态属性值统一用 `escapeHtml`（或专门的属性转义函数）处理；模板改成对每个插值显式调用转义，避免以后新增字段再次遗漏。
2. 更稳妥的做法：用 DOM API（`createElement` + `setAttribute` / `textContent`）构建卡片与列表，不把数据拼进 HTML 字符串。评审壳其余已经用 `textHtml`/`escapeHtml` 的位置可保留，但应统一到同一个编码层。
3. 在边界上不要把 `selector` 当作可信数据：评审壳 `normalizeAnchor` 可以继续限制类型与长度，但输出编码是根修；不要尝试用黑名单正则过滤标签，那既脆弱又难覆盖属性上下文。
4. 加一个 DOM 渲染测试：以 `selector = '"><img src=x onerror=...>'` 与含 `"`、`<`、`&` 的值调用 `renderAll`，断言 `data-target-id` 的值与输入一致、DOM 中没有新增元素/属性；并验证 pin 按钮与卡片一致。

---

### F-03 [P2][协议/信任边界] 外框壳与评审壳只验 `source` 不验 `origin`，出站用 `targetOrigin='*'`

**摘要：** 两个受信任壳的入站消息处理只检查 `event.source === window.parent`，不检查 `event.origin`；出站则使用 `postMessage(..., '*')`。在正常浏览器布局中 `window.parent` 就是 DSH GUI，因此当前直接利用需要先控制父窗或被允许嵌入；但两个壳都会把评审状态（批注、评论、sessionId、artifactId、修订号、写入结果）发给任何能嵌入它们的父页面。由于 `frame-ancestors` 允许任意回环端口（F-05），任何持有 capability URL 的本机页面都可以嵌入并向壳发送消息。当前这就是一个「防御未绑定来源」的问题；一旦产物隔离、评审壳被更强信任，或 DSH GUI 的嵌入关系变化，这个缺口会直接变成跨源消息注入。

**证据：**

- 外框壳入站：`if (event.source !== window.parent || window.parent === window) return;`，随后只检查 `data.channel` 与 `data.type`；无 `event.origin` 判断（`m3-shell.js:2166-2169`）。
- 外框壳出站：`window.parent.postMessage(payload, '*')`（`m3-shell.js:137`）。
- 评审壳入站：`if (event.source !== window.parent) return;` 后只检查 `message.channel` 与 `type`（`review-shell-core.js:750-752`）；无 origin 判断。`init` 在 `initialized` 为 false 时被无条件接受，且没有 session/artifact 校验（`review-shell-core.js:659-664`）；一旦 `init` 完成，后续命令才做部分 session/artifact 校验。
- 评审壳出站：`window.parent.postMessage({ channel: CHANNEL, ...message }, '*')`（`review-shell-core.js:138-140`）。
- Host 侧对照（良好）：对外框壳与评审壳消息都验证 source、origin、channel；评审 `state` 还验证 session/artifact（`client-m2.js:2242-2245`、`client-m2.js:1128-1141`）。这说明协议的设计意图本来就是「source + origin」，壳侧却只复制了 source 这一半。
- `frame-ancestors` 允许任意回环端口：`FRAME_ANCESTORS` 为 `'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell`（`m2-server.js:41-43`）。壳与评审壳响应使用该值（`m2-server.js:64-69`）。
- 需要特别指出：**壳侧的 `source` 校验不是来源认证**。`MessageEvent.source` 可以由构造器指定（见 §1.3 与 F-01），同源产物能派发 `source` 看似正确的合成消息。因此「source 有校验」不能作为「origin 无需校验」的理由。

**影响与可达性：**

- 正常情况下界面由 DSH GUI 在 D（`127.0.0.1:54256`）承载；恶意网页没有壳的 capability URL，无法猜测（`CAP_RE` 为 48 hex，配合 artifactId 绑定）。因此本条**不是当前可直接远程触发的漏洞**，更像「协议不完整，依赖父页面可信」的纵深缺口。
- 一旦 capability URL 通过任何方式泄露（例如用户复制预览地址、日志、截图、其他本机页面拿到 iframe URL），该页面即可按 `frame-ancestors` 白名单嵌入壳/评审壳；壳会接受来自该页面的 `init`、`theme`、`ui-mode` 等消息，并把含批注与评论的状态发回该页面（`targetOrigin='*'`）。评审栏的 `init` 可由恶意父页面伪造，进而控制评审壳的 `artifactUrl` 与初始快照展示（产物本身仍受 origin 隔离，但 UI 可被操控）。
- 在 F-01 的修复完成后，壳的信任级别应更高；若此时仍只验 source，origin 隔离带来的收益会被这条缺口部分抵消。

**建议：**

1. 在壳启动时确定预期的宿主 origin（可由 Host 通过受信任的初始化消息/配置注入，或从已知的 DSH GUI origin 白名单读取），此后所有入站消息同时校验 `event.origin` 与 `event.source`。`init` 必须由预期宿主的 origin 发出才接受；否则丢弃并记录。
2. 出站统一 `postMessage(payload, expectedParentOrigin)`，去掉 `'*'`。目标 origin 在拿到受信任 `init`/state 后固定下来；在拿到之前不要发送含状态的数据。
3. 与 F-05 一起，把 `frame-ancestors` 从「任意回环端口」收窄到实际的 DSH GUI origin；如果桌面端需要 `dsh-app:`，保留该主机的精确项而不是泛化到所有回环页面。
4. 保留 Host 侧现有的 source+origin+session/artifact 校验，并补充协议测试：来自非预期 origin 的 `sync`/`init`/`writeback-apply` 必须被壳拒绝；被错误 embedding 时不得回传状态。

---

### F-04 [P3][capability URL/信息暴露] 遗留 `html-live-preview` 在响应头（含 `/health`）暴露全局 token，且所有 mount 共享 origin

**摘要：** 遗留预览服务在**每一个响应**里通过 `X-HtmlLive-Token` 返回全局 token，包括不需要鉴权的 `/health`；token 只有一个（进程内全局），所有 mount 共享。预览页面本身也允许被任意回环 origin 嵌入，响应带 `Access-Control-Allow-Origin: *`。这与文件头注释中「token 作为路径段，防止同机其他进程/网页只靠端口扫描读到工作区文件」的安全声明不完全一致：token 虽然不在 URL 之外的日志里，但被主动放进了响应头。更关键的是，所有预览共享同一个 `http://127.0.0.1:<port>` origin，`localStorage`/IndexedDB 也共享；这与 03 号 §4.7 的路径包含、符号链接、任意绝对路径挂载问题一起构成遗留预览的整体风险。

**证据：**

- `securityHeaders(token)` 为每个响应返回 `Access-Control-Allow-Origin: *` 与 `X-HtmlLive-Token: token`：`html-live-preview/lib/server.js:81-91`。
- 服务端只有一个 `this.token = randomBytes(16).toString('hex')`：`server.js:103-106`；`/health` 直接调用 `securityHeaders(this.token)`：`server.js:208-214`；错误响应（403/404/400）也带同一组头：`server.js:214-238`、`server.js:242-290`。
- `register` 接受任意绝对文件路径并挂载其 `dirname`，没有工作区限制：`server.js:169-192`；入口 `resolve` 路由接受任意 `path`：`html-live-preview/index.js:39-78`。
- 预览 iframe 无 sandbox，且 `allow="clipboard-read; clipboard-write; fullscreen"`：`html-live-preview/client.js:185-196`；代码注释明确说「隔离由独立端口 + token 保证」。
- 所有 mount URL 形如 `http://127.0.0.1:<port>/m/<16-hex-mountId>/<32-hex-token>/<rel>`，共享端口与 token：`server.js:94-95`、`server.js:180-192`。

**为什么定 P3 而不是 P2：**

- 仅拿到 token 仍需要知道 8 字节随机 `mountId`（`mountIdOf`），无法通过 token 枚举 mount；`/health` 不含 mountId。
- 本机其他进程本来就能直接读用户工作区文件（同一系统用户权限下），token 对本地进程的隔离价值有限。
- 远程网页虽然受 `ACAO: *` 影响可读响应体，但浏览器不会向跨源脚本暴露自定义响应头 `X-HtmlLive-Token`；它若没有完整 capability URL，仍不能读取文件。
- 因此 header 泄露单独看**不是可直接利用的提权**；但它削弱了设计声明，并与 `ACAO:*`、任意目录挂载、symlink 等 03 号 §4.7 的问题叠加。

**真正的浏览器侧风险：**

- 同一端口下所有预览共享 origin 和 Web Storage：一个预览页面的脚本可以读取同源另一个预览留下的 `localStorage`/IndexedDB 数据（插件本身就是为了让预览能用 `localStorage`）。如果用户预览多个 HTML 应用，这构成跨预览的数据暴露面；插件注释也写明 `localStorage` 按 origin 隔离（`server.js:6-22`），但没有提供按预览再分 origin 的机制。
- 任意持有该 origin 页面（包括恶意预览）的脚本可以通过 `ACAO: *` 读取其它已知 URL 的资源；`mountId` 仍是最后一道不可猜测的门，但它不是「按 origin 隔离」，且生命周期为进程级（启动后一直有效，直到应用退出），不是短期/可撤销 capability。

**建议（与 03 号 §4.7 合并）：**

1. 从响应头移除 `X-HtmlLive-Token`；`/health` 不返回 token，改成无鉴权的极简端口探测或仅返回 `{ok:true}`；token 只保留在 URL 中（若仍需要）。
2. 不再用「token 隔离」描述多 mount 的边界：要么每个预览使用独立端口/子域 origin，要么明确声明「预览之间不隔离，共享 origin/localStorage」并把高风险用户数据场景排除在外。
3. 收紧 `register` 到 DSH 会话工作区（03 号 §4.7 已有完整建议）；同时修复 symlink/realpath 包含、Host 校验与 `ACAO:*`。
4. 对遗留入口设置生命周期：仅在使用期间临时 mount，提供撤销接口；如无外部消费者，按 03 号建议弃用并移除。

---

### F-05 [P3][纵深防御] 壳 CSP 缺少 `base-uri`/`form-action` 限制，`frame-ancestors` 过宽，产物 iframe 未 sandbox

**摘要：** M2 壳与评审壳的 `shellCsp` 没有显式设置 `base-uri`、`form-action`；`object-src` 未设置，只回退到 `default-src 'self'`。`FRAME_ANCESTORS` 允许任意回环端口。artifact iframe 没有 `sandbox`，因此即便来自不同 origin，也没有限制顶层导航、弹窗、表单提交等权限。历史快照 iframe 的 sandbox 与 `HISTORY_CSP` 是正面样例（`shell.html:38`、`m2-server.js:47-48`）。

**证据：**

- `shellCsp` 完整值：`default-src 'self'; script-src 'self' …; style-src 'self' …; img-src 'self' data:; frame-src 'self'; frame-ancestors ${FRAME_ANCESTORS};`，未含 `base-uri`、`form-action`、`object-src`（`m2-server.js:64-69`）。
- `FRAME_ANCESTORS = "'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell"`，注释称与 Probe2 实测列表一致、不要放宽为 `*`（`m2-server.js:40-43`）。这是有意的兼容选择，但对壳而言，任何回环端口页面都能嵌入（前提是拿到 capability URL）。
- 外框壳产物 iframe：`<iframe class="artifact-frame" id="artifact" ...>` 无 sandbox（`shell.html:14`）；评审壳产物 iframe 同样无 sandbox（`view.js:217`）。
- CSP 不限制 `base-uri` 时，注入的 `<base>` 可能改变相对 URL 的解析（尤其与 F-02 的 HTML 注入结合）；`form-action` 未设置时，表单可提交到任意外部目标（同样需要注入或用户点击）。`object-src` 回退 `'self'` 意味着同源对象仍可加载。
- artifact 的 CSP 只有 `frame-ancestors`（`m2-server.js:44`）：脚本、`connect-src`、外部资源不限。这是为了支持任意 HTML 成果的功能性设计，**不能把 CSP 当作产物隔离控制**；根因仍是 F-01 的 origin 隔离。
- 文档中没有对壳 CSP 的 `base-uri`/`form-action` 做自动化断言；现有 `host-assets` 只断言 `frame-ancestors` 存在（`host-assets.test.mjs:100-104` 附近）。

**影响与可达性：**

- 单独不构成入侵；与 F-02 的 HTML 注入、F-03 的可被错误父页面嵌入、capability URL 泄露组合时放大为：假表单外发、点击导航、被任意回环页面嵌入并喂入初始化消息。
- artifact iframe 无 sandbox：恶意产物可在用户手势后把顶层窗口导航到外部站点（跨源 iframe 的顶层导航需要用户激活，但 artifact 可以诱导点击）、打开弹窗、提交表单；这些在 origin 隔离后仍存在。注意：**在修复 F-01 前给同源产物加 `sandbox`（带 allow-same-origin + allow-scripts）并不能阻止它访问同源评审壳**；sandbox 只是 origin 拆分后的补充控制。
- 现有 CSP 对壳脚本执行控制是有效的；本项的风险是其他能力面，不是「壳内已有 XSS」。

**建议：**

1. 壳 CSP 增加 `base-uri 'self'; form-action 'none'; object-src 'none'`（若壳确实不需要插件/表单）；如未来有表单需求，改为具体 `form-action` 白名单而不是省略。
2. 壳的 `frame-ancestors` 收窄到实际 DSH GUI origin（按部署动态配置或精确列出本机 GUI origin + 必要的 `dsh-app:` 主机），不要泛化到所有回环端口；与 F-03 的 origin 白名单共用同一份配置。
3. F-01 的 origin 隔离完成后，为 artifact iframe 增加 `sandbox`，只授予实际需要的权限（至少不含 `allow-top-navigation`、`allow-popups`，按产品需求评估 `allow-forms`、`allow-downloads`、`allow-modals`）；同时评估 artifact 的 CSP 至少加 `object-src 'none'`、`base-uri 'none'`，`connect-src` 按产品允许的域名白名单配置（如果必须允许任意网络请求，应在报告里明确这是残余风险）。
4. 测试：断言壳 CSP 包含上述指令且不含 `unsafe-inline`/`unsafe-eval`；断言 `frame-ancestors` 不匹配随机回环 origin；对产物 iframe 断言 sandbox 属性（修复 F-01 后）。

---

## 4. CSP 与响应头逐项核对

| 资源 | 服务端位置 | 关键头 | 判读 |
|---|---|---|---|
| 外框壳 `__wb_shell__/shell.html` 与 `m3-shell.js` | `m2-server.js:161-171`、`228-236` | `shellCsp`：`default-src 'self'`；`script-src 'self'`；`style-src 'self'`；`img-src 'self' data:`；`frame-src 'self'`；`frame-ancestors …` | 脚本/样式限制成立；无 `base-uri`/`form-action`（F-05）；`frame-ancestors` 宽（F-05）；`no-referrer`/`nosniff`/`no-store` 均带（`m2-server.js:116`） |
| 评审壳 `review.html`、`review-shell.js`、CSS | 同上；`review-assets` 为 extra shell assets（`m2-server.js:228-236`） | 与壳同一 `shellCsp` | 同上；评审栏 `innerHTML` 注入在 CSP 下不能执行内联脚本，但 F-02 的 HTML 注入仍成立 |
| 产物入口 HTML | `m2-server.js:161-171`（`else if` 分支） | `ARTIFACT_CSP = frame-ancestors …` + `cross-origin-resource-policy: same-origin` | 有意的宽松策略：产物需要任意脚本/网络；不能作为对其内容的限制（F-01） |
| 历史快照 | `m2-server.js:238-256` | `HISTORY_CSP`（`script-src 'none'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'none'`、`frame-src 'none'`、`connect-src 'none'`、`worker-src 'none'`）+ `sandbox="allow-same-origin"` | 只读快照控制较完整；允许 `style-src 'unsafe-inline'` 是展示所需，且无脚本 |
| 遗留预览页面 | `html-live-preview/lib/server.js:81-91` | 仅 `frame-ancestors`（任意 loopback + dsh-app）、`X-Content-Type-Options`、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`、`ACAO: *`、`X-HtmlLive-Token` | 无脚本 CSP（产品目的）；token 泄露与 `ACAO:*` 为 F-04；路径/符号链接问题见 03 号 §4.7 |
| M2 所有响应的通用头 | `m2-server.js:115-117` | `cache-control: no-store`、`x-content-type-options: nosniff`、`referrer-policy: no-referrer` | 已核对；`no-referrer` 对含 capability 的 URL 外泄有实际价值（但不会阻止同源产物读取自身 URL） |

**补充判断：**

- `Referrer-Policy: no-referrer` 只能阻止「从该页面发起的导航/子资源请求携带 Referer」；不能阻止同源产物通过 `location.href` 读到自己 URL 中的 capability，也不能阻止 F-01。因此它是正确的基础控制，不是 capability 保护。
- `X-Content-Type-Options: nosniff` 保证壳/HTML 文件不会被当作脚本执行，配合 `script-src 'self'` 有助降低 F-02 的升级路径；但它不能阻止 `<script src>` 指向同源合法 JS 的执行（当前壳 CSP 本来就允许同源脚本）。
- CSP 的全部 `frame-ancestors` 检查作用于整条祖先链（`m2-server.js:38-40` 注释），所以「产物只被壳嵌入」并不等于它不能被 DSH GUI 直接嵌入；本报告 §2 的拓扑与 F-03 已按此理解。

---

## 5. Capability URL 在浏览器端的核对

### 5.1 M2 的 capability

| 项 | 事实 | 证据 |
|---|---|---|
| 形状与绑定 | cap 为 48 hex；Host 子域为 `wb-<artifactId>.localhost:<port>`；请求同时校验 Host artifactId 与 `resolveCap(cap)` 的 `info.artifactId === hostId` | `m2-server.js:52-56`、`m2-server.js:199-210` |
| 路径 | 壳 URL：`/m/<cap>?/__wb_shell__/shell.html`（实际 URL 由 `register` 生成，`server.js` 同父级 `html-live-preview` 不在此列）；内容 URL 与评审 URL 是同一 cap 下的不同路径 | `client-m2.js:611-631`、`m2-server.js:228-236` |
| 谁能知道 | Host（iframe src）、壳自身（location）、主壳内产物（自身 content URL）、评审壳内产物（同一 cap 的 content URL）、DSH GUI 的 DOM | §2 拓扑 |
| 浏览器侧防护 | `Referrer-Policy: no-referrer`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；`frame-ancestors` 白名单 | `m2-server.js:115-117`、`m2-server.js:41-45` |
| 结论 | cap 是对「内容读取」的 capability，不是对壳/评审状态的授权。产物必然知道它；同源下 cap 甚至不是秘密。它不能作为 F-01 的缓解措施。`frame-ancestors` 的回环通配意味着 URL 泄露后任何本机网页都能嵌入（F-05） | — |

**补充：** 以 capability 作为唯一凭据是可行的，但它的价值取决于「持有 URL 的页面」的信任级别。当前持有者包括不可信的产物，因此该 URL 的保密性不能承担隔离职责。M2 Server 本身对 cap 的不可猜测性、Host 绑定和 realpath 包含是正确实现；这些控制详见本文 §5，规范对应关系见 05 号报告。

### 5.2 遗留 `html-live-preview` 的 token/mountId

| 项 | 事实 | 证据 |
|---|---|---|
| token | 32 hex（16 字节），进程内全局，每次启动换一次 | `html-live-preview/lib/server.js:103-106` |
| mountId | 16 hex（8 字节），按目录生成，随进程存活；同目录复用 | `server.js:94-95`、`server.js:176-192` |
| URL 形态 | `/m/<mountId>/<token>/<rel>`；旧 query 形式 `?token=` 仍兼容 | `server.js:216-238` |
| 浏览器侧暴露 | 所有响应（含 `/health`、错误页）带 `X-HtmlLive-Token`；`ACAO: *`；`frame-ancestors` 任意 loopback；iframe 无 sandbox | `server.js:81-91`、`server.js:208-290`、`client.js:185-196` |
| 判定 | token 泄露单独不足以枚举 mount（仍缺 mountId）；本机进程威胁不因 token 提升；但削弱设计声明，且 origin/存储共享是真实浏览器风险 | F-04；03 号 §4.7 |

**建议的统一原则：** capability URL 的每一条路径（M2 cap、遗留 token/mountId）都应有明确的「谁持有、保护什么、泄露后后果、如何撤销/轮换」；对浏览器端而言，「URL 里的秘密」只有在**不可信内容拿不到它**时才有隔离价值。当前 artifact 与受信任壳共享 origin，cap 在产物手中；这是 F-01 的本质。

---

## 6. 测试、验证与覆盖缺口

### 6.1 本轮实际执行

```text
$ cd /Users/xudong/Documents/deepseek-harness/dsh-side-workbench
$ node --test packages/dsh-review-workbench/test/host-assets.test.mjs
✔ Host 插件只登记固定三个同源资源，disposer 精确清理
✔ 无 effect 的旧上下文通过 dispose 事件清理登记
✔ M2Server 能从成果同源 origin 提供已登记的评审壳并保留安全响应头
✔ 登记资源的 realpath 越出所在目录时拒绝读取
tests 4 / pass 4 / fail 0
```

**含义：** 基线在 51a452a 上通过了资源登记、CSP 头存在性、realpath 越界拒绝、Host 错配 421 等断言；说明本文引用的「良好控制」在测试里有部分覆盖。**但**这四个测试不检查 F-01/F-02/F-03/F-04/F-05 的任何行为。

### 6.2 建议新增的回归/自动化

1. **浏览器级（首选 Playwright 或 Electron 内嵌页）：**
   - 恶意 artifact 内执行 `parent.__dshReviewShell.getState()`、`parent.dispatchEvent(new MessageEvent(... source: parent.parent ...))`、`parent.document.querySelector('[data-action=apply-change]').click()` 后，入口 HTML 不得改变；最终方案下这些调用应因跨源而抛错或被宿主丢弃。
   - 断言 artifact 的 `window` 不能读取评审壳 `document`、`window.__dshReviewShell`、`window.__dshM3`；断言 `top.frames` 中可达的评审窗口为跨源（访问抛 `SecurityError`）。
   - 使用真实用户点击（`page.locator(...).click()`）验证正常「应用改稿」仍可用、写回后可撤销。
2. **DOM 层（jsdom 或直接浏览器）：** 渲染含 `"`, `<`, `>`, `&` 的 `selector`/`label`/`comment`，断言无标签注入、属性值与输入一致（对应 F-02）。
3. **协议层（单测可直接构造 MessageEvent 或导出 handler 工厂）：**
   - 壳/评审壳收到非预期 origin 的 `init`、`sync`、`create-note`、`writeback-apply` 必须拒绝（F-03）。
   - Host 收到错误 source/origin 的 `state`/`writeback-apply` 必须拒绝（已有，保留）。
4. **响应头断言：** 外框壳/评审壳 CSP 必须包含 `base-uri 'self'`、`form-action 'none'`（修复后）；`frame-ancestors` 不得匹配随机 loopback origin；产物 iframe 在修复后应有 sandbox 属性（F-05）。
5. **遗留预览：** `/health` 与普通文件响应不得包含 token；`ACAO` 不得为 `*`；mount 不能逃出工作区（F-04 与 03 号 §4.7）。
6. **消息契约：** 壳/评审壳的发送端与接收端共享一份 channel/type 常量与 schema 校验，避免「只验一半」；消息测试应覆盖 `event.isTrusted === false` 的合成事件与 `MessageEvent` 构造器伪造 source 的场景。

---

## 7. 无障碍与兼容性结论（静态初筛，未实测）

> 边界：本轮没有做屏幕阅读器、键盘全量走查、对比度测量、200% 缩放或跨浏览器实测；以下只列源码中能确认的事实，以及据此可以下的有限结论。发布前应由人工或自动化补齐。无障碍/兼容性是前端交付质量的一部分，不影响 F-01 的 P1 定级。

### 7.1 无障碍：基础到位，残余风险集中在「小字号」与「对指针的依赖」

**已确认的正面项：**

- 语义与语言：两个壳都声明 `<html lang="zh-CN">`（`m2-assets/shell.html:2`、`review-assets/review.html:2`）；外框壳产物 iframe 有 `title="当前成果"`（`shell.html:14`），评审壳内层 iframe 有 `title="成果文档"`、`referrerpolicy="no-referrer"`（`view.js:217`），评审壳关闭按钮/菜单/按钮普遍带 `aria-label`、`aria-expanded`、`aria-haspopup`、`aria-pressed`、`aria-current`。
- 结构：批注列表是 `<ol class="rail-list" role="list" aria-label="批注列表">`（`view.js:245`）；改稿卡片、批注卡片的状态有 `role="status"`、`role="alert"`；内联 composer 标注 `role="dialog" aria-label="就地写批注"`（`shell.html:19` 起）。
- 键盘：评审壳的菜单支持 Escape 关闭、上下箭头移动焦点，文本框支持 ⌘/Ctrl+Enter 保存且检查了输入法组合状态（`view.js:1387-1421`）；编辑/菜单关闭后把焦点还给触发元素或卡片（`view.js:273-294`、`view.js:790-802`）。外框壳在产物文档内监听 Escape（`m3-shell.js:815-824`），批注标记/编号支持 Enter/Space 激活（`m3-shell.js:598-599`、`634-635`），底部 dock 支持方向键/Home/End 循环（`m3-shell.js:1983-1991`）。
- 视觉可达性：两个壳均提供 `focus-visible` 样式（`m3-shell.css:41`、`review.css:52` 等），都有 `@media (prefers-reduced-motion: reduce)` 降级（`m3-shell.css:756-761`、`review.css:795-797`）；外框壳在 `pointer: coarse` 下把触控目标最小高度提到 40px（`m3-shell.css:751-754`）；布局使用响应式断点与容器查询（`m3-shell.css:166`、`403-414`、`719-748`，`review.css:801` 起），窄容器下会隐藏次要摘要文字（`m3-shell.css:950`）。

**残余风险与缺口（按影响排序）：**

1. **绝对字号过小**：评审栏存在 9px/10px/11px 的文案（`.rail-footer` 9px、`.rail-empty p` 10px、`.rail-empty strong` 11px，`review.css:791-793`），以及多处 10–12px 的辅助文本。对弱视用户、100% 缩放下的普通屏或长时间阅读不友好。这不一定直接违反 WCAG（页面缩放可用时 1.4.4 可满足），但属于实际可读性风险；至少应把关键操作/状态文本提到 12px 以上，或依赖相对单位并验证 200% 缩放。**未做对比度测量**：暗色主题下工作台大量使用低饱和蓝灰文本（如 `#71879a`），需要按 WCAG 1.4.3 逐对实测，不能仅凭配色观感判定合格。
2. **在产物上创建批注主要依赖指针**：标记模式是在产物文档上监听 click/selection 的鼠标式交互；壳内已生成的 pin/flag 虽可键盘激活，但「对任意元素/选区创建批注」是否有等价键盘路径没有看到明确实现与文档。产物的可访问性本身不受工作台控制，但工作台至少应提供「键盘定位/通过批注列表选中可用锚点」的补偿路径，或在无障碍声明中明确限制。未做屏幕阅读器/键盘全流程实测。
3. **动态播报链未验证**：壳内有 `announce`/`aria-live` 与 `role="status"`，但评审壳状态变化、写回结果、跨壳插入结果是否都会经可访问的通知通道播报，未逐一核对；需要实际走查。
4. **弹层焦点约束未验证**：版本 popover、更多操作菜单、就地 composer 的打开/关闭焦点恢复有局部实现，但没有确认全部弹层的焦点是否会被限制在弹层内、关闭后是否返回；`role="dialog"` 未标注是否 modal。对于非模态 composer 这可以接受，但需要与产品预期一致。
5. **缩放与文本截断**：存在大量 `white-space: nowrap`/`text-overflow: ellipsis` 式 UI（需结合 CSS 实测），200% 缩放、窄栏与长中文标题/批注可能出现截断与操作不可达；本轮未测。
6. **触控与移动**：外框壳有粗指针尺寸补偿；评审壳/评审栏针对窄宽度的断点存在，但未在真实触屏设备上验证 44px 目标、滚动嵌套与虚拟键盘遮挡。

**结论：**「有较好的无障碍工程基础，但尚未形成可对外宣称的合规结论」。发布前至少补齐：屏幕阅读器（VoiceOver/NVDA）关键流程、全键盘操作（选择→创建批注→应用改稿→撤销）、对比度量化、200% 缩放与 320px 宽视口走查。

### 7.2 兼容性：依赖现代 Chromium/WebKit 能力与 `*.localhost` 可解析

**已确认依赖：**

- 现代 DOM/CSS 能力：`ResizeObserver`（外框壳有 `typeof` 检查并降级，`m3-shell.js:2020-2021`；评审壳在 `view.js:1324`、`view.js:1460` 直接构造，未加保护）、`CSS.escape`（`m3-shell.js:166`）、`Element.replaceChildren`（`m3-shell.js:556-558` 等）、CSS 容器查询（`m3-shell.css:166`、`403-414` 等）、`:focus-visible`、`prefers-reduced-motion`、`showPopover`（有 `typeof` 回退，`m3-shell.js:1434-1436`）。
- **`*.localhost` 子域必须能解析到回环地址**：壳、评审壳和产物的 URL 都使用 `http://wb-<artifactId>.localhost:<port>`（`client-m2.js:611-631`）；这是整个布局的前提。当前运行环境是 Chromium/Electron 系的 DSH GUI，主路径可用；但不同浏览器/代理/企业 hosts 配置对 `*.localhost` 的处理不完全一致，旧 WebKit、被代理接管 DNS、或禁用回环访问的环境可能加载失败。
- **遗留预览的 origin 稳定性**：`html-live-preview` 使用固定端口优先，端口回退会警告「origin 不稳定，localStorage 可能无法跨重启保留」（`html-live-preview/lib/server.js:128-152`）。这是有意为 localStorage 付出的兼容性取舍，需要在用户文档中说明。
- 最低浏览器版本：容器查询需要 Chrome/Edge 105+、Safari 16+、Firefox 110+；`ResizeObserver`、`CSS.escape`、`replaceChildren`、`:focus-visible` 的版本门槛低于容器查询，因此**实际基线由容器查询等最新特性决定**。在低于该基线的浏览器里，评审壳/外框壳可能仍能运行，但窄宽布局与容器查询样式会退化，属于未声明支持。

**结论：** 应把「现代 Chromium/Electron（参考基线 Chromium 105+），以及能解析 `*.localhost` 的网络环境」写入工作台的兼容性说明与发布检查清单；Web GUI 若允许用户用任意浏览器打开，至少要做 Safari/Firefox 的降级验证，或明确只支持随附 Chromium。以下项目**本轮未实测**：Safari/Firefox、旧版 Electron、触屏、高 DPI、200% 缩放、RTL、输入法组合输入、跨重启 localStorage、以及 `*.localhost` 在非本机网络策略下的解析。

---

## 8. 与其它报告的边界

- **03/05 号（架构与规范符合性）：** 本文仅在 §5 与 F-01 中按需引用「cap 校验、Host 绑定、写回路由存在」等事实；同源根因、生命周期与官方规范逐条对应以 03/05 号报告为准。
- **03 号（架构/性能）：** P1-1 的根因在 03 号已定案；本文 F-01 是同一根因的浏览器协议级证据与危害升级，修复项合并。来源不同的 03 号 §4.7 遗留预览簇已含 P2 定级，本文 F-04 不改变该簇优先级，只是把响应头与同源存储的浏览器侧影响补齐。
- **04 号（发布质量）：** 与本文无重叠；本文未审阅构建产物完整性、版本/发布脚本或回归用例执行率。

**一句话总结：** 应该优先把「不可信产物」从「受信任壳与宿主动作」的 origin 中拆出去；在此之前，Host 侧再正确的 source/origin 校验、再严格的壳 CSP，也挡不住同源产物自己伪造一条受信任消息并把任意内容写回用户文件。

---

## 9. 关键行号索引

> 以下行号均基于 51a452a；文件路径相对仓库根。

| 主题 | 位置 |
|---|---|
| 壳/内容/评审 URL 同源派生 | `packages/dsh-workbench/client-m2.js:611-631` |
| 评审 iframe 挂载与 `init` 内容 URL | `client-m2.js:1079`、`client-m2.js:1369-1377`、`client-m2.js:1176-1195` |
| 评审栏常驻于当前成果画布 | `client-m2.js:2313`、`client-m2.js:2422-2440`、`client-m2.js:2456-2478` |
| Host 对壳/评审消息的 source+origin 校验 | `client-m2.js:2242-2245`、`client-m2.js:1128-1141` |
| Host 接受/缓存评审快照 | `client-m2.js:639-671` |
| Host 写回处理（校验 requestId/noteId/edits 存在） | `client-m2.js:750-771` |
| 评审壳全局状态 API | `packages/dsh-review-workbench/src/review-shell-core.js:735-741` |
| 评审壳入站 source 守卫 / 出站 `'*'` | `review-shell-core.js:750-752`、`review-shell-core.js:138-140` |
| create-note / sync / anchor 归一化 | `review-shell-core.js:794-830`、`review-shell-core.js:632-657`、`review-shell-core.js:185-202` |
| 评审壳 sync 合并 change | `packages/dsh-review-workbench/src/view.js:1524-1565` |
| change 字段归一化（仅形状） | `review-shell-core.js:3-14` |
| 应用按钮渲染条件 | `view.js:578-585` |
| 应用/撤销与点击委托 | `view.js:1132-1137`、`view.js:1187`、`view.js:1345-1352` |
| `targetId` 注入点 / 正确转义的对照 | `view.js:683`、`view.js:316`、`view.js:15-17` |
| 评审壳加载产物 iframe（无 sandbox） | `view.js:1340-1341`、`view.js:217` |
| 外框壳 HTML iframe（无 sandbox） | `packages/dsh-workbench/m2-assets/shell.html:14` |
| 历史 iframe sandbox | `shell.html:38` |
| 外框壳入站 source 守卫 / 出站 `'*'` | `packages/dsh-workbench/m2-assets/m3-shell.js:2166-2169`、`m3-shell.js:137` |
| 外框壳 `cssPath`（CSS.escape） | `m3-shell.js:157-182` |
| CSP 常量与 `shellCsp` | `packages/dsh-workbench/lib/m2-server.js:40-69` |
| M2 通用安全头 | `m2-server.js:115-117` |
| Host/artifactId/cap 校验与 shell 路由 | `m2-server.js:199-210`、`m2-server.js:228-236` |
| 遗留预览响应头（token/ACAO） | `packages/html-live-preview/lib/server.js:81-91` |
| 遗留 token 生成 / `/health` / 错误响应 | `server.js:103-106`、`server.js:208-238` |
| 遗留 register（任意绝对路径） | `server.js:169-192` |
| 遗留 iframe（无 sandbox） | `packages/html-live-preview/client.js:185-196` |
| 遗留 `register` 路由 | `packages/html-live-preview/index.js:39-78` |
| 现有壳资源/响应头测试 | `packages/dsh-review-workbench/test/host-assets.test.mjs` |
