# dsh-side-workbench 全面代码审查 · 总览

> 审查对象：`/Users/xudong/Documents/deepseek-harness/dsh-side-workbench`  
> 基线：commit `51a452a0b6fc7aaa1b035e88ad1051e76c2cb22d`（2026-12-27）  
> 审查日期：2026-12-27  
> 方法：四路并行静态审查 + 官方文档逐条核对 + 隔离环境服务端复现 + 默认门禁实跑 + 微基准 / `npm pack` 检查  
> 变更范围：仅新增本目录下的审查报告与证据；未修改任何生产源码、配置或测试。  
> 注意：本目录报告编号为 **02–05**，即本次交付的四份专项报告。未执行的验证与静态推演均在各自报告中逐条标注。

## 1. 四份报告

| 报告 | 主题 | 结论要点 |
| --- | --- | --- |
| [02-frontend.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/02-frontend.md>) | 浏览器端架构与安全（前端） | 同源产物可驱动评审壳/外框壳，F-01 与 03 的 P1-1 同根；另有未转义注入、壳消息缺 origin 校验、token 暴露与 CSP 纵深缺口；无障碍/兼容性仅为静态初筛。 |
| [03-architecture-performance.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/03-architecture-performance.md>) | 架构、性能、并发与扩展性 | 同源信任边界被击穿；修订测量无字节上限且同步执行；存储写放大、多实例无协调、watcher 放大、快照孤儿、异步 disposer 未等待。 |
| [04-release-quality.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/04-release-quality.md>) | 测试、构建、打包与发布质量 | 默认 `npm test` 能通过；但 `verify:m4b` 确定性失败，tarball 缺文件/依赖闭包断裂，默认测试会改写已提交证据 PNG；不具备可发布、可分发条件。 |
| [05-dsh-conformance-matrix.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/05-dsh-conformance-matrix.md>) | DSH 官方规范符合性矩阵（附 [证据 JSON](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/05-dsh-conformance-evidence.json>)） | 不能判定为完全符合。预览整目录暴露已服务端复现并上调 P1；另有手写 Fetch/轮询、宿主 DOM 业务依赖、直连 `node:fs`、客户端资源无卸载、Storage schema 偏离。 |

> 后续整改见 [06-remediation-iteration-plan.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/06-remediation-iteration-plan.md>)：R0–R5 迭代计划、发现追踪矩阵与验收门禁；本文本身不包含整改实施。
>
> 用户已于 2026-12-27 原则批准整改计划，并附加“每次迭代开工前先评估成本、风险、收益并逐次确认”的条件；执行规则与审批记录见 [07-iteration-gate-assessments.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)。**R0 已按 A 方案获批并交付**（预算上限 5 人日，PoC 实施 ≤1.5 人日），交付与签署记录见 [08-r0-g0-decision-pack.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/08-r0-g0-decision-pack.md>)；D1–D5 已于 2026-12-27 全部批准，R0 关闭；R1 已按 A 方案批准（8–13 人日，硬上限 13，见 [07 §7](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md#L156>)），G1 已于 2026-12-28 由负责人通过，R1 关闭；R2 评估方案 B 已于 2026-12-28 获准，先执行 R2a（6–9 人日，硬上限 9），R2a 已于 2026-12-28 验收 G2a 通过并关闭、PERF-01 关闭；R2b 已于 2026-12-28 按方案 A 获批（9–13 人日，硬上限 13），实施与自动化验证完成；负责人同日原话“接受 R2b 关闭”，**G2b 验收通过、R2b 正式关闭**，见 [14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)。详见 [09-r1-execution-report.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/09-r1-execution-report.md>)、[10-r2a-execution-report.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/10-r2a-execution-report.md>)、[11-r2b-gate-assessment.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/11-r2b-gate-assessment.md>)。

## 2. 总体判断

**当前状态：不建议发布或分发，也不能宣称“完全符合 DSH 官方规范”。**

- **能运行、默认门禁能过，但“通过默认门禁”不等于“安全、可发布”。** `npm test` 实测退出码 0；但 `npm run verify:m4b` 确定性超时，默认测试还会改写已提交的证据 PNG。
- **最严重的问题不是单个校验遗漏，而是信任模型缺一层。** 不可信产物 HTML 与受信任评审壳、外框壳共用同一 origin，产物脚本因此能读写受信任状态、驱动 UI 动作，并沿写回链路提交任意 `edits`。宿主侧对 `event.source` + `event.origin` 的检查本身正确，但无法区分“用户点击”与“同源产物脚本驱动”。
- **预览服务的目录授权模型有可复现漏洞。** `html-live-preview` 打开一个 HTML 即把其所在目录暴露给页面脚本：同目录 `.env` 实测 200 可读，符号链接可读取挂载根之外的 `/etc/hosts`。
- **Host 侧也有做得扎实的部分。** 管理路由走 `ctx.connection.fetch.register`；M2 的 Host/artifactId 绑定、capability、`realpath` 包含、CSP 与历史快照沙箱均正确实现；写回有 `baseRevision` CAS 与原子替换。这些应与上述漏洞分开处理，不应整体推倒。

## 3. 去重后的 P1（7 项）

同一根因跨报告只计一次；各项的完整证据、行号与修复建议见“主报告”。

| 编号 | 来源 | P1 结论 | 主修复方向 |
| --- | --- | --- | --- |
| SEC-01 | 03 P1-1 / 02 F-01（同根） | 产物与评审壳/外框壳同源，可伪造改稿建议并驱动“应用”，把任意 `edits` 写回当前入口 HTML（静态利用链，未做浏览器端到端 PoC） | 把产物与受信任壳/评审壳拆到不同 origin 或可靠沙箱；评审状态与写回控制迁出产物 origin；热点动作加真实用户手势校验。CSP 收紧只能缓解。 |
| SEC-02 | 05 CMP-01（03 §4.7 上调） | `html-live-preview` 把整目录开放给页面脚本；同目录 `.env` 实测可读；符号链接可逃出挂载根（服务端已复现） | 不能只补 `realpath`：必须同时收紧目录/资源授权（allowlist、隔离副本，或把真实-origin 预览限定为用户确认的可信本地模式），并加 Host 校验、去 `ACAO *`、拒绝 dotfile/越界链接。 |
| PERF-01 | 03 P1-2 | 修订测量在 Node 主线程同步全量读取，且无单文件/总字节预算；3 个引用资源 28 MB 单次约 24 ms，含视频/大图时可能阻塞整个 Host 或 OOM | 先 `stat` 做预算；加哈希缓存；把内容哈希/快照构建移出主线程或异步化。 |
| REL-01 | 04 REL-01 | `npm run verify:m4b` 确定性失败：M4b 核心通过后 M3 验证超时，验证脚本仍引用已移除的 `selectionPrimaryLabel` / `launcherLabel`；默认 `npm test` 未覆盖该套件 | 更新验证脚本到当前壳契约，并把该套件纳入默认门禁或明确标注为废弃。 |
| REL-02 | 04 REL-02 | `@local/workbench-core` tarball 漏装 `m2.js`，导入报 `ERR_MODULE_NOT_FOUND` | 修 `files`/打包清单，并对每个 tarball 在干净目录做导入/安装测试。 |
| REL-03 | 04 REL-03 / 05 CMP-04（同根） | `@local/dsh-workbench` 以 `../workbench-core` 相对路径跨包导入且未声明依赖，tarball 无法加载 | 改为包内自足或声明正式依赖并打包闭包；补 `engines.dsh` / peer 范围（同时对应 04 REL-07、05 CMP-04）。 |
| REL-04 | 04 REL-04 | 默认 `npm test` 会覆盖 6 个已提交的 `docs/evidence/*.png`，使测试污染工作树与证据链 | 测试输出改到临时目录或隔离 fixture；增加“测试后工作树干净”断言。 |

> 注：04 报告按自身范围统计为 4 项 P1；其中 REL-03 与 05 的 CMP-04 同根，不重复计。02 的 F-01 与 03 的 P1-1 同根，不重复计。SEC-02 在 03 原列 P2-5，05 复现后上调为 P1，本总览按 P1 计。
>
> **整改进度（2026-12-28）：** 表中 **PERF-01 已随 R2a 验收关闭**（G2a 通过，见 [10 R2a 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/10-r2a-execution-report.md>)）；SEC-01/SEC-02 已在 R1 关闭；REL-01–REL-04 已随 R1 发布止血处理。R2b 已按方案 A 获批并完成实施与自动化验证，负责人于 2026-12-28 原话“接受 R2b 关闭”，G2b 验收通过、R2b 正式关闭（见 [14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)）；完整 G2 与 D4 的 R2 部分随之关闭，真实默认 profile 迁移未执行，不宣称可发布；其余整改状态以 06/07 与各执行报告为准。

## 4. 三个重点关注方向的结论

### 4.1 XSS 与跨帧信任边界

- **确认存在“HTML 注入 + 同源上下文”的风险链。** 评审壳 `view.js` 的 `data-target-id="${note.targetId}"` 及同模板中的 `note.id` 等字段未转义；当前 CSP 不含 `unsafe-inline`，所以它不是直接的内联脚本执行，但可注入同源 iframe 等 HTML，再借助同源上下文或伪造消息升级。详见 02 F-02。
- **消息来源校验不一致。** 评审壳与外框壳入站只校验 `event.source === window.parent`，不校验 `event.origin`；出站使用 `postMessage(..., '*')`。Host 侧（DSH GUI）对来自壳的消息同时校验 source + origin，这一层是正确的。但 `MessageEvent.source` 可由构造器伪造，只验 source 不构成来源认证。详见 02 F-03。
- **安全结论**：在 SEC-01 修复前，CSP 收紧、事件转义、origin 校验都必须做，但都不能替代 origin/沙箱隔离。

### 4.2 WebServer 与 DSH 接入

- **已正确接入的部分**：13 条管理路由通过 `ctx.connection.fetch.register` 注册，Host/Origin 准入与鉴权由 Connection 承担；M2 文件服务做了 Host 头绑定、capability 与 `realpath` 包含；历史快照有独立 CSP 且禁脚本。
- **架构偏离**：仍有两套自建 loopback 服务（M2 45831、遗留 `html-live-preview` 39417–39428）绕过统一 Web 服务治理；管理控制面使用手写 Fetch JSON + 轮询，而非生成的 Remote method / Remote stream（05 CMP-02）。路径 B 的独立 origin 本身曾获用户批准，不把“另起 origin”本身判为违规；**可确认的 P1 是预览服务的整目录授权与符号链接逃逸**（SEC-02），以及未统一的安全策略。
- **规范符合性**：不能判为完全符合。除预览授权外，还存在跨插件 `globalThis[Symbol.for(...)]` 转发运行时值（应经 Cordis service/inject 协作）、直接 `node:fs` 绕过 `ctx.fs`、客户端模块级 `MutationObserver`/timer 无卸载清理、Storage schema 未用 zod/`defineDomain` 等偏离。详见 05。

### 4.3 生命周期竞态

- **Host 侧（P2，03 §4.11 / 05 P-07）**：M2 与 `html-live-preview` 的 `ctx.effect` disposer 以 `void server.dispose()` / `void manager.dispose()` 丢弃 Promise；disposer 返回 `undefined`，而官方约定 `fiber.dispose()` 会等待异步 disposer。HMR/卸载时旧 server 可能尚未关闭，新实例随即在固定端口 listen，出现 `EADDRINUSE`、新旧实例短暂并存或存储域未关闭又重开。若在 `listen()` 完成前卸载，`dispose()` 甚至捕获不到稍后才赋值的 server。
- **修复要点**：把 disposer 改为 `async`，在同一 disposer 内按顺序 `await`：摘路由 → `await server.dispose()` → `await manager.dispose()`；同时用 `stopped` 标志与启动 Promise 取消在途启动，并让 `manager.init()` 检查 `_disposed`。
- **Client 侧（P2，05 CMP-06）**：工作台客户端模块级 `MutationObserver`、重试 timer 和调试全局无卸载清理，HMR/重载会累积旧资源；与 Host 侧问题独立，应一起补卸载测试。

## 5. 其他值得先处理的 P2

- **注入与来源校验**：02 F-02（未转义 `targetId`/`note.id`）、F-03（壳消息缺 origin 校验）。
- **性能与容量**：修订测量无上限（PERF-01）；`single` 布局整域重写且 `beforeBytes` 内联，4 MiB 原文产生约 5.33 MiB 的 base64 写放大；同目录多个成果各自递归 watch 并重复测量（03 §4.3–4.5）。
- **一致性与并发**：`_run` 仅单进程串行、未声明单实例；元数据与历史快照非原子，孤儿 revision 目录无 GC（03 §4.4、§4.6）。
- **发布**：M6h 实际 579 项，文档多处仍写 448；其中 568/579 为源码字符串/结构内省，真实行为只在非默认 live 中验证；所有包缺 `engines.dsh`/`engines.node`，全部 `private:true`、无 CI/tag（04 REL-05–REL-08）。
- **规范**：客户端读取宿主私有 DOM/输入框/会话文本并用整页 `MutationObserver`（05 CMP-03）；用户文件直接 `node:fs`（CMP-05）；Storage schema 手写 `.parse`（CMP-07）。

## 6. 已执行验证与未覆盖边界

**已执行：**

- 默认 `npm test`：退出码 0，约 12 秒；M6h 实跑 579 项。随后发现并恢复了被默认测试改写的 6 个证据 PNG。
- `npm run verify:m4b`：确定性失败（M4b 核心 237 项通过后 M3 超时）。
- `npm pack --dry-run` / tarball 内容检查：确认 `workbench-core` 缺 `m2.js`、`dsh-workbench` 依赖闭包断裂。
- 隔离服务端 HTTP 复现：`html-live-preview` 同目录 `.env` 200 可读；符号链接读取 `/etc/hosts`。
- 评审壳资源测试 `node --test packages/dsh-review-workbench/test/host-assets.test.mjs`：4/4 通过（只覆盖资源登记、CSP `frame-ancestors`、realpath 越界拒绝与 Host 错配 421，不覆盖 F-01–F-05 的行为）。
- 微基准：28 MB 引用资源测量约 24 ms；4 MiB 写回原文 → `beforeBytes` 约 5.33 MiB。

**未执行 / 不构成结论：**

- 未在真实浏览器或 Electron 中执行跨窗口端到端利用 PoC（F-01/F-02 利用链为静态推演，待修复前浏览器回归确认）。
- 未把 tarball 安装进干净 DSH profile，未做真实 DSH 兼容矩阵；未运行 live 测试、未测多系统/旧版本。
- 未做屏幕阅读器、键盘全流程、对比度、200% 缩放或 Safari/Firefox/旧 Electron 兼容验证；因此不能给出无障碍或跨浏览器合规结论。
- 未修改生产源码、配置或测试；所有“严重度”是审查建议，最终排期由所有者决定。

## 7. 建议的修复顺序

1. **立即**：SEC-01 拆 origin/沙箱并收紧写回的用户手势链；SEC-02 收紧预览目录授权并补真实路径/符号链接校验。修复前停止宣称“安全可发布”。
2. **立即（发布前）**：REL-01–REL-04；PERF-01 的字节预算；Host 异步 disposer（03 §4.11）与在途启动取消。
3. **短期**：02 F-02/F-03；04 REL-05–REL-08；客户端资源回收（05 CMP-06）；把管理控制面逐步迁到 Remote/生成类型，或至少把协议与上限收成单一来源。
4. **中期**：存储逐记录/外置 `beforeBytes`、多实例单写者、watcher 去重与增量哈希、历史快照一致性与孤儿 GC、`ctx.fs` 适配、Storage schema zod 化、统一 Web 文件网关。

---

*各报告中的行号、官方文档引用、复现命令与完整证据均以该报告为准。*
