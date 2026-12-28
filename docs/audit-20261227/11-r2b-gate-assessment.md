# 11 R2b 二次开工评估：存储可靠性与运行性

> **状态（评估时历史）：R2a 已验收关闭、PERF-01 已关闭；R2b 当时尚未批准、未开工。后续 R2b 已于 2026-12-28 按方案 A 获批，实施与自动化验证完成、G2b 验收通过并关闭（见 [14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)）；本报告保留为二次评估记录。**
> 依据：用户 2026-12-28 回复“接受 R2a 关闭、关闭 PERF-01， 继续评估下一阶段”；R2a 交付见 [10 R2a 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/10-r2a-execution-report.md>)，原始方案见 [07 §8](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)，已签字架构见 [ADR-004](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-004-storage-fs-budget.md>)。
> **详细拆解：** 步骤级 W0–W5、逐项必要性/性价比、风险与验收映射见 [12 R2b 实施拆解与逐步性价比检讨](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/12-r2b-detailed-implementation-plan.md>)；本报告保留决策摘要与成本口径。

## 1. 入口条件与 R2a 结果

- **G2a 已通过：** R2a 五套门禁合计 **1467 项**通过；根 `npm test` EXIT 0（含 R1-6 20/20）；真实 DSH 隔离 live B1–B6 EXIT 0；200 MiB 超限判定 0.4 ms、28 MiB 样本 18.3 ms、事件循环 p95/max 11.0 ms。
- **PERF-01 已关闭：** 200 MiB 预算判定、28 MiB 时延/长任务、HTTP 413 与 64 KiB 流式均已验收。
- **R2a 未改数据格式：** 当前持久化仍是 `side_workbench` v1（`M2_SCHEMA_VERSION=1`，尚无 `per-record` 布局）；`beforeBytes` 仍以 base64 内联在 workbench JSON；历史快照仍由 `HistoryStore` 直接写 revision 目录（临时目录改名，但未使用 CAS、fsync 或 journal）。因此 R2b 的迁移、CAS、单写者和崩溃恢复工作全部仍然需要。
- **R2a 可复用的资产：** 异步测量与预算入口（`m2-measure.js`）、共享 watcher（`m2-watch-hub.js`）、幂等生命周期与竞态测试夹具、`verify:r2a`/R1-6 回归。它们降低 R2b 集成和回归成本，但不替代数据层验证。
- **依赖面事实：** 仓库当前没有 `zod` 依赖/lockfile 条目；`zod@4.6.6` 在 npm registry 可查。官方 Storage Domain 的 v2/per-record/bootstrap 语义与 `defineDomain` API 是否与当前 DSH 基线完全匹配，仍需在 R2b 第一步以隔离 profile 和 tarball 验证；不能用本次 `npm view` 代替 API 兼容性验证。

## 2. 范围（与 07 §8.1 一致，不扩围）

| 任务 | R2b 交付 | 关键验收 |
| --- | --- | --- |
| **R2-4** 逐记录存储、schema、CAS 与迁移 | `side_workbench` v2、`per-record`、`compatibleVersions:[1]`；`sessions`/`workbenches` 逐记录；`beforeBytes` 外置为 `{sha256,size}` 并迁入 CAS；`zod`+`defineDomain`；v1 key/schema/计数预检、备份、bootstrap、逐条转换、核对、完成标记、降级导出与回滚；失败注入 | 4 MiB 写回后目标记录 ≤64 KiB 且无 base64；后续保存不重写其它记录/blob；合成 v1 夹具可迁移、回读核对、失败不丢记录、可降级导出/回滚 |
| **R2-5** 单写者与多实例 | WriterLease（默认 TTL 15 s、心跳 5 s、PID 存活检查、短临界区互斥）；全部写入口 gate；第二实例只读降级并给用户可读原因；v2 完成标记前不打开会触发 bootstrap 的域 | 双进程最多一个写者；只读实例写入口明确失败且无部分写入；持有者崩溃按 TTL/PID 条件恢复；正常退出释放 |
| **R2-6** 历史原子性与 GC | revision manifest 与内容进入 CAS；manifest 不可变并校验哈希/大小；tmp→fsync→rename、目录 fsync；必要时 journal/intent；历史与元数据对账；按引用/宽限期回收孤儿 blob，绝不删除当前引用 | 每个写入步骤强制失败并重启后不丢当前成果、可恢复/回滚、无损坏引用；孤儿按规则回收并有审计；历史 UI 正常 |
| **R2-7b** 剩余错误、诊断与恢复 | 只读/迁移中/迁移失败/降级导出/needs-repair 等状态与恢复动作；统一错误码和脱敏诊断；与 R2a 的 server/watcher/measure 诊断一致 | 用户能理解失败原因与下一步；诊断无 token/敏感路径；失败不静默覆盖或删除 |
| **集成与验收** | 根门禁、R2a/R1-6 回归、双实例、故障/崩溃注入、tarball 干净导入、隔离 profile 安装、真实 DSH 隔离 live | G2b 全部条款；不修改已跟踪证据；真实默认 profile 迁移另行批准 |

> **关于 R2-6 的边界：** “历史内容进入 CAS”指 R2b 的新快照写入契约；旧 revision 目录（内嵌文件）在兼容窗口内只读可读，R2b 不做批量换算/清理，按 R0 研究 R-6 留 R3-7，并在报告/状态中如实标注。此边界与 12 W3-3 一致。

**非目标（冻结边界）：** 不做 R3 的生产 `ctx.fs` 适配/Remote/宿主 DOM 去依赖/大文件拆分，不做 R4 清理/发布/兼容性认证；不新增用户可见功能（只读/迁移/失败状态是必需的安全降级）；不实现跨主机共享 `DSH_HOME`；不把真实默认 profile 迁移作为开发或自动测试步骤。

## 3. 成本与工期（1 名熟悉仓库工程师口径）

| 工作 | 估算人日 | 说明 |
| --- | ---: | --- |
| R2-4 逐记录存储、zod/`defineDomain` v2、CAS、迁移/导出/回滚 | 4.0–5.5 | v1 预检/备份/bootstrap/逐条转换/核对/完成标记；beforeBytes→CAS；降级导出；失败注入；是最大不确定性 |
| R2-5 WriterLease 与多实例 | 1.5–2.0 | 租约、PID/TTL 边界、全部写入口 gate、只读降级、双进程/崩溃接管测试 |
| R2-6 历史原子性与 GC | 1.5–2.0 | manifest/CAS 切换、tmp→fsync→rename、journal/intent、对账、孤儿宽限期回收 |
| R2-7b 错误、诊断与恢复动作 | 0.5–1.0 | 迁移/只读/降级导出/修复状态与诊断；R2a 诊断基础可复用 |
| 集成、回归与真实 DSH 隔离验收 | 1.5–2.5 | 根门禁、R1-6/R2a 回归、故障/崩溃注入、双实例、tarball/profile、隔离 live |
| **合计** | **9.0–13.0** | **建议批准 9–13 人日，硬上限 13 人日**；硬上限不因并行而提高 |

**现金成本：** 0 元。**工期：** 单人约 2–3 周；存储线与历史/诊断线可在接口冻结后有限并行，默认按约 2–3 周排期。

**依赖变化：** 新增免费 `zod` 运行时依赖（D3-6/D4 已批准路线）；必须锁定版本、更新 lockfile，并在干净目录 tarball 导入与隔离 profile 安装中验证闭包。若 `zod`/`defineDomain`/Storage v2 的官方语义不可用或打包失败，**停止 R2-4 并报告**，不静默退回手写 schema 或私有实现。`@deepseek-ai/dsh-atomic-write` 不强制引入；本地等价实现须通过同样的 fsync/rename/故障注入验收。

## 4. 实施顺序与停止条件

1. **探针先行：** 合成夹具 + 隔离 profile 验证 zod/`defineDomain`/per-record/bootstrap 语义与 tarball 闭包；失败即停，不创建 v2 完成标记。
2. **单写者先于任何 v2 写入：** 先落 WriterLease 与写入口 gate；迁移由唯一的 writer 执行，只读实例在完成标记前不打开会 bootstrap 的 v2 域。
3. **R2-4 主链路：** v1 预检/备份 → per-record v2 → beforeBytes 外置 CAS → 逐条转换/核对 → 完成标记 → 降级导出/回滚；每一步可重试、可核对。
4. **R2-6 历史收敛：** manifest/CAS/原子写入/journal/对账/GC；GC 永不删除当前引用，先宽限期后回收。
5. **R2-7b 与集成：** 错误与恢复状态、双实例/崩溃注入、全量门禁、隔离 live、证据归档。
6. **立即停止并报告：** 任一记录丢失/校验不一致；无法恢复或回滚；默认 profile 需要自动迁移；`zod`/Storage API 与基线不符；达到 13 人日硬上限；连续 1 个工作日无法推进；需要扩到 R3/R4。

## 5. 风险与缓解（相对 R2a 初评的变化）

| 风险 | 概率/影响 | R2b 缓解与停止条件 |
| --- | --- | --- |
| v1→v2 迁移/降级导出丢记录，坏 key 被官方 bootstrap 静默跳过 | 中/高 | 只用合成夹具；先 key/schema/计数预检；备份、逐条转换、回读核对；任一缺失/不一致即停，不写完成标记、不改旧文件 |
| 崩溃/并发导致 CAS、journal、历史 manifest 或写回事务损坏 | 中/高 | 每步强制失败并重启；tmp→fsync→rename→目录 fsync；备份、恢复/回滚演练；损坏即停并报告 |
| WriterLease 的 TTL/PID/时钟边界导致假只读或误接管 | 中/高 | 仅在心跳过期且同机 PID 不存在时接管；双进程、杀进程、PID 复用/时钟回退用例；只读原因可读 |
| zod/`defineDomain`/Storage v2 语义或打包闭包不符基线 | 中/高 | 第一步隔离验证；锁版本与 lockfile；官方接口不足则停止并报告，不手写替代 |
| R2a 异步测量/watcher/生命周期与迁移、写回交错产生陈旧状态 | 中/中 | 迁移期间不提供写服务/不启动会写状态的重建；复用 R2a 生命周期门禁与竞态注入；写回与 CAS 事务统一排队并核对 |
| 默认 profile 备份窗口或真实数据被误改 | 中/高 | 自动测试只用临时 `DSH_HOME`；真实默认 profile 迁移另行备份、恢复/降级导出演练、明确批准与回滚窗口；R2b 批准不包含该迁移 |
| 范围蔓延或超预算 | 中/中 | 以 §2 非目标冻结；达到 13 人日或连续 1 个工作日阻塞即停并重估，不静默降 G2b 标准 |

## 6. G2b 验收（完整 G2 的剩余部分）

1. R2-4/R2-5/R2-6/R2-7b 通过单元、集成、故障注入与双进程/崩溃恢复；完整 G2 的 4 MiB 写回 ≤64 KiB、后续保存不重写其它记录/blob、迁移/回滚/崩溃注入/GC/双实例均通过。
2. 旧 v1 合成夹具预检、备份、bootstrap、逐条 v2 转换、核对、完成标记、降级导出与回滚闭环；坏 key/坏 schema/每步故障均不丢记录、不改旧文件。
3. 历史与元数据不一致可检测修复；孤儿 blob 按宽限期回收且只回收无引用对象；诊断不含 token/敏感路径；性能/稳定性门禁进入必跑门禁并归档结果。
4. 真实 DSH 隔离环境的完整流程（打开→批注→写回/撤销→版本/历史）通过；真实默认 profile 迁移（若需执行）单独批准并完成备份/恢复演练。
5. 不修改已跟踪证据；不发布、不提交 R3/R4 范围。

## 7. 方案比较与建议

| 方案 | 内容 | 成本 | 取舍 | 建议 |
| --- | --- | ---: | --- | --- |
| **A：按原 R2b 一次性批准** | R2-4/R2-5/R2-6/R2-7b + 集成验收；内部按 §4 顺序实施 | **9–13 人日（硬上限 13）** | 一次确认、接口和 CAS 契约一次设计；但迁移/崩溃风险集中在一个较长迭代 | **推荐**：R2a 已把生命周期/性能风险出清，R2b 按 ADR-004 的既定边界执行；内部先探针、先单写者，失败可停 |
| **B：再拆成 R2b1/R2b2** | R2b1=Storage v2/CAS/迁移+WriterLease；R2b2=历史原子性/GC+R2-7b | 合计仍预计 9–13，但多一次确认/集成 | 风险更小的批次；但 R2-6 与 R2-4 共享 CAS 契约，拆开会增加接口冻结和回归成本 | 备选：若负责人希望进一步缩小单次承诺，可在批准前指定拆分点 |
| **C：暂停 R2b，先做 R3** | 保持 R2a 状态，R2b 继续开放 | 0（R2b）/ R3 另估 | 不触碰高风险数据层；但 R3 的生产 `ctx.fs`/Remote 会缺少稳定存储接口，数据可靠性与 CMP-07 仍开放，后续返工更大 | 不推荐：除非要暂停整改或优先其它产品事项 |

**推荐：方案 A，按 9–13 人日（硬上限 13）批准 R2b 开工。** 范围严格限定在 R2-4/R2-5/R2-6/R2-7b 与集成验收；不自动批准 R3/R4，不自动迁移真实默认 profile。R2a 的通过不降低 R2b 的数据迁移/崩溃风险，因此仍保留“达不到 G2b 不关闭完整 G2”的门。

## 8. 需负责人决定

是否批准按本报告 §2 范围与 **9–13 人日（硬上限 13）** 启动 R2b？默认边界：不迁移真实默认 profile（如需要另行批准）、不进入 R3/R4、不发布；若希望再拆分批次，请在回复中指定 R2b1/R2b2 边界。**在明确批准前不写 R2b 实现代码、不启动迁移或写入临时测试之外的域。**

> 详细步骤、逐项必要性/性价比、GC 宽限期与旧历史兼容等默认项见 [12 R2b 实施拆解与逐步性价比检讨](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/12-r2b-detailed-implementation-plan.md>)；批准时应一并确认该文件 §10 的默认项。
