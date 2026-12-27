# ADR-004：数据/文件后端、单写者与性能预算

**状态：** 已接受（2026-12-27，项目负责人）
**日期：** 2026-12-27
**决策者：** 项目负责人
**关联：** 03 P2-1/P2-2/P2-3/P2-4/P2-6、05 CMP-05/CMP-07、D-02/D-03/D-06；R2-1/R2-2/R2-3/R2-4/R2-5/R2-6/R2-7、R3-6/R3-7
**主报告：** [storage-fs-budget.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/storage-fs-budget.md>)（决策细节、契约、测试矩阵、风险与披露以该报告为准）

## 背景

当前元数据放在一个 `single` 布局的 Storage Domain 单元中，`workbench.writeback.last.beforeBytes` 以 base64 内联原始字节；4 MiB 原文变成 5,592,408 字符，目标记录约 5.59 MB。每次 `put` 在 single 布局下重写整个单元，写回成功路径至少触发两次 `put`。历史快照也以非原子、覆盖式目录写入，缺少崩溃恢复与孤儿回收。

同时，用户文件读取、写回、监听直接使用 `node:fs`，绕过了 DSH 的 `ctx.fs` 写围栏、版本守卫与后端可替换性；没有进程外写者协调（Desktop 单实例锁只覆盖桌面壳，不覆盖 CLI/web/测试）；两个 loopback 服务的 watcher 与轮询也没有统一预算。R0 不改生产代码，只确定 D4/D5 的实现边界、证据与验收数字。

## 决策

### D4：数据与文件后端（8 个决策点，已批准）

1. **元数据 v2 逐记录布局：** 保留 Storage Domain `side_workbench`，升到 `version: 2`、`layout: 'per-record'`、`compatibleVersions: [1]`；`sessions`、`workbenches` 两表不改名，不新增 `notes` 表、不声明 `global`。当前 `notes` 未持久化，没有可迁移旧数据；空表目录还会抑制官方 bootstrap。
2. **原文外置 CAS：** `beforeBytes` 移出 JSON，改为 `before: { sha256, size }`；原始字节进入插件自有 CAS（`$DSH_HOME/side-workbench/blobs/sha256/<aa>/<sha256>`）。写回/撤销采用“先持久化原文与 intent，再经 `ctx.fs` 替换用户文件，最后写元数据；启动可对账”的事务。失败不静默覆盖外部修改，进入可解释的 `needs-repair`。
3. **历史快照：** revision 的 manifest 保留在 `history/<artifactId>/revisions/<revision>/manifest.json`，内容字节进入同一 CAS；manifest 不可变，读取校验哈希与大小；读取结果区分 `ok / not-captured / corrupt / missing-blob / revision-conflict`；GC 只清无引用且超过宽限期的 blob。现有 4 MiB 捕获策略保持，另作决策才改。
4. **`ctx.fs` 端口：** 用户文件的读、监听、写回与文件 HTTP 响应统一经 `ctx.fs` 端口；读带 `maxBytes`，HTTP 用 `readByteRange` 窗口流式；写回用 `writeBytes` + `replaceIfVersion` 版本守卫并传 `sandboxPolicy`。`ctx.fs`/策略不可用时返回明确错误，**不静默回退 `node:fs`**。
5. **适配器边界：** 插件自有内部数据（CAS、history manifest、journal、迁移标记、备份、租约）由内部耐久 Node 适配器负责，使用临时文件 + fsync + rename + 目录 fsync；测试用内存/临时适配器，不作为生产用户文件的静默回退。用户文件名/路径/真实路径包含校验仍由插件负责，`fs-sandbox` 不是它的替身。
6. **WriterLease 单写者：** 使用 `$DSH_HOME/side-workbench/writer.lease`，默认 TTL 15 s、心跳 5 s，短临界区经官方 `withFileLock` 或等价互斥实现。仅当“心跳过期 **且** 同机 PID 不存在（ESRCH）”才接管；PID 存活、其他主机或未过期均不接管。第二实例降级为只读，所有写入口明确失败；只读实例在 v2 就绪标记 `migrations/v2/complete.json` 存在前不打开会触发 bootstrap 的 v2 域。
7. **迁移与回滚：** 迁移前做 key/schema/计数预检与 v1 备份；官方 bootstrap 不校验 v1 key（直接拼 `${key}.json`），所以插件必须先按 `[a-zA-Z0-9_-]+` 预检，否则不得启用 v2。先持久化备份、再 bootstrap、再逐条 v2 转换与核对、最后写完成标记；全程幂等可续跑。回滚窗口≥30 天且至少完成一次导出核对：未写入 v2 时可退回 v1 原件；已写入时必须用降级导出（不能只靠 v1 备份恢复而静默丢后续写入），备份恢复必须显式告知会丢失迁移后写入。窗口后清理需另行变更。
8. **依赖与 D3 对齐：** ADR-003 已核实 `sessionId → ctx.sessions.get → ctx.sandboxPolicy.resolve({ session })` 与 `ctx.fs.writeBytes(..., policy)` 的官方通路；生产路径仍需 R3 真实装载验证。ADR-003 不强制新增 `@deepseek-ai/dsh-atomic-write` 运行时依赖：R2 可先用本地等价实现（同样通过测试），若采用官方库则按精确 peer `0.4.0-rc.1` 声明并在支持 profile 验证。

### D5：性能与兼容预算（5 个决策点，已批准）

1. **D5-1/2/3/4/5 阈值：**
   - 单引用文件测量 ≤ **32 MiB**（先 `stat`，超限不读内容）；
   - 单成果总量 ≤ **128 MiB**、文件数 ≤ **256**（含入口；部分可用并逐项给出 `skipped[]` 原因）；
   - 单个测量任务无 > **50 ms** 的同步文件读取/哈希；200 MiB（入口 + 7×28 MiB）超限夹具的“预算判定/超预算状态”在主线程 **≤ 50 ms** 可见（最终测量可异步完成）；事件循环延迟建议 p95 ≤ **20 ms**、max ≤ **50 ms**；
   - 常规 28 MiB（入口 + 3 个资源，共 4 文件）相对 R0 不退化：p95 ≤ **100 ms**、无 >50 ms 长任务；R0 全合成参考 p95 11.46 ms（本机热缓存，不是跨机保证）；
   - HTTP 文件响应：`stat` 后 > **8 MiB** 直接 413/拒绝、不读正文；≤ 8 MiB 以 ≤ **256 KiB** 窗口流式发送，不先整文件读入内存。
2. **200 MiB 口径（已批准）：** “≤50 ms”定义为**主线程预算判定/状态可见**，不要求端到端读取/测量完成；超预算内容不读，最终测量异步完成。未采用端到端 ≤50 ms 方案（若采用需把单成果总量预算降到 64 MiB 或更低并重定基线；两项不能同时按现在数字成立）。
3. **新增量化线：** 4 MiB 写回后目标记录 ≤ **64 KiB** 且不含 base64/原始字节；事件循环 p95 ≤20 ms、max ≤50 ms（不由现审计初稿直接推出，属 R0 新增，需明确签字）。
4. **D5-6 至 D5-12：** watcher 以“活跃目录监听”计数，同目录 8 成果共享 ≤1 个目录 watcher（资源在子目录则按目录另计）；全部卸载后 0、20 次 HMR 后 0 残留。状态轮询可见页最多 1 个在途、隐藏页暂停、`present` 后即时刷新（可见间隔沿用 700 ms）。HMR/卸载、崩溃恢复、多实例、迁移/回滚按 D5-9–D5-12 验收；多实例写者崩溃后恢复上限按默认 TTL（15 s + 检查轮询余量），跨主机不自动接管。
5. **D5-13 兼容范围（按 ADR-003 D3-4 校准）：** 仅声明桌面 Chromium/Electron 系中的 DSH 真实页面；官方未给最小 Chromium 版本号，**不把未经实机验证的 Chrome/Edge ≥105 写成官方最低支持承诺**（它只可作为选择测试机的工程参考）。已知测试环境为 DSH Desktop 0.4.0-rc.1（Electron 44.11.5）与 Chrome 159.0.8154.113；`*.localhost` 解析回环由 D1 PoC/测试夹具验证。视口 1024×1000、900、768、560（560 仅宿主全屏右栏）为历史/待重测档位；<560、Safari/Firefox、Windows/Linux 未验证则不声明。**以 ADR-003 的兼容矩阵为准。**

## 考虑的替代方案

- **保持 `single` 布局，只把 `beforeBytes` 换成 blob 引用：** 每次 `put` 仍重写整个单元，不满足逐记录与写放大目标，否决。
- **引入 SQLite/独立 KV：** 0.4.0-rc.1 无 SQLite 后端；引入第二套元数据存储与迁移面，收益不足，否决。
- **历史快照继续内嵌 revision 目录：** 原文与历史可能重复存储、GC 要维护两套引用；共享 CAS 更一致。为分阶段实施，允许 R2 先建 CAS、R2-6 切历史、R3-7 固化，最终契约不变。
- **用户文件继续直接 `node:fs`：** 绕过写围栏、版本守卫与 FS 策略，否决；只有内部数据使用 Node 适配器。
- **用 Desktop 单实例锁充当数据锁：** 不覆盖 CLI/web/其他 `DSH_HOME`，否决。
- **把 `withFileLock` 当长生命周期写者锁：** 它只是回调期间互斥，无心跳/租期且不 fsync；需要租约 + 自己 fsync 包装，否决单独使用。
- **第二实例直接拒绝启动：** 可用但体验差；选择只读降级、写入统一明确拒绝，前提是先有 v2 就绪标记。

## 证据

- **R0 合成微基准：** Apple M4 Max / 128 GB / macOS 27.3.1 / Node v24.14.1；全合成夹具，`env -u DSH_HOME node docs/evidence/remediation-r0/research/bench-storage-fs.mjs`。结果见 [bench-storage-fs-result.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/bench/bench-storage-fs-result.json>)；Lead 独立复跑同量级（28 MiB p95 11.73 ms，3.5 MiB capture p95 3.2 ms，v1/v2 记录字节不变）。
  - 28 MiB 闭包 `_measureRevision`：p50 10.85 ms / p95 11.46 ms（n=20，热缓存）。
  - 3.5 MiB `HistoryStore.capture`：p50 1.98 ms / p95 2.42 ms；28 MiB capture 返回 `incomplete / too-large`（现行 4 MiB 策略，不是“9 ms 完成”）。
  - 4 MiB base64 = 5,592,408 字符；合成 v1 目标记录 5,593,953 B、v2 形态 1,630 B；整域 v1 5,608,957 B vs v2 16,634 B。
- **官方 API/实现：** 0.4.0-rc.1 的 `dsh-storage-json` 支持 per-record、bootstrap 与空目录语义；`dsh-fs` 有 `readBytes/readByteRange/watch/writeBytes(expected, sandboxPolicy)`，无二进制流 API；`dsh-atomic-write` 不 fsync；Desktop 单实例锁只在桌面壳。详见主报告与 ADR-003。
- **纠正前的边界偏差（必须保留披露）：** 调研子代理在 Lead 发现前曾只读解析真实 `~/.dsh/storages/side_workbench.json` 做尺寸统计、模板化旧版序列化探针，并聚合遍历真实 history 目录（仅文件名/大小）。Lead 发现后按 R0“不接入真实用户数据/当前 DSH profile”边界立即制止；旧脚本已替换为无 `DSH_HOME`/无真实路径读取的全合成脚本，旧结果只含聚合字段并改名保留为 [legacy-real-profile.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/bench/bench-storage-fs-result.legacy-real-profile.json>)，**不作为基线或验收依据**。之后所有证据只用临时合成夹具；本报告所有数值以合成结果为准。该偏差计入 G0 执行限制，不声称“全程未接触真实数据”。

## 后果

### 积极方面

- 一条写回只写目标记录与被引用的 CAS blob；4 MiB 原文不再线性放大 JSON，单条记录有可测上限。
- 写回/撤销/历史/迁移都有可崩溃恢复的事务语义；第二实例不会静默双写。
- 用户文件路径可替换、受策略约束；性能与兼容有可重测的固定口径。

### 消极方面与风险

- R2/R3 工程量显著：新增 CAS、journal、租约、迁移导出器与大量故障/并发测试；R2-4 的脚本与 schema 迁移也需保留 v1 兼容。
- `ctx.fs` 无二进制流 API，8 MiB 响应需窗口读取并验证取消/背压；`readBytes` 上界与策略拒绝要映射为用户可见错误，不能静默回退。
- 单机租约依赖 PID/时钟；跨主机共享 DSH_HOME 明确不支持。PID 复用按存活处理（安全侧保守），可能延迟恢复，需 UI 解释只读原因。
- 性能数字是单机热缓存微基准，不是 DSH 进程内/CI 验收；R2 必须在参考机与固定合成夹具上重测，结构断言全机器阻断，时延阈值按参考硬件类处理。
- 迁移涉及真实历史数据。R2 不得在 D5/D4 未签或备份/导出未验证前迁移真实数据；R3 前旧布局可读，窗口后才清理。

## 迁移、回滚与验收

- **顺序：** Writer 先预检/备份/迁移/核对/写完成标记，之后才对外提供写服务；只读实例在标记存在后才打开 v2；无标记时明确报“迁移中/不可用”，不创建 v2 表目录。
- **回滚：** 未写 v2 时退回 v1 原件；已写 v2 时必须先降级导出（保留迁移后写入）或明确告知备份恢复会丢失写入；不静默清理备份。窗口≥30 天且通过一次导出核对。
- **验收：** R2-1/R2-4/R2-5/R2-6/R2-7/R3-6/R3-7 按主报告 §5 的分层测试执行；D4/D5 的签名字段（D4-1..D4-8、D5-1..D5-5）在主报告 §3.10、§4.4 与本 ADR 中逐项对应。R0 不实现、不宣称通过。

## 决策记录（2026-12-27 G0）

- **D5 口径：** 已批准把 200 MiB “≤50 ms” 定义为**主线程预算判定/状态可见**，最终测量异步完成；64 KiB 记录线、事件循环 p95 ≤20 ms / max ≤50 ms 一并接受。
- **D3 对齐：** ADR-003 已接受；`sessionId → ctx.sessions.get → sandboxPolicy.resolve({session}) → ctx.fs.writeBytes` 为生产写入目标路径，`@deepseek-ai/dsh-atomic-write` 不强制新增、可用本地等价实现；浏览器/视口基线与 D3-4 一致。R2/R3 实装仍需真实装载验证。
- **签字：** D4-1–D4-8、D5-1–D5-5 由项目负责人在 G0 全部批准（2026-12-27）；本 ADR 不关闭任何 P1/P2，不替代 R1–R4 的开工评估。

| 决策 | 批准结论 | 签字人 | 日期 | 条件/备注 |
| --- | --- | --- | --- | --- |
| D4 数据与文件后端 | 批准 D4-1–D4-8 | 项目负责人 | 2026-12-27 | 不强制新增官方 atomic-write 依赖；R2/R3 实施验证 |
| D5 性能与兼容预算 | 批准 D5-1–D5-5；D5-2 采用主线程判定 | 项目负责人 | 2026-12-27 | D5-13 按 ADR-003 D3-4 校准；R1 仍需另行开工评估 |
