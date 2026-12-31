# 批注回应工具卡通道（第 1 步）生产实施证据（2026-12-30）

> **状态：** 生产接线与离线验证完成，根 `npm test` 退出码 0；批注壳测试 70/70（其中新增 19 项）、M6h 660、M2b 入口 76 项通过。**已完成独立评审与 4 项阻塞/重要问题修复，修复后批注壳 79/79；详见[评审修复证据](../reply-channel-step1-review-fixes/README.md)。改动已提交并推送到 origin/main，待负责人验收。**
>
> **批准：** 负责人 "批准按建议实施"（AT-285 第 1 步，WI-435）；按 [批注回应通道原型](../../prototypes/review-reply-channel/README.md) 的建议通道落地，但不做第 2 步的短句 + 读取批注工具，也不做宿主侧终态通道。

## 本批改了什么

1. **协议单一来源新增工具名**：`packages/workbench-core/protocol.js` 导出 `REPLY_TOOL_NAME = 'workbench_reply'`；经 `npm run sync:protocol` 同步 `review/src/protocol.mjs`、`client-m2.js` 内嵌协议块、`vendor/workbench-core/protocol.js` 与 `review-assets/review-shell.js`。批注回应通道本身未改可见消息格式；同批还包含待验收的 UI 第 3 批自然文本头/目标行改动（见本文件第 7 条）。
2. **宿主批次仓库与路由**：新增 [`lib/reply-channel.js`](../../../packages/dsh-workbench/lib/reply-channel.js)，按会话在 `apply` 内维护活跃批次（`id` / `noteIds` / `artifactId` / `baseRevision?`）；新路由 `POST /api/dsh-workbench/m2/review/batch` 支持设置、替换与按 `batchId` 条件清除；非法请求不污染现有批次。批次只在内存，不落盘、不跨会话。
3. **`workbench_reply` 工具**：`index.js` 注册为第 3 个 AI 工具（参数默认折叠由宿主工具卡渲染负责）。只接受当前活跃批次的 `batchId`，`items` 必须恰好覆盖 `1..N` 且不重复；成功校验后清掉宿主活跃批次，失败保留批次；不写任何成果或用户文件，不自动重试。
4. **隐藏提示**：`buildM2Prompt(artifact, activeBatch)` 在无活跃批次时保留旧 JSON 回执要求作兼容回落；有活跃批次时给出 `batchId` 与条数 N，要求本轮批注请求或用户明确要求重试/继续回应时才调用 `workbench_reply`，且只在确有改稿时给 `change.edits`。
5. **客户端事件投影与回填**：`client-m2.js` 从 `eventSource` 投影 `workbench_reply` 的 `tool/call` 与 `tool/result`；`arguments` 为对象或字符串都规范成字符串再解析；只认 callId 配对成功的调用结果，失败、无结果、错 `batchId` 不填；用户插话不关闭配对；同批多个成功调用按 `noteId` 以最后一次为准。**工具成功优先于旧版正文 JSON，且不与 JSON 混用**；无成功工具时回落旧 JSON 回填。
6. **宿主批次同步**：批次进入输入框 / 原地更新 / 首次检测到本批用户消息提交时，客户端把批次同步给宿主（按会话签名去重、网络失败静默）；全批回填完成后按 `batchId` 条件清除。**（2026-12-30 评审修复更正：离开当前成果/批注窗时不清除，活跃批次保留到全批回填/新批次替换/空选择清除/宿主卸载，见[评审修复证据](../reply-channel-step1-review-fixes/README.md)。另：原地更新后以本次替换的 `noteIds` 为准，空选择按 `batchId` 清除。）**
7. **保留 UI 第 3 批改动**：写给 AI 的自然文本（头部 `《成果》要调整这 N 处：`、目标行去类型标签）以及其余待验收批次原样保留，未回退；这些改动已一并提交并推送到 origin/main。

## 保持不变的部分

- **批注消息格式**：批注回应通道未改 `buildBatchMessage` 与 34 列预折行、三位缩进；仓库中已有的 UI 第 3 批改动另行调整消息头与目标行（待验收，见本文件第 7 条）。
- **发送边界**：入框不自动发送；不新增自动重试；`workbench_reply` 只回填案台，不改用户成果文件。
- **写回协议、版本线、R2a/R2b 存储、权限**：未改。
- **旧 JSON 兼容**：隐藏提示与客户端都保留旧正文 JSON 回读；工具成功时以工具为准。

## 生产改动与门禁

| 文件 | 变更 |
|---|---|
| [`packages/workbench-core/protocol.js`](../../../packages/workbench-core/protocol.js) | 唯一来源新增 `REPLY_TOOL_NAME` |
| [`packages/dsh-workbench/lib/reply-channel.js`](../../../packages/dsh-workbench/lib/reply-channel.js) | 新增：批次校验/仓库、路由工厂、`workbench_reply` 工具 |
| [`packages/dsh-workbench/index.js`](../../../packages/dsh-workbench/index.js) | 注册 `workbench_reply` 与 `review/batch` 路由；隐藏提示按活跃批次切换要求 |
| [`packages/dsh-workbench/client-m2.js`](../../../packages/dsh-workbench/client-m2.js) | 工具事件投影、工具回填优先、回退旧 JSON、宿主批次同步/清除 |
| [`packages/dsh-workbench/review/src/protocol.mjs`](../../../packages/dsh-workbench/review/src/protocol.mjs)、[`vendor/workbench-core/protocol.js`](../../../packages/dsh-workbench/vendor/workbench-core/protocol.js)、[`review-assets/review-shell.js`](../../../packages/dsh-workbench/review-assets/review-shell.js) | `sync:protocol` 同步副本 |
| [`packages/dsh-workbench/review/test/reply-channel-client.test.mjs`](../../../packages/dsh-workbench/review/test/reply-channel-client.test.mjs) | 新增 11 项客户端行为测试 |
| [`packages/dsh-workbench/review/test/reply-channel-host.test.mjs`](../../../packages/dsh-workbench/review/test/reply-channel-host.test.mjs) | 新增 8 项宿主/协议/提示/接线测试 |
| [`packages/dsh-workbench/verify-m6h.mjs`](../../../packages/dsh-workbench/verify-m6h.mjs) | 隐藏提示内省锚点改为新 `buildM2Prompt(artifact, activeBatch)` 签名 |
| [`packages/dsh-workbench/verify-m2b-entry.mjs`](../../../packages/dsh-workbench/verify-m2b-entry.mjs) | 工具总数断言 2 → 3（新增的是批注回应工具；入口仍不新增工具） |

门禁口径说明：`verify-m2b-entry` 的断言是"宿主工具总数"，本批按批准范围新增 `workbench_reply` 后同步为 3，并注明第三个工具不是入口工具；这不是把既有能力改成"必须不存在"。`verify-m6h` 仅改隐藏提示函数签名锚点，行为断言继续要求旧 JSON 兼容与序号回执存在。

## 新增测试覆盖点

- **客户端（11 项）**：只投影 `workbench_reply` 的 call/result；`arguments` 对象/字符串规范化；失败结果（`isError` 或 `data.error`）不填；工具成功回填 4/4 并填 `baseRevision`；用户插话（消息前 / call 与 result 之间）不关闭配对；失败/无结果/错 `batchId`/其他工具不填；同批多个成功调用按 `noteId` 最后一次覆盖；工具优先、不与正文 JSON 混用、无工具成功回落旧 JSON；端到端投影；宿主批次同步请求体与签名去重、按 `batchId` 清除顺序；网络失败静默；模块重置清理签名。
- **宿主（8 项）**：批次规范化（合法/非法字段）；仓库设置/替换/条件清除/无条件清除且按会话隔离；路由处理（成功、无效 JSON、超限、缺 session、非法批次均拒绝且不污染）；工具 schema 严格对象与必填；工具执行成功覆盖 `1..N` 并清批次，无会话/无批次/错 `batchId`/缺或重复 ref 拒绝并保留批次；工具不写文件；`buildM2Prompt` 有无活跃批次两分支；真实 `apply` 接线注册 `workbench_reply`、`review/batch` 路由与提示，按会话隔离并可经路由清批次。

## 验证结果

| 验证 | 命令 | 结果 |
|---|---|---|
| 根级全链 | `npm test` | **退出码 0**；M2a 293、M2b 76、M6 Host 121、M6d 58、M6h **660**、M6g 239、R3-2 语言快照 162、R1-4 资源回收 109、批注壳 **70**（70 tests / 70 pass / 0 fail）、M4b 核心 237 + 真实 Chrome 132、R1 安全 20/20、R2a 1467、R2b 572、R3-M1 134+56 |
| 核心套件 | `npm run verify:core` | 退出码 0；M6h 660、M6g 239、批注壳 70/70 等全部通过 |
| 批注壳单测 | `node --test packages/dsh-workbench/review/test/*.test.mjs` | 70 tests / 70 pass / 0 fail（新增 `reply-channel-client` 11、`reply-channel-host` 8） |
| 新增客户端测试 | `node --test packages/dsh-workbench/review/test/reply-channel-client.test.mjs` | 11 tests / 11 pass / 0 fail |
| 新增宿主测试 | `node --test packages/dsh-workbench/review/test/reply-channel-host.test.mjs` | 8 tests / 8 pass / 0 fail |
| M6h 离线门禁 | `node packages/dsh-workbench/verify-m6h.mjs` | 660 项断言全部通过 |
| M2b 入口门禁 | `node packages/dsh-workbench/verify-m2b-entry.mjs` | 76 项通过（工具总数断言已按批准范围更新为 3） |
| 协议单一来源 | `node packages/dsh-workbench/verify-r3m1-protocol.mjs` | 134 项通过（含 `workbench-core` 与批注壳副本逐字一致） |
| 语法与空白 | `node --check packages/dsh-workbench/index.js`、`node --check packages/dsh-workbench/client-m2.js`、`node --check packages/dsh-workbench/lib/reply-channel.js`、`git diff --check` | 通过 |

完整根日志见 `out/root-npm-test.log`，核心套件日志见 `out/verify-core.log`，局部日志见 `out/review-tests.log`、`out/m6h.log`、`out/m2b-entry.log`。`.log` 被仓库 `.gitignore` 忽略，长期结论保存在本文件与 [result.json](out/result.json)。

## 边界与未验证项

- **未做真实模型/真实 DSH 往返**：本次只跑离线门禁与真实 Chrome 的历史门禁，没有在真实桌面 profile 中让模型实际调用 `workbench_reply` 并观察工具卡默认折叠表现；需负责人完整退出并重开 DSH 后核验。
- **工具卡参数默认折叠**由宿主工具卡渲染负责；本批只提供工具 schema、严格参数与描述。
- **批次状态不持久化**：宿主活跃批次只在本次插件 `apply` 内存中，页面刷新、完整重启或插件卸载后不恢复（与既有批次/回执只在当前页面内存的约定一致）。页面刷新后若宿主还残留旧活跃批次，隐藏提示会说明只在对应批次请求或用户明确要求重试时调用，新批次入框会将其替换；未为多窗口同时操作同一会话增加仲裁。
- **不做自动重试**：工具失败会保留批次；用户需再次请求/重试。本批不新增自动重发。
- **UI 第 3 批同批提交**：本证据不改变其待验收状态；UI 第 3 批改动未回退，与本批一并提交并推送。

## 证据索引

| 文件 | 内容 |
|---|---|
| [result.json](out/result.json) | 本批验证摘要、计数与边界 |
| `out/root-npm-test.log` | 根级全链日志（本地，不入库） |
| `out/verify-core.log` | 核心套件日志（本地，不入库） |
| `out/review-tests.log` | 批注壳 70/70 单测日志（本地，不入库） |
| `out/m6h.log` | M6h 660 项日志（本地，不入库） |
| `out/m2b-entry.log` | M2b 入口 76 项日志（本地，不入库） |
| [`../../prototypes/review-reply-channel/README.md`](../../prototypes/review-reply-channel/README.md) | 已批准的原型与 A–D 决策点 |
| [`../review-reply-channel/README.md`](../review-reply-channel/README.md) | 原型机检证据（91/91） |
