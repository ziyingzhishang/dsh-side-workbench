# ADR-003：DSH 接入目标、兼容声明与发布边界

**状态：** 已接受（2026-12-27，项目负责人）；R3-M0 复核记录见文末（2026-12-28）
**日期：** 2026-12-27
**决策者：** 项目负责人
**关联：** P-02/P-03、P-07/P-08、S-02–S-05、U-02–U-05、CMP-02/03/05/07、REL-07；R1-4、R1-5、R2-1、R3-1、R3-2、R3-6、R3-7、R4-4
**主报告：** [dsh-api.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/dsh-api.md>)（官方能力证据、13 条路由映射、输入/会话事件替代、R3 PoC 条件与 D3 签项）

## 背景

当前工作台（`dsh-workbench`）与评审包（`dsh-review-workbench`）运行在 DSH Desktop/Web 0.4.0-rc.1 上，但：

- 客户端直接依赖宿主 DOM：`body[data-ds-dark-theme]`、输入框选择器/列宽、`[data-chat-flow-kind]` 会话流与整页 `MutationObserver`；
- Host 管理控制面是 13 条手写 Fetch JSON 路由，客户端还散落 `/api/...` 路径；
- 用户文件、历史与监听直接使用 `node:fs`，绕过 `ctx.fs` 与 `sandboxPolicy`；
- Storage spec 是手写 `.parse` 鸭子类型；
- 三个插件包没有 `engines.dsh` / `engines.node` / DSH peer 声明，全部 `private: true`，没有 CI 与发布流程；`html-live-preview` 还将在 D2 下弃用。

R0 对安装的 DSH 0.4.0-rc.1 的官方 README、类型与源码做了静态核实（未运行生成器、真实装载或策略 PoC）。本 ADR 定的是接入目标、兼容声明和发布边界，不实施任何迁移；D4/D5 的具体契约见 [ADR-004](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-004-storage-fs-budget.md>)。

## 决策

### 1. 兼容声明与发布

- **`engines.dsh`：`>=0.4.0-rc.1 <0.5.0`**（等价于 `^0.4.0-rc.1` 的 0.x 范围写法）。只确认 0.4.0-rc.1 已实测；不声称 0.4 整个系列都兼容。每进入一个 0.4.x 宿主版本，在隔离 profile 重跑接入验收后才继续扩大声明。
- **`engines.node`：`^24.22.3 || >=26.13.1`**。Lead 复核发现安装的 `@deepseek-ai/dsh` 0.4.0-rc.1 自身即此范围；工作台测试机 Node 24.14.1 只是 R0 基线环境，不据此宣称低于宿主下限的 Node 受支持。D3 调研报告原建议的 `>=24` 已按宿主事实收窄。
- **peer 声明：** 运行时直接使用的官方 DSH 包按精确基线写 `peerDependencies`（当前基线 `0.4.0-rc.1`；共享实例的 Cordis 等按官方约定），第三方库（如 zod）放普通依赖。不能把 `app.asar` 内部 `node_modules` 当可解析依赖，也不复制宿主官方包实例。**是否新增 `@deepseek-ai/dsh-atomic-write` 依赖不在本 ADR 承诺**：D4-7 可先用本地等价实现；若 R2 采用，必须按 peer 基线并在支持 profile 验证。
- **`engines.dsh` 的效力：** 它不是“可忽略的注释”。官方发布指南、升级指南和安装包 `incompatible-version` 实现表明：存在 `engines.dsh` 时它决定安装/profile 启动是否拒绝；缺少时才回退检查 `@deepseek-ai/dsh*` peer 范围；空/非法/`workspace:` 范围会拒绝或视为不匹配。它仍不能替代真实装载与服务探测。
- **不发布 npm。** 三个包在本阶段保持私有名与本地 profile/link 交付；不把删除 `private` 当成可发布。R4-4 若认为有对外发布需求，另立决定：换非 `@local` 名、补 LICENSE/README/engines/peers/打包闭包与干净目录安装验收，再谈 tag/registry/CI。

### 2. 官方接口、兼容层与阻断（CMP 映射）

| 领域 | 当前偏离 | 0.4.0-rc.1 官方能力与判定 | 目标与阶段 |
| --- | --- | --- | --- |
| 客户端 UI/生命周期（P-04/P-05/P-06、U-01、P-07/P-08） | 模块级观察器、timer、调试全局无卸载；Host 异步清理 | `ctx.effect`、`ctx.slots.inject/register` 的 owner 生命周期、Slot scope 清理均为官方；Host 服务注入也已声明 | **官方接口可用**；R1-4 收客户端资源，R2-1 收 Host disposer；不新增模块级全局 |
| Storage / schema（D-01/D-02、CMP-07） | 手写 `.parse`；single 布局 + base64 写放大 | `defineDomain`/`domainTable` + zod 4.6.6 官方；per-record、bootstrap、无跨进程写者所有权 | **官方接口可用**；R2-4 与 D4 的 v2/CAS 一起做，细则以 ADR-004 为准 |
| 用户文件与历史（D-04/D-05/D-06、CMP-05） | `node:fs`、自有 watcher、绕过写策略 | `ctx.fs.resolve/stat/readBytes/readByteRange/writeBytes/watch` 官方；无二进制流 API；`watch` 仅直接子项；写围栏需传 `sandboxPolicy` | **官方接口可用**；R3-6/R3-7 接入 `ctx.fs`；`$DSH_HOME` 内 CAS/history 用 D4 内部 Node 适配器，不是用户文件的回退 |
| 控制面传输（CMP-02、S-02/S-03） | 13 条手写 Fetch JSON；客户端散落 route | `@Remote`/`@RemoteScope`、`TypertRemoteService`、unary 返回 `RemoteResult<T>`、stream 返回 `AsyncIterable`；官方 session controller 的 `follow` 是范例 | **官方方向明确；R3-M0 已证实生成链可行，但需协议源码以工作区包参与**（见文末复核记录）：生成器按 DSH monorepo 的 `tsconfig.host.json`/`tsconfig.client.json` 与 `packages/` 结构发现；本仓库当前没有。R3-1 先做最小单 namespace（unary+stream）PoC，PASS 才迁；FAIL 或不愿承担协议源码同步成本则提上游需求或走唯一兼容适配层 + 豁免 ADR |
| 宿主 DOM 业务数据（CMP-03、U-02/U-03/U-04） | 主题读 body 属性；猜 textarea/contenteditable；读 `[data-chat-flow-kind]`；全页观察 | `useTheme`/`theme` token；locale `t`；`inputActions.captureInsertion()/insertText`；`sessions.binding(sessionId).eventSource` 的持久 `user/message`/`assistant/message`/`turn/end`；**没有公开的宿主输入框列宽/换行几何接口** | **主体可迁移**；R3-2 使用标准 Slot props/官方事件窗口替换 DOM；**删除“与宿主输入框逐行对齐”需求**（在插件自有容器排版），不改为猜别的选择器；不回读宿主对话 DOM |
| 自建 loopback 文件网关（S-04） | M2 单独 `http.createServer`，与统一 Web 服务分离 | 官方有 `ctx.connection` 与 `ctx.webServer` 的精确路由；但“多成果不同 host 的独立 origin 文件网关能否直接收敛”未在 R0 验证 | **未决/兼容例外**：R3-6 必须评估是否改为官方 WebServer/Connection 承载，在此之前保留有期限的例外并登记；不宣称 S-04 合规；D2 已决定移除的 legacy 服务不保留 |

### 3. 关键迁移路线（不改现有安全不变量）

- **R1-4/R2-1（生命周期）：** 先把观察器、timer、调试全局、Host disposer 纳入官方 effect/scope 并做 20 次 HMR 回归；这与 Remote/DOM 迁移独立。
- **R1-2（D2 弃用）：** 按 ADR-002 移除遗留预览；其 `F-04`、`CMP-01` 不进入本 ADR 的迁移面。
- **R1-5（元数据）：** 按本 ADR 补 `engines.dsh`、`engines.node`、必要的 peer；这只是兼容声明，不关闭打包/测试 P1（REL-01–REL-04 仍由 R1-5 的实现修复）。
- **R2-4（Storage）：** 按 ADR-004 的 v2/per-record/CAS/defineDomain；不要与 Remote 迁移捆成一个不可回滚的发布。
- **R3-1（控制面）：** 唯一入口是 R3-1 PoC：在隔离 workspace 生成最小 unary（`state`）+ stream（`watch`）并在真实装载中验证 Gateway 调用、取消/断连、旧 revision、卸载/重载和打包闭包。全部 PASS 后按“服务化 → 单一协议模块 → Host Remote → Client face → 删除旧路由”渐进；任一失败先形成阻断/上游结论或豁免 ADR。**不得把 13 条路由改写成另一套散落 Fetch 后宣称完成。**
- **R3-2（DOM）：** 以 `useTheme`/locale/`inputActions`/`sessions.binding` 取代主题、输入、对话流与整页观察；不自动提交；`insertText` 返回 false 时必须保留用户编辑并提示冲突。验收时隐藏/改名宿主 DOM 属性与删除对话 DOM 后仍通过，另测相同正文歧义不误归属。
- **R3-6/R3-7（文件）：** 生产写入走 `ctx.sessions.get(sessionId)`（只接受活跃 Session）→ `ctx.sandboxPolicy.resolve({ session })` → `ctx.fs.writeBytes(..., { kind:'replaceIfVersion', version }, signal, policy)`；缺 Session/策略、`ctx.fs` 不可用或策略拒绝时可见失败，不落盘、不改用 Node。保留 `baseRevision` CAS、`artifact`/receipt 防重放、cwd/真实路径/符号链接检查与写回事务。
- **R4-4（发布）：** 先完成 D4/D3 清理与包闭包；对外发布单独立项，不以“整改完成”自动触发。

## D3 签项（2026-12-27 已批准）

| 编号 | 建议结论 | 说明 |
| --- | --- | --- |
| D3-1 | 接受 `engines.dsh >=0.4.0-rc.1 <0.5.0`、`engines.node ^24.22.3 || >=26.13.1`、精确 peer、本阶段不发布 npm | 仅验证 0.4.0-rc.1；Node 与宿主对齐；发布另议 |
| D3-2 | 接受删除“与宿主输入框逐行对齐”的列宽需求 | 官方无列宽 API；改为插件自有容器排版；若坚持此需求，转上游能力需求，不猜 DOM |
| D3-3 | 接受 `ctx.sessions.get → sandboxPolicy.resolve({session}) → ctx.fs.writeBytes` 生产写入路径；缺策略即可见失败、无 Node 回退 | R3 必须真实装载验证；`$DSH_HOME` 内部数据用 ADR-004 的内部适配器 |
| D3-4 | 接受桌面 Chromium/Electron 的 DSH 真实页面作为浏览器验收矩阵；不承诺 Safari/Firefox | 官方未给最小 Chromium 版本号；不自造“官方最低版本”。已知测试环境：Chrome 159（D1 PoC）与 DSH Desktop 0.4.0-rc.1（Electron 44.11.5，来自历史记录/当前安装环境，R0 未重跑桌面 live 验收）；其他版本/浏览器需补测后另行声明 |
| D3-5 | 接受 R3-1 PoC 是 CMP-02 的唯一入口；失败时提上游/豁免，不静默保留另一套 Fetch | 不改变安全与数据不变量；旧路由在 Client 验收前可暂留，但不得成为默认退路 |
| D3-6 | 接受 CMP-07 的 `defineDomain`/zod v2 与 CAS/内部 Node 适配器边界，按 ADR-004 实施 | 不把 Storage v2 迁移与 Remote 合并；未知字段与旧格式需保真测试 |

## 证据与限制

- **官方依据：** 安装包 DSH 0.4.0-rc.1 的 `@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-api-session-controller`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-theme`、`@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-conversation`、`@deepseek-ai/dsh-fs`、`@deepseek-ai/dsh-fs-sandbox`、`@deepseek-ai/dsh-storage-domain`、`@deepseek-ai/dsh-util-package-manifest` 的类型/README/源码；官方发布与升级指南的 `engines.dsh` 规则。具体索引见 [dsh-api.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/dsh-api.md>) 附录（R0 旧文中的 `dsh-client-ui-input`/`dsh-client-ui-locale` 包名不正确，按 R3-M0 复核更正；历史原文保留不回改）。
- **本 ADR 已核对：** `engines.dsh` 的安装/profile 判定、`engines.node` 与宿主一致、`ctx.fs` 的 `readBytes/readByteRange/watch/writeBytes` 形状、官方 Session 事件窗口与输入动作名称、Remote unary/stream 约定、Storage v2 兼容字段。**R0 时未做实跑（以下已在 R3-M0 复核，见文末）：** 生成器、真实 DSH 装载、Gateway 调用、策略围栏、真实浏览器 DOM 移除测试、跨版本兼容、外部包依赖解析；R0 结论当时均标为 R3 PoC / R1-5，不能当成已支持。
- **浏览器与视口：** 官方文档没有统一最低 Chromium 版本；Chrome 159 与 DSH Desktop Electron 44.11.5 只是已知测试环境。D5 中历史视口档位（1024/900/768/560）未在 R0 重测；Safari/Firefox、Windows/Linux、<560、缩放/触屏/IME 均未声明。M2a/M2b 验收来自历史记录，R0 未重跑。
- **非目标：** 不修改 DSH 宿主；不把内部 `app.asar` 路径当依赖；不宣称本 ADR 已关闭 CMP-02/03/05/07、S-04、REL-07 或任何 P1。

## 后果与风险

- **积极：** 兼容声明有明确边界，R1/R2/R3 不再靠猜；主题/语言/输入/会话/文件/存储都有官方路径；外部发布被推迟到具备条件后再决策。
- **风险 1 — Remote 生成链不支持单包：** 若 R3-1 PoC 失败，CMP-02/S-02/S-03 可能只能以唯一兼容适配层收口并带豁免；这会延迟“严格合规”结论。缓解：先做 PoC，不先改业务；失败则写上游需求/豁免 ADR。
- **风险 2 — 删除列宽对齐影响排版：** 批注与回执在宿主输入框中可能与旧位置不再逐行一致。缓解：在插件自有容器按真实宽度排版，保留“用户可修改插入文本/不自动提交”的体验契约。
- **风险 3 — 事件窗口不完整或歧义：** `SessionEventWindow` 可能只有最近一段（`hasMore`），同名正文可能对应多条提交。缓解：历史不完整时不推断“已发送/已回复”，通过官方历史/权威状态修复；歧义显示给用户，不按 DOM 顺序猜。
- **风险 4 — `ctx.fs` 无二进制流、watch 仅直接子项：** 需分窗读与目录共享监听；能力缺失时显式失败/降级，不能静默回退 Node。缓解与阈值见 ADR-004 D5。

## 未决项与签字

- **S-04 自建 loopback 文件网关：** R3-6 评估收敛到官方 WebServer/Connection 的可行性与期限；在此之前为有期限兼容例外，不宣称合规。若 R3-6 无法收敛，需另立 ADR/上游需求。
- **发布：** 本阶段不发布 npm；R4-4 如提出，需另签，不自动生效。
- **D4/D5 对齐：** D3-4 的浏览器矩阵取代 D5-13 中未经证实的数值下限；D5-13 仍保留视口实测记录，但不能把“≥105”写成官方保证。D3-3/D3-6 与 ADR-004 的 D4-4/D4-6/D4-7 对齐。

签字（项目负责人）：

| 项目 | 建议 | 决定 | 签字人 | 日期 |
| --- | --- | --- | --- | --- |
| D3 ADR-003 | 接受 D3-1–D3-6 与上述边界 | 已批准 | 项目负责人 | 2026-12-27 |

## R3-M0 复核记录（2026-12-28）

> 本节只记录方案 A 已批准的准入 PoC 结果与包名更正，不改变 D3-1–D3-6 签项，不构成全量 R3/R4 开工或生产迁移批准。证据总报告：[R3-M0 README](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/r3-m0/README.md>)。

- **Remote 生成链：条件通过。** 隔离 workspace 中从 npm 安装 `@deepseek-ai/dsh-typert-generator@0.4.0-rc.1`，对第三方单包 `@local/typert-poc` 生成 `poc/state`（unary）与 `poc/watch`（stream），在真实 DSH 0.4.0-rc.1 + headless Chrome 中经 Gateway 完成 HTTP 一元调用与 WebSocket 流式调用（12/12，console error 0）。前提是 `@deepseek-ai/dsh-typert-protocol@0.4.0-rc.1` 源码必须以**工作区包**参与分析；仅安装 npm 依赖会报 `has no Remote methods`。因此“第三方单包零配置”未证实；R3-1 须选定“生成链 + 协议工作区源码登记/版本同步”或“唯一适配层 + 豁免 ADR”。本次未验证 uplink、错误帧、取消、背压/重连、多流并发、鉴权失败与跨版本兼容。
- **`ctx.fs` + `sandboxPolicy`：通过。** 42/42 探针断言 + 4/4 独立 oracle。生产 mutation 必须显式传会话级 `sandboxPolicy`（`read-only` 会话省略参数会回退部署默认并成功）；`createIfAbsent` 对已存在文件返回 `FS_NOT_OBSERVED`；读不经写围栏，symlink 读越界成功，读端点须自行 canonicalize 校验包含性；无二进制流 API；watch 非递归且事件不保证 1:1。D3-3 的目标写入链方向不变，但实现须按这些事实收紧参数与错误映射。
- **去 DOM：通过。** 标准 props + 公开 `ctx` 服务完成事件、输入、主题、语言；假 provider 成功路径与无凭据失败路径各 15/15。`eventSource` 必须区分 durable/transient、处理 `settle-assistant`、过滤 `source.kind='user'`（一次提交实际产生 1 条用户消息 + 3 条系统注入）；失败 turn 无 `assistant/message`。R3-2 的 DOM 替代方向不变，`dsh-client-ui-input`/`dsh-client-ui-locale` 旧包名按 `@deepseek-ai/dsh-client-ui-conversation`/`@deepseek-ai/dsh-client-locale` 更正；主题为 `dsh-client-ui-theme`、会话窗口为 `dsh-api-session-controller`。
- **门禁结论：** 三项 PoC 已运行验证；R3-M0 完成不关闭 CMP-02/03/05 或 G3。全量 R3/R4 仍需负责人另行批准；R2b 默认 v1 与真实 profile 不迁移不变。预算重估见 R3-M0 总报告 §3 与 15 号评估文末复核。
