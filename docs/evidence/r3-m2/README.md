# R3-2 去宿主 DOM 业务依赖：离线实施与门禁证据

日期：2026-12-28（离线实施）/ 2026-12-29（真实 DSH 隔离回归）
状态：**核心改造完成；真实 DSH 隔离回归 22/22 通过（本地 fake 模型端点）；独立复核两项 P1 已于 2026-12-29 收口（界面语言迁移 + `verify-m6g` 进入 `npm test` 链，见 §6）；根级 `npm test` 通过。独立复核原文保留于 [independent-review.md](independent-review.md)。**

> 语言迁移边界（复核时发现，已在本轮收口）：用户可见的宿主界面/顶栏、写回确认栏与摘要、连接/更新异常标题、空态/加载、entry 提示、选区/插入/重试/关闭等通知、无状态码错误兜底均已随 `props.t` 与 locale 快照切换，`ReviewWorkbenchView` 根节点 `lang` 随宿主 locale。写入主窗的批次/引用文本与 AI 协议提示仍按既有中文协议生成（属于对话内容/隐藏协议，不属于界面文案）；缺失译文时保留中文兜底。

## 1. 本轮改了什么

| 原实现（宿主 DOM 业务依赖） | 本轮实现（公开 props / ctx 服务） | 位置 |
| --- | --- | --- |
| `document.body.hasAttribute('data-ds-dark-theme')` + 主题 `MutationObserver` | `props.useTheme(snapshot => snapshot.active.colorScheme)`；同时注入 `theme` | `client-m2.js` 的 `selectHostColorScheme` / `useWorkbenchTheme` |
| 猜 `textarea / [contenteditable] / [role=textbox]` 并测量列宽 | 删除列宽测量与 `chat-metrics` 周期消息；按 D3-2 固定使用协议层 34 列预折行 | `WB_CHAT_LINE_UNITS = 34` |
| `document.activeElement` + 全局 input 监听推断“正在输入” | 标准 `props.useInput` 快照：`draft`、`queue`、`attachmentIds` 任一非空即让路自动更新 | `hasPendingInputWork` |
| `[data-chat-flow-kind]` 聊天流 DOM 节点 + 整页 `MutationObserver` | 当前会话 `ctx.sessions.binding(sessionId).eventSource`，只投影 durable `event` 条目 | `projectReviewEvents` / `syncReviewFrameFromEvents` |
| 硬编码 `lang="zh-CN"`、零散中文文案 | `ctx.locale.register('dsh-workbench', {zh,en})`；插槽声明 `locale` 命名空间，组件使用标准 `props.t`，`lang` 取自 `ctx.locale.getSnapshot().active` | `WB_LOCALE_MESSAGES` / `localeText` |

### 1.1 事件窗口语义（按 R3-M0 已证实的契约）

- 只读取 `entry.type === 'event'` 的 durable 事件；`transient` 流式片段不进入历史投影，避免 `settle-assistant` 后重复。
- `user/message` 只接受 `data.source.kind === 'user'`；`runtime-context`、`skill-catalog`、`time-context` 三条系统注入不会被当作用户提交。
- 用户消息取 `content` 中 `type === 'text'` 的内容块；助手消息取 `message.content` 的 `type === 'text'` 块，忽略 reasoning。
- 失败回合读取 `turn/end` 且 `reason.kind === 'error'` 的 `error.message`（回退 `error.code`），不假设失败回合一定有 `assistant/message`。
- 批次归属使用完整文本、开头 + 各条批注指纹或兼容内部标记；存在 `insertedAt` 时，早于该时间的用户事件不参与匹配。
- `binding()` 是借用，可能暂时为 `undefined` 或被收回。组件 effect 用自有 1s 计时器核对绑定身份变化，退订/重建；effect 清理时退订并清计时器。

### 1.2 删除的宿主 DOM 能力

- 不再创建任何 `MutationObserver`（聊天、主题、body 重试均无）。
- 不再读取 `document.body` 主题属性、`document.activeElement`、宿主输入框选择器、聊天流节点或 `getComputedStyle`。
- 不再安装全局 `input/keydown/composition/paste` 监听推断用户输入。
- 不再发送 `chat-metrics`，评审壳收到的 `chatLineUnits` 固定为 34（协议层默认值）。
- 宿主界面文案随 `props.t` 与 locale 快照切换中/英；缺失 `t` 或译文时保留中文兜底。

## 2. 文件

- [client-m2.js](../../../packages/dsh-workbench/client-m2.js)：重构实现与纯函数导出（`__workbenchM2` 调试/测试导出，不新增 window 全局）。
- [verify-r1-resources.mjs](../../../packages/dsh-workbench/verify-r1-resources.mjs)：R1-4 资源 owner/清理 + R3-2 DOM-free 静态约束 + 事件投影/输入态/locale 纯函数行为断言。
- [verify-m6h.mjs](../../../packages/dsh-workbench/verify-m6h.mjs)：更新被 R3-2 改变的主题、事件同步、固定列宽与文案断言。
- [verify-m6g.mjs](../../../packages/dsh-workbench/verify-m6g.mjs)：更新 R3-2 相关断言；移除已被 M6h 常驻批注栏/统一顶栏取代的旧覆盖抽屉与旧画布 UI 断言，并注明由 `verify-m6h.mjs` 承接。
- [verify-nf1-harness.js](../../../packages/dsh-workbench/verify-nf1-harness.js)：离线夹具补上最小 `useInput`/输入快照订阅（`setDraft` 驱动公开契约），不再依赖测试向宿主页面注入 textarea 焦点来模拟草稿。
- [verify-m3.mjs](../../../packages/dsh-workbench/verify-m3.mjs)：§⑥ 草稿阻挡改为通过 `useInput` 快照注入/清空草稿，断言（仅提示、不切帧、不丢选择）保持不变。

## 3. 离线验证

在仓库根目录执行：

```bash
node --check packages/dsh-workbench/client-m2.js
node packages/dsh-workbench/verify-r1-resources.mjs
node packages/dsh-workbench/verify-m6h.mjs
node packages/dsh-workbench/verify-m6g.mjs
node packages/dsh-workbench/verify-r3m2-i18n.mjs
npm test --prefix packages/dsh-workbench
```

本轮结果：

- `node --check`：通过。
- `verify-r1-resources.mjs`：**109 项**通过，覆盖：
  - 源码不再含宿主 DOM 业务依赖（MutationObserver、主题属性、输入框测量、聊天流 DOM、输入事件）。
  - apply 不创建 observer、不排 DOM 同步计时器；dispose 归零；调试全局默认隐藏且重入不误删。
  - 事件窗口投影：过滤 runtime-context、跳过 transient、取 text 块、保留 turn/time、失败 turn 取错误文本。
  - `hasPendingInputWork` 对 draft / queue / attachmentIds 的判定。
  - locale 命名空间、中英字典、`lang` 推断、`t` 命中/回退、占位符替换。
- `verify-m6h.mjs`：**600 项**通过。
- `verify-m6g.mjs`：**239 项**通过（已移除被 M6h 取代的旧 UI 断言）。
- `verify-r3m2-i18n.mjs`：**153 项**通过（Node 侧 fake React 渲染真实 `client-m2.js`；英文快照基线 [verify-r3m2-i18n.snapshot.txt](../../../packages/dsh-workbench/verify-r3m2-i18n.snapshot.txt) 覆盖 M2Body 加载态、`ReviewWorkbenchView` 空态与写回确认栏、`DocumentEntryAction` 打开中/无会话错误；并断言中英字典键一致、英文词典无中文、P1 文案均走 `tr`/`contextLocaleText`）。
- `npm test --prefix packages/dsh-workbench`：**退出码 0**，包含上述门禁（`verify-m6g.mjs` 与 `verify-r3m2-i18n.mjs` 均已加入 `verify` 链，`verify:m6g` 现直接运行 `verify-m6g.mjs`）与既有 M2a/M2b/M6/M6d/M6h/R3-M1 门禁。
- 根级 `npm test`（全仓门禁，含 M4b/M3 真实 Chrome 离线回归、R1 安全、R2a/R2b、R3-M1）：**退出码 0**，日志见 [full-root-test.log](full-root-test.log)。首次全量运行时 M3 §⑥ 因夹具仍向宿主页面注入 textarea 焦点模拟草稿而超时（R3-2 已不再读取该 DOM）；已将夹具与 §⑥ 改为走公开 `useInput` 快照后通过，断言未放宽。

## 4. 真实 DSH 隔离回归（2026-12-29）

### 4.1 命令与运行环境

在仓库根目录执行：

```bash
node packages/dsh-workbench/verify-r3-2-live.mjs
```

默认输出到 [live/](live/)；`R3T2_STAGES=ABCDEFG` 可分段（默认全跑），`R3T2_LIVE_OUT` 可改输出目录，`--keep` 保留临时运行目录。本轮最终结果见 [live/result.json](live/result.json)（另归档一份 [result.json](result.json)），控制台日志见 [live/live-run.log](live/live-run.log)，截图见 [live/01-workbench-ready.png](live/01-workbench-ready.png)、[live/02-batch-inserted.png](live/02-batch-inserted.png)。

P1 收口后（2026-12-29）Lead 以 `R3T2_LIVE_OUT=docs/evidence/r3-m2/live-p1 node packages/dsh-workbench/verify-r3-2-live.mjs` 再次隔离运行：**22/22 通过、退出码 0**，结果见 [live-p1/result.json](live-p1/result.json)，日志见 [live-p1/lead-live.log](live-p1/lead-live.log)。

**隔离边界**：脚本在 `os.tmpdir()` 下创建临时 `HOME` / `DSH_HOME`，清空宿主注入的 `DSH_*` 环境变量；工作区在启动前由测试显式登记到 `$HOME/workspace`（不读真实 `~/Documents`、不写真实 `~/.dsh`）；DSH 用 `--profile web --host 127.0.0.1 --port <随机>` 启动，`profiles/web` 通过 symlink 装配仓库内的真实 `@local/dsh-workbench`、`@local/dsh-review-workbench` 与测试驱动插件；`cordis.patch.yml` 把模型端点指向本地 fake Anthropic 端点（随机端口，不调用真实模型、不使用模型凭据）；Chrome 使用临时 profile 与 `--headless=new`，通过 CDP 操作；DSH 与 Chrome 在结束时杀进程树并删除临时目录。`port-remap.mjs` 仅在隔离测试进程中把 Host 默认端口 45831 改写到随机测试端口，不改产品源码（真实桌面 DSH 占用了 45831）。

驱动插件 [driver-plugin/client.js](driver-plugin/client.js) 只通过公开 `ctx`/props 操作：`ctx.theme.setTheme`、`ctx.locale.setLocale`、`props.useInput/inputActions`（draft/submit）、`ctx.sidebarRight.openTab` 等。文件打开与拖选批注为 CDP 真实鼠标事件；「添加到对话」在 footer 按钮从 `disabled` 变为可用后点击；提交走公开 `inputActions.submit()`；不直接调用业务函数。

### 4.2 结果：22/22

`ok: true`，22 条断言全部通过：

| 阶段 | 覆盖 | 断言 |
| --- | --- | --- |
| A | 公开 props/ctx、隔离 iframe、宿主 DOM 篡改（主题标记删除、聊天流改名）后仍正常打开 | A0–A3 |
| B | `ctx.theme.setTheme(light/dark)` 与宿主 DOM 主题标记脱钩 | B1–B3 |
| C | `ctx.locale.setLocale(en/zh)` + `props.t`，切语言不丢成果 | C1–C2 |
| D | 真实拖选 2 条批注 → 真实点击「添加到对话」只入草稿不自动发送 → `inputActions.submit()` 人工提交后批次 submitted、主窗草稿清空 | D1–D3 |
| E | 助手 JSON 回复按 ref 逐条归属（ref 倒序返回不串位）；迟到/无关消息不改写已完成批次 | E1–E2 |
| F | 模型端 400 失败回合：批次 `error-ai`、错误文本来自 `turn/end` 且带「AI 本轮未回复：」前缀；不伪造回复；事件窗口含失败证据 | F0–F3 |
| G | 相同正文歧义：先前普通消息与本批正文逐字相同；新回复只归本批（`insertedAt` 之后），不误归属同文旧回复 | G0–G3 |

### 4.3 F/G 证据要点

- **F 失败回合**：fake 端点对 `GAMMATOKEN99` 返回 400，事件窗口出现 `turn/end` 文本 `{"message":"R3T2_FAKE_UPSTREAM_REJECTED 失败回合测试","code":"INVALID_REQUEST","status":400}`；批次状态 `error-ai`，`error="AI 本轮未回复：R3T2_FAKE_UPSTREAM_REJECTED 失败回合测试"`；对应批注保持 `sent`、`reply` 为空。`R3T2-F3` 按「`turn/end` 且文本含 `R3T2_FAKE_UPSTREAM_REJECTED` / `INVALID_REQUEST`」断言失败证据（事件文本本身不含字面 `error`）。
- **G 同文歧义**：先由主窗直接提交一条 `AMBIGTOKEN44` 普通消息（正文与后续批次正文完全相同），fake 第 1 次返回 `STALE_REPLY_MUST_NOT_ATTACH_*`；再添加同文批次并提交，fake 第 2 次返回 `FRESH_REPLY_AMBIG_*`。证据：`batchMessageExactMatch=true`、`earlierBeforeInserted=true`；最终批注回复为 `FRESH_REPLY_AMBIG_ref1/ref2` 且不含 `STALE`；`insertedAt=2026-12-29T00:58:16.917Z`、`submittedAt=2026-12-29T00:58:17.148Z`、`repliedAt=2026-12-29T00:58:17.150Z`（详见 `live/result.json` 的 `G1–G3` 断言细节）。
- **E 回复计数同步**：真机暴露 `review-shell` 的 `applyParentSync` 未同步 Host 已计算的 `replyCount`/`repliedAt`，壳内 `replyCount` 恒为 0；本轮补齐了白名单校验与同步（见 4.4），未放宽 E1 归属断言（仍要求 `replyCount === 2`），重跑 E1/E2 通过。

### 4.4 测试夹具修正（非产品缺陷）

- **点击时机**：D2 早期用 `button.click()` 命中了尚未从 `disabled` 变可用的 footer（批注从评审壳回传父窗有延迟）。最终脚本 `clickAddBatch` 先等到 `[data-m6h-add-batch]` 可用，再执行点击；不绕过真实按钮/队列路径。
- **fake 处理器匹配顺序**：失败回合后，DSH 下一次模型请求的 `lastUser` 会同时带上上一条失败的 `GAMMATOKEN99` 文本与新 `AMBIGTOKEN44` 文本。早期 fake 按注册顺序取第一个命中的处理器，`failTurn` 抢先命中导致 `STALE_REPLY` 从未返回、G 超时。最终 fake 改为按匹配 token 在 `lastUser` 中**出现位置最靠后**选择处理器，从而在 G 请求上正确命中 `ambiguity` 处理器；G1–G3 的严格归属断言保持不变。
- **F3 断言写法**：`turn/end` 的文本是错误 JSON，不含字面 `error`；改为按 type + 上游错误码/消息断言失败回合，行为断言未放宽。
- 以上均为测试夹具/断言修正，未修改产品代码来取悦测试。

### 4.5 本轮补充的实现与单测

- `packages/dsh-review-workbench/src/review-shell-core.js`：`sanitizeSyncPayload` 的 `batch` 白名单新增 `replyCount`（非负整数且 ≤100000）与 `repliedAt`（可选字符串 ≤64）；非法值整条拒绝。
- `packages/dsh-review-workbench/src/view.js`：`applyParentSync` 同步 `replyCount` 与 `repliedAt`，变化时置 `changed` 触发重绘。
- `packages/dsh-review-workbench/review-assets/review-shell.js`：由 `node src/build.mjs` 重新生成（源与资产一致性由 `test/build.test.mjs` 守护）。
- `packages/dsh-review-workbench/test/review-shell-inbound.test.mjs`：新增 1 条单测覆盖 `replyCount/repliedAt` 透传与非法值拒绝。

验证命令与结果（2026-12-29）：

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `node packages/dsh-workbench/verify-r3-2-live.mjs` | **22/22**，`ok: true`，退出码 0 | [live/live-run.log](live/live-run.log)、[live/result.json](live/result.json) |
| `npm test --prefix packages/dsh-review-workbench` | **47/47**，退出码 0；含「提交的同源评审壳资源与当前源文件一致」资产一致性断言 | [review-tests.log](review-tests.log) |

## 5. 未完成与边界

- **独立复核遗留项**：两项 P1 已收口（见 §6）；P2 已确认是旧评审壳选区实现（`captureTextSelection` / `textOffsetIn`）随 R3-2 退役，当前选区捕获在 `m2-assets/m3-shell.js` / `wb-bridge.js`，真实拖选由本轮 live D 覆盖，不属于覆盖丢失；P3（A3 恒真断言、C2 弱表达式）仍留待后续测试修正。复核全文与证据见 [independent-review.md](independent-review.md)。

- **真机回归的边界**：本轮为隔离 HOME/workspace + 本地 fake 模型端点的真实 DSH + 真实 Chrome（headless CDP）回归，并非真实 `~/.dsh` 桌面 profile 的联网验收；未调用真实模型凭据。结论仅覆盖 R3-2 要求的主题/语言/输入态/事件归属/失败回合/同文歧义，不代表整个 R3 或真实桌面端到端验收关闭。
- **A3 DOM 篡改范围**：A3 尝试移除宿主主题标记与聊天流 `data-chat-flow-kind` 属性；本次 DSH 构建下 `themeMarkersRemoved=0`、`flowRenamed=0`，即未找到目标节点、该篡改项为无操作。因此不把 A3 单独当作去宿主 DOM 依赖的证明；该结论由源码静态门禁（`verify-r1-resources.mjs`）与 B/C/D/E 的真机行为断言共同支撑。
- **D3-2 体验变化**：放弃按宿主输入框实时列宽逐行对齐，固定 34 列预折行；可能比真实输入框更早换行，但硬换行不会被原生软换行打散。
- **事件窗口历史不全时**：`eventSource` 只加载当前窗口；若目标批次因 `insertedAt` 下界被过滤而窗口尚未加载更早事件，状态维持 `inserted`，等待后续事件刷新；不会把更早的相同正文误归属。
- **未提供输入快照时**：`useInput` 缺失时自动更新不会因草稿让路（安全降级为无输入）；首次添加仍可用，原地更新仍会提示重试。真实 DSH 必须注入 `sessions / theme / locale` 才启用完整能力；插件 `inject` 已声明这三项。

## 6. P1 收口（2026-12-29）

按用户批准的方案 A，补齐独立复核点名的两类 P1：

1. **语言迁移**：`client-m2.js` 的写回确认栏（应用/撤销标题、摘要、确认/取消按钮、取消回执）、连接/更新异常标题与兜底错误、空态/加载、entry 打开中/无会话/失败提示、选区与插入/更新通知、“稍后提醒”等均改走 `tr()` 或 `contextLocaleText()`；`ReviewWorkbenchView` 根节点 `lang` 与 `M2Body` 一致取自宿主 locale。`WB_LOCALE_MESSAGES` 中英各 126 个键且键集合一致，英文词典无 CJK。
2. **门禁接入**：`packages/dsh-workbench/package.json` 的 `verify` 链新增 `node verify-m6g.mjs` 与 `node verify-r3m2-i18n.mjs`；`verify:m6g` 由误指向 `verify-m6h.mjs` 改为直接运行 `verify-m6g.mjs`。根级 `npm test` 经 `verify:core` 覆盖这两项。
3. **断言更新**：`verify-m6g.mjs` 三处固定中文断言改为匹配 `contextLocaleText(...)` 表达式，仍锁定行为文案；新增英文快照门禁（153 项）覆盖确认栏、空态、entry 错误与按钮，避免 live C1/C2 漏测。

验证命令与结果（2026-12-29）：

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `node packages/dsh-workbench/verify-m6g.mjs` | **239 项**，退出码 0 | [m6g.log](m6g.log) |
| `node packages/dsh-workbench/verify-r3m2-i18n.mjs` | **153 项**，退出码 0 | [i18n-snapshot.log](i18n-snapshot.log) |
| `npm run verify --workspace=@local/dsh-workbench` | 退出码 0（含 m6g、i18n 与既有全部门禁） | [p1-package-verify.log](p1-package-verify.log) |
| `npm test` | 退出码 0（根级全仓链） | [full-root-test.log](full-root-test.log) |
| Lead 独立复跑 `npm test` | 退出码 0（复核 P1 收口） | [lead-full-root-test.log](lead-full-root-test.log) |
| Lead 在 P1 收口后复跑 `R3T2_LIVE_OUT=docs/evidence/r3-m2/live-p1 node packages/dsh-workbench/verify-r3-2-live.mjs` | **22/22**，退出码 0 | [live-p1/result.json](live-p1/result.json)、[live-p1/lead-live.log](live-p1/lead-live.log) |
