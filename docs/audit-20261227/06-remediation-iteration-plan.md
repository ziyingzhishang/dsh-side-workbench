# dsh-side-workbench 审查整改迭代计划

> 依据：[审查总览](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/README.md>)、[02 前端与浏览器安全](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/02-frontend.md>)、[03 架构与性能](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/03-architecture-performance.md>)、[04 发布质量](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/04-release-quality.md>)、[05 DSH 规范符合性](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/05-dsh-conformance-matrix.md>)  
> 审查基线：commit `51a452a0b6fc7aaa1b035e88ad1051e76c2cb22d`（2026-12-27）  
> 文档状态：**已原则批准（2026-12-27）**，并附加“每次迭代开工前先评估成本、风险、收益并逐次确认”的条件（见 §5.3）。**R0 已按 A 方案获批并交付；G0（D1–D5）已于 2026-12-27 由负责人全部批准，R0 关闭；R1 已于 2026-12-27 按 A 方案批准（8–13 人日，硬上限 13），G1 已于 2026-12-28 由负责人通过，R1 关闭；R2 评估方案 B 已获准，先执行 R2a（6–9 人日，硬上限 9），R2a 已于 2026-12-28 验收 G2a 通过并关闭、PERF-01 关闭；R2b 已于 2026-12-28 按方案 A 获批（9–13 人日，硬上限 13），实施与自动化验证完成；负责人于 2026-12-28 原话“接受 R2b 关闭”，G2b 验收通过、R2b 正式关闭。** R0 交付包见 [08 R0 交付与 G0 决策包](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/08-r0-g0-decision-pack.md>)，R1 交付见 [09 R1 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/09-r1-execution-report.md>)，R2a 交付见 [10 R2a 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/10-r2a-execution-report.md>)，R2b 评估见 [11 R2b 二次开工评估](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/11-r2b-gate-assessment.md>)，R2b 交付见 [14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)。本文只定义目标、阶段、任务、依赖与验收门禁，不实施代码改动。
> 适用对象：[dsh-side-workbench](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench>) 仓库内的 4 个 workspace 包及其测试、文档与证据。

## 0. 一页摘要

**整改目标：** 把当前“功能可用、默认门禁能跑”的本地工作台，收敛为 **安全边界清晰、严格接入 DSH 公共契约、性能有上限、可扩展、可重复验证、可清理** 的稳定版本。

**当前阻断项：** 去重后 7 项 P1——同源产物可驱动评审壳/外框壳并写回任意 `edits`（SEC-01）；`html-live-preview` 整目录暴露与符号链接逃逸（SEC-02）；修订测量同步且无字节上限（PERF-01）；`verify:m4b` 失效；两个 tarball 无法导入；默认测试改写证据 PNG。

**执行策略：**

1. **先定边界，再改实现**：R0 先完成 5 个必须由负责人签字的设计决策，避免修一半、旧路径还在。
2. **先止血、再根治**：R1 关闭全部安全 P1 与发布 P1；不为赶进度保留“可被产物脚本触发的写回入口”。
3. **先明确契约，再拆文件**：R2/R3 以“可独立验证的接口”为拆分依据，不做没有验收目标的大重构。
4. **清理以证据为准**：R4 先产出引用图与 tarball 清单，再删除；测试专用代码可以保留，但不得混入生产包。
5. **每阶段有独立退出门**：未过门不进入下一阶段；安全修复不可回滚到不安全路径，只能回滚为禁用不可信功能。

**迭代总览：** R0 基线与决策（3.5–5 人日，硬上限 5）→ R1 安全边界与发布止血（1–2 周）→ R2 生命周期、性能与数据可靠性（2–3 周）→ R3 DSH 规范接缝与代码结构（2–3 周，分 R3a/R3b）→ R4 清理、发布工程与最终验收（1–2 周，可与 R3b 后半并行）→ R5 持续改进（每迭代）。

**R1 开工前必须确认：** D1 产物/评审界面的隔离模型、D2 遗留预览的信任策略、D3 DSH 接入目标与兼容范围、D4 存储/文件后端目标、D5 性能预算。详见 §4；D1–D5 在 R0 内形成并签署。R0 本体的开工也须先过 §5.3 的评估确认门。

---

## 1. 目标、范围与“完成”的定义

### 1.1 目标

| 维度 | 目标 | 不是目标 |
| --- | --- | --- |
| DSH 规范 | 使用官方 Cordis、Connection/Remote、Slots、Storage Domain、FS 等公共接缝；不得以“本地能用”代替规范符合性 | 不为符合规范而重写 DSH 宿主 |
| 安全 | 不可信产物无法读取受信任壳状态、无法驱动写回；预览只暴露授权文件；所有跨源消息可认证、可拒绝 | 不把 CSP 当作隔离边界的替代品 |
| 性能 | 大文件、多个成果、长时间轮询有明确上限与可观测指标；同步主线程不做无界读 | 不为微基准牺牲现有交互质量 |
| 扩展性 | 新增面板/文件类型/面板动作不修改核心白名单；服务通过 `inject` 注入；协议有单一来源 | 不提前建设用不到的插件市场或通用平台 |
| 架构与代码结构 | 信任域、状态、协议、传输、存储、视图分工清晰；大文件拆为可测试模块；生产包不夹带探针与历史实现 | 不按行数机械拆文件；不为分层制造空壳 |
| 稳定性 | 卸载/HMR、崩溃恢复、多实例、并发写入有明确行为；不丢数据、不残留端口/定时器/观察器 | 不承诺多实例同时写；无法支持时明确拒绝 |
| 无用代码清理 | 生产包、脚本、文档、证据四类分别清理；删除有引用证据，历史证据可追溯 | 不删除审计证据本身；不把测试夹具误判成死代码 |

### 1.2 范围

包含：[packages/dsh-workbench](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench>)、[packages/dsh-review-workbench](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench>)、[packages/html-live-preview](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview>)、[packages/workbench-core](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/workbench-core>)、根测试脚本、包元数据、README/CHANGELOG、与上述代码直接相关的 docs/evidence。

不包含：DSH 宿主本身、模型能力、图像生成、与本工作台无关的仓库与插件、审计证据的历史真实性改写。

### 1.3 完成的硬性定义（Definition of Done）

一个整改项只有同时满足以下条件才算完成：

1. 代码、测试、文档与证据在同一变更中一致；不留下“文档已说修好、脚本仍在测旧行为”的状态。
2. 复现用例先失败、修复后通过；安全项必须在真实浏览器或隔离 DSH 环境中证明攻击路径不再成立，不能只做字符串断言。
3. 默认门禁不依赖当前桌面 DSH 实例；live 脚本使用隔离的 `DSH_HOME`、动态端口与明确清理。
4. 运行测试后工作区干净（`git status --porcelain` 仅剩预期的新增文件）；不得改写已提交证据。
5. 性能/容量改动有可重复的基准或计数断言；至少记录基线、改动后与预算值。
6. 删除项有引用图、tarball 清单或测试证据；保留项有明确用途（生产、兼容、测试夹具、历史证据）。
7. 所有未完成、未验证、需豁免的事项写入文档或 ADR，不以口头约定代替。

---

## 2. 当前问题与不可回归的基线

### 2.1 必须优先关闭的 P1

| 编号 | 问题 | 主任务 |
| --- | --- | --- |
| SEC-01 | 产物与评审壳/外框壳同源，伪造状态与点击即可把任意 `edits` 写回入口 HTML（02 F-01 / 03 P1-1） | R1-1 |
| SEC-02 | `html-live-preview` 打开 HTML 即开放整目录；同目录 `.env` 与 `/etc/hosts` 符号链接已复现（05 CMP-01 / 03 §4.7） | R1-2 |
| PERF-01 | 修订测量无字节预算、主线程同步全量读取（03 P1-2） | R2-2 |
| REL-01 | `verify:m4b` 在 M3 阶段确定性超时，默认门禁不覆盖 | R1-5 |
| REL-02 | `@local/workbench-core` tarball 漏装 `m2.js` | R1-5 |
| REL-03 / CMP-04 | `dsh-workbench` 相对路径跨包导入，tarball 导入失败 | R1-5、R4-4 |
| REL-04 | 默认 `npm test` 覆盖 6 个已提交证据 PNG | R1-5 |

### 2.2 不能被“整改”破坏的正面控制

整改时保留以下实现原则，并在每个阶段回归：

- Host 管理路由通过 `ctx.connection.fetch.register` 注册，由 Connection 承担准入；Host 对壳消息校验 `event.source` + `event.origin` + channel + session/artifact。
- M2 成果服务的 artifactId/Host 绑定、capability、`realpath` 包含校验、`no-store`/`nosniff`/`no-referrer` 响应头。
- 历史快照 iframe 的 `sandbox` + 禁脚本 CSP；评审壳/外框壳的严格 CSP（`'self'`、无 `unsafe-inline`）。
- 写回的 `baseRevision` CAS、编辑数量/字符上限、应用后补偿/撤销语义。
- 评审包有可复现的有序构建流程，且当前不向浏览器发布客户端；这条边界继续保留。
- 零第三方运行时依赖、本地 `link:` 开发路径可用；如果决定不发布，明确写入文档，不伪装成“可发布”。

### 2.3 现有文档与计划的冲突处理

- 本计划以 2026-12-27 审查报告和 `51a452a` 的行为为基线；发现与报告不一致时，先在 R0 记录证据，再更新报告/任务，不能静默改口径。
- `README` 等处 M6h“448 项”与实际 579 项不一致（REL-05），以 R0 实测为准，R4 统一修正。
- 审计目录中的历史截图与日志不因代码清理而删除；需要时移到只读归档并更新索引。

---

## 3. 目标架构与代码结构

### 3.1 信任域（目标态）

| 信任域 | 内容 | 权限边界 |
| --- | --- | --- |
| Host / DSH GUI 域 | DSH 宿主页面、工作台插件客户端、Host Controller、最终用户确认 | 唯一拥有宿主动作、写回、撤销与持久化权威；只接收经过认证的受信任壳消息 |
| 受信任评审/外框域 | `m3-shell`、评审壳、批注 UI | 可读取 Host 提供的快照、发送用户意图；不能把产物 DOM 当作可信输入；不得与产物同源 |
| 产物域（artifact） | 用户 HTML、脚本文档及其相对资源 | 默认不可信、独立 origin；可运行自身脚本以保留预览能力，但不能访问 Host、评审壳、外框壳的 DOM/全局对象、状态或写回接口 |
| 文件网关 | M2 只读文件服务与（若保留）`html-live-preview` 兼容服务 | 统一 Host/来源校验、授权根、真实路径包含、字节上限、CSP/响应头；按挂载/文件发放可撤销 capability |

**目标约束：**

- 产物与受信任壳必须跨 origin；同一台 loopback 服务器可以通过不同 Host/子域承载不同信任域，但浏览器侧必须表现为不同 origin。
- 外框壳/评审壳不得通过 `window.parent`、`top.frames` 或共享全局对象访问产物文档，也不得让产物访问自身 DOM。产物与受信任壳只通过带类型、带 origin/source 校验的窄消息通信。
- 跨源后仍需要保持选区、锚点、滚动与批注定位能力；**R0-3 必须先验证“产物内测量/选择桥 + 受信任壳校验”方案**，不得等到 R1 才发现功能不可实现。
- 写回/撤销等权威动作不能仅依赖 iframe 内的 DOM 按钮或 `event.isTrusted`。推荐把“应用/撤销/删除”的最终确认放在 Host 所有权的 UI 中，或由 Host 在真实用户手势后签发一次性动作凭据；评审壳只提交“建议”，不直接执行写回。
- 遗留 `html-live-preview` 的独立 origin 本身不是违规；问题是“目录级读取 + 无真实路径约束 + 全局 token”。D2 决定保留为显式可信本地模式、收敛到共享网关，还是弃用；无论选哪种，**默认不得暴露整目录**。

### 3.2 组件边界

| 组件 | 应负责 | 不应负责 |
| --- | --- | --- |
| `workbench-core` | 领域模型、修订/CAS、编辑器/文本编辑、限额、纯协议/校验函数、可独立单测的算法 | 文件系统、HTTP、DOM、Cordis 生命周期、浏览器状态 |
| `dsh-workbench` Host | Cordis 插件装配、Controller/服务、持久化、测量、监听、写回、文件网关、生命周期 | 直接操作浏览器 DOM、把用户 HTML 当内部实现、静默多实例写入 |
| `dsh-workbench` Client | 通过 DSH 服务/Slots 接入、Host 传输、状态投影、DOM 渲染与可访问性 | 读取宿主私有 DOM 作为业务 API、模块级不可释放资源、直接拼写路由字符串 |
| `dsh-review-workbench` | 评审协议、状态机、受信任壳资源与构建、与 Host 的类型化契约 | 同源访问产物、绕过 Host 写文件、发布不再需要的客户端 |
| `html-live-preview` | `documentPreviews` 扩展接入、可信预览策略、受控文件服务 | 提供无边界目录浏览、把 token 放进响应头、多个挂载共享全局凭据 |
| 文件/存储适配层 | 以接口隐藏 Node fs 与 DSH FS/Storage 差异，集中施加策略、限额与审计 | 在业务层散落 `node:fs` 调用、在多个模块各自计算路径/上限 |

### 3.3 代码结构与构建目标

当前核心文件偏大，整改不是按行数硬切，而是按“可替换边界 + 独立测试”拆分：

| 现状 | 目标拆分（行为等价优先） | 阶段 |
| --- | --- | --- |
| [m2-manager.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>)（1877 行） | `measurement/`、`watchers/`、`storage/`、`history/`、`writeback/`、`lifecycle/` 子模块；manager 只编排与对外服务 | R2 |
| [m2-server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js>) | 路由分发、文件响应（stat/stream/限额）、响应头/CSP、Host/capability 校验分离 | R2 |
| [client-m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>)（2615 行） | `transport/`、`controller/`、`state/`、`dom/`、`selection/`、`composer/`、`view/`；保留一个客户端 bundle 和可复现构建 | R3a |
| [m3-shell.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/m3-shell.js>)（2201 行） | 选择/几何/覆盖层/批注定位/滚动同步/消息桥分模块；壳与产物跨源后只保留受信任侧代码 | R3a |
| [review-shell-core.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/review-shell-core.js>)（839 行）与 [view.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/view.js>)（1583 行） | 协议/状态机、快照合并、DOM 视图与可访问性逻辑分层；继续使用现有构建源→资源产物流程 | R3a |
| 协议与上限散落（见 03 P3-2） | 单一协议模块与 schema；Host、Client、review shell 共用版本化契约，禁止各自复制限制 | R3-6 |
| 生产包中的 M1/探针/测试夹具 | 生产包只保留运行时代码；测试夹具移入 test/fixtures，历史实现经 R4-1 清单后删除 | R4 |

**构建原则：** 如果引入打包/检查工具，必须固定版本、提交 lockfile、可在干净环境重复执行，并保留现有 `dsh.client`/`exports["./client"]` 产物契约；不引入新的运行时依赖。是否保留“纯手写 bundle”由 D3/ADR 决定。

---

## 4. 开工前决策门（D1–D5）

这些决策必须有记录（ADR 或带日期的决策条目），并由项目负责人确认；未确认前 R1 不得进入跨域改造的实现提交。

| 决策 | 需要确认的内容 | 推荐选项与理由 | 影响 |
| --- | --- | --- | --- |
| **D1 隔离模型** | 产物与评审壳/外框壳是否拆为独立 origin；跨源选择桥、批注定位、滚动同步采用何种机制；写回确认放在哪里 | **推荐：产物独立 origin + 受信任壳保留在独立 origin；写回最终确认放在 Host 所有权 UI 或 Host 签发的一次性动作凭据。** 同源 DOM 共享无法靠 CSP/转义根治 | 决定 R1-1 的架构与所有前端测试；可能需要修改选区/覆盖层实现 |
| **D2 预览策略** | `html-live-preview` 路径 B 是否保留；是否允许“用户显式信任本地文件”模式；真实预览的 localStorage/ESM 与目录隔离如何取舍 | **推荐：默认关闭目录级暴露；保留路径 B 时必须显式逐文件/逐目录确认、allowlist + 真实路径包含 + 可撤销 capability；无明确使用需求时收敛/下线遗留服务** | 决定 R1-2 是重建还是弃用；影响用户现有 HTML 预览习惯 |
| **D3 接入与兼容目标** | 支持哪些 DSH 版本、Node 版本与浏览器；Controller 是否改用 Remote/stream；客户端构建与打包策略；是否对外发布 npm 包 | **推荐：先锁定实际验证过的 DSH 版本范围；Controller 生产动作迁到生成 Remote/service；Fetch 仅保留下载；暂以本地分发为主，发布 npm 前单独过 R4 发布门** | 决定 `engines.dsh`/peer 范围、R3 接入方式和 R4 发版范围 |
| **D4 数据与文件后端** | 是否采用逐记录存储 + 外置 `beforeBytes`；历史快照的独立存储契约；`ctx.fs` 适配器与 Node 适配器的边界；单实例写者策略 | **推荐：元数据逐记录、快照/原始字节内容寻址、`ctx.fs` 为主适配器且保留测试用 Node 适配器；单写者锁，第二实例只读或明确拒绝写入** | 决定迁移复杂度、回滚窗口与 R2/R3 工作量 |
| **D5 性能与兼容预算** | 单文件/单成果测量字节上限、文件数量、主线程阻塞门槛、watcher 数量、轮询策略、支持的最低浏览器/视口 | **建议先测后定：R0 记录基线后再签数字；初稿见 §10，不作为最终承诺** | 决定 R2-2/R2-3 的通过标准与测试夹具 |

---

## 5. 迭代总览与依赖

### 5.1 阶段总表

| 阶段 | 预计投入（1 名熟悉仓库的工程师） | 目标 | 主要关闭项 | 退出门 |
| --- | --- | --- | --- | --- |
| **R0** | 3.5–5 人日（硬上限 5） | 基线、发现登记、设计决策、测试/基准方案 | 无代码修复；为全部 P1/P2 建可追踪任务 | G0：D1–D5 签字 + 基线记录 + 工作区干净 |
| **R1** | 8–13 人日（硬上限 13；安全/发布双线并行约 1–1.5 周） | 安全止血、发布止血、基础回归 | SEC-01、SEC-02、F-02–F-05、REL-01–REL-04、CMP-06、CMP-04（包闭包） | G1：浏览器攻击回归全失败（攻击无效）、R1 范围内 P1 清零（PERF-01 留 R2）、默认门禁真实且不脏树 |
| **R2** | 2–3 周 | 生命周期、性能上限、数据一致性、单写者 | 03 P2-1–P2-6、PERF-01、CMP-07、CMP-05 的接口准备 | G2：HMR/崩溃/大文件/写回压力测试通过，预算达标 |
| **R3** | 2–3 周（R3a 传输/客户端，R3b 文件/存储/资产） | 严格接入 DSH 公共契约、拆分大文件 | CMP-02、CMP-03、CMP-05、03 P3-1/P3-2、S/U/D 偏离 | G3：规范矩阵无未豁免偏离；公共接缝回归通过 |
| **R4** | 1–2 周（可与 R3b 后半并行） | 清理、发布工程、兼容/无障碍、最终验收 | REL-05–REL-10、M1/探针/过期脚本、文档计数、发布定位 | G4：干净安装可验证、无死代码混入生产包、验收清单全过 |
| **R5** | 持续 | DSH 升级适配、性能/安全回归、治理 | 新偏离的预防 | 每个迭代：升级前矩阵 + 回归 + 新发现入账 |

> **R0 预算已确认：** 用户于 2026-12-27 选择 A 方案，批准 R0 预算 3.5–5 人日（硬上限 5 人日，其中跨源选择 PoC 实施部分 ≤1.5 人日）；本表与 §6 已同步。审批记录见 [07-iteration-gate-assessments.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)。

> **R1 预算已确认：** 用户于 2026-12-27 回复“A”，批准 R1 按 **8–13 人日（硬上限 13）**、安全/发布双线并行、单次审批执行；接受“R1 关闭 6/7 项 P1，PERF-01 留 R2”。审批记录见 [07 §7](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)。

**依赖关系：** D1 → R1-1；D2 → R1-2；D3 → R1-5/engines、R3-1；D4 → R2-4/R2-5、R3-5；D5 → R2-2/R2-3。R1 的发布止血与安全线相互独立，可并行；R2 可在 R1 的设计/接口完成后先行；R3-2（宿主 DOM 依赖）与 R3-1（传输）共同依赖 R0 的官方 API 调研，不能靠猜测接口开工。

### 5.2 版本与回滚原则

- 每个任务独立提交、可单独回滚；迁移类改动使用兼容读取/双写或影子验证，至少保留一个版本的恢复路径（详见 §9）。
- 安全修复不允许回滚到“同源产物可写回”的旧状态；如出现线上问题，只能关闭受影响功能（fail-closed）或回退到隔离后的安全版本。
- 任何“临时兼容层”必须有移除任务、负责人和截止阶段，不与主实现一起永久化。

### 5.3 迭代开工评估与确认门（批准附带条件）

用户于 2026-12-27 原则批准本计划时附加要求：

> 批准，但是开始之前要先评估每次迭代的，成本，风险，收益，与我确认之后再开工

据此，R0–R4 的每个迭代（R3a/R3b 分开执行时各算一个开工门）以及 R5 的具体整改批次，在启动前均须执行以下流程：

1. 先提交《迭代开工评估》，至少包含：范围与交付物、成本（人日区间、工期、增量与现金成本）、收益（关闭的风险、解锁的工作、避免的返工；区分直接与间接）、风险（概率、影响、缓解与停止条件）、与原预算的差异、建议及需用户决定的问题。
2. 由用户明确确认后，方可开始该迭代的基线复跑、证据采集、ADR、PoC、测试或实现改动。
3. 审批结果写入 [07-iteration-gate-assessments.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)。确认前只允许准备评估文档；不得以“计划已批准”视为某次迭代已开工。
4. 执行中发现范围、成本或工期将超出已批准区间时，先停止并提交偏差说明，获得确认后再继续，不先做后补。
5. 评估记录追加写入，保留每轮的预算、实际消耗与偏差原因；未获确认的建议不得写成已批准决定。

---

## 6. R0：基线冻结与设计决策（3.5–5 人日，硬上限 5）

**目标：** 让后续每个判断都有可重跑的证据和可签字的边界；不在此阶段修改运行时行为。

> **开工状态：** 已批准启动（2026-12-27，A 方案）；G0（D1–D5）已于 2026-12-27 全部批准，R0 关闭；R1 未评估、未开工。

**入口条件：** 审计报告已交付；当前 HEAD 与报告基线一致，或差异已记录。

| 任务 | 工作 | 主要产出 | 验收 |
| --- | --- | --- | --- |
| R0-1 冻结基线 | 记录 commit、Node/npm/pnpm/DSH 版本；在隔离副本中复跑默认 `npm test`、`npm run verify:m4b`、`npm pack --dry-run`，记录默认测试对证据文件的改写情况（已知会改写证据 PNG）；保存日志与哈希 | `docs/evidence/remediation-r0/` 基线日志、基线清单 | 基线日志可复现；工作树仅新增计划/日志；不修改旧证据 |
| R0-2 发现登记 | 将 02/03/04/05 全部编号、重复根因、严重度、计划任务写成一个索引；新增或降级的发现走变更记录 | 追踪矩阵（本文 §13）+ 任务表 | 无编号遗漏；每项有状态（整改/延后/接受）；重复根因只计一次 |
| R0-3 写出 **ADR-001 隔离模型** | 对比“独立 origin + 跨源选择桥”与其它方案；画信任域/消息时序；在隔离 fixture 中验证选区、锚点、滚动、批注定位与 Host 写回确认；证明产物不能访问受信任壳 | ADR-001 + 可运行的隔离 PoC 与结果 | D1 签字；正常用户流程可用；攻击路径被跨源阻止；明确不可接受的退化 |
| R0-4 写出 **ADR-002 预览策略** | 盘点 `html-live-preview` 的真实使用入口/依赖；列出保留为显式可信模式、收敛到共享网关、弃用三条路线的影响；确定默认拒绝与退出策略 | ADR-002 + 使用盘点 | D2 签字；明确 localStorage/ESM 需求与安全边界取舍；无未定义默认 |
| R0-5 写出 **ADR-003 接入与兼容** | 核对当前 DSH 版本与官方 Remote/Service/Slots/Storage/FS 能力；确定可声明的 `engines.dsh`/peer 范围、浏览器基线、是否发布 npm；为 CMP-02/CMP-03 找公共 API 并标注不可用项 | ADR-003 + 兼容矩阵草案 | D3 签字；每项偏离指出“官方接口/兼容层/阻断”三选一，禁止猜测 |
| R0-6 写出 **ADR-004 数据/文件与预算** | 设计逐记录存储、内容寻址快照、`ctx.fs` 端口接口、单写者锁；记录现有 28 MB/4 MiB 基准，提出 D5 的预算草案；定义测试分层与 CI 约束 | ADR-004 + 预算表 + 测试矩阵 | D4/D5 签字；预算有测量方法、单位和超限行为；回滚策略明确 |

**G0 退出门：** D1–D5 有签名/日期；R0 基线日志、发现追踪矩阵、4 份 ADR 完成；没有未解释的 P1/P2 状态。R0 不通过，不进入 R1 的架构实现。

---

## 7. R1：安全边界与发布止血（1–2 周）

> **开工状态：** 已批准开工（A，2026-12-27）；G1 已于 2026-12-28 通过，R1 关闭；预算 8–13 人日（硬上限 13），安全/发布双线并行。

**目标：** 先让“不可信产物/目录”不再能触达受信任状态与任意写回，并使“通过的门禁”值得信任；这是本计划唯一允许同时改 Host、Client、测试的“安全优先”阶段，但仍按任务拆分提交。

**入口条件：** G0 通过；D1/D2/D3 已确认。R1-5 的发布阻断项不依赖 D1/D2，可先并行。

| 任务 | 工作内容 | 主要改动范围 | 完成标准 |
| --- | --- | --- | --- |
| R1-1 关闭 SEC-01：产物与受信任壳隔离 | 按 ADR-001 实现独立产物 origin；外框壳/评审壳与产物跨源；实现/校验跨源选择桥；移除 `__dshReviewShell`/`__dshM3` 等可被产物读取的桥接全局或仅在不可达的受信任域保留；Host 写回改为真实用户手势后的 Host 所有权确认/一次性凭据；产物只提交受限意图，不能直接调用写回 | [m2-server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js>)、[client-m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>)、[m3-shell.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/m3-shell.js>)、[review-shell-core.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/review-shell-core.js>)、[view.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/view.js>)、[shell.html](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/shell.html>)、[review.html](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/review-assets/review.html>) | 恶意产物尝试读取壳 DOM/全局、伪造 `create-note`/`sync`/`writeback-apply`、合成点击均失败；正常用户点选→批注→应用→撤销完整通过；跨源选区/锚点/滚动回归通过 |
| R1-2 关闭 SEC-02：受限预览与 token 收口 | 依 D2 执行：默认不再把 `dirname` 当公开根；显式信任需逐文件/目录提示与记录；allowlist/隔离副本；对每段路径 `realpath`+包含、拒绝符号链接逃逸/dotfile/越界；Host 校验；`ACAO` 不再 `*`；每挂载可撤销 token，移除响应头中的全局 token，`/health` 不含秘密；如果决定弃用，走弃用通知、入口回退与移除计划 | [html-live-preview/lib/server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js>)、[html-live-preview/index.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/index.js>)、[html-live-preview/client.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/client.js>) | 服务端测试拒绝同目录 `.env`、dotfile、`../`、符号链接目标；浏览器端页面无法通过同源/跨源请求读取未授权文件；正常 HTML 预览/相对资源按 D2 预期工作；无 token 泄漏 |
| R1-3 关闭注入/消息/CSP 缺口 | F-02：`targetId`、`note.id`、`number`、`status` 等全部 HTML 转义，禁止未转义 `innerHTML` 插入外来字段；F-03：壳、评审壳、Host 统一校验 `event.origin` + `event.source` + channel/type；出站使用精确 origin，移除 `postMessage(..., '*')`；消息 schema 拒绝未知字段/错误 session/artifact；F-05：壳 CSP 加 `base-uri 'self'`、`form-action 'none'`、`object-src 'none'`（产物按 D1 用 `base-uri 'none'`），`frame-ancestors` 限定实际受信任 origin；产物 sandbox 按 D1 设定 | [review-shell-core.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/review-shell-core.js>)、[view.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/view.js>)、[m3-shell.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/m3-shell.js>)、[client-m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>)、[m2-server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js>) | XSS 载荷只作为文本显示；恶意 origin/source/合成 `MessageEvent` 被拒绝；响应头逐项断言；正常批注与插入流程不受影响 |
| R1-4 客户端资源回收（CMP-06/U-05） | 将模块级 `MutationObserver`、重试 timer、调试全局、监听器纳入 `ctx.effect`/disposer；HMR/卸载时断开观察器、清 timer、清除全局；debug 句柄仅显式开发开关可用且可释放 | [client-m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>) | 连续 HMR/重载 N 次后无旧观察器/timer 回调；卸载后不再响应 DOM 变化；默认无调试全局残留 |
| R1-5 发布止血：REL-01–REL-04、REL-07、CMP-04 | 修正 `verify:m4b` 中已移除 DOM 标识造成的 M3 超时；修复 `workbench-core` 的 `files`/打包清单；让 `dsh-workbench` 包内自足或声明并被正确打包的依赖；默认测试把截图写到临时目录/隔离 fixture 并增加“测试后树干净”检查；按 D3 补 `engines.dsh`/`engines.node`/peer 声明；所有 `npm pack` 后在干净目录 `import()` | 根 [package.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/package.json>)、[packages/dsh-workbench/package.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/package.json>)、[workbench-core/package.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/workbench-core/package.json>)、[verify-m3.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/verify-m3.mjs>)、[verify-m4b-core.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/verify-m4b-core.mjs>)、探针截图脚本 | `npm run verify:m4b` 退出码 0；所有包 tarball 在干净目录导入成功；`npm test` 前后 `git status` 一致（只含预期待提交文件）；`engines`/peer 可被安装器读取 |
| R1-6 安全回归套件 | 新建浏览器级攻击回归（恶意产物尝试访问父/兄弟窗口、伪造消息、合成点击、HTML 注入）与协议/响应头/DOM 转义断言；复用已有 `host-assets.test.mjs` 但不以其替代行为测试；套件纳入默认或必跑 CI | 测试目录与 `package.json` 脚本 | 对旧实现运行至少核心用例失败；新实现全过；正常用户流程与无障碍基本键鼠流程通过 |

**G1 退出门：**

- 02 F-01–F-05、03 P1-1/§4.7、05 CMP-01/CMP-06 无未关闭 P1；REL-01–REL-04 关闭。
- 浏览器攻击回归（真实隔离环境）无法读取受信任壳 DOM/状态、无法触发写回；正常“点选→批注→应用→撤销”通过。
- 默认门禁不修改已跟踪文件；干净目录 tarball 导入通过；没有用“仅文档声明”代替修复。
- 如果 D2 选择弃用遗留预览，必须有入口回退/用户提示/迁移说明，且不留下仍可被调用的旧服务。

---

## 8. R2：生命周期、性能与数据可靠性（2–3 周）

> **开工状态：** 方案 B 已于 2026-12-28 获负责人批准（[07 §8](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)）：**R2a（6–9 人日，硬上限 9）已完成、2026-12-28 验收 G2a 通过并关闭，PERF-01 关闭**；**R2b（存储可靠性与运行性，9–13 人日，硬上限 13）已于 2026-12-28 按方案 A 获批，实施与自动化验证完成；负责人于 2026-12-28 原话“接受 R2b 关闭”，G2b 验收通过、R2b 正式关闭**（[14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)）。

**目标：** 消除 HMR/卸载竞态与无界成本；把存储从“整域重写”收敛到可推理的逐记录模型；建立稳定、可观测的边界。

**入口条件：** G1 通过；D4/D5 已确认；R1 的隔离接口与测试夹具可复用。

| 任务 | 工作内容 | 主要改动范围 | 完成标准 |
| --- | --- | --- | --- |
| R2-1 异步生命周期 | 把 Host 的 `ctx.effect` disposer 改为 async：先摘路由，`await server.dispose()`（等待 `close`，关闭挂起连接），`await manager.dispose()`（排空队列、关闭 domain）；保存启动 Promise 与 `stopped` 标志，取消在途 listen/init；`init()` 检查 `_disposed` 并在已停止时关闭已打开 domain；`dispose()` 幂等；`html-live-preview` 同样修正（若保留） | [dsh-workbench/index.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js>)、[m2-server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js>)、[m2-manager.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>)、[html-live-preview/index.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/index.js>) | 覆盖“listen 完成前 dispose”“init 进行中 dispose”“register 进行中 dispose”；连续 20 次 HMR/重挂无 `EADDRINUSE`、无旧 domain 冲突、无残留 server/watcher/timer；dispose 可在任意时刻重复调用 |
| R2-2 测量与文件服务预算 | 先 `stat` 检查单文件/总量/数量预算；超限不读取内容并返回明确状态；内容哈希/快照构建移入 worker 或异步流式执行；按文件身份+大小+高精度 mtime/内容校验做增量缓存，监听事件负责失效；文件 HTTP 响应先 stat、超 8 MiB 拒绝，合规内容流式返回而不先全量读入内存；暴露测量耗时/字节/跳过原因 | m2 测量模块、m2-server 文件响应、缓存、CPU worker/异步任务；[workbench-core/m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/workbench-core/m2.js>) | D5 预算内正常 28 MB 样例满足时延/主线程门槛；200 MB 超限样例不读全文件、快速返回“超预算”；8 个成果同目录变更只触发必要测量；无内存持续增长 |
| R2-3 watcher 与轮询收敛 | 目录级共享 watcher + 引用计数/去重；按扩展名与关注路径过滤；防抖/合并；无成果/无客户端时释放；客户端轮询在页面不可见时暂停或降频，合并并发请求并支持 `present` 后即时刷新 | [m2-manager.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>)、[client-m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>) | 8 个成果同目录只保留 1 个共享 watcher；所有实例卸载后 watcher 清零；页面隐藏时无定时轮询（或按 D5 降频）；同一时刻最多 1 个在途状态请求；状态更新在可见页面内及时呈现 |
| R2-4 存储模型与 schema | 元数据按 session/workbench/note 逐记录读写，避免单 JSON 整域重写；`beforeBytes`/快照原始字节移出 JSON（内容寻址 blob/payload），JSON 只存引用/长度/哈希；按官方 Storage 语义用 zod + `defineDomain`（CMP-07）；设计旧数据迁移、备份、校验、版本与回滚 | [m2-manager.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>)、持久化模块、[workbench-core](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/workbench-core>) 的 schema/版本 | 4 MiB 写回后元数据记录不含 base64、不超过约定上限；后续保存不重写其它记录与 `beforeBytes`；旧域数据可迁移并回读校验；失败时保留可恢复备份；schema/版本/坏记录用例通过 |
| R2-5 单写者与多实例 | 按 D4 实现单写者声明（优先使用官方可用的实例/锁机制；否则文件锁 + 心跳/超时并文档化）；第二实例禁止写入并以用户可读错误降级为只读/拒绝；历史目录与存储采用同一归属判断 | 启动流程、锁模块、所有写入口（写回、历史、配置） | 双实例并发写测试：最多一个写者成功，另一个明确失败且无部分写入；持有者崩溃后按超时恢复；单实例退出后正常释放 |
| R2-6 历史快照原子性与 GC | 写回/快照采用“写临时文件→校验→原子替换→更新元数据”的持久化顺序；必要时写 intent/journal 供崩溃恢复；历史与元数据不一致时可检测修复；按配置 TTL/引用计数清理孤儿 revision/blob，绝不删除当前引用 | 历史/快照模块、写回流程、恢复工具 | 在每个写入步骤强制失败并重启后，不丢当前成果、可恢复或回滚、无损坏引用；孤儿按规则回收并有审计；历史 UI 正常 |
| R2-7 错误、可观测性与运行性 | 统一用户可见错误（code + 可读 message）与内部日志细节；为端口冲突、超预算、多实例、迁移失败提供清晰恢复动作；暴露受控诊断（仅本机/鉴权，不泄露 token/路径）；对 700ms 轮询/文件读取/测量/watcher 数量提供轻量指标 | Host 错误模型、健康/诊断接口、日志 | 人为制造端口占用/超限/只读实例/存储损坏时，用户得到可执行提示；日志无秘密；诊断不含 token 与绝对敏感路径；不因错误静默重试风暴 |

**G2 退出门：**

- R2-1–R2-7 全部通过单元、集成、崩溃/竞态注入测试。
- D5 预算达标：大文件不阻塞主线程、同目录多成果只一个 watcher、4 MiB 写回不放大全量记录、HMR 无端口/域冲突。
- 双实例并发测试证明无静默写入；崩溃/恢复测试证明无数据丢失或可回滚。
- 性能/稳定性测试进入 CI（至少 `verify:full`），结果与预算一起归档。

---

## 9. R3：DSH 规范接缝与代码结构（2–3 周）

**目标：** 把“能工作”的控制面/文件/存储/扩展接缝改造成官方公共契约；同时完成大文件的可测试拆分。R3 分为 R3a（传输与客户端）和 R3b（文件、存储、资产服务），两个子里程碑分别验收。

**入口条件：** G2 通过；D3/D4 的官方 API 调研完成；R1 的跨域协议与 R2 的数据端口齐全。若 R0-5 发现关键官方 API 不存在，先提出上游需求或豁免 ADR，不以私有 DOM/内部实现绕过。

### R3a：传输、宿主接入与客户端结构

| 任务 | 工作内容 | 主要改动范围 | 完成标准 |
| --- | --- | --- | --- |
| R3-1 Controller 传输迁移（CMP-02/S-02/S-03） | 按 ADR-003 把状态查询、写回应用/撤销、管理动作迁到生成的 Remote method / Remote stream 或官方生成的 service face；客户端不再硬编码 `/api/...` 路径；Fetch 仅保留真实文件下载/静态资源；若某些能力暂时只能用 Fetch，必须列出、收敛到单一适配层并有豁免 ADR，不得静默保留 | 根脚本、Host 注册、客户端 transport、协议模块 | 所有生产控制面动作经过官方 Remote/service 或唯一已批准适配层；客户端无散落路径字符串；新增动作只需改一处契约；握手/错误/取消/重连的契约测试通过 |
| R3-2 去除宿主 DOM 业务依赖（CMP-03/U-02–U-04） | 用官方 Session/消息/输入服务或事件读取会话与输入区状态；主题/语言使用公开 service/token；删除对 `[data-chat-flow-kind]`、猜测 `textarea/[contenteditable]`、全页 `MutationObserver` 的业务依赖；若官方接口无法满足，提出上游接口需求；在满足前只保留明确标注的兼容路径，不做“默认严格合规”的宣称 | [client-m2.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>)、Slots 注册、状态投影 | 关键流程（写入输入框、读取会话上下文、主题/语言、批注同步）不依赖私有 DOM；在真实 DSH 隔离环境通过；残留兼容路径有单独开关、测试与退出计划 |
| R3-3 客户端/壳模块化与构建 | 按 §3.3 拆分 `client-m2.js`、`m3-shell.js`、评审壳；抽取共享状态机、协议、选择桥与布局；保留可复现 bundle、source map 与版本标记；禁止在多个包复制上限/常量 | 客户端源与构建脚本、m2-assets、review-assets、协议模块 | 拆分前后行为回归全过；单文件 import/构建可重复；新增模块有独立单测；bundle 不膨胀到失控；`dsh.client`/exports 契约不变 |
| R3-4 资产注册改为 Cordis 服务（03 P3-1） | 用显式 `ctx.workbench.assets`（或官方可接受的服务名）替代 `globalThis[Symbol.for(...)]`；评审包通过 `inject` 声明依赖；注册时校验名称/路径/归属并纳入生命周期；旧符号仅作为有期限兼容层 | 评审包 index、M2 server、资产注册、cordis.patch.yml | 新面板/新资源无需修改 server 白名单；插件卸载时资产撤销；重复注册/名称冲突被拒绝；跨插件无运行时直接导入；兼容层有删除任务 |
| R3-5 协议/上限单一来源（03 P3-2） | 把 channel/type、限额、revision 规则、写回 schema 统一到版本化协议模块；Host、Client、评审壳共同引用或由生成类型消费；删除重复常量；写合约测试对比两端 | [workbench-core](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/workbench-core>)、[protocol.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/protocol.mjs>)、m6 写回上限 | 任一上限/消息类型只定义一次；两端契约测试对同一 fixture 结论一致；未知字段/旧版本消息的行为明确（拒绝或兼容） |

**R3a 退出门：** 真实 DSH 隔离环境中完成“打开成果→批注→应用/撤销→对话入框”全流程；控制面不依赖手写路由/私有 DOM；旧测试按行为重写并通过。

### R3b：文件系统、存储契约与结构收尾

| 任务 | 工作内容 | 主要改动范围 | 完成标准 |
| --- | --- | --- | --- |
| R3-6 文件访问端口与 `ctx.fs` 适配（CMP-05/D-06） | 定义 `WorkbenchFileStore`（读取、原子写、rename、stat/realpath、watch、快照/raw bytes）；生产适配官方 `ctx.fs`（若能力不足，先写 ADR 说明不可替代项；测试使用 Node 适配器）；业务模块不再直接 `node:fs`；历史外置 blob 也走该端口或明确 ADR | 所有 manager/writeback/history/watcher 的 fs 调用、fs adapter、index 注入 | 运行时插件代码的 `node:fs` 仅出现在适配器（或官方不可替代且 ADR 记录的最小集合）；策略禁止写时 manager 在任何磁盘写入前失败；symlink/越界/TOCTOU 用例通过；测试不依赖真实用户路径 |
| R3-7 历史/大对象存储契约落地 | 将 R2 的逐记录/外置 blob 模型与 D4 契约固化；若历史不能完全进入 Storage Domain，则以 ADR 明确理由、迁移、校验、GC 与策略边界；提供从旧格式迁移、回滚与一致性修复入口 | 存储 schema/迁移、历史模块、恢复命令 | 旧数据迁移演练成功；新格式损坏/缺失 blob 被检测与报告；迁移可回滚；文档与代码一致 |
| R3-8 结构拆分与覆盖收尾 | 完成 m2-manager/m2-server 的子模块拆分；删除临时兼容层（有正式期限）；补模块边界测试与依赖方向检查；为关键模块定义 owner 与接口文档 | 上述模块、测试、文档 | 没有循环依赖；大文件拆后单模块可单测；删除的兼容层没有生产引用；关键路径覆盖率/行为用例达标 |

> 注：R3-6 与 R3-7 依赖 D4；若官方 `ctx.fs`/Storage 能力与预期不符，应在上游接口需求/ADR 通过后再继续，不能用“直接 `node:fs` 更快”作为默认。R2 的存储布局改动为此处提供可替换接口，避免二次迁移。

**G3 退出门：**

- 对 DSH 官方规范矩阵逐条给出新证据：Contract/架构基线/发布要求项无未豁免“偏离”。
- 生产控制面走官方 Remote/service 或唯一获批适配层；无宿主私有 DOM 业务依赖；无跨插件 `globalThis` 值共享；无业务层 `node:fs` 散落；Storage schema 使用官方机制，例外有 ADR。
- 真实 DSH 隔离环境全流程通过；兼容/回归/性能门禁保持绿色。

---

## 10. R4：清理、发布工程与最终验收（1–2 周，可与 R3b 后半并行）

**目标：** 删除无用代码库/代码、消除过期脚本与文档漂移，补齐发布定位、兼容性与无障碍证据；形成可交付的稳定候选版本。

| 任务 | 工作内容 | 主要改动范围 | 完成标准 |
| --- | --- | --- | --- |
| R4-1 无用代码清单（先证据后删除） | 以入口引用图（生产入口、`exports`、`dsh.client`、`dsh.bundle`、脚本入口）、`npm pack` 清单、测试引用、文档/README 使用说明四列为每个候选定性：生产/兼容/测试夹具/历史证据/死代码；输出清单与删除顺序 | 新文档 `docs/dead-code-inventory.md`；不改代码 | 每个候选有分类、引用证据、负责人；删除项在 R4-2/R4-3 执行；历史证据不删除 |
| R4-2 删除 M1/探针与生产包无用文件 | 对确认无生产/兼容消费者的 M1 路径（`index-m1.js`、`server.js`、`client.js`、`m1-assets/` 等）、探针夹具与 harness 进行分类：测试需要的迁到 `test/fixtures/` 或删除；生产包不再携带 `probe2/`、`probe3-harness/`、`probe2/*` 等；所有删除有提交与 tarball 对比 | [packages/dsh-workbench](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench>)、相关 verify 脚本、README | `npm pack` 清单不再含死代码/探针；M2/M6 行为回归通过；任何保留的兼容代码在清单中注明原因、进口/出口条件与移除日期；删除不改变用户主流程 |
| R4-3 测试命令、覆盖率与文档一致性 | 建立 canonical 命令：`npm test`（确定性离线/浏览器子集）、`npm run verify:full`（所有离线含 M3/M4）、`npm run verify:live`（隔离 DSH）；清理过期别名/未引用脚本（REL-10）；用行为/契约测试替换关键路径的纯字符串内省（REL-06）；统一 M6h 579 等计数（REL-05）；CI 至少跑默认 + full，并禁止工作树污染 | 根/包 `package.json`、verify 脚本、README、CHANGELOG、证据测试 | 每个脚本有明确调用者与用途；无“运行了但结果不验证行为”的门禁；文档数字与实跑一致；CI 从干净 checkout 可重复通过；默认测试无证据副作用 |
| R4-4 发布定位、元数据与安装验证 | 依 D3 明确“本地分发”或“npm 发布”；补 `LICENSE`/README/`engines.dsh`/`engines.node`/peer 依赖（REL-07–REL-09）；如发布：建立版本、tag、CI、artifacts 与干净 profile 安装测试；如不发布：README 明确当前不支持 tarball/npm 分发，禁用误导性宣传；所有 package 的 pack 内容核对 | 4 个包 manifest、README、CI 配置（如适用） | 干净目录 `npm pack` + 安装/加载测试通过（或明确记录不发布）；安装器能读取 engines；包元数据与分发物一致；用户按 README 可复现安装 |
| R4-5 兼容性与无障碍验收（02 §7） | 依据 D3 支持矩阵实测：Chromium/Electron 主路径、声明的 Safari/Firefox 基线、`*.localhost` 解析、200% 缩放、320px 窄视口、触屏、IME；无障碍：VoiceOver/NVDA 关键流程、全键盘“选择→创建批注→应用→撤销”、对比度量化（重点 9–11px 文字）、焦点约束/恢复；结果写入兼容/无障碍说明 | 外壳/评审 CSS 与组件、测试脚本、README/兼容声明 | 支持矩阵和已知限制公开；关键流程键盘可完成；关键文字/状态达到约定对比度与字号；不支持的组合明确降级/提示；不宣称未实测的合规结论 |
| R4-6 证据归档与工作树卫生 | 归档 R0–R4 的日志/基准/截图/结论到 `docs/evidence/remediation-*`；旧证据保留并标注历史；清理临时目录、构建垃圾、重复生成物；更新总览索引与 CHANGELOG；最终 `git diff --check`/链接校验/status 检查 | docs/evidence、README、忽略规则 | 证据可追溯且不含秘密/绝对敏感路径（审查用绝对路径引用除外）；`npm test`/`verify:full` 后工作树干净；审计报告/计划/证据互相链接有效 |
| R4-7 候选版本最终验收 | 按 §11 验收清单逐项执行；生成最终发布/交付报告；若存在未关闭 P1/P2，明确阻断或豁免，不偷偷降级 | 验收报告、发布说明 | G4 全过；遗留项有编号、负责人、期限；最终候选版本可从干净 checkout 构建/验证 |

**G4 退出门：**

- 生产包不包含死代码/探针/M1 残留；所有删除有证据，所有保留有用途。
- 所有审计发现的状态为“已关闭/Linked 到后续有编号任务/ADR 接受”，没有无主 P1/P2。
- 从干净 checkout 可重复执行默认/full 门禁；无证据污染；tarball/安装路径按 D3 决策验证。
- 兼容/无障碍声明与实测一致；README/CHANGELOG/证据一致。

---

## 11. R5：持续硬化（每迭代）

| 任务 | 内容 | 触发/频率 |
| --- | --- | --- |
| R5-1 DSH 升级适配 | 升级 DSH 前按 05 矩阵重新核对 Remote/Service/Slots/Storage/FS/Connection 契约；运行隔离 live + 兼容矩阵；不兼容时先补 ADR 与迁移 | 每个 DSH 主/次版本或关键 API 变更 |
| R5-2 性能回归 | 运行 §10 基准；对比基线；超阈值阻断合入；新增功能必须声明资源预算 | 每次发布候选 / 每迭代 |
| R5-3 安全与依赖审计 | 对 CSP、origin/source 校验、capability、fs 路径、HTML 转义、token/秘密响应头做回归；依赖/许可证清单检查 | 每迭代 + 依赖变更 |
| R5-4 死代码与文档卫生 | 新兼容层/旧脚本必须有移除日期；每迭代更新 dead-code 清单、README 数字、测试脚本引用；禁止把审计证据写回测试输出 | 每迭代收尾 |
| R5-5 事故与回滚 | 记录安全/数据事故、回滚演练；保存证据 | 事件触发 + 每半年 |

**持续门禁：** 新增功能若引入新的目录/host、跨插件值共享、直接 `node:fs`、无界读写或无法在真实 DSH 环境验证，必须先过设计评审/ADR，不得以“以后再说”带入生产包。

---

## 12. 性能与稳定性验收基线（D5 草案）

以下数值用于把“良好性能”变成可测指标；最终数值在 R0 基线后由 D5 确认。**任何超限都必须有明确行为（标记未测量/跳过/拒绝），不能静默读取或阻塞。**

| 指标 | 初始建议阈值 | 测量与证据 | 超限/失败行为 |
| --- | --- | --- | --- |
| 单引用文件测量字节 | ≤ 32 MiB（可配置） | 读取前 `stat`，用计数型 fake 读层断言实际读取字节 | 不读取内容，标记 `resource-too-large`，UI 可查看原因 |
| 单成果测量总字节/文件数 | ≤ 128 MiB / ≤ 256 个引用（可配置） | 同一测量任务计数；8 成果同目录夹具 | 已测量部分可用，超出部分明确跳过并提示；不阻塞其它成果 |
| 主线程阻塞 | 单个测量任务内无 >50 ms 的同步文件读取/哈希；200 MiB 超限样例在 ≤50 ms 内返回 | `worker_threads`/异步任务 + `perf_hooks` 事件循环延迟采样；在 CI 记录 p95 | 超限阻断合入；降级为状态标记，不静默继续 |
| 常规 28 MB 三文件样例 | 相对 R0 基线不退化，目标 p95 ≤ 100 ms；无长任务 | 固定 fixture、预热后 20 次，记录中位数/p95 | 超阈值需 profiling 结论后再改 |
| HTTP 文件响应 | 响应前 `stat`；> 8 MiB 直接 413/拒绝；合规文件流式发送、读取量有上限 | fake stream / socket 计数；8 MiB 边界用例 | 不把整文件先读入内存；泄流即失败 |
| watcher 数量 | 同目录多成果共享后，8 个成果同目录 ≤ 1 个目录 watcher；全部卸载后为 0 | 真实 fs 监听器计数或 instrumented watcher | 超限阻断；HMR 后泄漏即失败 |
| 状态轮询 | 可见页面同一时刻最多 1 个在途请求；隐藏页面暂停（或按 D5 降频）；`present` 后即时刷新 | 浏览器网络计数/可见性夹具 | 轮询风暴或隐藏页持续请求失败 |
| 存储写放大 | 4 MiB 写回后元数据 JSON 不含 base64、大小不随原始字节线性增长；后续保存不重写 `beforeBytes`/其它记录 | 读存储记录字节数与写次数计数 | 超限/整域重写即失败 |
| HMR/卸载 | 连续 20 次重挂无 `EADDRINUSE`、无旧 domain 冲突、无残留 server/watcher/timer/observer；每次卸载等待完成 | 隔离进程 + 假 Storage/Server/Fake timers；日志与句柄计数 | 任一残留阻断；dispose 不可幂等阻断 |
| 崩溃恢复 | 写入任一阶段 killed 后，当前成果不丢或可恢复到上一已提交版本；无损坏引用 | 注入故障点 + 重启校验；迁移回滚用例 | 数据损坏或不可恢复为阻断缺陷 |
| 多实例 | 两个实例同时写：最多一个成功；另一个只读/明确失败；无部分写入 | 双进程并发写同一 `DSH_HOME` 夹具 | 静默双写或数据混合为阻断缺陷 |

> 说明：28 MB/4 MiB 是审查报告已有微基准；其余阈值为初始建议，不是已实现的性能结论。R0 必须记录机器、Node 版本、夹具与采样方法，避免把环境差异当成优化。

---

## 13. 发现到任务的追踪矩阵

### 13.1 02/03/04/05 的发现编号

| 报告 | 编号 | 级别 | 计划任务（主/辅） |
| --- | --- | --- | --- |
| 02 | F-01 同源产物伪造评审并写回 | P1 | R1-1（与 03 P1-1 同根）；R1-6 |
| 02 | F-02 `targetId`/`note.id` 未转义 | P2 | R1-3 |
| 02 | F-03 壳消息缺 origin、`postMessage('*')` | P2 | R1-3 |
| 02 | F-04 遗留预览 token 泄漏/共享 origin | P3 | R1-2 |
| 02 | F-05 CSP 纵深与 sandbox 缺口 | P3 | R1-1、R1-3 |
| 02 | §7 无障碍/兼容性未实测 | 质量项 | R4-5 |
| 03 | §4.1 P1-1 同源信任边界 | P1 | R1-1 |
| 03 | §4.2 P1-2 测量无上限/同步 | P1 | R2-2 |
| 03 | §4.3 P2-1 单 JSON 写放大 | P2 | R2-4 |
| 03 | §4.4 P2-2 单实例假设无声明 | P2 | R2-5 |
| 03 | §4.5 P2-3 watcher 重复/放大 | P2 | R2-3 |
| 03 | §4.6 P2-4 快照非原子/孤儿无回收 | P2 | R2-6 |
| 03 | §4.7 P2-5 两套文件服务（05 上调 P1） | P1 | R1-2；长期由 R1-2/R3-6 收敛 |
| 03 | §4.8 P3-1 `globalThis` 资产注册 | P3 | R3-4 |
| 03 | §4.9 P3-2 双实现/协议常量重复/大文件 | P3 | R3-1、R3-3、R3-5、R3-8 |
| 03 | §4.10 P3-3 固定端口/全量轮询/错误透传 | P3 | R2-3、R2-7 |
| 03 | §4.11 P2-6 异步 disposer/启动竞态 | P2 | R2-1 |
| 04 | REL-01 `verify:m4b` 失败 | P1 | R1-5 |
| 04 | REL-02 core tarball 缺 `m2.js` | P1 | R1-5 |
| 04 | REL-03 workbench tarball 依赖闭包断裂 | P1 | R1-5（与 05 CMP-04 同根）；R4-4 |
| 04 | REL-04 默认测试改写证据 PNG | P1 | R1-5 |
| 04 | REL-05 M6h 计数文档不一致 | P2 | R4-3 |
| 04 | REL-06 M6h 字符串内省占比高 | P2 | R4-3 |
| 04 | REL-07 缺 `engines.dsh`/`engines.node` | P2 | R1-5、R4-4 |
| 04 | REL-08 发布定位/CI/安装说明 | P2 | R4-4 |
| 04 | REL-09 LICENSE/README/包元数据 | P3 | R4-4 |
| 04 | REL-10 未引用 verify 脚本/过期描述 | P3 | R4-1、R4-3 |
| 05 | CMP-01 预览整目录暴露/符号链接 | P1 | R1-2 |
| 05 | CMP-02 手写 Fetch JSON 控制面 | P2 | R3-1 |
| 05 | CMP-03 宿主 DOM 作为业务 API | P2 | R3-2 |
| 05 | CMP-04 包闭包不自洽/版本声明缺失 | P1 | R1-5、R4-4 |
| 05 | CMP-05 用户文件/历史绕过 `ctx.fs` | P2 | R3-6、R3-7 |
| 05 | CMP-06 客户端资源无卸载清理 | P2 | R1-4 |
| 05 | CMP-07 Storage spec 未用 zod/`defineDomain` | P3 | R2-4 |

### 13.2 规范矩阵中的偏离项映射

正向项（P-01/P-04/P-05/P-06 的符合部分、S-01、U-01、D-01 基本部分）作为不可回归基线保留；下列偏离项不得遗漏：

| 矩阵项 | 结论 | 计划任务 |
| --- | --- | --- |
| P-02 版本/peer 声明 | 偏离 | R1-5、R4-4 |
| P-03 包边界依赖 | 偏离 | R1-5（与 REL-03/CMP-04） |
| P-07 异步 disposer 等待 | 偏离 | R2-1 |
| P-08 客户端资源卸载 | 偏离 | R1-4 |
| S-02/S-03 Controller 用 Remote/生成 service face | 偏离 | R3-1 |
| S-04 自建服务不入统一治理 | 偏离（路径 B 已批准） | R1-2 收紧边界；R3-1/R3-6 收敛；D2 决策 |
| S-05 文件走 FS 接缝 | 偏离 | R3-6、R3-7 |
| U-02 主题/语言公开接口 | 部分符合 | R3-2 |
| U-03 不读宿主未公开 DOM | 偏离 | R3-2 |
| U-04 用宿主服务而非整页观察 | 偏离 | R3-2 |
| U-05 动态资源生命周期 | 偏离 | R1-4 |
| D-02 schema zod/`defineDomain` | 部分符合 | R2-4 |
| D-03 多实例不依赖进程内串行 | 偏离 | R2-5 |
| D-04 授权根/真实路径 | 预览不符合 | R1-2 |
| D-05 不可信内容不受宿主/同目录权限 | 偏离 | R1-1、R1-2 |
| D-06 历史/大对象存储契约 | 偏离（可 ADR 接受） | R3-6、R3-7；D4 |

### 13.3 清理候选清单（R4-1 必须用证据确认后才执行）

| 候选 | 当前判断 | 处理要求 |
| --- | --- | --- |
| [index-m1.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index-m1.js>)、[server.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/server.js>)、[client.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client.js>)、`m1-assets/` | M1 回退/兼容路径；03 指出 M1 server 无 Host 校验且仅测试使用；需要引用图确认是否仍有生产入口 | 如无生产消费者，删除或移到 test-only；测试需要时迁移夹具；如保留，必须补安全边界并在清单标“兼容/期限” |
| `probe2/`、`probe3-harness/`、相关 `verify-probe*` | 可能为测试夹具/历史探针；生产 tarball 现包含探针资源（04 §2.2） | 生产包移除；若测试仍需要，移到 test/fixtures；不把生产资源与测试夹具混用 |
| [verify-m6f.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/verify-m6f.mjs>)、[verify-m6g.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/verify-m6g.mjs>)、[verify-m2-live.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/verify-m2-live.mjs>) | REL-10 指出未被引用或历史 live | 逐个确认是否被脚本/文档引用；转正为 canonical full/live 或删除；旧别名保留需标 deprecation 和移除日期 |
| 根 `verify:m6b`/`verify:m6e`/`verify:m6f` 等别名 | 部分别名指向其它套件（如 m6b→m6d），易误导 | R4-3 统一定义；如保留兼容别名，输出实际执行的套件名并列入移除计划 |
| 历史证据 `docs/evidence/*`、旧截图/日志 | 审计与历史追溯证据，不是运行时死代码 | 不删除；移入归档并更新索引；测试不再写入这些文件 |
| 未引用模块/导出/依赖 | 需静态引用图 + 测试 + tarball 确认 | 一旦确认死代码即删除；不得仅凭“看起来没人用”删除 |

---

## 14. 测试与验证体系

### 14.1 分层

| 层 | 内容 | 执行时机 | 退出/失败处理 |
| --- | --- | --- | --- |
| L1 单元 | 纯域模型、修订/CAS、编辑算法、schema、转义、限制、路径/URL 构造 | 每次变更；默认 `npm test` | 失败阻断合入 |
| L2 契约/安全 | 消息 origin/source/schema、Host/文件网关响应头、路径/符号链接、修订校验、Storage 迁移/回滚 | 每次变更；默认/full | 失败阻断；安全用例需真实浏览器/隔离环境补证 |
| L3 离线集成 | Cordis 生命周期、假 Storage/Server、文件服务、HMR/崩溃注入、性能预算、M3/M4 浏览器回归 | 默认 + `verify:full` | 失败阻断合入/发布 |
| L4 DSH 隔离 live | 隔离 `DSH_HOME`、隔离端口（动态/临时副本）、真实插件加载、Slots/Remote/Storage/FS 接入、整条用户流程 | 发布候选/每迭代；`npm run verify:live` | 失败阻断发布；不得依赖用户运行中的 DSH |
| L5 人工/可访问性 | 键盘/屏幕阅读器/对比度/缩放/触屏/IME/浏览器矩阵 | R4-5 与发布前 | 记录证据/限制；未通过不宣称支持 |

### 14.2 门禁要求

- `npm test`：确定性、离线、隐私安全；不固定占用用户桌面 DSH 端口，不修改已提交文件；包含全部 L1/L2 和关键 L3。
- `npm run verify:full`：包括 M3/M4 浏览器回归与 `verify:m4b` 等全部离线套件；CI 必须运行。
- `npm run verify:live`：仅在隔离环境运行；如果没有设置隔离 `DSH_HOME`/Chrome/端口要求，脚本应以明确错误退出而不是“跳过成功”。
- 任何修复 P1/P2 的提交都必须新增或更新至少一个能在修复前复现失败的断言；仅改文档不算关闭。
- 测试产物默认写入临时目录；若需保留证据，由脚本显式输出到新证据目录并在 `git status` 中声明。

### 14.3 需要的测试夹具

- 恶意 HTML 产物：尝试读取父/兄弟窗、读取 `__dshReviewShell`/`__dshM3`、伪造 `create-note`/`sync`/`writeback-apply`、合成点击、`fetch` 同目录 `.env`/符号链接/`../`。
- 正常 HTML 产物：相对图片/CSS/ESM、localStorage、选区与滚动、嵌套 iframe（按 D1 支持范围）。
- 大文件集合：28 MB 三文件、200 MB 视频引用、8 成果同目录、大量小文件；计数型读层记录实际读取字节。
- 崩溃点：listen 前/后、dispose、init、写入每个中间步骤、GC、迁移。
- 双实例：同时打开同一 `DSH_HOME` 的两个隔离进程。
- 注入/回归：恶意 `targetId`/`note.id`/comment、错误 origin/source、旧版本消息、超长/非法字段。

---

## 15. 迁移、兼容与回滚策略

| 变更 | 兼容/灰度 | 回滚 |
| --- | --- | --- |
| 产物/评审 origin 隔离 | 新 origin 构造与消息协议先并存并可配置选择；旧路径在 R1-1 后必须 fail-closed，不允许默认回到同源 | 关闭新功能或回退到上一版本；**不得回滚为产物可访问受信任壳** |
| 遗留预览策略（D2） | 默认关闭目录暴露；显式信任模式/弃用通知至少覆盖一个发布周期，UI 明示风险与恢复路径 | 关闭可信模式回到受限/沙箱预览；不恢复全局 token 或 `ACAO *` |
| 传输迁移（Remote/Fetch） | 先并行适配层 + 双读/影子请求（如可行）；客户端逐步切换；旧直连只作过渡、有删除任务 | 保留上一版本 Host 兼容接口一个版本；不要在新 Host 中永久保留无类型路由 |
| 存储模型（逐记录/外置 blob） | 迁移前备份；兼容读取旧格式；写新格式前校验；提供导出/恢复；按 D4 决定保留一版回滚窗口 | 恢复备份或运行 down-migration；不得删除最后一份旧数据备份直到验证完成 |
| 单写者/多实例 | 第二实例只读/拒绝；升级说明写清楚；允许只读模式下查看历史 | 移除锁/只读限制需有 ADR，不可静默允许双写 |
| 删除死代码 | 先用清单/引用图 + tarball 确认；兼容 shim 有明确移除日期；不删除历史证据 | 从版本恢复文件；用户可见功能不在无迁移说明的情况下直接消失 |

---

## 16. 风险与应对

| 风险 | 概率/影响 | 应对 |
| --- | --- | --- |
| D1 跨源后选区/覆盖层/滚动体验不可接受 | 中/高 | R0-3 先做 PoC 和用户流程验收；若不可接受，降低评审能力（明确产品取舍）也不能回到同源共享 DOM；记录为产品决策 |
| D2 保留兼容预览导致安全边界被绕过 | 中/高 | 默认拒绝整目录；显式信任模式分文件/目录 allowlist；R1-2 回归必须通过；无需求则收敛/弃用 |
| 官方 API 能力不足（Remote/FS/DOM 状态） | 中/高 | R0-5 核实并提上游需求；用有期限适配层 + 豁免 ADR，不私接内部实现并宣称合规 |
| 存储迁移丢数据 | 低/极高 | 备份、校验、影子/双读、迁移失败保留旧格式、崩溃恢复测试；D4 签字前不迁移真实用户数据 |
| 性能预算过严影响正常用法 | 中/中 | R0 实测后确认 D5；预算可配置、超限明确提示；不能静默读全量 |
| 大规模重构导致功能回归 | 中/高 | 每任务独立分支/提交、行为等价测试先行；R3a/R3b 分阶段；真实 DSH live 每阶段跑 |
| 清理误删测试/兼容代码 | 中/中 | R4-1 引用图/tarball/文档三重确认；先迁夹具再删；新兼容 shim 必须有移除日期 |
| 仅离线测试绿色、真实 DSH 仍失败 | 中/高 | R1/R2/R3 的退出门要求隔离 live；CI 固定隔离 `DSH_HOME` 与动态端口；禁止把 live 写成“可选跳过” |

---

## 17. 批准、执行与交付

### 17.1 需要批准的事项

- **2026-12-27：** 用户原则批准本计划，并附加“每次迭代开工前先评估成本、风险、收益并逐次确认”的条件；执行规则见 §5.3。
- **2026-12-27：** 用户选择 A 方案，批准 R0 启动：预算 3.5–5 人日（硬上限 5 人日），跨源选择 PoC 实施 ≤1.5 人日，不修改生产代码。记录见 07 §6。
- **尚待确认：** R0 产出的 D1–D5 决定（提交用户签署）；R1–R4 的开工评估（每迭代单独确认）。
- **D1–D5 的生效边界：** 在 R0 内形成并经用户确认后，才作为 R1 及后续阶段的输入；D1/D2/D3 未定前，不进入 R1-1/R1-2 或依赖其接口的实现。每个 R1–R4 迭代仍须各自通过 §5.3 的开工门。

### 17.2 R0 启动后的第一批交付

- 基线日志与工作树清单；
- 发现追踪矩阵（本文 §13）与任务状态；
- ADR-001 隔离模型（含跨源选择 PoC）；ADR-002 预览策略；
- ADR-003 接入/兼容目标；ADR-004 数据/文件/预算；
- G0 评审记录（决策人、日期、剩余风险）。

### 17.3 每个迭代结束时的交付格式

每项任务提交时必须附：

- 变更摘要与关联审计编号；
- 复现/基线证据（修复前后）；
- 自动化测试命令与输出摘要；
- 性能/兼容/无障碍证据（如适用）；
- 未完成/未验证项与风险登记；
- 对 `README`、CHANGELOG、审计矩阵的同步改动（如适用）。

### 17.4 本计划不执行的

- 不在 R0/R1 之前删除任何生产文件或改数据格式；
- 不对用户当前 DSH 实例/真实数据做压力或破坏性测试；
- 不把“计划通过”当作“已经符合 DSH 规范”；G3/G4 的真实证据才是结论。

---

*本文为整改计划；实施结果、复现日志与新发现应在对应阶段追加到 `docs/evidence/remediation-*`，并回链到本文件的追踪矩阵。*
