# M6a 验收记录 · 自动改稿与可撤销写回

> 状态：实现、自动化与当前模型真机验证完成。确定性夹具真机 `docs/evidence/m6a/out/evidence.json`（`ok=true`，30/30 checks）；当前桌面模型真机 `docs/evidence/m6a/real-run4-evidence.json`（`ok=true`，35/35 checks）。本里程碑尚无用户验收记录。

## 1. 交付范围

M6a 在已验收的 M5e 生产评审工作台之上，新增「AI 改稿建议 → 精确写回 → 可撤销」链路。核心约束：

- **仅入口 `.html` 精确 edits 写回**：只改写当前成果的入口 HTML，按 `oldText→newText` 顺序精确替换；不修改引用资源（`style.css` / `app.js` 等字节保持不变）。
- **逐条用户确认**：AI 回执到达后不自动落盘，仅对「带改稿建议（change）」的批注显示「应用此建议」按钮，用户点击后才写回。
- **撤销最近一次**：只针对最近一次成功写回，点击「撤销最近一次写回」恢复写回前字节；撤销凭据跨完整重启持久化。
- **不自动应用 / 不调用 AI**：写回由用户逐条触发，Host 端不调用模型、不做语义判断，只执行白名单内的文本替换。
- **冲突不显示重试**：成果修订已变化（baseRevision 不匹配）时服务端拒绝写回，UI 显示冲突但不提供自动重试按钮。

未做范围与已知限制见第 8 节。

## 2. 使用方式

1. 在共享案台呈报一份 HTML 成果，打开右栏「评审工作台」并逐条批注。
2. 点击「提交本批」，AI 回执按 `noteId` 映射回各批注；带 `change` 的批注卡出现「应用此建议」。
3. 对某条批注点「应用此建议」，Host 以当前 `baseRevision` 为前置校验，把该条 `change.edits` 精确写回入口 HTML；写回成功后顶部出现「撤销最近一次写回」按钮，该批注 `changeStatus` 变为 `applied`。
   同批其余仍待应用的旧建议会显示「此建议基于旧修订」提示，说明应用可能被冲突拒绝，并提示可撤销最近一次写回后重试或重新提交批注。
4. 点「撤销最近一次写回」恢复写回前字节，批注 `changeStatus` 回到 `ready`，可再次应用。

## 3. 服务端 API、错误码与状态

实现位于 [`packages/dsh-workbench/lib/m6-writeback.js`](../../packages/dsh-workbench/lib/m6-writeback.js)（纯函数）与 [`packages/dsh-workbench/lib/m2-manager.js`](../../packages/dsh-workbench/lib/m2-manager.js)（`applyWriteback` / `undoWriteback`）。路由注册见 [`packages/dsh-workbench/index.js`](../../packages/dsh-workbench/index.js)。

### 3.1 路由

| 方法 | 路径 | 请求体 | 成功返回 |
| --- | --- | --- | --- |
| POST | `/api/dsh-workbench/m2/writeback/apply` | `{ sessionId, artifactId, baseRevision, edits: [{ oldText, newText }], noteId }` | `{ ok:true, artifactId, revision, writeback:{ canUndo, last } }` |
| POST | `/api/dsh-workbench/m2/writeback/undo` | `{ sessionId, artifactId, writebackId }` | `{ ok:true, artifactId, revision, writeback:{ canUndo:false, last } }` |

- `baseRevision` 必须匹配 `/^rv-[0-9a-f]{64}$/`；`writebackId` 必须匹配 `/^wbk-[0-9a-f]{12,64}$/`。
- `writeback/apply` 的 body 上限单独放宽到 **1 MiB**（写回 edits 上限 192k 字符，UTF-8 下可 3 字节/字符）。
- `state` 路由返回的 `writeback` 形状为 `{ canUndo, last: { id, noteId, createdAt, fromRevision, toRevision, status, undoneAt } }`，只暴露评审端需要的字段，不暴露 `mode` / `beforeBytes` 等内部字段。

### 3.2 错误码

| 错误码 | HTTP | 含义 |
| --- | --- | --- |
| `WRITEBACK_INVALID_EDITS` | 400 | edits 形状/数量/长度非法，或 oldText 为空/未找到/不唯一 |
| `WRITEBACK_BASE_STALE` | 409 | `baseRevision` 与当前成果修订不符 |
| `WRITEBACK_UNSUPPORTED_ENCODING` | 415 | 入口内容不是合法 UTF-8 |
| `WRITEBACK_BASE_SNAPSHOT_MISSING` | 409 | 缺少 `baseRevision` 对应的快照 |
| `WRITEBACK_NO_UNDO` | 409 | 没有可撤销的写回，或 `writebackId` 不匹配 |
| `WRITEBACK_CONFLICT` | 409 | 写回与当前状态冲突 |
| `WRITEBACK_IO` | 500 | 入口读写/替换失败 |

### 3.3 写回上限（`WRITEBACK_LIMITS`）

| 上限 | 值 |
| --- | --- |
| 单次 edits 条数 | 8 |
| 单条 oldText 长度 | 64000 字符 |
| 单条 newText 长度 | 64000 字符 |
| edits 总字符数 | 192000 字符 |
| 入口文件最大字节 | 4 MiB |

## 4. UI 行为

- **逐条确认**：仅带 `change` 的批注显示「应用此建议」按钮，未带 `change` 的显示 `changeStatus=none` 且无按钮。
- **不自动写回**：回执到达后入口 HTML 字节不变；写回只发生在用户点「应用」之后。
- **写回成功**：批注 `changeStatus` 变 `applied` 并显示「已写回入口 HTML。」，顶部出现「撤销最近一次写回」按钮（可见可点）；已应用按钮消失，不可重复写回。
- **冲突**：成果被外部修改后，旧 `baseRevision` 重放被服务端以 `WRITEBACK_BASE_STALE` 拒绝，UI 显示 `conflict` 与「baseRevision 与当前成果修订不符」，不丢批注/回执，也不提供自动重试。
- **撤销**：撤销后入口恢复为写回前字节，`state.writeback.last.status` 变 `undone`、`canUndo=false`，撤销按钮消失/禁用，批注回到 `ready` 可重新应用。
- **旧修订提示**：仅 `changeStatus=ready` 且建议的 `baseRevision` 与当前成果修订不同（两者均为合法 `rv-<64位hex>`）时显示「此建议基于旧修订」；不改变 `changeStatus`，不替代服务端 CAS，不自动重试。新回执与当前修订一致时不显示；撤销使当前修订回到原值后提示自动消失。已应用、冲突等状态不显示该提示。
- **跨帧缓存**：评审壳 iframe 自动重载后，父端 `reviewCache` 仍保留 `applied` 与 `writeback` 状态。

## 5. 持久化与竞态补偿边界

- **写回凭据持久化**：`apply` / `undo` 的结果写入 workbenches/sessions 的 `writeback` 字段（`{ schemaVersion: 1, last }`），跨完整重启保留；`state.writeback` 由此恢复。
- **baseRevision 前置校验（CAS）**：写回前校验当前修订 === `baseRevision`，不符即拒绝（`BASE_STALE` / `CONFLICT`），杜绝把过期编辑写到已变化成果上。
- **原子替换**：入口以同目录 `.${basename}.wb-<random>.tmp`（`openSync 'wx'` + write + fsync + close）+ `renameSync` 原子替换；任何失败清理临时文件并抛原始错误。
- **严格 UTF-8**：入口内容往返重编码后必须逐字节相等，非法编码拒绝（`UNSUPPORTED_ENCODING`）。
- **失败补偿**：持久化阶段（workbenches/sessions `_put`）任一失败时，best-effort 回滚入口内容与已落盘的 workbenches；补偿成功后 rethrow 原 `STORAGE_WRITE` 错误。补偿自身失败时，错误消息含「补偿失败」并明示入口已变更，不假称「入口未变」。
- **撤销语义**：`undo` 把入口恢复为 `last.beforeBytes`（即 `fromRevision` 对应内容，写回前字节），保留文件权限（`mode` 不变）；`toRevision` 是写回后内容，仅用于撤销前校验与失败回滚。

## 6. 自动化证据

最近一次根 `npm test`（等同 `npm run verify`）全量通过（EXIT=0，日志 [`iteration-npm-test.log`](evidence/m6a/iteration-npm-test.log)），与本里程碑直接相关的数字：

| 套件 | 项数 | 结果 |
| --- | --- | --- |
| M6 Host（`verify-m6-writeback.mjs`） | 121 | 全绿 |
| M2a 回归 | 280 | 全绿 |
| M2b 入口离线 | 75 | 全绿 |
| 评审包（`@local/dsh-review-workbench`） | 24 | 全绿 |

探针 1/2/3 与 workbench-core 亦全绿。`verify-m6-writeback.mjs` 覆盖 edits 白名单校验、顺序文本替换、严格 UTF-8、原子替换、`applyWriteback` / `undoWriteback` 正常路径、`WRITEBACK_*` 错误码映射、以及持久化失败回滚的边界（workbenches 失败 / sessions 失败 / 补偿自身失败 / undo 失败回滚到 `toRevision` 共 4 例）。

## 7. 真机证据（S1–S6）

### 7.1 确定性夹具真机（30/30）

真机验收脚本 [`docs/evidence/m6a/verify-live.mjs`](../../docs/evidence/m6a/verify-live.mjs) 在隔离 DSH + 临时 `DSH_HOME` 下运行，使用真实 DSH 输入区与评审壳，逐项核对写回/撤销/持久化闭环。

最终运行 **30/30 全绿**（`evidence.json` `ok=true`）。覆盖 A1（输入区 dock 挂载）、B1（评审壳同源加载）、C1（三条批注建批）、F1（提交本批捕获 baseRevision），以及下述 S2–S6。

- **S1**：真实 DSH 输入区 dock 挂载并绑定当前会话。
- **S2**：回执到达后不自动写文件；两条带 `change` 的批注显示「应用此建议」、未带 `change` 的没有；`changeStatus` 正确；回执按 `noteId` 匹配且不丢批注/回执。
- **S3**：真实点击应用后仅入口 HTML 按精确 edits 变更；引用资源 `style.css` / `app.js` 字节不变；revision 更新且版本线立即出现新版本；UI `changeStatus=applied` 并显示已写回；顶部出现撤销按钮；已应用按钮消失；旧 `baseRevision` 重放被 `WRITEBACK_BASE_STALE` 拒绝；iframe 自动重载后父端缓存保留 `applied` 与 `writeback`。
- **S4**：外部写入被 watcher 观测、revision 变化；旧 `baseRevision` 应用被拒绝、UI 显示冲突且不丢批注/回执；磁盘保持外部内容、不产生错误写回。
- **S5**：撤销后入口恢复写回前字节；`last.status=undone` 且 `canUndo=false`；UI 回到 `ready` 可重新应用、撤销按钮消失/禁用；第二次直接 undo 返回 `WRITEBACK_NO_UNDO`；撤销后文件权限不变。
- **S6**：重启前完成一次成功写回；重启后 `re-present` 复用同一 `artifactId`；`state.writeback` 持久化（`canUndo=true`、`last.status=applied`、`noteId`/修订保留）；历史/版本线保留；评审工作台呈现可撤销态（撤销按钮可见）；重启后撤销成功（字节恢复、`status=undone`、`canUndo=false`）。

证据位置：`docs/evidence/m6a/out/evidence.json`（含 `ok=true` 与全部 30 项 check 明细）、`docs/evidence/m6a/run.log`（运行日志）、截图 `00-overview-1440.png` / `01-submitted-1440.png` / `02-replies-ready-1440.png` / `03-applied-1440.png` / `04-conflict-1440.png` / `05-undone-1440.png` / `06-restart-undone-1440.png`。

**回执夹具与验证边界**：S2 的助手回执是页面内 DOM 注入的夹具（脚本在真实聊天 DOM 中插入 `data-m6a-fixture="reply"` 的助手步骤，正文含「M6a 隔离助手回执夹具（不是真实模型回复）」+ JSON 代码块），不是真实模型输出。本次隔离环境模型额度用尽（提交截图可见失败 toast），故未验证「真实模型产出合法 JSON 改稿建议」的端到端环节。验收覆盖的是一条确定链路：**回执到达 → 批注状态 → 用户点击写回 → 冲突拒绝 → 撤销 → 重启持久化**。

### 7.2 当前模型真机复验（35/35）

针对真实模型端到端补充了独立脚本 [`verify-real-model.mjs`](evidence/m6a/verify-real-model.mjs)：它临时复制评审插件与 Host 插件、使用临时 `DSH_HOME` 和临时工作区启动隔离 DSH，不注入任何 DOM 回执、不改桌面 profile，也不替换模型路由。**本轮 `foohoo/deepseek-v4-flash`（reasoningEffort=high）实际发起并返回真实回复**，模型自行调用读文件工具读取夹具并产出合法 JSON，三条批注均映射到可用精确改稿建议（前后修订与 3 条 edits 详见 [`real-run4-evidence.json`](evidence/m6a/real-run4-evidence.json)）。

最终运行 **35/35 全绿**（`ok=true`；日志 [`real-run4.log`](evidence/m6a/real-run4.log)）。A1/B1/C1/F1 与真实模型 R1–R3 验证真实 DSH 输入区、同源评审壳、建批与真实回执；随后 S2–S6 全部走真实点击/真实 HTTP/真实文件：

- **写回前**：真实回执到达不自动改入口字节；三条均 `ready` 且显示应用按钮；回执初到与当前修订一致，**不显示**旧修订提示（S2-4）。
- **应用、冲突与撤销**：应用首条后仅入口按模型 edits 变化、引用资源不变、版本线新增；同批另两条仍 `ready` 但显示「基于旧修订」提示，已应用条目不显示（S3-4b）。外部写入后旧 `baseRevision` 应用被服务端拒绝并显示冲突、磁盘保持外部内容（S4）；撤销恢复原字节与权限，旧修订提示消失、建议恢复可应用（S5-3b）。
- **重启持久化**：重启后同一成果可撤销态、历史与版本线保留，再撤销成功恢复原字节（S6）。

这证明的不只是夹具链路，而是**当前真实模型 → 合法回执 → 逐条确认 → 写回 → 冲突 → 撤销 → 重启**的完整闭环。验证脚本在写完证据并清理临时目录后显式退出，避免隔离 DSH/Chrome 的孙进程持有 stdio 导致运行器悬挂。

## 8. 未做范围与已知限制

- **不自动应用、不调用 AI**：写回只由用户逐条点击触发，Host 不调用模型、不做语义改写。
- **真实模型输出质量不由代码保证**：已验证当前模型对夹具产出合法、可精确应用的 JSON；其他成果上的建议质量、格式遵循仍是概率性的。结构/长度不合法或无法唯一匹配的 `change` 会被拒绝或由服务端报错，不会静默写坏文件；模型不产出合法 `change` 时仍保留普通文字回执。
- **只撤销最近一次**：`writeback.last` 是单槽，只保存最近一次写回凭据，不维护写回栈，不能级联撤销多次。
- **仅入口 HTML**：只写回入口 `.html`；引用资源（CSS/JS/图片）一律不改。
- **冲突不重试**：成果已变化时拒绝写回并显示冲突，不提供自动重试或合并。
- **旧修订提示是辅助信息**：提示只根据 `changeStatus=ready` 与 `baseRevision !== 当前修订` 显示，不会把剩余建议改成冲突/失败，也不会自动撤销或重新生成；用户仍可点击，最终由服务端 CAS 裁决，撤销后提示消失且建议可重新应用。
- **评审草稿/批次/回执不跨重启**：这些仍只保存在页面内存与父端缓存，完整退出 DSH 后不恢复；跨重启持久化的只是写回凭据。
- **写回规模受限**：edits 条数、单条/总字符、入口字节与 body 均受第 3.3 节上限约束，超大成果不写回。
- **补偿原子性边界**：正常失败路径可回滚入口与已落盘存储；若补偿本身也失败，无法保证原子性，此时错误消息明示「补偿失败」且不假称入口未变。
- **作用域**：写回/撤销只允许作用于当前会话的当前成果；最近一次凭据保存在该成果的 workbench 记录中，不按会话复制。
