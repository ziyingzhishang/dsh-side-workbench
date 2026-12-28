# R0 交付与 G0 决策包

> **状态：** R0 的基线、发现登记、D1 PoC 与四项 ADR 已交付；**G0 的 D1–D5 已于 2026-12-27 由项目负责人全部批准，R0 关闭**。本文件正文是 R0 交付时的历史快照（当时 R1 尚未评估）；R1 后续已按 A 方案批准并完成，G1 于 2026-12-28 通过，R1 关闭，见 [09 R1 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/09-r1-execution-report.md>)。
> **基线：** commit `51a452a0b6fc7aaa1b035e88ad1051e76c2cb22d`（2026-12-27）；DSH Desktop 0.4.0-rc.1；R0 预算 3.5–5 人日（硬上限 5 人日，PoC 实施 ≤1.5 人日），直接现金成本 0 元。  
> **关系：** 本文件是 [06 整改计划](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/06-remediation-iteration-plan.md>) §17.2 的 G0 评审包；开工评估与批准记录见 [07 开工评估](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)。

## 1. 一页结论

| 项目 | R0 交付状态 |
| --- | --- |
| 基线冻结（R0-1） | 完成。commit、Node/npm/pnpm/DSH 版本、3 条门禁命令与隔离副本哈希已记录；默认 `npm test` exit 0 但改写 6 个已提交 PNG；`verify:m4b` exit 1（M3 初始壳等待超时，M4b 核心 237 项已通过）；5 份 `pack --dry-run` exit 0 但 `workbench-core`/`dsh-workbench` 实际 tarball 导入失败 |
| 发现登记（R0-2） | 完成。33 个编号发现 + 1 个质量项逐项登记；去重后 7 项 P1；每条有阶段/任务映射，无遗漏 |
| D1 隔离模型（R0-3） | 完成 PoC：Chrome 159 中 20/20 断言通过；三域隔离可行，产物读不到受信任 DOM、不能直接写回；ADR-001 已接受（2026-12-27） |
| D2 预览策略（R0-4） | 完成盘点；当前 profile 未启用、Host 未加载、点击入口由共享案台接管；选择 C 弃用并下线；ADR-002 已接受（2026-12-27） |
| D3 DSH 接入（R0-5） | 完成 0.4.0-rc.1 官方能力静态核实；Remote 外部单包生成链是阻断，先做 R3-1 PoC；主题/语言/输入/会话/文件有官方路径；ADR-003 已接受（2026-12-27） |
| D4/D5 存储与预算（R0-6） | 完成研究、合成微基准、阈值与迁移/回滚设计；ADR-004 已接受（2026-12-27）；全合成复测 28 MiB 测量 p95 11.46 ms、4 MiB 原文写入元数据由 5.59 MB 目标记录设计降至 1.63 KB |
| G0 | **已批准（2026-12-27，项目负责人）**。D1–D5 全部批准；R0 关闭；R1 仍未评估、未开工 |

**R0 没有关闭任何 P1/P2。** 它交付的是可复核的基线、决策依据和少量独立 fixture；没有修改生产源码、配置、数据格式或旧证据，没有把 PoC 合入生产。

## 2. 执行的边界、偏差与披露

### 2.1 生产工作区

R0 全程未修改生产代码、配置或已提交证据；`git status` 只出现未跟踪的文档/证据目录（`docs/adr/`、`docs/audit-20261227/`、`docs/evidence/remediation-r0/`）。所有测试运行在隔离副本或临时目录。

### 2.2 D4/D5 调研中的真实存储只读访问（必须知情）

R0 的执行边界是“不接入真实用户数据/当前 DSH profile”。**D4/D5 调研在执行中出现偏差**：在 Lead 发现并要求停止前，子代理曾只读解析真实 `~/.dsh/storages/side_workbench.json` 用于尺寸统计与旧版序列化探针，并聚合遍历真实 `history` 目录（仅文件名/大小）。

- **已发生事实：** 前述读取为只读，未写入、修改、删除或迁移真实存储；旧脚本与旧结果没有输出或留存真实记录内容/键值/路径；仓库仅保留旧结果的聚合数字并改名为 `bench-storage-fs-result.legacy-real-profile.json`，仅作披露、已废弃，不作为 D5 基线。
- **纠正动作：** Lead 发现后立即要求停止真实数据读取；benchmark 改为完全不读取 `DSH_HOME`/主目录的全合成夹具并重跑；调研报告 §0.4 如实披露范围与处置。Lead 独立复跑全合成脚本通过（28 MiB p95 11.73 ms，记录字节与 v1/v2 结论同量级）。
- **影响：** D4/D5 的设计与数值结论改用合成证据，不依赖真实 profile 统计；但**不能声称 R0 全程未接触真实数据**。该偏差计入 G0 执行限制；后续 R2/R3 的夹具必须为合成，若确需真实数据诊断须另获明确批准并限定范围。

### 2.3 其它边界

- D2 的 profile/运行态读取只涉及桌面与 web 的配置文件、依赖列表、Host 进程启动时间与端口监听；未读取用户 HTML 内容、浏览器站点存储或 session 内容。
- D3 只读取安装包 DSH 0.4.0-rc.1 的 README/类型/源码与官方文档；未运行 Remote 生成器、真实 DSH 装载或策略 PoC。
- R0 未运行任何 live/真机测试；M2a/M2b 及历史视觉证据只作为已有记录引用，本轮未重跑。

## 3. D1–D5 决策摘要与建议

**签署状态：** 下列 D1–D5 的建议已于 2026-12-27 由项目负责人全部批准；本节保留 G0 评审时的建议表述与依据。每项完整论证、备选方案、后果与签字栏见对应 ADR。

### D1：三域隔离（ADR-001）

**建议：采用 Host / 受信任壳 / 产物三个 origin。** Host 独占写回、撤销、持久化与最终确认权威；受信任壳只提交用户意图；产物独立、不可信；三者之间用带 `event.source` + `event.origin` + channel/type/字段上限的窄消息桥。Host 所有权 UI 确认真实用户操作，服务端再校验 origin、会话/令牌与修订。不得回退到产物与受信任壳同源共享 DOM。

**证据：** 独立 fixture 20/20 断言通过；产物读 `parent/top` 的 document/状态/location 抛异常，跨源 fetch 与 iframe 嵌套被阻止；伪造 Host 通道被丢弃；直接 POST 写回被拒绝且写入 0 次；只有 Host 确认后写回 1 次；元素/文字/远方锚点、高亮与滚动同步正常。

**代价与未验证：** 现有 `m3-shell.js`、评审壳、`client-m2.js` 未迁移；真实 DSH 接入、多个产物、嵌套 iframe、Safari/Firefox 与窄屏未验证。R1-1/R1-3/R1-6 必须用真实代码重跑攻击与正常流程回归。

### D2：弃用并下线遗留 `html-live-preview`（ADR-002）

**建议：选 C。** R1-2 移除其 `documentPreviews` 与 `/api/html-live` 注册、停止服务、从 profile 依赖/bundle 移除；真实 origin 预览统一走共享案台；无共享案台时回退内置沙箱预览；旧 `127.0.0.1:394xx` 存储不迁移；以 README/CHANGELOG/发布说明做迁移告知，不保活旧服务。

**依据：** 当前 desktop/web profile 未启用，Host 未加载，HTML 点击已由共享案台接管；插件没有使用遥测，无法证明使用频次；整目录 + 符号链接逃逸的 P1 已在审计 05 复现。M2 自身仍有“按目录提供允许扩展名文件”的残余面，不能把 D2 的弃用宣称为 SEC-02 已关闭，该残余面进入 R1/R3 登记。

**待确认：** D2-Q1 是否确实不需要“不进入共享案台的轻量 HTML 预览”独立入口；D2-Q3/Q4 是否接受失去旧 origin 存储/任意绝对路径预览；D2-Q5 是否只需文档/发布说明提示。

### D3：DSH 接入与兼容（ADR-003）

**建议：**

- `engines.dsh` 采用 `>=0.4.0-rc.1 <0.5.0`（只声称验证过 0.4.0-rc.1）；`engines.node` 与宿主对齐为 `^24.22.3 || >=26.13.1`；运行时官方 DSH 包按精确 peer 声明；本阶段保持私有、**不发布 npm**。
- 主题/语言用 `useTheme`/tokens 与 locale；输入用官方 `inputActions`；会话与回包用持久 Session 事件窗口（`sessions.binding`），删除对宿主 DOM 与整页 `MutationObserver` 的业务依赖；**删除“与宿主输入框逐行对齐”的列宽需求**（无公开几何 API）。
- 控制面走生成的 Remote method/stream 是官方方向，但外部单包生成链尚未验证：R3-1 先做最小 unary + stream PoC；失败则提上游/豁免 ADR，不把 13 条路由改写成另一套散落 Fetch 后宣称完成。
- 用户文件写入采用 `ctx.sessions.get(sessionId)` → `ctx.sandboxPolicy.resolve({ session })` → `ctx.fs.writeBytes(..., { kind:'replaceIfVersion', version }, ..., policy)`；缺活跃 Session/策略或 `ctx.fs` 不可用即明确失败，不静默回退 Node。
- 浏览器只声明桌面 Chromium/Electron 的 DSH 真实页面；不声明 Safari/Firefox；不以未经实测的 Chrome ≥105 作官方最低承诺。M2 自建 loopback 文件网关的官方收敛路径未定，作为有期限例外在 R3-6 评估。

**依据：** 见 [dsh-api.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/dsh-api.md>) 的官方源码/README 索引；所有生成器、真实装载、策略围栏验证均标为 R3 PoC。

### D4：数据与文件后端（ADR-004）

**建议：** 接受 ADR-004 的 8 个 D4 签字点：Storage Domain `side_workbench` v2（per-record、兼容 v1、不新增 notes/global）；`beforeBytes` 外置 CAS + `before:{sha256,size}`；写回/撤销/历史/迁移的 intent + 对账事务；manifest 不可变与确定性结果；用户文件走 `ctx.fs`，内部数据走有明示边界的耐久 Node 适配器；WriterLease 单写者（TTL 15 s、心跳 5 s，仅“过期 + 同机 PID 不存在”接管，第二实例只读）；迁移先预检 key/schema/计数、备份、bootstrap 后逐条转换、核对后写完成标记；回滚窗口 ≥30 天且已写入场景需降级导出，不能只靠备份静默丢后续写入。

**依据：** 0.4.0-rc.1 `dsh-storage-json`/`dsh-storage-domain`/`dsh-fs` 源码与 README；审计 03；全合成微基准。**注意：** 当前已有 4 MiB 历史策略下 28 MiB capture 是 `too-large`，审计“≈9 ms”口径不成立，D5 不采用。

### D5：性能与兼容预算（ADR-004）

**建议：**

| 项目 | 建议阈值/口径 |
| --- | --- |
| 单引用文件 | ≤32 MiB，先 `stat` 后超限不读正文 |
| 单成果 | ≤128 MiB、≤256 文件（含入口；部分可用 + 显式 `skipped[]`） |
| 主线程 | 单个测量任务无 >50 ms 同步读/哈希；200 MiB（入口 + 7×28 MiB）预算判定/状态在主线程 ≤50 ms 可见；事件循环延迟 p95 ≤20 ms、max ≤50 ms（R0 新增，需签） |
| 28 MiB 常规样例 | 同口径不退化，p95 ≤100 ms；R0 全合成参考 p95 11.46 ms（本机热缓存） |
| HTTP 文件响应 | >8 MiB 413/拒绝、不读正文；≤8 MiB 以 ≤256 KiB 窗口流式 |
| 存储写放大 | 4 MiB 写回后目标元数据记录 ≤64 KiB（R0 新增量化线），无 base64/原始字节；只写 1 个 CAS 新 blob + 目标记录（及必要的 session） |
| watcher/轮询 | 同目录 8 成果共享 ≤1 个目录 watcher；全部卸载/20 次 HMR 后 0 残留；可见页 ≤1 个在途请求，隐藏页暂停，`present` 后即时刷新 |
| HMR/崩溃/多实例/迁移 | 20 次重挂无残留；任何故障点可恢复到已提交版本；最多一个写者、第二实例只读、写者崩溃后 ≤TTL 恢复；合成 v1 迁移/失败回滚/降级导出可校验 |
| 兼容范围 | 桌面 Chromium/Electron 中的 DSH 真实页面；已知测试环境 DSH Desktop 0.4.0-rc.1（Electron 44.11.5，历史记录，R0 未重跑）与 Chrome 159（D1 PoC）；视口历史档位 1024/900/768/560（待重测）；Safari/Firefox、<560 不承诺 |

**D5 已批准的口径：**

1. 200 MiB “≤50 ms” 按**预算判定/超预算状态可见**执行，最终测量异步完成；未采用端到端 ≤50 ms 方案（若采用需把单成果总量预算降到 64 MiB 左右并重定基线，不能沿用当前数字）。
2. 64 KiB 记录线、事件循环 p95 ≤20 ms / max ≤50 ms 作为 R0 新增量化线一并批准。
3. D5-13 按 D3-4 校准：不把未实测的 Chrome/Edge ≥105 写成官方最低支持；只声明 DSH 真实页面 + 桌面 Chromium/Electron。

## 4. D4/D5 的签名字段（已批准，与 ADR-004 逐项对应）

| 字段 | 内容 | 批准结论 |
| --- | --- | --- |
| D4-1 | v2 Domain 规格、两表、不新增 notes/global | 批准 |
| D4-2 | `beforeBytes` 外置 CAS + intent/对账事务 | 批准 |
| D4-3 | 历史 manifest/CAS/结果分类/GC/旧布局兼容窗口 | 批准 |
| D4-4 | `ctx.fs`/内部 Node 适配器/测试替身边界；官方 `sessions→policy` 链路 | 批准（R3 实装验证） |
| D4-5 | WriterLease 参数与接管条件；第二实例只读与启动顺序 | 批准 |
| D4-6 | 迁移预检、备份、bootstrap 核对、幂等续跑、完成标记、回滚窗口与降级导出 | 批准 |
| D4-7 | 官方 `atomic-write` 依赖范围；本地等价实现可接受 | 批准（不强制新增依赖） |
| D4-8 | 30 天回滚窗口 + 至少一次导出核对；窗口后清理另变更 | 批准 |
| D5-1 | D5-1/2/3/4/5 阈值与“先 stat、不读超量、部分可用+显式跳过” | 批准 |
| D5-2 | 200 MiB ≤50 ms 口径：主线程判定 vs 端到端；是否降总量到 64 MiB | 主线程判定（已批准；不降总量） |
| D5-3 | 64 KiB 记录线、事件循环 p95 ≤20 ms/max ≤50 ms | 批准 |
| D5-4 | D5-6 至 D5-12 的 watcher/poll/HMR/存储/崩溃/多实例/迁移 | 批准 |
| D5-5 | D5-13 浏览器/视口声明与 D3 一致（由 D3-4 主签） | 批准 |

## 5. 不建议在 R0 批准的事项

- 不批准任何生产改动、真实数据迁移、真实 DSH live 压测或发布 npm；这些属于 R1–R4 或另行决策。
- 不把 D1–D5 签署等同于 R1 开工：R1 仍须提交成本/风险/收益评估，经用户单独确认后才启动。
- 不把 R0 的 PoC 证据目录导入生产；不把“官方 API 存在”写成“已接入/已合规”。

## 6. 成本、工期与剩余风险

- **批准预算：** 3.5–5 人日（硬上限 5 人日）；PoC 实施 ≤1.5 人日；现金成本 0 元。R0 在批准范围内执行，没有提出追加预算。
- **实际消耗：** 执行启动 2026-12-27 21:17:34，本决策包落盘约 21:45（墙钟约 27 分钟）。主要由并行 AI 子代理执行，**不能将墙钟换算成工程师人日**；按批准的估算口径记录为未触及 5 人日/PoC 1.5 人日硬上限。实际直接现金成本 0 元。
- **剩余风险（按重要性）：**
  1. D1 只在合成 fixture 证明可行；生产迁移与真实 DSH 回归未做，跨源后真实壳的选区/覆盖层/滚动可能出现新问题。
  2. D2 当前无已证实保留需求，但无法证明其他机器/手工 profile 不依赖遗留插件；R1-2 需以 profile/端口/点击行为验收。
  3. D3 的 Remote 生成器单包路径未验证，可能阻断严格合规；若失败需上游支持/豁免，不能偷换为另一套 Fetch。
  4. D4/D5 是设计与合成基准，不是实现验收；迁移/崩溃/多实例/性能阈值都需 R2 CI 固定夹具验证；真实数据迁移前必须有备份/导出与用户批准。
  5. 性能基线在 Node 24.14.1、热缓存、单进程；DSH 嵌入 Node 为 24.22.3，Windows/Linux/其他硬件未覆盖。
- **执行偏差：** D4/D5 子代理曾只读真实存储（见 §2.2），已停止、披露并改用全合成；该偏差不改变技术结论，但影响“无真实数据访问”的声称，须在知情后继续。

## 7. 证据索引

| 产物 | 链接 |
| --- | --- |
| 基线冻结 README（含命令、日志、哈希、污染清单） | [baseline/README.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/baseline/README.md>) |
| D1 PoC README / 结果 / 截图 | [poc/d1-isolation/README.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/README.md>)、[result.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/result.json>)、[d1-isolation.png](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/d1-isolation.png>) |
| D2 盘点报告 | [preview-inventory.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/preview-inventory.md>) |
| D3 调研报告 | [dsh-api.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/dsh-api.md>) |
| D4/D5 调研报告 | [storage-fs-budget.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/storage-fs-budget.md>) |
| 发现登记对照 | [discovery-register.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/discovery-register.md>) |
| ADR-001 隔离模型 | [ADR-001](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-001-isolation-model.md>) |
| ADR-002 预览策略 | [ADR-002](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-002-preview-policy.md>) |
| ADR-003 接入与兼容 | [ADR-003](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-003-dsh-integration.md>) |
| ADR-004 存储/文件与预算 | [ADR-004](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-004-storage-fs-budget.md>) |

## 8. 签署记录（已签）

| 决策 | 建议 | 用户结论（批准/有条件批准/不批准） | 日期 | 条件/备注 |
| --- | --- | --- | --- | --- |
| D1 三域隔离 | 批准 ADR-001 | **批准** | 2026-12-27 | 按 ADR-001；R1 仍需另行评估 |
| D2 弃用遗留预览 | 选 C，批准 ADR-002 | **批准（选 C）** | 2026-12-27 | D2-Q1 为否；接受 Q3/Q4 收窄与残余风险；Q5 用发布说明 |
| D3 接入/兼容/发布边界 | 批准 ADR-003 与 D3-1–D3-6 | **批准** | 2026-12-27 | S-04 例外与 R3-1 PoC 阻断项保留；R3 验证不跳过 |
| D4 数据/文件后端 | 批准 ADR-004 的 D4-1–D4-8 | **批准** | 2026-12-27 | 不强制新增官方 atomic-write；R2/R3 实装验证 |
| D5 性能/兼容预算 | 批准 ADR-004 的 D5-1–D5-5，D5-2 主线程判定 | **批准** | 2026-12-27 | D5-13 按 D3-4；R1 仍需另行开工评估 |

**签署依据：** 项目负责人通过结构化确认选择“全部批准”（2026-12-27），批准 ADR-001–ADR-004 中 D1–D5 的建议。  

**下一步：** R0 已关闭；若需要启动 R1，须由项目负责人另行要求，并先按 [07 开工评估规则](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>) 提交成本/风险/收益评估。未获 R1 批准前，不开始 R1-1/R1-2 或任何生产实现。  

*本文件记录 R0 交付与已获批准的 D1–D5；R0 未关闭任何 P1/P2。*
