# 共享案台 M2b 验收报告（已验收）

> **状态（2026-12-23 08:42 CST）：用户明确回复「验收通过，请继续检讨接下来的迭代计划」，确认 M2b 验收通过。** 实现、离线回归、真机自动化与证据已于 2026-12-22 完成并归档，功能代码与证据保持 `e34ae0b`；NF-1（WI-362）与 AT-218 已销账。截至状态写回，该分支尚未推送。

范围来自用户批准的 [M2b 计划建议](m2b-plan-proposal.md)：先过入口预检门，再让工作区点击 HTML 进入同一间共享案台，并统一完整重启后的指认恢复提示。版本回看、多条批注、桥接 SDK 与多制品适配器等后置项未启动。

## 1. 已交付什么

### 1.1 工作区点击 HTML 进入共享案台

- 入口只在 **用户点击打开 HTML 并产生新的文档导航** 时触发：接的是公开文档工具栏动作槽 `sidebar.right.tab.document.action`，同时覆盖内置 HTML 预览的 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/html` 与本地预览的 `@local/html-live-preview/html`。不替换文档路由，不改 DSH 本体，不添加第二套查看器。
- Client 用公开的 `useTabInfo()` / `useResource()` / `sessionId` 与导航 revision 识别新点击，向 Host 专用路由 `POST /api/dsh-workbench/m2/entry` 提交 `{ sessionId, path }`。Host 的 `resolveM2Entry` 只从权威会话表 `ctx.sessions.get(sessionId)` 取 cwd，不接受请求体里的 cwd；之后复用 `manager.present` 同一套路径、可读性、扩展名与越界校验。没有新增 AI 可调用的登记工具或写文件方法。
- 首次进入只登记被点的那一份（标题为文件名，正文仍来自源 HTML）；已在当前会话则聚焦原成果。聚焦不改变成果 id、稳定 origin、修订、站点存储、指认回执与列表顺序；需打开时递增 `openSeq`，由既有工作台响应聚焦。源 HTML 全程只读，验证前后 sha256 不变。
- 登记/聚焦成功后，用既有公开动作 `tab.actions.openTab('workbench', { replaceTab: true })` 打开同一间共享案台；若工作台已经在面板里，则关闭不再需要的 HTML 预览标签，不叠第二份预览。无当前会话、文件不可用、越界、非法扩展、隐藏文件、符号链接或不可读文件均被拒绝；可见错误支持重试/关闭，失败请求不新增隐藏登记，也不扰动既有成果、修订或指认。
- 实现位于 [client-m2.js](../packages/dsh-workbench/client-m2.js) 与 [index.js](../packages/dsh-workbench/index.js)；回归在 [verify-m2b-entry.mjs](../packages/dsh-workbench/verify-m2b-entry.mjs)。

### 1.2 NF-1：完整重启后的指认提示一致

- 外层区分本地新指认与恢复来的指认，并用 target 的 `createdAt` 与本页启动时间区分 `reloaded`（完整重载恢复）与 `other-window`（另一窗口同步）；只有后两种才向外层显示恢复来源说明。完整重启仍有效的回执与 target 保持当前，仍只经输入框引用入口写入下一句，不自动发送。
- 完整重载后外层说明：**「页面已重新载入，页内高亮未恢复；已恢复上次有效指认，可继续引用。」** 内层「已选概要」不再显示普通的「已选元素」，而是 kicker **「页内高亮未恢复」**、badge **「外层已恢复 · 元素」**（文字类对应文字），详情提示同一恢复事实，并保留选择器与摘录。内层没有伪造选区或页内高亮。
- 另一窗口同步显示「外层已同步」而不谎称页面重载；本地新选择仍显示普通已选概要且确实有页内高亮。修订变化或发现成果不可用使旧回执失效，失效/被替换的指认不显示为有效概要、不能引用、跨重启后也不会被误报为「已恢复」。
- 恢复来源按事实区分：本页 JS 生命周期内记下自己成功创建的回执；从文件树重开案台或在案台列表切到别的成果再返回时，画面实际重建、页内高亮已丢，因此本页旧回执也显示「页面已重新载入」，不因回执创建时间晚于页面启动而误报「另一窗口」。整页重载后记录清空，早于页面启动的回执归为旧页面恢复，另一窗口随后创建的新回执归为同步。对应真机回归 L12c–L12e。
- 实现位于 [client-m2.js](../packages/dsh-workbench/client-m2.js) 与 [shell.html](../packages/dsh-workbench/m2-assets/shell.html)；真实渲染回归在 [verify-m2.mjs](../packages/dsh-workbench/verify-m2.mjs) 的 `verifyNf1RecoveryUi` 与 [verify-nf1-harness.js](../packages/dsh-workbench/verify-nf1-harness.js)。

## 2. 验证证据

| 门 | 最终结果 | 证据 |
|---|---|---|
| 入口预检门（真实安装的 DSH，7 项） | **7/7 通过**：能识别点击 HTML 的绝对路径/会话/新导航 revision，并能公开触发现有共享案台、原位替换预览 | [预检说明](evidence/m2b-preflight-20261222/README.md)、[结果](evidence/m2b-preflight-20261222/summary.json)、[截图](evidence/m2b-preflight-20261222/02-after-click-workbench.png) |
| 默认离线回归 `npm run verify` | **通过**：既有预览三组；探针 1–3；M1 核心/Host/UI；M2a 回归 **326 项**（含 NF-1 真渲染 50 项）；M2b 入口离线 **75 项** | [npm-run-verify.log](evidence/m2b-final-20261222/npm-run-verify.log)、[NF-1 详细日志](evidence/nf1-render-20261222/verify-m2-verbose.log) |
| M1 独立集成 `node packages/dsh-workbench/verify-m1-integration.mjs` | **398/398**，真实 headless Chrome 下选区、引用、暂缓、竞态、安全头与只读回归全通过 | [verify-m1-integration.log](evidence/m2b-final-20261222/verify-m1-integration.log) |
| M2b 真机自动化 `npm run verify:m2b-live` | **34/34**：场景 A（安装 `html-live-preview`）**28 项**、场景 B（不安装它，走内置 HTML 路径）**6 项**；两个隔离 `DSH_HOME`、各自新会话；浏览器未捕获 JS 异常 | [live-verify.log](evidence/m2b-live/live-verify.log)、[result.json](evidence/m2b-live/result.json)、同目录 8 张截图与 [DSH 日志](evidence/m2b-live/dsh-log-redacted.txt) |

### 2.1 真机自动化实际做了什么

脚本是 [verify-m2b-live.mjs](../packages/dsh-workbench/verify-m2b-live.mjs)，在 macOS 用安装的 DeepSeek Harness 应用与 Google Chrome（headless + CDP）运行。它把当前仓库的插件复制到临时目录与隔离 profile，只在**临时副本**把共享案台默认端口改为另一个空闲端口，使 DSH、Chrome 调试、共享案台的三个端口彼此独立；不改正在用的桌面 profile，不调用模型，不需要模型/登录凭据（首次「开始使用」弹窗由脚本关闭）。真实夹具短暂写入默认工作区的唯一子目录，场景结束后清理；`--keep` 可保留临时运行目录用于诊断。

场景 A 用真实鼠标点击工作区文件树中的 `alpha.html`、`beta.html`，覆盖：

- 点击前 Host 登记为空；首次点击后自动打开同一真实会话的共享案台，只登记 `alpha.html`，独立稳定 origin 真实加载 Alpha 页面内容。随后用真实鼠标点击成果元素 `#alpha-title`，由内层 shell 产生元素指认、外层收到回执并显示橙色元素描边与普通「已选元素」概要（截图 `03`），不是直接调用 API 造一个「本地」选区。
- 写入 Alpha 的 localStorage，点击 `beta.html` 后确认 Beta 作为第二份加入、顺序为 Alpha→Beta、两者修订独立、origin 不同且站点存储不串台；再点回 `alpha.html` 聚焦原成果，不新增第三份、不改变顺序/原修订/有效回执/origin/localStorage，界面始终只有一个共享案台且无残留 HTML 预览。从文件树回点后画面重新载入，本页先前创建的旧回执仍为当前但页内高亮已丢，内外提示 `reloaded`/「页面已重载」而非误报其他窗口（L12c，截图 `05`）。
- 在同一案台的成果列表切到 Beta 再切回 Alpha（不经过文件树、不重新打开标签）：Beta 不显示 Alpha 的旧指认为当前已选（L12d）；回到 Alpha 后，本页早先自己创建的回执归为 `reloaded`，不误报 `other-window`，内层同样如实提示页内高亮未恢复（L12e）。
- 无当前会话与缺失文件的入口请求被 Host 拒绝；fake 会话没有成果，真实会话的登记、修订与指认前后逐字段一致；源文件 sha256 未变。
- 完整重启 DSH（等端口释放后重开同一隔离 home）：仍恢复同一会话、同一 Alpha、相同顺序/修订/有效回执与已选态；外层说明页面重载、页内高亮未恢复且可继续引用；内层 shell 的 recovery 为 `reloaded`、kicker/badge/详情与选择器/摘录正确；Alpha 的 origin 与 localStorage 读回。关闭重启后的首启弹窗，再从文件树真实点击 `alpha.html`，仍聚焦恢复的同一案台，不新增成果/预览，源文件未改。
- 场景 A 的完整日志里有一次 `[connection] connection lost, retry #1` console 记录，来自脚本安排的真实 DSH 重启；`Runtime.exceptionThrown` 为 0，完成后页面正常恢复。

场景 B 的 profile 明确**不含** `html-live-preview`：点击 `gamma.html` 仍自动登记并打开同一共享案台，真实内层页面为 Gamma 且没有 live-preview 运行时；可正常建立选区，只登记一份、不改写源 HTML。

### 2.2 对照验收尺子

| 尺子 | 结果 | 对应证据 |
|---|---|---|
| A1 第一次点击进入 | 机检通过 | 场景 A L3–L6：首次点击带出真实 Alpha、同一会话与独立 origin；证据经用户最终验收确认 |
| A2 已有时复用而非重开 | 机检通过 | L8–L13、L12b：Beta 加入后回点 Alpha，成果身份/origin/修订/回执/存储保持，列表不扰动；L12d–L12e 列表切换后不串用旧指认、不误报来源；L23 重启后复用 |
| A3 只登记被点的一份、只读、安全与失败 | 机检通过 | L3/L8/L14–L16、L24，场景 B B2–B6；离线 75 项补充无会话、越界、非法扩展、隐藏、符号链接、不可读等拒绝路径 |
| A4 恢复提示一致（NF-1） | 机检通过 | L17–L22 真实重启；NF-1 的 50 项真实渲染还覆盖本地、完整重启、另一窗口、失效/被替换、文字/元素指认与不自动写入/发送；失效/被替换不能带入 |
| A5 安全与不回归 | 机检通过 | 根 `npm run verify`（M2a 326、入口 75）、M1 集成 398/398、真机 34/34、浏览器零未捕获异常、源 HTML 哈希未变 |

## 3. 可视证据与复跑

![真机：安装 html-live-preview 时点击 alpha.html 自动进入共享案台](evidence/m2b-live/02-live-preview-first-click.png)

![真机：完整重启 DSH 后的恢复提示与 Alpha 内容](evidence/m2b-live/06-after-full-restart.png)

截图序列在 `docs/evidence/m2b-live/`：`01` 点击前、`02` 首次点击、`03` 建立 Alpha 选区、`04` Beta 在同一案台、`05` 回点 Alpha、`06` 完整重启后、`07` 重启后回点、`08` 内置 HTML 路径。自动化完整结果（含每个断言、状态、端口、浏览器异常）见 [result.json](evidence/m2b-live/result.json)。

复跑命令（在仓库根，macOS 且已安装 DSH 与 Chrome）：

```bash
npm run verify
node packages/dsh-workbench/verify-m1-integration.mjs
npm run verify:m2b-live
```

真机脚本默认使用安装的应用与 Chrome，可用 `DSH_APP_BIN`、`DSH_BIN`、`CHROME_BIN`、`M2B_LIVE_WORKSPACE`、`M2B_LIVE_OUT` 覆盖路径；默认不保留临时目录。它只证明自动化机检事实，不替代用户确认。

## 4. 边界与未决

- **M2b 已通过验收**：README/CHANGELOG 状态已按用户 2026-12-23 08:42 CST 的确认写回通过，NF-1（WI-362）与 AT-218 已销账；功能代码与证据保持 `e34ae0b`，截至状态写回未推送。
- 真机脚本以隔离 `DSH_HOME` 启动真实安装的 DSH 并复制当前插件，验证安装包的公开接缝与真实渲染；未修改或验证用户桌面的常驻 profile，也未调用模型。真实桌面人工复看点按如需由用户确认决定。
- 只处理 `.html` / `.htm` 的点击流向；其他扩展名、普通文档预览、M1/M2a 既有权衡与后置项不在本次扩展范围。每份成果的稳定站点存储按 origin 隔离，不宣称不同成果共享 localStorage。
