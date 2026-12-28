# R2b 存储可靠性、单写者与历史原子性 · 执行报告

> **状态：负责人于 2026-12-28 原话“接受 R2b 关闭”，G2b 验收通过、R2b 正式关闭；按本报告第 6 节第 1 项，完整 G2 与 D4 的 R2 部分已关闭。不宣称可发布；真实默认 profile 迁移未执行，R3/R4 未启动。**
>
> **批准依据：** 负责人 2026-12-28 原话“批准按本计划（方案 A）启动 R2b”；范围与预算沿用 [12 R2b 实施拆解与逐步性价比检讨](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/12-r2b-detailed-implementation-plan.md>)：R2-4/R2-5/R2-6/R2-7b + 集成验收，9–13 人日、硬上限 13。
>
> **边界：** 未迁移真实默认 profile，未进入 R3/R4，未发布、未推送、未重写已跟踪证据；全部验证使用临时合成夹具与隔离 `DSH_HOME`。

## 1. 交付结论

R2b 的实现与验证已闭环到可验收状态：

- **R2-4 逐记录存储**：`zod` + 官方 `defineDomain` v2（`per-record`）描述符，逐记录读写；CAS 保存 `before` 内容；v1 预检、备份、bootstrap、逐条转换、核对、完成标记、降级导出与回滚路径均已实现并有自动化断言。
- **R2-5 单写者**：WriterLease 基于真实子进程锁与心跳；双进程只有一个 writer，`kill -9` 后按 TTL 接管，跨主机/时钟回退/PID 复用等按契约拒绝或接管；只读实例拒绝所有持久化写入口。
- **R2-6 历史原子性**：历史 manifest v2（哈希、大小、不可变快照、临时目录发布与对账）；GC 按根集合 + 24h 宽限期只回收无引用对象，并写审计。
- **R2-7b 错误/恢复/诊断**：写回 intent、崩溃恢复、只读/迁移中/忙/跨主机诊断；公开诊断仅返回白名单字段与计数，不泄露绝对路径或 capability token。

**负责人已于 2026-12-28 原话“接受 R2b 关闭”，本报告作为 G2b 验收记录留档。** R2b 工单关闭；真实默认 profile 迁移未执行，R3/R4 未启动。

## 2. 实现概览

| 工作包 | 主要改动 | 说明 |
| --- | --- | --- |
| W0 探针 | `docs/evidence/remediation-r2b/w0-probe.json` | 在隔离环境确认 `zod@4.6.6`、`@deepseek-ai/dsh-storage-domain@0.4.0-rc.1`、`defineDomain` v2、per-record bootstrap、真实 DSH 导入、干净 tarball 安装与 `withFileLock` 可用；据此锁定依赖与 peer 声明 |
| W1 CAS/迁移 | `lib/r2b-internal.js`、`lib/r2b-domain.js`、`lib/r2b-migration.js`、`lib/r2b-intent.js`、`lib/m2-manager.js` | 单记录 put/delete、CAS 对象与哈希/大小/权限校验、v1 备份/迁移/核对/完成标记、降级导出、写回 intent 与启动对账 |
| W2 单写者 | `lib/r2b-lease.js`、`lib/m2-manager.js`、写入口门禁 | 心跳+TTL 租约、跨进程锁、只读降级、全部写入口 `assertWritable` 覆盖 |
| W3 历史/GC | `lib/m4-history.js`、`lib/m2-manager.js`、`runGc` | manifest v2、新布局与旧布局共存、损坏检测与修复、GC 根集合与 24h 宽限期、审计摘要 |
| W4 诊断/集成 | `lib/m2-manager.js`、`lib/m2-server.js`、`index.js` | 启动迁移/GC/租约接入、错误码与恢复动作、公开诊断脱敏 |
| W5 门禁/证据 | `verify-r2b-*.mjs`、根 `package.json`、`docs/evidence/remediation-r2b/` | 新增 R2b 必跑门禁与打包验证，归档最终证据；未改已跟踪的旧证据 |

## 3. 自动化验证结果

### 3.1 根门禁

命令：`npm test`（`verify:core` → `verify:m4b` → `verify:r1-security` → `verify:r2a` → `verify:r2b`）  
结果：**EXIT 0**（2026-12-28 重跑）

- R1 安全回归：**20/20 PASS**。
- R2a 回归：watcher 546、measure 190、lifecycle 464、poll 213、diagnostics 54，共 **1467 项**通过。
- R2b 套件：共 **572 pass / 0 fail**（见 3.2）。
- 证据：[npm-test.log](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r2b/final/npm-test.log>)。

### 3.2 R2b 专项门禁

命令：`npm run verify:r2b` → **EXIT 0**

| 套件 | 结果 |
| --- | ---: |
| `verify-r2b-cas.mjs` | 34 pass / 0 fail |
| `verify-r2b-lease.mjs` | 14 pass / 0 fail |
| `verify-r2b-migration.mjs` | 50 pass / 0 fail |
| `verify-r2b-history.mjs` | 253 pass / 0 fail |
| `verify-r2b-gc.mjs` | 131 pass / 0 fail |
| `verify-r2b-manager.mjs` | 90 pass / 0 fail |
| **合计** | **572 pass / 0 fail** |

覆盖重点：CAS 故障注入与 symlink 拒绝、真实子进程并发/`kill -9` 租约恢复、v1→v2 每步崩溃续跑与降级导出、历史 manifest 损坏/原子发布、GC 宽限期与引用保留、只读实例逐写入口拒绝、写回 intent 重启对账、诊断脱敏；manager 集成套件新增 **4 MiB 入口写回**：记录对象与落盘文件均 ≤64 KiB、不内联 `beforeBytes`/base64、before/after 为 CAS 引用、撤销成功并逐字节恢复，同时验证写回只更新目标 workbench 记录与其所属 session 聚合记录，其它 workbench 记录与既有 CAS blob 字节/mtime 均未改写。  
证据：[r2b-gate.log](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r2b/final/r2b-gate.log>)。

### 3.3 打包/干净安装

命令：`npm run verify:r2b:pack` → **EXIT 0**

- tarball 含 `lib/r2b-*.js` 等新增文件，声明 `zod` 精确依赖与 `@deepseek-ai/dsh-storage-domain` 精确 peer。
- 在干净目录安装 tarball、按包名入口导入并校验导出成功：**20 pass / 0 fail**。
- 证据：[r2b-pack.log](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r2b/final/r2b-pack.log>)。

### 3.4 隔离真实 DSH 完整流程

命令：`DSH_WORKBENCH_R2B=1 npm run verify:m2b-live`（独立 `DSH_HOME`、独立 DSH 进程与 headless Chrome；**未触碰真实默认 profile**）  
结果：**EXIT 0，M2B LIVE ACCEPTANCE OK**

隔离 profile 显式安装 `@local/dsh-workbench` 与 `@local/dsh-review-workbench` 两个本地 bundle；不安装已下线的 `html-live-preview`。真实浏览器内通过受信任壳切入批注态，对成果标题原生拖选、在批注输入框保存，随后走写回、版本/历史、撤销、重启恢复。

| 检查 | 结果 |
| --- | --- |
| B1–B6：无 live-preview 的内置 HTML 入口、选中、不改写源文件 | 全部通过 |
| R2B-L0：真实拖选→批注输入框→评审栏出现该批注，并用作写回依据 | 通过 |
| R2B-L1–L2：真实 writer、迁移完成、启动 GC、诊断脱敏 | 通过 |
| R2B-L3–L4：真实 HTTP 写回成功，版本线与历史快照记录基线与新修订 | 通过 |
| R2B-L5：真实 HTTP 撤销成功，入口字节逐字节恢复 | 通过 |
| R2B-L6–L8：重启后恢复成果/版本/历史，租约重新成为 writer，无 pending intent，基线字节未变 | 通过 |

证据：[r2b-live.log](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r2b/final/r2b-live.log>)、[r2b-live-result.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r2b/final/r2b-live-result.json>)、[r2b-live-08-builtin-html-entry.png](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r2b/final/r2b-live-08-builtin-html-entry.png>)、[r2b-live-dsh-log-redacted.txt](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r2b/final/r2b-live-dsh-log-redacted.txt>)。

## 4. G2b 条款对照

| G2b 条款 | 当前证据 | 状态 |
| --- | --- | --- |
| 1. R2-4/5/6/7b 单元、集成、故障注入、双进程/崩溃恢复；G2 其余硬指标 | R2b 572 项（manager 90 项含 4 MiB 写回记录 ≤64 KiB、不内联 base64、撤销成功与其它记录/既有 blob 未重写）+ R2a 1467 项 + manager 崩溃注入/真实子进程租约 | 已具备 |
| 2. v1 预检/备份/bootstrap/逐条 v2 转换/核对/完成标记/降级导出与回滚闭环 | `verify-r2b-migration` 50 项（含 4 MiB beforeBytes 迁移与 v1 导出可加载）、`verify-r2b-manager` 崩溃/恢复用例、W0 探针 | 已具备 |
| 3. 历史与元数据检测修复、GC 宽限期/引用保留、诊断脱敏、门禁进入必跑并归档 | history 253 项、GC 131 项、诊断断言、根 `npm test` 已含 `verify:r2b` | 已具备 |
| 4. 真实 DSH 隔离环境打开→批注→写回/撤销→版本/历史 | R2B-L0–L8 全部通过；真实默认 profile 迁移未执行（按边界需另行批准） | 已具备 |
| 5. 不修改已跟踪证据；不发布、不提交 R3/R4 | 新证据写入 `docs/evidence/remediation-r2b/`；未发布、未改旧证据 | 遵守 |

## 5. 限制与未覆盖边界

- **未迁移真实默认 profile**：按批准边界只做隔离 profile 与合成夹具；真实数据迁移仍需单独备份、恢复演练与负责人明确批准。
- **live 重启使用信号终止**：旧实例不会优雅释放租约，脚本按契约等待 15s TTL 后由新实例 takeover；这验证的是崩溃/TTL 路径，优雅 dispose 路径由离线生命周期/租约测试覆盖。
- **环境口径**：本机 Node `v24.14.1`、DSH `0.4.0-rc.1`、macOS arm64、headless Chrome；包声明 Node 范围为 `^24.22.3 || >=26.13.1`。本轮不构成跨 Node/DSH 版本或跨平台发布认证。
- **live 的评审栏依赖**：完整批注路径要求隔离 profile 同时安装 `@local/dsh-review-workbench`；只装 `@local/dsh-workbench` 时评审 iframe 不可用。这是当前打包组合方式，不影响 R2b 存储契约，但发布前需在组合安装说明中写清。
- **工单/门禁**：负责人于 2026-12-28 原话“接受 R2b 关闭”，G2b 验收通过、R2b 正式关闭；按第 6 节第 1 项，完整 G2 与 D4 的 R2 部分关闭；真实默认 profile 迁移未执行，R3/R4 未启动；不宣称“可发布”。

## 6. 验收记录与后续

负责人于 2026-12-28 审阅本报告与证据后回复 **“接受 R2b 关闭”**，即选择第 1 项：

1. **已执行：** 接受 R2b 实现与验证结果 → R2b 关闭、完整 G2 与 D4 的 R2 部分标记为通过（无保留项）；
2. 未选择暂缓验收；未提出补证或返工条款；
3. 真实默认 profile 迁移仍需另行批准，不在本次 R2b 范围内自动触发；R3/R4 未启动，不宣称可发布。
