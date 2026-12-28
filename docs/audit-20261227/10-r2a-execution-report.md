# 10 R2a 执行报告：性能与生命周期

> **状态：负责人已于 2026-12-28 验收 G2a：接受 R2a 关闭、关闭 PERF-01。** R2a 正式关闭；R2b 当时未批准、未开工（后于 2026-12-28 按方案 A 获批并完成实施与自动化验证、G2b 验收通过并关闭，见 [11 R2b 二次开工评估](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/11-r2b-gate-assessment.md>) 与 [14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)）。
> 审批依据：2026-12-28 用户回复“**B：先 R2a，再单独确认 R2b**”，批准 R2a 6–9 人日（硬上限 9），范围 R2-1/R2-2/R2-3 + R2-7a，关闭 PERF-01、不改持久化数据格式（[07 §8](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)）。
> 基线：commit `51a452a0b6fc7aaa1b035e88ad1051e76c2cb22d`；本报告对应工作树改动，未提交、未推送、未发布。

## 1. 结论

R2a 四项交付均已完成，自动化与真实 DSH 隔离 live 通过：

- **R2-1 异步生命周期：** Host `ctx.effect` disposer 现在按“摘路由 → `await server.dispose()` → `await manager.dispose()` → 等启动任务收尾”的顺序等待，启动任务用 `stopped` 取消；Server/Manager 的 `dispose()` 幂等并覆盖 listen/init/repairStorage 在途竞态。20 轮连续真实 start/dispose 无 `EADDRINUSE`、无旧 domain/端口残留。
- **R2-2 测量与文件服务预算（已关闭 PERF-01）：** 新增 `lib/m2-measure.js`；测量先 `stat` 判预算，超限不读正文；流式读取窗口 64 KiB，异步让出事件循环；内容/引用缓存按 dev/ino/size/高精度 mtime 失效；HTTP >8 MiB 先 stat 返回 413，合规响应流式返回。实测 200 MiB 超限判定 **0.4 ms** 可见；28 MiB 样本耗时 **18.3 ms**、事件循环延迟 p95/max **11.0 ms**（门槛分别 ≤50 ms / ≤100 ms / ≤20 ms / <50 ms）。
- **R2-3 watcher 与轮询收敛：** 新增 `lib/m2-watch-hub.js`；同目录 8 个成果只保留 **1 个**共享目录 watcher，引用计数释放、扩展名/关注路径过滤、防抖合并，测量闭包中的非默认扩展名（`.txt`）可触发刷新。客户端状态读者共用 `WBStatePoller`：可见 700 ms、隐藏时清定时器并 abort 在途、同一 session 最多 1 个在途请求、请求期刷新合并为一次 trailing、`present` 后立即刷新。
- **R2-7a 错误与受控诊断：** 端口冲突暴露 `host.server.code=EADDRINUSE` 与可读中文消息；超预算错误统一 `READ_FAILED` 并带“请减少引用资源或文件数后重试”；`host.watchers` 暴露事件/处理/去重/失败/上限计数；`host.measure` 暴露预算、耗时、字节、缓存、提前判定；诊断只含白名单字段与相对文件名，不回显绝对路径或 capability token；watcher 创建失败只尝试一次、不静默重试风暴。

**仍未关闭：** R2-4（逐记录存储/schema/CAS/迁移）、R2-5（单写者）、R2-6（历史原子性与 GC）、R2-7b、完整 G2 与 D4 的 R2 部分；R3/R4 不在范围。**R2a 完成不等于可发布。**

## 2. 逐项交付

| 任务 | 实现要点 | 验证／证据 |
| --- | --- | --- |
| **R2-1 异步生命周期** | [index.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js>) 保存启动 Promise、`stopped`/幂等 dispose；[m2-server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js>) 共享 listen Promise、等待在途 listen、关闭挂起连接；[m2-manager.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>) 的 `init`/`repairStorage`/`dispose` 加 `_disposed` 守卫、排空队列并清 watcher/timer | `verify-r2a-lifecycle.mjs` **464 项**：listen 前/中 dispose、挂起连接销毁、端口冲突与重试、init/repairStorage 在途 dispose、Host apply 竞态、连续 **20 次** start/dispose |
| **R2-2 测量与文件服务预算** | 新增 [m2-measure.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-measure.js>)：stat 预算、32 MiB/128 MiB/256 文件、64 KiB 流式窗口、异步测量、LRU 内容缓存 64 MiB；[m2-manager.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>) 接入提前判定/上次测量/缓存诊断；[m2-server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js>) 8 MiB 先 stat 413、流式响应与入口流式注入桥 | `verify-r2a-measure.mjs` **190 项**：200 MiB 不读全文件、28 MiB 时延/事件循环、8 成果只读必要文件、缓存上限/失效、入口与资源 413、恰好 8 MiB 流式、HEAD/安全头/CSP |
| **R2-3 watcher 收敛** | 新增 [m2-watch-hub.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-watch-hub.js>)：root 级共享 watcher、refcount、最多 8 个 watcher、扩展名/关注路径过滤、防抖、错误记录与卸载释放；[m2-manager.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>) 统一接 Hub 并按测量闭包登记扩展名 | `verify-r2a-watcher.mjs` **546 项**：同目录去重、引用计数、过滤/防抖/轮询重建、失败降级、8 成果单 watcher；`verify-r2a-diagnostics.mjs` 验证 `.txt` 闭包依赖能触发后台刷新且不顶替当前画面 |
| **R2-3 客户端轮询** | [client-m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>) 新增模块级 `WBStatePoller`：按 session 订阅、700 ms 可见轮询、隐藏清 timer/abort、最多 1 个在途、trailing 合并、focus/手动刷新即时触发、订阅清零释放监听器；`pollStats()` 仅在模块导出与调试开关下可读 | `verify-r2a-poll.mjs` **213 项**：可见/隐藏、切会话迁移、在途合并、释放幂等、无 `window` 全局、present 后即时刷新 |
| **R2-7a 错误与受控诊断** | 端口冲突 code/可读消息进入 `host.server`；超预算错误带恢复动作；`host` 诊断白名单（server/storage/watchers/measure/port），watcher 错误只留 type/code/at，测量 skipped 只留文件名与原因；监听失败不自动重试 | `verify-r2a-diagnostics.mjs` **54 项**：8 成果单 watcher 计数、`.txt` 依赖刷新、host JSON 无绝对路径/48 位 token/秘密串、超预算恢复提示、EADDRINUSE code、watcher 创建失败脱敏且尝试次数恒为 1 |

## 3. 最终验证结果（2026-12-28）

| 命令 | 结果 | 关键计数 |
| --- | --- | --- |
| `npm test`（根默认门禁，含 R1-6 与新增 R2a） | **EXIT 0** | core（M2a 293、M6 Host 121 等）+ M4b/M3/M4a/M4b 真实 Chrome + R1-6 **20/20** + R2a **1467**（watcher 546 + measure 190 + lifecycle 464 + poll 213 + diagnostics 54） |
| `npm run verify:r2a`（独立 R2a 门禁） | **EXIT 0** | 同上 5 套 R2a 合计 **1467 项** |
| `npm run verify:m2b-live`（真实 DSH 隔离 profile + headless Chrome） | **EXIT 0** | B1–B6 正常流程通过；独立 `DSH_HOME`、真实点击入口、选区、重复点击与重启恢复；浏览器异常记录 `[]` |
| `git diff --check` | **EXIT 0** | 无空白错误 |
| 默认门禁后工作树核对 | 仅预期源码/文档/新增测试改动 | 未改写已跟踪证据；新证据仅写入 `docs/evidence/remediation-r2a/` |

原始日志：

- [R2a 门禁日志](../evidence/remediation-r2a/final/r2a-gate.log)
- [根门禁日志](../evidence/remediation-r2a/final/npm-test.log)
- [测量性能明细](../evidence/remediation-r2a/final/measure-verbose.log)
- [真实 DSH live 日志](../evidence/remediation-r2a/final/m2b-live.log)

## 4. 范围偏差与残余限制（如实披露）

1. **测量仍是异步流式，不是 Worker 线程：** R2-2 的批准表述为“worker 或异步流式执行”。实现选择异步流式（64 KiB 窗口 + 事件循环让出 + LRU 缓存），实测 28 MiB 样本 p95/max 11.0 ms、耗时 18.3 ms；未引入 Worker 池，也没有用 Worker 规避主线程预算判定。
2. **诊断范围：** `host` 子树已脱敏，不含绝对路径、48 位 capability token 或底层错误消息；但会话状态本身仍需给客户端返回 `artifactUrl`/`contentUrl`（其中含当前成果 capability，这是正常访问所需，不属于 `host` 诊断）。轮询诊断 `pollStats()` 只在模块导出或调试开关启用时暴露，不新增 `window` 全局。
3. **watcher 失败后的降级：** 创建失败后保留订阅、不自动重试（避免重试风暴）；当前画面仍可用，刷新需靠切成果/重新呈报/页面状态轮询。未新增自动重建或新的用户可见重建按钮，R2-7b 的完整恢复动作未包含在 R2a。
4. **无扩展名依赖的过滤边界：** 共享 watcher 按扩展名白名单匹配（Hub 明确忽略无扩展名文件）；测量闭包能跟踪 `.txt` 等非默认扩展名，但无扩展名引用（如 `LICENSE`）的变更不会触发自动刷新，需切成果/重新呈报刷新。未在 R2a 内扩展为全量 inotify 路径匹配。
5. **真实 DSH live 的边界：** `verify:m2b-live` 覆盖真实 profile 安装、可点击入口、共享案台加载、选区、重复点击、完整重启与稳定存储；新增 R2a 性能/并发/隐藏页/20 轮 HMR 由离线门禁覆盖，未在 live 中重复逐项压测。live 依赖本机桌面 DSH 与 Chrome，保留为可单独运行的脚本，默认门禁不静默跳过 R2a 离线套件。
6. **数据格式未变：** 没有修改 Storage schema/`single` 布局/写回记录格式，没有执行任何迁移；R2a 通过不关闭 R2-4/R2-5/R2-6。
7. **工时口径：** R2a 由 Lead 与并行子代理在 2026-12-28 完成；AI 墙钟不能换算为工程师人日，本报告不宣称实际人日低于批准估算，也未追加预算审批。

## 5. G2a 逐条自评

| G2a 条款 | 自评 | 依据 |
| --- | --- | --- |
| 1. R2-1/R2-2/R2-3/R2-7a 通过单元/集成/竞态注入；20 次 HMR 无 `EADDRINUSE`/旧 domain/server/watcher/timer 残留；dispose 幂等 | **通过（负责人已验收）** | lifecycle 464 项、watcher 546 项、measure 190 项、poll 213 项、diagnostics 54 项 |
| 2. D5 预算：单文件 ≤32 MiB、单成果 ≤128 MiB/≤256 文件、超限不读内容；200 MiB 状态 ≤50 ms；28 MiB p95 ≤100 ms 且无 >50 ms 长任务；HTTP >8 MiB 413、≤8 MiB 以 ≤256 KiB 窗口流式 | **通过（负责人已验收）** | 0.4 ms / 18.3 ms / p95 11.0 ms / max 11.0 ms；413 与 64 KiB 流式断言 |
| 3. 8 个同目录成果 1 个共享 watcher；全部卸载后 0；隐藏页无定时轮询、可见页最多 1 个在途、present 后即时刷新 | **通过（负责人已验收）** | watcher 546 项、poll 213 项、diagnostics 54 项（8 成果 active=1） |
| 4. 根 `npm test`（含 R1-6）与新增 R2a 门禁通过；真实 DSH 隔离 live 正常流程通过；不改已跟踪证据 | **通过（负责人已验收）** | 根门禁 EXIT 0；R2a 独立门禁 EXIT 0；m2b-live EXIT 0 |
| 5. **PERF-01 关闭；数据格式未变；R2b 不自动开工** | **已关闭（负责人 2026-12-28 确认）** | 测量/HTTP 预算与异步让出均已验收；无 schema/迁移改动；R2b 未启动 |

## 6. 验收结论

**G2a 已通过，R2a 已于 2026-12-28 正式关闭，PERF-01 已关闭。** 负责人原话：“接受 R2a 关闭、关闭 PERF-01， 继续评估下一阶段”。R2b 未因此自动获批，仍需单独确认；本报告不宣称达到发布条件。
