# 16 号 · 准备包之后的下一迭代路线检讨

> **状态：** 路线建议，待负责人选择；**不构成全量 R3/R4 开工批准**。  
> **日期：** 2026-12-28  
> **基线：** R2 基线 `77e62dc`；准备包已本地提交 `bf63423`（未推送），工作树干净。  
> **依据：** [15 号评估 §7](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/15-r3-r4-next-iteration-assessment.md>)、[R3-M0 总报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/r3-m0/README.md>)、[R4-Prep 证据索引](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/r4-prep/README.md>)、[死代码清单](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/dead-code-inventory.md>)、[06 号整改计划](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/06-remediation-iteration-plan.md>) 的 R3/R4 段，以及当前工作树代码抽查。

## 1. 结论摘要

**推荐路线 A（小步质量收口）：先只做 R3-M1 的 R3-5（协议/上限单一来源）+ R3-4（资产注册改 Cordis 服务），预算 3–4 人日、硬上限 4 人日。完成后停下重新评估，不自动进入 R3-2 / R3-1 / R3-6。**

理由：

1. **成本最小、风险最低。** R3-M1 是原计划的第一个实现阶段，不碰用户数据、不碰写回语义、不碰默认 v1/R2b 开关，也不需要做远程协议源码 vendoring。
2. **有真实维护收益，不是纯形式工作。** 当前 `CHANGE_LIMITS` 的同一组上限在 Host、Client、评审壳/协议等至少 5 个文件重复定义；修订号校验也已有漂移：`workbench-core/revision.js` 与 `m2.js` 接受 `rv-` 后 8–64 位 hex，而 `client-m2.js` 与 `review-workbench/src/protocol.mjs` 要求恰好 64 位。`extraShellAssets.v1` 仍通过 `globalThis[Symbol.for(...)]` 在评审包与 Host 之间传递。当前 sha256 恒为 64 位，问题尚未触发，但都属于容易漂移/跨插件耦合的接缝，适合先收口。
3. **为后续阶段降复杂度。** 协议单一来源和资产服务化会减少 R3-2、R3-1、R3-3 后续改动时的重复/冲突面；先做它比先做 R3-2 或 R4 清理更不容易返工。
4. **不预设长期承诺。** M1 完成后再看 DSH 升级节奏、是否要发布、是否有数据/合规触发，再决定是否进入 R3-2 或停手；避免用“全量合规”一次锁定 30–52 人日。

**执行顺序：** R3-M1 内先做 R3-5（契约/上限统一），再做 R3-4（资产服务化）。M0 没有覆盖“Cordis 服务注入/卸载”的运行时路径，因此开始 R3-4 前先补一个隔离 profile 的小型服务注入验证（计入 3–4 人日预算，不另立大项）；验证不通过就停在 R3-4 之前并回报。

**不推荐现在做：** R3-1（Remote 迁移）、R3-6（文件端口）、R3c（结构拆分）、R4-2（M1 回退删除）、R4-5（完整无障碍/兼容矩阵）、R2b 生产启用。它们要么成本高/风险高，要么需要前置产品决定，要么会在后续 R3 重写后返工。

## 2. 可用的事实与约束

- **P1 已关闭；剩余为 P2/P3 规范偏离与发布工程。** R1/R2a/R2b 关闭；CMP-02/03/05 与 G3 仍未关闭，R4-2/R4-3/R4-5/R4-7 未完成。
- **交付定位未变：** D3-1 已签“本地 link、不发布 npm”；不支持对外 npm/tarball 分发。无 registry/tag/发布流水线需求。
- **R2b 默认仍为 v1：** 只有 `DSH_WORKBENCH_R2B=1` 启用 v2/CAS/租约/迁移；真实默认 profile 未迁移。
- **R3-M0 结论：**
  - Remote 生成链 **条件 PASS**：生成器可从 npm 安装并工作，但 `@deepseek-ai/dsh-typert-protocol` 源码必须作为工作区包参与；第三方单包零配置未证实。R3-1 需在“生成链 + 协议工作区源码登记/版本同步”与“唯一适配层 + 豁免 ADR”之间选择。
  - `ctx.fs` + `sandboxPolicy` **PASS**：写围栏有效；mutation 必须显式传会话级策略；读不经写围栏；无二进制流 API；watch 非递归。R3-6 实现成本/边界需按此重估。
  - 去 DOM **PASS**：标准 props + `ctx` 服务可替代宿主 DOM；但事件窗口语义、`source.kind='user'` 过滤、transient/durable 与失败 turn 处理必须纳入 R3-2 验收。
- **R4-Prep 结论（经复核更正）：** `index.js:24` 的 `inject` 已声明 `storageDomain`，真实 profile 缺该服务时不会进入 `apply`，M1 回退分支实际由直接调用 `apply` 的离线测试/旧假 ctx（如 `verify-probe2`）到达；M1 链因默认测试/旧探针依赖而非可立即删除，v1 无可立即删除的纯死代码。R4-2 需先决定是否继续保留“测试/旧假 ctx 的 M1 回退”；R4-4/R4-6 已大部分交付，R4-3 只剩部分命令/CI/内省替换。
- **估算仍以 15 号分项为准：** R3-M1 3–4、R3-M2 3–4、R3-M3 4–6（生成链）/1.5–2.5（适配层）、R3-M4 4–6、R3c 5–8；R4 12–20。全量合计：生成链 32–52、适配层 30–49 人日。

## 3. 候选项依赖/价值/风险盘点

| 候选项 | 预算（人日） | 前置/依赖 | 对本地使用者的价值 | 主要风险 | 建议 |
| --- | ---: | --- | --- | --- | --- |
| **R3-M1：R3-5 + R3-4** | **3–4** | 无（当前基线即可）；R3-4 前补一个 Cordis 服务注入小验证 | 中：减少协议常量/修订校验漂移、移除跨插件 `globalThis` 共享；为后续 R3 降耦合 | 低–中：跨包协议/资产注册改动，需契约/回归测试；不碰数据 | **建议现在做** |
| R3-M2：R3-2 去 DOM | 3–4 | M0 已提供 API 结论 | 中–高：降低 DSH 升级时 DOM 变动导致的回归风险 | 中：`client-m2.js` 3k 行；批注批次/回复/错误归属需事件窗口等价重构，需真实 DSH 隔离测试 | 可在 M1 后做；若优先升级韧性可选 |
| R3-M3：R3-1 Remote 迁移 | 4–6（生成链）/1.5–2.5（适配层） | 需先选路径；生成链需协议源码工作区 | 低（当前本地使用）/高（若追求规范合规） | 高：生成链需维护协议源码版本同步；适配层需豁免 ADR；控制面 13 条路由 | 延后，先决定路径与触发条件 |
| R3-M4：R3-6 文件端口 | 4–6 | 依赖 M4 设计；M0 已暴露策略/读围栏限制 | 中–高（数据安全/规范） | 高：触及 manager/history/writeback/watcher 的 `node:fs` 路径与写回语义 | 延后，需专门设计与隔离数据测试 |
| R3c：R3-3 + R3-8 结构拆分 | 5–8 | 最好在 R3 功能改动稳定后 | 低–中（维护性） | 中：拆分面大、回归范围广 | 延后；不要与合规功能捆在一起 |
| R4-2：删除 M1/探针 | 2–3 | 需先决定是否保留 M1 回退 | 低–中（包体/维护） | 低–中：`inject` 已声明 `storageDomain`，真实 profile 中缺该服务时 `apply` 不会被调用，回退分支主要仍被默认 `verify-probe2` 等测试/假 ctx 使用；删除仍需迁移/退役测试 | 延后，先做产品决定 |
| R4-3：命令/CI/内省替换（剩余） | 3–4 | CI/支持矩阵需负责人确认 | 中（可重复验证/交接） | 中：CI 在 DSH/Chrome 环境的可行性；REL-06 内省替换可能受后续 R3 影响 | 可作 M1 后的候选，但非首选 |
| R4-5：无障碍/兼容验收 | 3–5 | 需确认支持矩阵口径 | 中（用户体验/交付） | 中–高：可能牵出 UI 修复；R3-2 后需重测 | 延后，与 R3-2 之后一起做更省返工 |
| R4-7：候选版本最终验收 | 1–2 | 依赖 R3/R4 主体 | 中（验收闭环） | 低–中 | 留到全量 R3/R4 结束时 |
| R2b 生产启用/真实 profile 迁移 | 未估算 | 需备份/回滚/迁移演练方案，单独批准 | 高（数据可靠性） | 高（数据/迁移不可逆风险） | **独立立项，不并入本轮路线** |

## 4. 路线方案

### 路线 A（推荐）：小步质量收口——只做 R3-M1

**范围：**

- **R3-5（先做）：** 把 channel/type、限额、修订号规则、写回 schema/上限等统一到版本化协议模块；Host、Client、评审壳共同引用或由生成类型消费；删除重复常量；加跨端契约测试。修订号规则需明确以 `rv-<64位hex>` 为当前契约，并处理 `workbench-core/revision.js`/`m2.js` 的 8–64 位宽松校验。
- **R3-4：** 资产注册由 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 改为显式 Cordis 服务（如 `ctx.workbench.assets`）；评审包用 `inject` 声明依赖；注册校验/冲突拒绝/卸载撤销；旧符号仅作为有期限兼容层（若保留须列出删除任务）。
- **不做：** 不迁 Remote/FS、不去 DOM、不拆大文件、不删 M1/探针、不改默认 v1/R2b gate、不迁移真实 profile、不发布 npm。

**预算：** 3–4 人日，硬上限 4 人日（含 R3-4 前的服务注入小验证）。  
**出口：** 限额/消息类型只有一个来源；两端契约测试对同一 fixture 结论一致；资产服务支持注册/冲突拒绝/卸载；默认离线门禁与相关浏览器/回归通过；旧行为无回归。  
**停止条件：** 资产服务依赖官方新增能力/需要改宿主；协议统一导致跨包接口大改超出 4 人日；任何默认门禁回归无法在包内修复。触发即停并重新评估。  
**为什么推荐：** 最小的实现步骤、与控制面/数据路径解耦、完成后可选择停手；不要求先承担 R3-1 的协议源码同步或 R3-6 的数据路径风险。

### 路线 B：升级韧性优先——R3-M1 → R3-2（分两次批准）

**范围：** 先 A；M1 完成后单独评估并批准 R3-2（去宿主 DOM 业务依赖）。  
**预算：** 7–8 人日（3–4 + 3–4），分两次批准/停止。  
**适用：** 预计会频繁跟随 DSH 0.4.x 升级，或已被宿主 DOM 变动打断过；M0 已给出 API 依据。  
**风险：** R3-2 需真实 DSH 隔离回归，重点是批注批次/回复/错误归属的事件窗口等价性，以及 D3-2“放弃宿主输入框逐行列宽对齐”的体验变化。  
**建议：** 若选了 A 且 DSH 升级窗口临近，再选 B 的第二段；不建议与 M1 一次性捆绑批准。

### 路线 C：发布/清理优先——先做 R4 主体（不在 R3 之前推荐）

**范围：** R4-2（需先决定 M1 回退去留；真实 profile 回退分支实际不可达，但测试仍依赖）+ R4-3（canonical `verify:full`/`verify:live`、别名、CI、REL-06）+ R4-5（支持矩阵/无障碍实测）+ R4-7（最终验收）。  
**预算：** 约 9–14 人日（R4-2 2–3 + R4-3 3–4 + R4-5 3–5 + R4-7 1–2；不含未来 R3 返工）。  
**适用：** 近期要对外发布、交接或通过验收；或 CI/可重复验证成为硬需求。  
**不推荐现在做的原因：** D3-1 明确本地 link、不发布 npm；R4-3/R4-5 在 R3-2/3-6 之后可能返工；R4-2 依赖 M1 回退的产品决定；R4-7 没有 R3 无法真正关闭。  
**可行的子集：** 若只需工程卫生，可单独做“R4-3a：清别名/明确命令/加最小 CI”而不碰 R4-2/R4-5；但它不降低 R3 风险，建议排在 M1 之后。

### 路线 D：维持现状，仅运维

**范围：** 不做 R3/R4 实现；保持 R2b 默认 v1；只处理 DSH 升级/安全/故障。  
**预算：** 0 当前投入；触发时另批。  
**适用：** 当前本地使用稳定、无发布/合规/升级触发。  
**代价：** CMP-02/03/05 与 G3 继续开放；R4 清理与无障碍缺口保留；后续做 R3 时仍要重新评估。

### 路线 E：全量 R3/R4（暂不推荐）

**预算：** 生成链路径 32–52 人日；适配层路径 30–49 人日。  
**前置：** 先定 R3-1 路径、R4 支持矩阵/CI、M1 回退去留；R2b 默认迁移另批。  
**判断：** 只有在负责人明确“现在就要追求 G3/G4 全合规并可交付/发布”时才选；当前没有该触发。

## 5. 延后项的触发条件

| 延后项 | 重新审视的触发条件 |
| --- | --- |
| R3-2 去 DOM | DSH 0.4.x 升级出现 DOM 相关回归；或决定优先做升级韧性；或 R3-M1 完成后作为下一小步 |
| R3-1 Remote | 选择“规范合规”目标，或需要统一控制面；若选生成链需接受协议源码工作区登记与版本同步；若选适配层需先写豁免 ADR |
| R3-6 文件端口 | 有数据安全/合规需求，或 DSH 策略/接口变更使当前 `node:fs` 路径不可接受；实施前先做 M4 设计评审 |
| R3c/R3-3/R3-8 | 大文件维护成本成为实际瓶颈，或 R3 功能改动完成后再做；不单独作为合规前置 |
| R4-2 M1 删除 | 负责人决定是否继续保留“测试/旧假 ctx 的 M1 回退”；真实 profile 中 `inject` 已含 `storageDomain`，缺服务时插件不会进入 `apply`。删除前仍需迁移默认 `verify-probe2` 等测试 |
| R4-3 CI/命令 | 需要交接、持续集成或外部验收；先确认 CI 平台与 DSH/Chrome 可运行性 |
| R4-5 无障碍/兼容 | 需要对外交付/验收，或 R3-2 完成后统一实测；先定 D3-4 支持矩阵哪些是硬验收 |
| R2b 生产启用 | 需要真实 profile 默认 v2；先出备份、迁移预检、回滚/降级与演练方案并单独获批 |

## 6. 待负责人选择

- **A（推荐）：** 只批准 R3-M1（R3-5 + R3-4），3–4 人日、硬上限 4；完成后停下重新评估。
- **B：** 批准 R3-M1，并同意 M1 完成后按路线 B 评估 R3-2（仍分两次批准）。
- **C：** 先做 R4 主体（不推荐在 R3 前；需同时定 M1 回退与兼容矩阵）。
- **D：** 维持现状，仅运维。
- **E：** 启动全量 R3/R4（不推荐；需先定路径与支持矩阵）。

**没有负责人明确选择前，不启动 R3/R4 实现。** R2b 生产启用继续单独审批；R3-M1 即使获批，也只在隔离/离线门禁范围内改动，不迁移真实 profile、不发布 npm。

## 7. 关键依据位置

- [15 号评估 §7：准备包后的复核与重估](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/15-r3-r4-next-iteration-assessment.md>)
- [R3-M0 总报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/r3-m0/README.md>)
- [R4-Prep 证据索引](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/r4-prep/README.md>)
- [死代码清单 v1](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/dead-code-inventory.md>)
- [06 号整改计划 R3/R4 段](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/06-remediation-iteration-plan.md>)
- 代码抽查：`CHANGE_LIMITS` 重复于 `packages/dsh-workbench/client-m2.js`、`packages/dsh-workbench/lib/m6-writeback.js`（`WRITEBACK_LIMITS`）、`packages/dsh-review-workbench/src/protocol.mjs`、`packages/dsh-review-workbench/src/review-shell-core.js`、`packages/dsh-review-workbench/review-assets/review-shell.js`；修订号校验见 `packages/workbench-core/revision.js`（8–64 位）与 `packages/dsh-workbench/client-m2.js`、`packages/dsh-review-workbench/src/protocol.mjs`（恰好 64 位）；资产注册符号见 `packages/dsh-workbench/lib/m2-server.js` 与 `packages/dsh-review-workbench/index.js`；`inject` 声明见 `packages/dsh-workbench/index.js:24`。
