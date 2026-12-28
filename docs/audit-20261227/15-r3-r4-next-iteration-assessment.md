# 15 下一迭代评估：R3 规范接缝与 R4 发布工程

> **状态：方案 A 已获负责人批准（2026-12-28 原话“批准 A ， 本地提交 R2 基线”）。** 已批准范围仅为：冻结并本地提交 R2 基线、R3-M0 三项准入 PoC、R4-Prep 准备包；**全量 R3/R4 仍未批准**，R2b 默认开关不变、真实默认 profile 不迁移。评估阶段未修改生产代码。
>
> **评估日期：** 2026-12-28
>
> **基线：** R0、R1、R2a、R2b 均已关闭；全部 P1 已关闭。按 [06 整改计划 §9/§10](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/06-remediation-iteration-plan.md>) 与 [07 §5](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>) 评估剩余 R3（DSH 规范接缝与代码结构）与 R4（清理、发布工程与最终验收）；R5 为持续项，不单独立项。
>
> **方法：** 两路只读核验（R3、R4）+ 本机已装 DSH `0.4.0-rc.1` 的包清单/源码核验；不启动 R3/R4 实现，不运行会改写仓库的测试。估算沿用“1 名熟悉仓库工程师人日”口径，**不是 AI 墙钟换算**。

## 0. 结论摘要

1. **剩余事项已从“安全/数据可靠性”转为“规范偏离与发布工程”。** R3 仍有 CMP-02（手写 Fetch 控制面）、CMP-03（宿主 DOM 业务依赖）、CMP-05（用户文件绕过 `ctx.fs`）三项 P2/P3 规范偏离；R4 仍有清理、测试/CI、文档一致性、兼容/无障碍与最终验收。它们不再阻断当前本地使用，但阻断“完全符合 DSH 规范”和“可发布/可分发”的宣称。
2. **旧估算偏低，不能直接照 5–10 人日承诺 R4。** 只读核验后，R3 规范偏离闭环约 **15–24 人日**（Remote 走官方生成链或唯一适配层两条路径），R3-3/R3-8 结构拆分另需 **5–8 人日**；R4 约 **12–20 人日**。全量 R3+R4 约 **27–44 人日**（旧：约 15–25）。
3. **有三个必须先处理的事实：**
   - **R2b 生产默认仍为 v1**：`index.js:110` 只有 `DSH_WORKBENCH_R2B=1` 才启用 v2/CAS/租约/迁移；未启用时真实 profile 不会自动迁移。R2b 关闭不等于真实默认 profile 已切到新存储；生产启用/迁移需另行批准与备份/回滚。
   - **R2a/R2b 代码、测试、报告与证据尚未提交**：`git status` 有 43 项变更/未跟踪文件，当前无法从干净 checkout 复现。任何下一迭代前应先冻结基线。
   - **R3-1 的 Remote 生成链是硬门槛**：已装 DSH `0.4.0-rc.1` 有 Typert runtime（`@Remote`/`@RemoteScope`/loader/registry），**没有生成器包**；必须先做 M0 PoC，不通过则按 ADR-003 走唯一 adapter + 豁免，不能静默保留 13 条散落 Fetch。
4. **建议先批一个小规模准备包，而不是直接批全量 R3 或 R4**：
   - 冻结/提交 R2 基线（不推送）；
   - R3-M0 三项准入 PoC（Remote 生成链、`ctx.fs` + `sandboxPolicy` 写入/监听、宿主 DOM 替代的事件/输入/主题/语言）；
   - R4-Prep（R4-1 引用图 + R4-4 元数据/README + R4-6 证据索引/基线卫生；不删 M1/探针、不触碰 R3 热文件）。
   - 总计 **3.5–5.5 人日，硬上限 6 人日**；拿到 PoC 事实和发布定位后再决定是否进入全量 R3/R4。

## 1. 当前基线与必须先确认的事实

### 1.1 R2b 默认关闭，生产迁移仍待决定

- `packages/dsh-workbench/index.js:110–112`：`const r2bEnabled = process.env.DSH_WORKBENCH_R2B === '1';`，为 false 时 `dataRoot`/`storageRoot` 为空，仍走 v1 域。
- R2b 的离线 572/572、pack 20/0、隔离 live 15/15 均成立；但**它们证明的是实现能力，不是默认生产启用**。
- 当前边界：默认 profile 不迁移、不切换。若要把 v2 作为默认存储，需要单独计划：备份、迁移预检、回滚/降级导出、真实 profile 演练与明确批准；不能借 R3/R4 开工自动开启。

### 1.2 基线未提交

- 当前 `git status --short`：**43 项**（17 个已跟踪修改、26 个未跟踪文件/目录；包含 R2a/R2b 全部实现、测试、报告与证据）。
- 最近提交：`f24573d docs(remediation): approve R2a under plan B`；R2a/R2b 的代码与证据尚未进入版本库。
- 影响：G4/R4-6 的“干净 checkout 可重复验证”当前不成立；任何 R4/R3 实现前需要冻结基线。修复方式是形成一个本地提交（是否推送由负责人决定），不改变默认 v1/R2b gate。

### 1.3 已装 DSH 0.4.0-rc.1 的能力事实

只读解析本机 `DeepSeek Harness.app` 内 `app.asar` 包清单/源码：

| 能力 | 实际情况 | 对 R3 的影响 |
| --- | --- | --- |
| `ctx.fs`、`dsh-fs-sandbox`、`sandboxPolicy` | 接口与包存在；真实注入链、策略拒绝、会话级条件写未做运行时 PoC | R3-6 可以验证，但风险集中在写回 CAS/intent 顺序 |
| Slots、Theme、Locale、Session 事件、`inputActions` | 官方运行时存在；R0 文档的 `dsh-client-ui-input` / `dsh-client-ui-locale` 包名不准确：输入/会话标准 props 在 `dsh-client-ui-conversation`，主题在 `dsh-client-ui-theme`，语言在 `dsh-client-locale`，事件窗口在 `dsh-api-session-controller`（R3-M0 已实测并修订 ADR-003） | R3-2 按 M0 实测的事件窗口语义实施 |
| Typert 运行时 | `@Remote`、`@RemoteScope`、loader、registry 存在 | 不能替代生成器 |
| Typert 生成器 | 安装包内未发现 `dsh-tool-typert` / `dsh-typert` / 生成器包 | **R3-1 PoC 必须先验证**，否则不得承诺“迁 Remote” |

## 2. R3 剩余范围与成本

### 2.1 R3-1..R3-8 现状

| 项 | 状态 | 当前证据 | 主要工作/风险 |
| --- | --- | --- | --- |
| R3-1 Controller 传输迁移 | **未做** | `index.js:280–306` 仍手写注册 13 条 `ctx.connection.fetch` 路由；`client-m2.js:20–31` 硬编码 `WB_ROUTES`；无 `@Remote`/共享 service face | 生成链 PoC；通过则迁 13 条动作，失败则唯一 adapter + 豁免 ADR；错误/取消/重连契约 |
| R3-2 去除宿主 DOM 业务依赖 | **未做** | `client-m2.js:519–533` 读 `data-ds-dark-theme`；`539–569` 猜 `textarea/[contenteditable]`；`936–1010` 读 `[data-chat-flow-kind]`；`1120` 全页 `MutationObserver`；`3024` 硬编码 `lang` | 事件窗口/输入快照/主题/语言迁移；歧义归属、hasMore、输入冲突与兼容开关；隔离真机验收 |
| R3-3 客户端/壳模块化与构建 | **基本未做** | `client-m2.js` 3134 行手写 bundle、无构建/source map；`m3-shell.js` 2409 行单 IIFE；评审壳 `review-shell-core.js` 1058 行、`view.js` 1789 行仍未分层（评审包已有 src→assets 构建） | 拆分 transport/controller/state/dom/selection/composer/view；可复现 bundle；单模块单测；不阻塞 G3，建议单列 R3c |
| R3-4 资产注册改 Cordis 服务 | **部分** | 仍用 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]`（`m2-server.js:30–37`、`dsh-review-workbench/index.js:12–25`）；已有 `ctx.effect` 卸载、静态白名单；评审包 `inject=[]` | `ctx.workbench.assets`、inject、重复/冲突拒绝、限期兼容层 |
| R3-5 协议/上限单一来源 | **部分且已漂移** | `workbench-core/revision.js:5` 接受到 8–64 位；`client-m2.js:256–258` 与 `review-workbench/src/protocol.mjs:12–14` 要求恰好 64 位；`CHANGE_LIMITS`/`WRITEBACK_LIMITS` 多处复制；`vendor/workbench-core` 为手工同步副本 | 版本化协议、同一 fixture 双端契约测试、统一 revision/上限；需先解决手写 bundle 的共享方式（与 R3-3 耦合） |
| R3-6 文件访问端口与 `ctx.fs` 适配 | **未做** | `index.js` 的 `inject` 无 `fs`/`sandboxPolicy`；`m2-manager.js:5`、`m2-server.js:17`、`m6-writeback.js:8`、`m2-measure.js:11`、`m2-watch-hub.js:42` 等仍直接 `node:fs`；`r2b-internal.js` 明示只覆盖 `$DSH_HOME` 内部数据 | `WorkbenchFileStore` 端口；官方会话+策略→条件写；策略拒绝零落盘；symlink/越界/TOCTOU/写回/撤销/历史回归 |
| R3-7 历史/大对象存储契约 | **基本完成（R2b 交付）** | v2 per-record、CAS before/after、manifest v2、GC、intent 恢复、迁移/降级导出、WriterLease；572/0、pack 20/0、隔离 live 15/15 | 不重复投入；仅补“已实现未默认启用”的口径与生产启用决策；真实 profile 迁移另批 |
| R3-8 结构拆分与覆盖收尾 | **部分** | R2a/R2b 已抽出 `m2-measure.js`、`m2-watch-hub.js`、`r2b-*.js`；`m2-manager.js` 仍 2737 行、`m2-server.js` 524 行；无依赖方向/边界检查与 owner/接口文档 | manager/server 余下拆分、循环依赖检查、owner 文档；与 R3-3 同列 R3c |

### 2.2 R3 新发现

- **R3-5 已从“重复常量”变成“契约漂移”**：Host 的 revision 校验接受 8–64 位，Client/review 只接受 64 位。当前 sha256 产物恒为 64 位，所以暂不触发，但同 fixture 双端测试是必要的。
- **R3-1 与 R3-6 都是“先 PoC”项**：不能在未运行生成器、未验证 `sandboxPolicy` 注入的真实组合前直接改业务代码或承诺完成。
- **R3-7 无需重复做**，但生产默认关闭；R3 文档不能把“隔离验收”写成“生产已启用”。
- **R3-3/R3-8 会改大量文件且不直接消除规范偏离**；把它们与合规门 G3 绑在一起，会让“规范合规”被“拆文件/美化”拖住。建议 G3 只绑 M0–M5，R3c 单列并行或延后。

### 2.3 分阶段预算

| 阶段 | 范围 | 出口 | 估算人日 |
| --- | --- | --- | ---: |
| M0 准入 PoC/ADR | Remote 生成器；`ctx.fs`+策略；事件/输入/主题/语言去 DOM；修订包名 | 三份 PoC 结论；失败即出上游/豁免 ADR，不进实现 | 2–3 |
| M1 契约与资源收口 | R3-5 + R3-4 | 同 fixture 契约一致、上限/ revision 单一来源、资产服务与冲突拒绝 | 3–4 |
| M2 DOM 去依赖 | R3-2 | 关键流程不依赖私有 DOM；残留兼容路径有开关/测试/退出计划；隔离真机通过 | 3–4 |
| M3 Controller 迁移 | R3-1（条件性） | PoC 通过：生产控制面走 Remote/stream；失败：唯一 adapter + 豁免 ADR + 路由单源 | 4–6（通过）/ 1.5–2.5（适配层） |
| M4 文件端口 | R3-6 | 生产 `node:fs` 只在适配器；策略拒绝零落盘；写回/撤销/历史/恢复回归 | 4–6 |
| M5 R3-7 口径收尾 | 文档/policy | “已实现未启用”口径；启用/迁移另批 | 0.5–1 |
| **M0–M5 合计** | 规范偏离闭环 | G3 可验收 | **约 15–24（Remote 通过）/ 13–21（适配层）** |
| R3c | R3-3 全量 + R3-8 结构 | 拆分后回归、单模块单测、无循环依赖 | 5–8 |

> 估算未做逐项开发重估；M0 完成后再重估一次。**旧计划 10–15 人日只够部分 M0–M2，不足以覆盖 M0–M5。**

## 3. R4 剩余范围与成本

### 3.1 R4-1..R4-7 现状

| 项 | 状态 | 当前证据 | 剩余工作 |
| --- | --- | --- | --- |
| R4-1 死代码清单 | **未做** | `docs/dead-code-inventory.md` 不存在；只有 04/06 的候选清单 | 入口引用图 + pack/测试/文档四列定性、负责人、删除顺序 |
| R4-2 删除 M1/探针/包内无用文件 | **未做** | `npm pack` 42 文件，仍含 `index-m1.js`、`client.js`、`server.js`、`lib/m1-server.js`、`m1-assets/`、`probe2/*`；`index.js:21,105` 保留 M1 回退；默认门禁多个 verify 依赖 M1/Probe2 | 不只是删文件：需决定回退路径、迁移/退役测试、重配门禁、pack 前后对比；约 2–3 人日 |
| R4-3 测试命令/覆盖率/文档一致性 | **部分** | 根 `test=verify`；REL-04 已修；无 `verify:full`/`verify:live`；无 CI；`verify-m6f/g/m2-live.mjs` 无调用者；`README.md:82/84/86` 仍写 M6h 448（实测 589）、review 26（实测 44）等；README 宣称“无第三方运行时依赖”但 R2b 已引入 `zod`；`docs/compatibility.md` 仍写 0.3.0-rc.4/`html-live-preview` | canonical 命令、清别名、CI、REL-06 字符串内省替换、文档数字/依赖/状态统一；约 3–4 人日 |
| R4-4 发布定位/元数据/安装验证 | **部分** | R1/R2b 已补 engines、peer、tarball 测试；3 个 tarball 仍无 LICENSE；workbench/core 无 README；workbench description 仍写 M2a；根 0.1.0/包 0.2.0 不一致 | 按 D3-1 不改 npm 发布：补 LICENSE/README、统一安装说明、明确不支持 npm/tarball 对外分发、pack 核对；约 1–2 人日 |
| R4-5 兼容性与无障碍验收 | **未做** | 无读屏器、对比度、200% 缩放、320px、触屏、IME 证据；仅 R1-6 KEY-01 基本键盘（Chrome 夹具，不是无障碍认证）；大量 9–11px CSS 字号 | 按 D3-4 确认桌面 Chromium/Electron 矩阵，补关键流程键盘/对比度/缩放/窄视口/IME；可能牵出 UI 修复；约 3–5 人日 |
| R4-6 证据归档与工作树卫生 | **部分/未做** | R0/R1/R2 证据在；R2a/R2b 未提交（43 项）；CHANGELOG 顶部仍 0.1.0-r1，无 R2a/R2b 条目；文档/证据索引未更新 | 先提交基线，再清临时物、索引、链接、diff/status 检查；约 1–2 人日 |
| R4-7 候选版本最终验收 | **未做** | 无最终报告；R3 未关闭；06 §10 引用的“§11 验收清单”章节号与现文不符 | G4 清单、遗留项负责人/期限、最终报告；约 1–2 人日 |

### 3.2 R4 新判断

- **R4-2 不再是“删 M1 文件”的简单清理**：M1 仍是 `index.js` 无 `storageDomain` 时的回退路径，默认门禁仍依赖 M1/probe；必须先做引用图并决定是否接受“无 storageDomain 即不可用”，否则删除会破坏旧离线/测试路径。
- **R4-3 的测试质量缺口仍未解决**：M6h 589 项仍以源码/结构内省为主；替换关键路径为行为/契约测试需要时间，且会受 R3-1/R3-2 的重写影响。
- **R4-5 与 D3-4 存在口径冲突**：D3-4 只承诺桌面 Chromium/Electron，不承诺 Safari/Firefox；06 R4-5 却列 Safari/Firefox、320px、触屏、IME。需负责人明确哪些是“必须通过”，哪些是“实测后写入已知限制/降级说明”。
- **R4-4 不需要 registry/tag/发布流水线**（D3-1 已签“不发布 npm”），所以没有旧估算中“对外发布”那部分成本；主要是包级 LICENSE/README、安装说明与 pack 核对。
- **R4 主体必须等 R3**：R3-1/R3-2/R3-3/R3-5/R3-6 会重写控制面、DOM 访问、客户端拆法、协议与文件端口；R4-3/R4-5 现在做会返工。R4 只有在 R3 关闭后才适合做完整验收。
- **R4 预算上修**：旧 5–10 → 现在 **12–20 人日**（上限 20）；主要上修项：R4-2 回退/测试迁移（2–3）、R4-3 REL-06/CI/文档（3–4）、R4-5 无障碍/兼容实测（3–5）、R4-6 先提交基线（1–2）。

### 3.3 发布定位待确认（必须先于 R4 实施）

1. **是否维持 D3-1“本地 link、不发布 npm”**：建议维持；否则改名去 `@local`、LICENSE/README/peer、registry/tag/发布 CI、干净 profile 安装验证，成本另加约 3–5 人日以上。
2. **本地分发是否支持离线 tarball**：建议以 `link:` 为主，README 明确“不支持 npm/tarball 对外分发”；pack 验证保留为内部烟测。若支持 tarball，需要把 `zod` 依赖与 `@deepseek-ai/dsh-storage-domain` peer 的安装闭包写进安装说明并实测。
3. **支持矩阵**：确认 D3-4 的桌面 Chromium/Electron 范围；明确 320px/缩放/触屏/IME/读屏器是硬验收还是“实测并公开限制”。NVDA 需 Windows；当前仅 macOS 实测。
4. **CI**：仓库无任何 CI 配置；G4 若要求 CI 从干净 checkout 可重复通过，需选择托管 runner（Chrome/DSH live 环境可能是结构障碍）或书面接受替代门禁/豁免。建议先明确 CI 平台，不在 R4-5 后才补。
5. **R2b 是否作为候选默认**：R4-7 候选版本定义需明确“默认 v1 还是默认 R2b”。默认切换真实 profile 迁移超出 R4 现有估算，需另批；建议 R4 候选仍默认 v1，R2b 启用单独立项。

## 4. 可选方案

### 方案 A（推荐）：先做“基线冻结 + 小规模准备包”

**范围：**

- 冻结并本地提交 R2a/R2b 全部代码、测试、报告、证据（不推送）；
- **R3-M0**：三项只读/临时隔离 PoC（Remote 生成链、`ctx.fs`+`sandboxPolicy`、事件/输入/主题/语言去 DOM）+ 修订 R0 包名引用；
- **R4-Prep**：R4-1 引用图 v1、R4-4 包级 LICENSE/README/安装说明（只按 D3-1 不改 npm 发布）、R4-6 证据索引/基线卫生；**不删 M1/探针、不触碰 client-m2/m2-manager/m2-server/协议等 R3 热文件、不改变默认 v1/R2b gate**。
- 输出：15 号评估更新 + PoC 结论 + dead-code inventory v1 + 书面安装/发布定位；再重估 R3/R4。

**预算：** R3-M0 2–3 + R4-Prep 1.5–2.5 = **3.5–5.5 人日，硬上限 6 人日**。

**优点：** 用最少的成本消除三个最大不确定性（Remote 生成链、`ctx.fs` 策略、DOM 替代）；不触碰真实 profile；R4-Prep 无论后续是否做 R3 都有独立价值。
**停止条件：** Remote PoC 失败且未决定豁免形态；`ctx.fs` 策略/注入不可验证；R4-1 发现无法归类的关键候选；成本超 6 人日。

### 方案 B：直接启动 R3 规范合规（M0–M5）

**范围：** R3-M0–M5，不含 R3-3/R3-8 结构拆分；R4 暂不做。
**预算：** **15–24 人日，硬上限 24**（Remote 走生成链 15–24；改唯一适配层约 13–21，且需豁免 ADR）。
**风险：** 生成链尚未验证；`ctx.fs` 写回重构风险最高；需要大量隔离真实环境测试；旧 10–15 人日承诺不成立。
**建议：** 只有在负责人明确“现在要追求 G3 全合规”并接受上修预算时选择。

### 方案 C：只做 R4-Prep + 冻结基线，暂缓 R3

**范围：** 基线提交 + R4-1/R4-4/R4-6 准备包（约 1.5–2.5 人日），R3 不启动。
**适用：** 当前优先把包元数据、证据与安装说明整理干净，但暂不投入规范接缝改造；G3 仍不关闭、不能宣称完全符合。
**风险：** 后续做 R3 时仍需重估；延迟 R3 意味着 CMP-02/03/05 与 R2b 生产启用继续开放。

### 方案 D：停在 R2b，仅 R5 维护

**范围：** 冻结基线，不再启动 R3/R4；R5 只做 DSH 升级/安全回归的持续维护。
**适用：** 当前本地 link 使用已满足需求，不打算发布，也不追求 G3/G4 全关闭。
**诚实口径：** 全部 P1 已关闭，但 CMP-02/03/05、REL-05/06/08/10、兼容/无障碍与候选验收仍为已知 P2/P3；不能写成“全部整改完成/可发布”。

## 5. 需负责人决定

> **已决定（2026-12-28）：** 负责人原话“批准 A ， 本地提交 R2 基线”。选择方案 A；批准本地提交 R2 基线（不推送）；发布定位沿用已签 D3-1（本地 link、不发布 npm）；R2b 生产启用继续默认关闭；支持矩阵/CI 等 R4 主体开工前再确认。以下为原待决清单留档。

1. **下一迭代方案：A（推荐）/ B / C / D。**
2. **是否批准先冻结并本地提交 R2 基线**（不推送）；如不批准，需接受“当前无法从干净 checkout 复现”的限制。
3. **发布定位**：是否维持 D3-1 本地 link、不发布 npm；是否支持离线 tarball 作为对外分发。
4. **支持矩阵**：确认 D3-4 的桌面 Chromium/Electron 范围；明确 320px/缩放/触屏/IME/读屏器是硬验收还是已知限制；CI 平台是否可得/是否接受书面豁免。
5. **R2b 生产启用**：是否继续默认关闭（当前状态，推荐先保持）；若要在真实 profile 默认启用/迁移，需另批备份、恢复演练与回滚窗口。

## 6. 证据与限制

- R3 核验：代码位置、当前行数、包清单与本机 DSH 安装包只读检查；未运行 Typert 生成器、`ctx.fs` 真实策略、真实 DOM 移除测试，因此对应结论均为“待 PoC”。
- R4 核验：`npm pack` 仅输出 `/tmp` 后清理，未运行 `npm test`、未改仓库文件；包文件数 42 与无 CI/未提交状态为当前工作树实测。
- 工作树基线：最近提交 `f24573d`，43 项未提交；本评估不构成对 git 提交/推送的授权。
- 预算：均按工程师人日口径；M0 后应重估一次，AI 执行墙钟不能换算为工程师人日。
- 相关文档：[06 §9/§10](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/06-remediation-iteration-plan.md>)、[07 §5](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)、[ADR-003](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-003-dsh-integration.md>)、[R0 dsh-api 研究](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/dsh-api.md>)、[14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)。

## 7. 方案 A 准备包执行后的复核（2026-12-28）

> 本节按实际执行结果复核上文评估；上文作为执行前评估保留。**已批准的只是本准备包，不是全量 R3/R4 开工。**

### 7.1 实际完成

- **R2 基线：** 已本地提交 `77e62dc`（未推送）。上文“43 项未提交/f24573d”为执行前状态，现已过时；当前工作树为准备包产物（R3-M0/R4-Prep 文档与包元数据）未提交。
- **R3-M0：** 三项 PoC 均完成，总报告与证据见 [R3-M0 README](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/r3-m0/README.md>)。
  - Remote 生成链：**条件 PASS**，真实 DSH 0.4.0-rc.1 + Chrome 12/12；生成器可经 npm 安装，但 `@deepseek-ai/dsh-typert-protocol` 源码必须以工作区包参与，第三方单包**零配置**接入未证实。
  - `ctx.fs` + `sandboxPolicy`：**PASS**，42/42 探针断言 + 4/4 oracle；mutation 必须显式传会话级策略，读不经写围栏，无二进制流 API，watch 非递归。
  - 去 DOM：**PASS**，假 provider 与无凭据两场景各 15/15；R3-2 必须处理 durable/transient、`settle-assistant`、`source.kind='user'` 过滤与失败 turn 无 assistant 消息。
- **R4-Prep：** 交付 [死代码清单](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/dead-code-inventory.md>)、[R4-Prep 证据索引](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/r4-prep/README.md>)、三包 README/LICENSE 与文档事实修正。**复核更正（16 号路线检讨）：** `index.js:24` 的 `inject` 已声明 `storageDomain`，真实 profile 缺该服务时不会进入 `apply`；M1 回退分支实际由直接调用 `apply` 的离线测试/旧假 ctx 到达，不是“生产可达”。M1 链仍因默认测试/旧探针依赖而非可立即删除；v1 无可立即删除的纯死代码；R4-2/R4-3/R4-5/R4-7 未做。R4-Prep 未重跑 `npm test`/live，只做了 pack 清单、链接与空白检查。

### 7.2 对预算与路径的复核

- **不再下调估算。** 分项之和：M0–M5 15–24（Remote 生成链）/ 13–21（唯一适配层+豁免）+ R3c 5–8 + R4 12–20 = **生成链 32–52 人日 / 适配层 30–49 人日**。上文摘要“27–44”未计入 R3c 的 5–8 人日，以此处分项合计为准。
- **R3-1 路径待负责人确认：** 生成链可行，但须把协议源码工作区登记与版本同步纳入交付（计入 R3-1 4–6 人日）；若不接受该维护成本，则改走唯一适配层 + 豁免 ADR（1.5–2.5 人日）。在决定前不得开始迁移 13 条路由。
- **R4 主体仍未获批准：** R4-2 删除前先决定是否保留“无 `storageDomain` 的 M1 回退”；R4-3 历史别名/CI/`verify:full`/`verify:live`、R4-5 无障碍/兼容实测、R4-7 最终验收均未做。
- **不变量：** R2b 默认仍为 v1，仅 `DSH_WORKBENCH_R2B=1` 启用 v2；真实默认 profile 未迁移；本地 link/不发布 npm 的 D3-1 定位未变。

### 7.3 下一步待负责人决定

1. 是否审阅并本地提交准备包产物（当前未提交、未推送）。
2. 是否批准全量 R3/R4 开工；若批准，R3-1 选生成链（协议源码工作区登记）还是唯一适配层+豁免。
3. R4-2 的 M1 回退去留；R4 支持矩阵/CI 范围；R2b 生产启用仍另行批准。

后续路线检讨见 [16 号 · 准备包之后的下一迭代路线检讨](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/16-next-iteration-route-after-m0.md>)（2026-12-28，待负责人选择；不构成实施批准）。
