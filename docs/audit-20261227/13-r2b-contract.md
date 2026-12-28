# 13 R2b W0 冻结契约（v1）

**状态：** W0 冻结，供 W1–W4 实现共享
**日期：** 2026-12-28
**依据：** D4-1…D4-7、11 二次评估、12 详细拆解、`storage-fs-budget.md` §3
**探针证据：** [w0-probe.json](../evidence/remediation-r2b/w0-probe.json)

## 1. 存储与记录形状

- Domain descriptor：`side_workbench`、`version: 2`、`layout: 'per-record'`、`compatibleVersions: [1]`；表仅 `sessions`、`workbenches`。**不新增 `notes`/`global`/第三表**。
- 记录值版本由 `schemaVersion` 表示；外壳版本 2。v1 与 v2 均须可读，直到回滚窗口结束。
- `sessionV2`：与 v1 字段相同 + `schemaVersion: 2`。
- `workbenchV2`：与 v1 字段相同 + `schemaVersion: 2`；`writeback.last` 若存在，使用 `before: { sha256, size }`，**不得再含 `beforeBytes`**；`beforeBytes` 仅允许存在于 v1 分支（迁移输入/导出窗口）。
- schema 用 zod 定义。未知的**顶层**业务字段保留（`.passthrough()`/原样 spread），不静默丢弃；写入时不得剥离。core 业务校验器（`workbench-core/m2.js`）保持现状，仅接纳 `schemaVersion 1/2` 的 v2 读取门面；不重写业务校验。
- 禁止畸形：`writeback.last.status === 'applied'` 时必须有 `fromRevision`/`toRevision`/`entryName`/`before` 或 v1 `beforeBytes`，两者不可同时有；v2 发布路径绝不写 base64。

## 2. 写回/撤销 intent 状态机

`side-workbench/journal/<opId>.json`（0600，tmp+fsync+rename+dir fsync），`opId = wbk-<24hex>`：

```json
{
  "schemaVersion": 1, "kind": "writeback|undo", "opId": "wbk-…",
  "artifactId": "wb-…", "sessionId": "…", "entryName": "index.html",
  "baseRevision": "rv-…", "fromRevision": "rv-…", "toRevision": "rv-…",
  "before": { "sha256": "…", "size": 123 },
  "mode": 420, "createdAt": "ISO", "state": "prepared|replaced|metadata",
  "expectedAfter": { "sha256": "…", "size": 123 }
}
```

- `before` 和 `expectedAfter` 均为 CAS 引用（`writeback` 的 after 是改写后的入口字节；`undo` 的 after 是写回后的当前字节、before 是恢复目标）。
- 顺序：校验/构造新字节 → 确保 CAS（before 与 expectedAfter）→ 写 intent（state `prepared`）→ 替换用户文件（直接 fs 原子替换，R2b 不改 `ctx.fs` 语义）→ 写 workbench/session 单记录 → 耐久删 intent。
- 同一时刻最多一个未决 intent；入口写回/撤销遇到未决 intent 返回 `WRITEBACK_RECOVERY_PENDING`，先对账。
- 启动对账（在打开 v2 域之后、对外服务前，按入口文件当前内容判定）：
  - 当前字节 == `before`：未应用；删除 intent，不写元数据，已有 `toRevision` 不变；
  - 当前字节 == `expectedAfter`：已替换但未提交；前滚补齐 workbench/session 元数据（幂等）后删 intent；
  - 既非 before 也非 after：保留 intent，成果/状态标 `needs-repair`（`WRITEBACK_NEEDS_REPAIR`），不覆盖用户文件；
  - 缺 before/after blob 或哈希/大小不符：保留 intent，标损坏（`BASE_SNAPSHOT_MISSING`/`CAS_CORRUPT`），不宣称可撤销。
- 写后 `_put` 失败不再以“立即恢复文件”为唯一机制：保留 intent，返回可恢复错误；下一次启动/重试按上表对账。现有 best-effort 补偿可保留为附加兜底，但不能绕过 intent。

## 3. CAS 契约

- 路径：`$DSH_HOME/side-workbench/blobs/sha256/<sha256[0..2]>/<sha256>`；目录 0700、文件 0600；根规范化，防符号链接/`..` 逃逸。
- 发布：同目录临时文件 `wx` → 写满 → fsync → 校验 sha256/size → rename → 目录 fsync。已存在则读回校验哈希/大小；一致复用，不一致报 `CAS_CORRUPT`，绝不覆盖。
- 读取：返回字节并校验；`get()` 区分 `missing`/`corrupt`/`too-large`；单对象上限 4 MiB（写回入口与历史快照策略不变）。
- 只用内部 Node 适配器（`$DSH_HOME` 内）；用户文件仍沿用 R2b 现有入口读写实现，R3 才迁 `ctx.fs`。

## 4. WriterLease

`side-workbench/writer.lease` JSON：`schemaVersion:1, token, pid, hostname, acquiredAt, heartbeatAt`（0600）。默认 `ttlMs=15000`、`heartbeatMs=5000`、互斥等待 ≤500ms，可注入短值。
- 互斥：本地短锁文件（`wx` + PID 记录 + 短等待 + 仅死 PID 接管）；临界区内读取/重写 lease。
- 仅“同机 + `now - heartbeatAt > ttl` + PID 不存在（ESRCH）”可接管，且记 `takeover`；跨主机、PID 存活（含 EPERM）、未过期均不接管。
- 心跳每 `heartbeatMs` 验证 token 后更新；失败/丢失所有权 → 立即禁止新写（已进入原子写完成后退位）。
- 状态：`writer | readonly(busy) | readonly(other-host) | readonly(no-marker) | readonly(migration-in-progress) | takeover`；公开状态只给模式/原因/阶段，不含 token、绝对路径、主机敏感信息。
- 启动：Writer 先迁移/确认 `migrations/v2/complete.json` 再打开 v2 域；只读实例无完成标记时返回 `STORAGE_MIGRATION_IN_PROGRESS` 且不建表目录；有标记只读打开。所有 `_put/_delete`、历史 capture/ prune/remove、GC、迁移、配置写经 `writerGate.assertWritable()`。
- 错误码（公开）：`READ_ONLY_INSTANCE` (409)、`STORAGE_MIGRATION_IN_PROGRESS` (409)、`WRITER_BUSY` (409)、`WRITER_HELD_OTHER_HOST` (409)、`STORAGE_MIGRATION_FAILED` (500)、恢复提示含“等待/重启/导出/诊断”。

## 5. 迁移状态

- 旧文件：`$DSH_HOME/storages/side_workbench.json`；迁移只读不改。备份 `backups/v2-<UTC>/side_workbench.v1.json` + `manifest.json`（path/sha256/bytes/记录数/时间/版本）。
- `migrations/v2/state.json`：`schemaVersion:1, phase:'precheck'|'backup'|'bootstrap'|'convert'|'verify'|'complete'|'failed', startedAt, updatedAt, backup:{path,sha256,bytes}, counts:{sessions,workbenches,converted}, error?`（所有字段公开前只做脱敏摘要）。
- `migrations/v2/complete.json`：`schemaVersion:1, completedAt, backup:{path,sha256,bytes}, keysHash, counts:{sessions,workbenches,blobs}, algorithmVersion:1, warnings:[]`。
- 预检：unit name/version=1、JSON 形状、key `/^[A-Za-z0-9_-]+$/`、v1 zod、`beforeBytes` 严格 base64 ≤4 MiB、写回字段自洽；任一失败不建表目录/不改旧文件。
- 启动：`complete.json` 存在→轻量核对（记录可加载、备份/旧文件 hash 对应），不一致报 `needs-repair`，不回退覆盖；无标记→仅 Writer 迁移，失败回 `STORAGE_MIGRATION_FAILED` 并保留旧文件/备份。
- 降级导出：v2 → 新 v1 文件，`before` 读 CAS→base64 `beforeBytes`，`schemaVersion` 回 1；新增 v2 无法表示字段→报告停止；导出后用 v1 校验器核对；默认不删备份、不自动切代码。

## 6. 历史 manifest v2 / GC

- 新捕获：先把全部文件写入共享 CAS，再发布 `history/<id>/revisions/<rev>/manifest.json`：`{schemaVersion:2, artifactId, revision, entryName, capturedAt, files:[{path,sha256,size}], fileCount, totalBytes}`（files 按 path 排序；安全相对路径且入口在内）。manifest 临时写+fsync+rename+dir fsync；revision 已存在同内容幂等，不同内容 `revision-conflict` 不覆盖。
- 读取结果：`ok | not-captured | corrupt | missing-blob | revision-conflict`；列表不读内容，详情/重建按需校验；公开字段不泄漏原始字节。
- 旧布局（内嵌文件）兼容窗口：只读可读，报告数量/既有损坏/缺失，不自动修复/删除；全量换算留 R3。
- GC：根集合 = 当前 workbench `writeback.last.before` 引用 + 全部 v2 history manifests + 未决 journal；只删“无引用且超过宽限期（默认 24h，可注入短值）”的 CAS blob；旧布局目录与备份不在清扫范围；启动或显式维护触发、单次有界扫描并记录审计摘要；不做后台定时守护。

## 7. 错误/诊断

- 错误唯一映射消息与下一步：迁移中/失败、只读（忙/其他主机/无标记）、`WRITEBACK_NEEDS_REPAIR`、`BASE_SNAPSHOT_MISSING`、`CAS_CORRUPT`、`HISTORY_CORRUPT`、`REVISION_CONFLICT`、`GC_SUMMARY` 等。
- host 诊断白名单：`lease.mode/reason`、`migration.phase/ready`、`pendingIntents`、`gc` 摘要、`corrupt` 计数；不含 token/capability/绝对路径/原始字节/真实文件名。
- 不自动覆盖用户文件、不自动修复坏记录、不自动切回旧代码。

## 8. 不做

- 不改真实默认 profile；不发布；不进入 R3/R4；不新增 WAL/后台 GC/交叉主机锁；不把 Storage v2 与 Remote 合并。
