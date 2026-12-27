# ADR-003 / R0-5 研究输入：CMP-02/03/05/07 的 DSH 官方 API 映射与迁移路径

| 项 | 内容 |
| --- | --- |
| 状态 | **已由 G0 采纳（2026-12-27）**：ADR-003（D3）已接受；本文件为 R0 研究输入，保留签字前证据与建议，**不表示任何迁移已实施** |
| 任务 | R0-5（WI-410）；父任务 R0（WI-407） |
| 基线 | 仓库 HEAD `51a452a`（`test(m6h): refresh host fusion and anchor evidence`），2026-12-27；安装的 DSH 为 **0.4.0-rc.1** |
| 依据 | 安装包 `app.asar` 内 `dsh/node_modules/@deepseek-ai/*` 的官方 README/源码（下称“安装包源码”）；仓库 [DSH 规范矩阵](../../../audit-20261227/05-dsh-conformance-matrix.md)、[整改计划](../../../audit-20261227/06-remediation-iteration-plan.md) §R0-5/R2-4/R3；R0-6 [storage-fs-budget.md](./storage-fs-budget.md) 的 D4 草稿 |
| 写入边界 | 仅新增本文件；未改运行时、测试、profile、registry、浏览器或真实数据 |

**读法。** 本文用三种标记区分证据：**[源码核实]** 指本轮在安装包 0.4.0-rc.1 的 README/类型/实现中查到，未在插件里运行；**[R3 PoC]** 指必须在新版本隔离环境中实际装载验证，当前**不能**当作已支持；**[建议]** 指交 ADR 签字的设计选择。DSH 为预发布版本，下列 API 形状以该安装包为准，签名和包的导入路径在 R3 必须重新核对。

---

## 0. 结论：四项的“官方接口 / 兼容层 / 阻断”三选一

| 项 | 官方接口是否可用 | 当前判定 | 迁移边界与前置 |
| --- | --- | --- | --- |
| CMP-02 手写 Fetch 控制面 | 生成的 Remote method / 显式 Remote stream 均存在；`ctx.remote.<namespace>.<method>` 消费生成的 service face | **官方接口可用；当前不合规。R0 不做直接迁移，R3-1 入口受外部包生成链阻断，先做 PoC** | 13 条控制动作可列出目标方法；生成器要求 DSH monorepo 形状，而本仓库没有根 `tsconfig.host.json`/`tsconfig.client.json`，客户端还是 `window.__ModuleLoader__` 纯 JS。PoC 未过前不得声称接入合规；若不过，走“唯一兼容适配层 + 豁免 ADR”，见 §2.5 |
| CMP-03 宿主 DOM 作业务 API | 主题、语言、输入动作、会话窗口均有公开接口；**没有公开的宿主输入框列宽/行几何接口** | **主体可迁移；列宽需求应删除，不改找私有选择器** | 用 `useTheme`/tokens、locale、`inputActions`、`session` 事件窗口取代主题、输入框、对话流 DOM 与整页观察器；R3-2 实施 |
| CMP-05 绕过 `ctx.fs` | `ctx.fs` 读写、窗口读、监听、版本守卫与策略围栏均存在；**没有二进制流接口** | **官方接口可用；R2 接口准备、R3-6/7 迁移** | 官方 Host 路径已找到：`ctx.sessions.get(sessionId)` 得到活跃 Session，`ctx.sandboxPolicy.resolve({session})` 得逐调用策略，传给 `writeBytes`。须 PoC 验证注入与各执行模式。`ctx.fs` 负责用户文件；`$DSH_HOME` 内 CAS/history 采用 D4 明示的内部适配器，不混入生产回退 |
| CMP-07 手写 Storage schema | `defineDomain` + `domainTable` + zod 4.6.6 存在 | **官方接口可用；R2-4 实施，R0 不改** | 当前已通过 `ctx.storageDomain.open()` 使用官方后端，但 spec 是手写 `.parse` 鸭子类型，未用 zod/`defineDomain`，仍是 D-02 偏离。与 D4 的 v2/per-record/大对象外置一起做；不要把领域升级与 Remote 迁移绑成一次变更 |

**兼容声明基线（D3 需签）：**

- `engines.node`: **建议与宿主对齐为 `^24.22.3 || >=26.13.1`**（Lead 复核：安装包 `@deepseek-ai/dsh` 0.4.0-rc.1 的 engines.node 即此范围；R0 研究脚本用 Node 24.14.1 只是基线环境，不应据此声明低于宿主下限的 Node 受支持）。`engines.dsh`: 建议 **`>=0.4.0-rc.1 <0.5.0`**，把当前实测的 0.4.0-rc.1 写为下界；**只声明“已验证 0.4.0-rc.1”，不声称 0.4 全系列兼容**，每升级一个宿主版本重跑 §6 的接入验收。
- `engines.dsh` 是安装/profile 启动的兼容性判据：官方发布指南、升级指南和安装包内 `incompatible-version` 实现均表明，存在 `engines.dsh` 时由它决定是否拒绝；缺少时才回退检查 `@deepseek-ai/dsh*` peer 范围。空/非法/`workspace:` 范围会被拒绝或视为不匹配；缺声明且无 DSH peer 的包不会因版本被拒（这也是当前三包的现状）。它仍不能代替真实装载测试与所需服务探测。
- 运行时需要的官方 DSH 包作为 **peer** 并在支持矩阵中写精确基线；第三方库（如 zod）作为普通依赖。**不能**把 `app.asar` 内部的 `node_modules` 路径当插件可解析依赖，也不能随插件复制宿主的官方包实例。外部包的模块解析、生成器和运行时是否共用单一实例，全部列入 R3 PoC。
- **不发布 npm**：[源码核实] 三个包均 `private: true`，`@local/*` 名不是公开发布身份；本阶段保持本地组合交付。如未来需要发布，另立决定，需换非 `@local` 名、确认工作区闭包/打包清单、license/readme、peer 与 engines，再做干净目录安装验收。**不能只删 `private` 就宣称可发布**。

---

## 1. 当前基线与证据范围

[源码核实] 当前工作台客户端把控制面、主题、输入区和对话流都当作 HTTP 或宿主 DOM：

| 现状 | 位置 |
| --- | --- |
| 13 条 Host Fetch 路由；客户端 `WB_ROUTES` 只列 11 条，写回另拼路径 | [index.js:268-289](../../../../packages/dsh-workbench/index.js#L268-L289)、[client-m2.js:19-30](../../../../packages/dsh-workbench/client-m2.js#L19-L30)、[client-m2.js:766](../../../../packages/dsh-workbench/client-m2.js#L766)、[client-m2.js:819](../../../../packages/dsh-workbench/client-m2.js#L819) |
| 原生 `node:fs`、自有 watch；未注入 `fs`/`sandboxPolicy` | [index.js:24](../../../../packages/dsh-workbench/index.js#L24)、[m2-manager.js:5](../../../../packages/dsh-workbench/lib/m2-manager.js#L5) |
| 手写 `M2_DOMAIN_SPEC`/`.parse` | [m2-manager.js:181-190](../../../../packages/dsh-workbench/lib/m2-manager.js#L181-L190) |
| 主题读 `body` 属性；输入框列宽用几何猜；对话流读 `[data-chat-flow-kind]`；整页 `MutationObserver` | [client-m2.js:514-557](../../../../packages/dsh-workbench/client-m2.js#L514-L557)、[client-m2.js:860-1030](../../../../packages/dsh-workbench/client-m2.js#L860-L1030) |

R0 的边界仍是研究与 ADR 输入；所有“迁移后”以下都用将来时。D4 已经核实的能力（Storage per-record、bootstrap 限制、`ctx.fs` 无二进制流、watch 仅直接子项、内部 Node 适配器）本文不重复论证，只给接入 API 与路线。

---

## 2. CMP-02：Remote method / Remote stream 映射

### 2.1 官方契约

[源码核实] 安装包 `@deepseek-ai/dsh-typert-protocol`：

- Host 服务继承 `TypertRemoteService`，构造时 `super(ctx, serviceKey, options?)` 同时注册 Cordis 服务和 Gateway namespace。
- 公开方法用标准装饰器 `@Remote`（或 `@Remote('name')`）标记；流方法用 `@Remote({ mode: 'stream' })`。流方法签名为 `(request, signal) => AsyncIterable<T>`，取消由 `signal` 传入。
- 生成的 Client face 是 `ctx.remote.<namespace>.<method>`。以官方 `session` 命名空间核实：**unary 返回 `RemoteResult<T>`**（先判断 `ok`，再取 `value`，失败取 `error`）；**stream 直接给 `AsyncIterable<Frame>`**，错误在迭代时抛出。重连、去重、gap 处理属于协议与调用方，不能把 stream 当“永不丢帧”的轮询替代品。
- 官方 `SessionController.follow` 是现成范例：请求带游标，首次给完整快照，后续给连续增量；调用方只在窗口内拼接。工作台应仿照此形状，而不是让客户端自己反复拉全量状态。

### 2.2 13 条路由的逐项目标（R3-1 合同表）

会话身份统一放请求体（客户端只能从当前 slot 的 `sessionId` 取得；不得信任客户端可自由指定的 `cwd`）。资源级 `artifactId`、`revision`、`receipt`、`baseRevision`、`edits` 等保持现有校验与大小界限；类型由同一份契约生成，不复制两份接口。

| 当前路由/动作 | 目标 Remote API | 形态 | 迁移要点 |
| --- | --- | --- | --- |
| `GET state?session` | `workbench.state({sessionId})` → `WorkbenchState` | unary | 用于首帧、重连修复、非流消费方；不要与 watch 争当两个真源 |
| 状态轮询/自动打开监听 | `workbench.watch({sessionId})` → `WorkbenchStateFrame` | **stream** | 首帧为快照；后续为带单调序号的增量；重连后先重新取 `state` 再续流。现有 250 ms/700 ms/1000 ms 轮询删除 |
| `POST entry` | `workbench.presentEntry({sessionId, path, title?})` | unary | 不自动打开，不绕回原路由；路径检查仍在 Host |
| `POST select` | `workbench.select({sessionId, artifactId?, ...})` | unary | 相同操作仍单点串行 |
| `POST target/inserted` | `workbench.markTargetInserted({sessionId, artifactId, receipt, ...})` | unary | `receipt` 过期/错配返回类型化错误，不能重放成功 |
| `POST target/clear` | `workbench.clearTarget({sessionId, receipt})` | unary | 同回执守卫 |
| `POST open/ack` | `workbench.ackOpen({sessionId, seq})` | unary | `seq` 不得超前；流与打开反馈独立 |
| `POST applied` | `workbench.markApplied({sessionId, artifactId, revision})` | unary | 只接受当前 revision，晚到消息不复活旧成果 |
| `POST activate` | `workbench.activate({sessionId, artifactId})` | unary | 当前成果切换；切走时保留草稿保护语义 |
| `POST remove` | `workbench.remove({sessionId, artifactId})` | unary | 移除当前成果的确认仍由 UI 完成；冲突返回类型化失败 |
| `POST retry` | `workbench.retry({sessionId})` | unary | 存储/服务故障重试；不把失败域当空域 |
| `POST repair` | `workbench.repair({sessionId})` | unary | 要显式用户确认；与 `invalidRecords:'backup-and-skip'` 对应，见 §5.4 |
| `POST writeback/apply` | `workbench.applyWriteback({sessionId, artifactId, baseRevision, edits, noteId?})` | unary | **保留 `baseRevision` 服务器 CAS、版本守卫和审计**；不得为迁 Remote 放宽 |
| `POST writeback/undo` | `workbench.undoWriteback({sessionId, artifactId, writebackId})` | unary | 撤销仍受策略与版本约束；失败保留现状，不可报成功 |

其他不迁 Remote 的流量：HTML/预览文件读取、范围响应、下载是真实文件面，保留**精确** Fetch 路由（单文件/限定资格，不恢复整目录授权），但响应体改由 §4 的文件端口提供。资源文件控制面（如有）仍走 Remote。

### 2.3 可直接改造的 Host 形状（示意，非已实现代码）

```ts
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

// 请求/结果/错误码由同一份协议模块导出；这里省略 import。
export class WorkbenchRemote extends TypertRemoteService {
  static inject = ['workbenchService'] // 以下对象名均为 R3 新建边界

  constructor(ctx: any) {
    super(ctx, 'workbenchRemote', { namespace: 'workbench' })
  }

  @Remote('state')
  state(req: StateRequest, signal: AbortSignal): Promise<StateSnapshot> {
    return this.ctx.workbenchService.state(req, signal)
  }

  @Remote({ mode: 'stream' })
  watch(req: SessionRequest, signal: AbortSignal): AsyncIterable<StateFrame> {
    // 首帧 snapshot；之后只发带序号增量；订阅/退订随 signal 与消费者生命周期。
    return this.ctx.workbenchService.watch(req, signal)
  }

  @Remote('applyWriteback')
  async applyWriteback(req: ApplyRequest, signal: AbortSignal): Promise<ApplyResult> {
    const result = await this.ctx.workbenchService.applyWriteback(req, signal)
    if (result.ok) return result.value
    throw mapWorkbenchError(result.error) // 不能静默返回部分成功
  }
}
```

注意：

- 现有 manager 是 `apply` 闭包里的普通对象。R3 要把它提升为经 `ctx.plugin()`/服务提供的对象或由工厂显式注入；不要在装饰器类里直接引用导入时的模块单例。卸载时订阅、watcher、timer 一并释放。
- 流资源归属要在官方 Gateway 的引用/释放语义下验证，尤其是最后一张 tab 关闭后仍在运行的写回。流不负责长期事务；长事务由 Host 操作对象拥有，不属于 stream cancellation 释放的副作用。
- 错误不要吞成 `{ok:false}` 的字符串：用 `RemoteError` + 模块声明合并扩展 code/details（官方 `RemoteErrorDetailsMap` 支持），把 `staleRevision`/`invalidReceipt`/`storageUnavailable` 等保持可判别；UI 仍显示当前可见失败，不自动重试破坏性动作。

### 2.4 生成器与外部单包：必须先过的 PoC

[源码核实] `@Remote`/`TypertRemoteService` 的生成器按 DSH monorepo 的 `tsconfig.host.json`、`tsconfig.client.json` 与 `packages/` 结构发现 Host/Client 面；本仓库根目录没有这些文件，只有 `packages/*` 的纯 JS/最小 `package.json`（没有根 tsconfig，也没有官方生成器依赖）。因此“装上 `@deepseek-ai/dsh-typert-protocol` 就能把当前仓库直接生成”是**未经证实的**，R0 不做直接迁移。

[建议][R3 PoC] 先做一个最小、可回滚的探针（独立分支/临时副本，不改现有协议）：

1. 在隔离 workspace 中按生成器要求准备 host/client 配置与最小服务，声明**一个** namespace、一个 unary `state`、一个 stream `watch`；用官方生成命令生成 Host 注入表/Client face/类型。
2. 以本插件实际的安装方式装载（本地路径/私有包均可），通过真正的 Gateway 客户端调用：首帧、订阅更新、取消/关闭、断连重连、旧 revision 错误、无权限/非 owner 访问。确认客户端可用生成 face 而非手写 HTTP。
3. 验证卸载/重载：流被关闭、监听退订、生成模块热重载不叠加旧闭包。验证打包闭包：生成产物、协议模块和运行时依赖都在包内，不依赖仓库兄弟目录或 `app.asar` 私有路径。
4. 记录生成器版本、命令、产物路径与 SHA-256；PASS 才进入 §2.5 的 R3-1；任一项 FAIL，D3 决定是否向 DSH 上游提生成器/外部包支持需求，或者批准临时的“单一兼容适配层”豁免。**不允许默默保留 13 条散落 Fetch 并称已迁移。**

### 2.5 分阶段可执行路线

| 阶段 | 动作 | 退出条件 |
| --- | --- | --- |
| R0（本文件） | 固定 13 条动作、映射与阻断；不迁代码 | D3 签 API/兼容矩阵；R3-1 入口任务建立 |
| R3-1a PoC | §2.4 最小 unary + stream；在真实装载下验证 | 生成/装载/取消/卸载/打包全过；否则出阻断结论/豁免 ADR |
| R3-1b 契约 | 把动作定义、请求/结果/错误码抽成单一协议模块；Host manager 作为服务注入；错误映射表落测试 | 不改变业务行为，旧 13 条路由暂留但委托同一服务 |
| R3-1c Host | 注册 Remote；状态变更通知改事件流；保留 `baseRevision` CAS、单写者、可见失败 | 并行验证：旧客户端与 Remote 服务读同一状态，无第二写者 |
| R3-1d Client | 改用 `ctx.remote.workbench.*`；轮询换 watch；写回从客户端调用生成方法；更新错误 UI | 客户端硬编码 `/api/...` 仅剩真实文件面；断连/取消/旧 revision/卸载测试过 |
| R3-1e 收尾 | 删除不再使用的控制 Fetch 路由、`WB_ROUTES` 控制路径和重复常量 | 自查无受保护路由被绕过；若保留兼容适配层，**只有一处**，有开关、测试、退出计划与豁免 ADR |

---

## 3. CMP-03：宿主 DOM 依赖的官方替代

### 3.1 对照表（含不可替代项）

| 当前用途 | 官方接口 [源码核实] | 迁移做法 [建议] | 结果 |
| --- | --- | --- | --- |
| 读 `body[data-ds-dark-theme]` 并观察 class/属性（[client-m2.js:514-530](../../../../packages/dsh-workbench/client-m2.js#L514-L530)） | `useTheme(selector)` 是标准 Slot prop；明暗只判 `active.colorScheme`，不判 `preference`/theme id；apply 层可用 inject `theme` 服务；颜色读 `--dsw-*` token | 组件用 `useTheme(s => s.active.colorScheme) === 'dark'`；样式优先 CSS token；需要给自有 iframe 传主题时只传解析后的明暗/所需 token，不回读宿主 DOM | 删除主题 DOM 观察器与 body 属性 |
| 量宿主输入框列宽（[client-m2.js:533-557](../../../../packages/dsh-workbench/client-m2.js#L533-L557)） | **无官方列宽/换行几何接口**；`inputActions` 是行为接口，不承诺像素几何 | **删除这一需求**：批注/回执文本在插件自己的容器内按实际宽度排版（`ch`/CSS 或自测），不再为对齐宿主编辑器的软换行猜列宽；若产品硬需求是“与宿主输入框逐行对齐”，应作为上游能力需求，不在插件里猜选择器 | 没有可用的官方替代，但原实现是表现层启发式；删依赖后无需替代 |
| 将批注插入主输入框 | `inputActions.captureInsertion()` 得带 draft revision 的 `TokenSpan`；写入方法是 **`insertText(text, span)`**，成功才保留其后的编辑/引用 chips；`setDraft` 整稿替换会清 chips；`submit()` 是提交，当前产品不自动提交 | 每次插入现取 span；仅返回 `true` 才继续；返回 `false` 必须保留用户的新编辑并显示“草稿已变化，未插入”，不得重试到强行覆盖。只在用户明确选择“替换草稿”时才用 `setDraft` | 不再查询/定位宿主 textarea/contenteditable；仍为人工发送 |
| 判定“批注批次是否已发送” | `SessionBinding.eventSource` 是 `ObservableSnapshot<SessionEventWindow>`，有 `getSnapshot()`/`subscribe()`；入口 `entries` 区分 `event` 与 `transient`，真实用户事件为 `user/message`；生命周期还可用 Session snapshot 的 `running` | 在 session-scope slot 内通过注入的 `sessions.binding(sessionId)` 取 binding，订阅事件窗口。只以持久 `user/message` 判定用户已提交；不把 UI 本地 echo 当提交。保留 M6f 的“输入框只放自然语言，不加内部批次标记”，用归一化正文/开头/批注片段匹配；若同名文本可能对应两条提交，宁可不自动归属并提示，不按 DOM 顺序猜 | 删除读取 `[data-chat-flow-kind]`；仍不回读宿主对话 DOM |
| 发现 AI 回包、抽取批注回执、判定错误 | 同一事件窗口中有结构化 `assistant/message` 与 `turn/end`；`transient` 仅实时片段，不能拿来落状态；`useSession` 提供 `running` | 在匹配到的用户事件之后、下一个 turn 边界内收集**持久**的 `assistant/message`，沿用 `parseReplyItems` 纯解析；收到 `turn/end` 才最终定稿/判错。忽略 `transient` 的流式拼接，避免重复或半截回执。事件负载字段以安装包的 `SessionEventMap` 类型为准，不在本文件猜字段名 | 删除整页 `MutationObserver`、DOM 文本读取与 `reply` 节点查找 |
| 语言与常量中文 | locale 插件：`ctx.locale.register(ns, {zh, en, ...})`、`ctx.locale.bind(ns)`，Slot 可注入 `t`；组件在挂载时声明/注册；`locale` 命名空间注册后运行时切换无需重挂载 | 为工作台建词典与 `LocaleNamespaceMap` 声明，Slot 注册声明对应 locale；每次渲染调用 `t('key')`，不要缓存首帧标签。翻译只翻 UI 文案，保留协议 key、错误码、命令和 API 字段名 | 删除硬编码 `lang:"zh-CN"` 与散落中文 |

`SessionEventWindow` 的条目形状是 `{type:'event', event}` 或 `{type:'transient', event}`；`revision` 单调增长，`change` 精确描述 append/prepend/replace/settle。**不要**把 `getSnapshot().entries` 当完整历史：它有 `hasMore`，窗口可能只是最近一段。加载前/重载后若历史不完整，状态修复必须经官方历史读取或 Host 的权威状态，不可根据半段历史推断“已回复/未回复”。

### 3.2 官方事件同步的接入骨架

以下展示取事件与订阅的公共形状，以及如何保持业务串行；`onWindow` 中批次匹配/解析是纯函数，R3-2 将其从 DOM 版本迁过来并加类型测试。

```ts
// sessions 为客户端 apply 注入的 Session 服务；slot 是 session-scope，
// 其生命周期已保留该 Session，所以这里不 bare retain，也不自行制造第二份 Session 生命周期。
function useSessionEvents(sessions: ClientSessions, sessionId: string, onWindow: (w: SessionEventWindow) => void) {
  React.useEffect(() => {
    const binding = sessions.binding(sessionId)
    if (!binding) {
      // 不能用轮询/DOM 猜状态；显示可见的“会话未就绪/已关闭”，等待 slot 重新挂载
      return undefined
    }
    const consume = () => onWindow(binding.eventSource.getSnapshot())
    consume()
    return binding.eventSource.subscribe(consume)
  }, [sessions, sessionId, onWindow])
}

function onWorkbenchWindow(window: SessionEventWindow) {
  for (const entry of window.entries) {
    if (entry.type !== 'event') continue // 忽略 transient 流式片段
    switch (entry.event.type) {
      case 'user/message': { /* 先用持久用户事件匹配当前批次；不加隐蔽批次标记 */ break }
      case 'assistant/message': { /* 只在已匹配的用户 turn 内收集持久回复并解析 */ break }
      case 'turn/end': { /* 以 turn 身份/seq 收束；失败回执才标 error-ai */ break }
    }
  }
}
```

非 session-scope 的组件若需自行持有会话，必须走官方 `sessions.retain/using`，并在 `SessionReferenceSourceMap` 中声明自己的来源；`binding()` 本身不延长生命周期。事件订阅、解析器与异步写回的回调都用 effect/scope 清理，不允许像现状那样模块级常驻（CMP-06 的观察器/定时器问题一并消失）。

### 3.3 保留与删除清单

**保留（作为业务契约的一部分，而不是 DOM 兼容层）：**

- 用户可在发送前修改/删除已插入文字：`insertText` 返回 false 即停，不自动覆写；不自动提交（当前 M6e 产品语义）。
- 无内部批次标记；人工发送后的归属依据正文与批注内容匹配。可观测的歧义要显示出来，不凭“页面里有一条看起来像的消息”持久化成已发送。
- 批注壳内自己的 iframe/文档选择器、批注高亮、评审 UI 的几何测量属于插件私有 DOM，可继续使用；禁止的是读宿主 DOM 当 API。
- 现有 `parseReplyItems`/`baseRevision` 校验、可见失败与幂等限制保留，只把输入源从 DOM 换成官方事件。

**删除（R3-2 验收时逐项确认）：**

- `body[data-ds-dark-theme]`/class 观察和 `readHostTheme`；
- `textarea, [contenteditable="true"], [role="textbox"]` 及列宽/字体计算（直接删除换行对齐需求）；
- `[data-chat-flow-kind]`、`innerText` 解析、DOM `turn-error` 查找；
- 对 `document.body` 的整页 `MutationObserver`、250/700/1000 ms 轮询；
- 硬编码语言与依赖语言的缓存文本。

**验收的独特之处：** 除正常路径外，用“隐藏/改名宿主 DOM 属性、删除对话 DOM 节点”的隔离页跑同一条自动化路径仍应通过（因为它不该触碰它们）；并用同一会话两条相同正文的提交验证歧义不会错误落状态。仅测试“当前 DOM 选择器还能命中”不算通过。

---

## 4. CMP-05：用户文件走 `ctx.fs`，内部数据走明示的内部适配器

### 4.1 官方能力与限制（D4 口径，接入位置已核实）

[源码核实] `ctx.fs`（`FileSystem` 服务）包含：

- `resolve(path, {cwd?, signal?}) -> Promise<FsTarget>`、`stat(target, signal?) -> Promise<FsInfo | undefined>`、`readBytes(target, signal, maxBytes)`、`readByteRange(target, {offset,length}, signal?)`、`writeBytes(target, bytes, expected?, signal?, sandboxPolicy?)`、`watch(target, changed, signal)`（resolve 一个**异步** close 函数）、`writeText`、`editText` 等。
- 写入守卫是 `{kind:'createIfAbsent'}` 或 `{kind:'replaceIfVersion', version}`；`version` 来自 `FsInfo.version`，是提供方的不透明令牌，插件不能自己拼或跨 provider 复用。
- **没有二进制流读取 API**；有文本 `streamText`，不可拿它替代产物字节。大文件用有界 `readBytes`（D4 阈值 ≤ 32 MiB 单文件）和 `readByteRange` 分窗给 HTTP（≤ 256 KiB/窗）。
- `watch` 只报告一个文件或目录的**直接子项**；没有递归 watch。provider 不支持时直接拒绝，需显式 `watch-unavailable`，不能改用 Node `watch` 偷偷实现。
- `fs-sandbox` 只对传入的 `sandboxPolicy` 的写入施加围栏；读取不经 fence；省略策略等价“未围栏”，这不是默认安全。插件的 cwd/入口包含、拒绝 symlink 逃逸等检查仍必须保留，不能以调用 `ctx.fs` 为由删除。

### 4.2 写入策略的官方通路（回答 D4 §2.4 的待确认项）

[源码核实] 官方 Controller 用 `ctx.sessions.get(sessionId)` 取得**活跃的 Session 实例**并与 `agent.session` 做身份比较；`dsh-sandbox-policy` 文档给出 `resolve({ session, mode?, parent? })` 的入口。于是 R3 的生产写入路径为：

```ts
const session = ctx.sessions.get(sessionId) // 只返回活跃实例；冷/已卸载 = undefined
if (!session) throw new PolicyUnavailableError(sessionId) // 不写、不改用 Node、不降级为无策略
const policy = ctx.sandboxPolicy.resolve({ session }) // 不自行传更高 mode；遵循会话当前策略
const target = await ctx.fs.resolve(canonicalPath, { signal })
const before = await ctx.fs.stat(target, signal)
// 读取/测量阶段照常做 cwd、真实路径、入口文件等检查……
const written = await ctx.fs.writeBytes(
  target,
  bytes,
  { kind: 'replaceIfVersion', version: before.version },
  signal,
  policy,
)
```

[建议][R3 PoC] 该返回值/策略是否覆盖请求所在执行主机、后台会话及 `registerWritableRoot` 的会话授权，必须在真实 `dsh-base`/Web/Desktop 组合中验证；如果某些受支持 profile 没有注入 `fs`/`sandboxPolicy`/`sessions` 或执行主机不支持 `ctx.fs`，插件在 `inject` 中显式缺失并报可见“文件/策略服务不可用”，**不得回退 Node 直写或把策略设为宽模式**。若某 profile 需兼容模式，另立 ADR 的显式开关和测试，不能默认。允许写入但仍须保留插件自己的路径边界检查，不能只靠 `before.version` 检查权限。

### 4.3 `UserFsPort` 的 R3 适配器

在 R2 先定义业务可依赖的端口（D4 §3.5 已给出操作面，此处只补官方调用对应），业务模块不得直接导入 `node:fs`：

| 端口动作 | 官方调用 | 必做守卫 |
| --- | --- | --- |
| 解析/身份/信息 | `resolve`、`realpath`（若需要）、`stat` | cwd 真实路径包含；拒绝越界与 symlink 逃逸；入口文件资格检查 |
| 有界读取 | `readBytes(target, signal, maxBytes)` | 传入硬上界；`FS_TOO_LARGE` 映射为可见资源过大，不先读后截断 |
| 预览/下载分窗 | `readByteRange` + `stat.size` | 内容哈希/版本按完整快照校验；HTTP 响应设置长度并正确取消 |
| 监听 | 按目录 `watch`，共享引用计数，最后一个使用者释放 | 只监听直接子项；close 必须 await；不支持则可见降级/失败；回调只标失效，读取交给测量任务 |
| 写回/撤销 | `writeBytes(..., replaceIfVersion, signal, resolve({session}))` | 读到的 version 与原文哈希、baseRevision 同验；拒绝/版本冲突不重试覆盖；写入成功与元数据持久化的事务顺序按 D4 |
| 历史/快照内容 | 用户文件来源走同一 `ctx.fs` 读取端口；写入内部安全边界后按 D4 归 CAS | 历史不再直接 `mkdir/writeFile`；缓存/原件路径都在内部适配器的固定根与校验下 |

**生产与测试的边界：** `CtxFsPort` 是所有**用户文件**的生产后端；`$DSH_HOME/side-workbench/**` 的 CAS、history manifest、journal、迁移标记、备份和写者租约由 D4 建议的 `InternalNodeAdapter` 负责（临时文件 + fsync + rename + 目录 fsync，固定根、拒逃逸）。后者是经 D4 批准的独立持久化边界，不是 `ctx.fs` 不可用时的静默回退。测试可用内存或临时目录 adapter，不得装入生产组合。

### 4.4 R2/R3 步骤

1. **R2**：抽出 `UserFsPort` 与 `InternalNodeAdapter` 两个端口，去掉 manager/history 散落的路径推导和直接 fs 调用；先接测试 adapter（含 fake 计数，可证“超预算不整读”），保持现行行为。**
2. **R3-6**：实现 `CtxFsPort`，Host `inject` 加 `fs`、`sandboxPolicy`、`sessions`（若尚未有 `sessions`），只对用户文件生产路径接线；`node:fs` 只留在 `InternalNodeAdapter`。删除 M2 自有 `watch`/`fs.watch` 与 Node 读 / 写回直达路径。
3. **R3-7**：HTTP 预览/下载改为 `readByteRange` 分窗；历史快照内容的持久化契约按 D4 §3.6 完成（manifest 不可变、blob 校验/GC），不得仍在插件内全走 Node 读取用户成果。
4. **验收（D3 衔接 D4/D5）：** 在 `workspace-write` 允许时写回成功；在 `read-only` 或越界时 manager 在**任何磁盘写入之前**失败且不调用 Node 写；缺服务/无活跃 Session 时可见失败；stale version 不覆盖；watch 不支持时显式报错；取消/关闭后的 HTTP 读取和 watch 不留 active references；symlink/cwd 逃逸用例通过。仅 mock `ctx.fs` 不算，须在真实 DSH 组合中跑。

---

## 5. CMP-07：用 zod + `defineDomain` 声明 Storage 领域

### 5.1 官方形状

[源码核实] `@deepseek-ai/dsh-storage-domain` 0.4.0-rc.1 导出 `defineDomain`、`domainTable`；其 `zod` 版本为 **4.6.6**。`defineDomain` 在模块加载时校验名称、版本、表名等并固定类型；官方消费方式是 `ctx.storageDomain.open(domainDeclaration)`，读取同步、写入先持久再通知。当前手写 spec 虽然形状看起来兼容，但没有加载期校验和类型推断，是 D-02 的“部分符合”。

[R2-4][建议] 领域声明示例（与 D4 §3.3 的 v2 模型一致；正式 schema 由 R2-4 从现有 validator 逐字段编译并做旧数据测试，本示例不假装完成全部业务验证）：

```ts
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

// 由 R2-4 的 schema 模块提供；每个 schema 必须覆盖现有 validateSessionRecord /
// validateWorkbenchRecord 的字段与不变量，并用 z.looseObject 保留未知字段，
// 不因“迁移 schema”悄悄丢用户尚未识别的字段。带 beforeBytes 的 v1 workbench
// 与只带 before:{sha256,size} 的 v2 workbench 用 z.union 承接，直到迁移完成。
import { sessionV1, sessionV2, workbenchV1, workbenchV2 } from './domain-schemas.js'

const sessionSchema = z.union([sessionV1, sessionV2])
const workbenchSchema = z.union([workbenchV1, workbenchV2])

export const sideWorkbenchDomainV2 = defineDomain({
  name: 'side_workbench',
  version: 2,
  compatibleVersions: [1],
  layout: 'per-record',
  tables: {
    sessions: domainTable(sessionSchema),
    workbenches: domainTable(workbenchSchema),
  },
})

// “移除损坏记录并重试”只能由显式用户动作打开；不能成为默认 open。
export const sideWorkbenchRepairDomainV2 = defineDomain({
  ...sideWorkbenchDomainV2,
  invalidRecords: 'backup-and-skip',
})
```

要点：

- `defineDomain` 的 spec 是唯一真源：`ctx.storageDomain.open(sideWorkbenchDomainV2)`，不要再同时构造一套手写 `M2_DOMAIN_SPEC` 和 `.parse`。若官方 `open` 对 spec 还有对象身份/冻结要求，R2-4 以 0.4.0-rc.1 类型和实测为准，不靠 spreading 猜测实现细节。
- v2 的 `version`、`layout`、空 `global`/新表与 D4 的 bootstrap 约束一致：**不要提前创建任何表目录**。bootstrap 只搬原值、不会升级记录内容；`schemaVersion` 与 `beforeBytes` 的改写由插件迁移器完成，当前 schema 必须接受 v1/v2 混合窗口。若需修复路径，用独立声明把 `invalidRecords` 隔离，不能给权威读取默认打开。
- zod schema 对未知字段默认会 strip；现 validator 是结构校验并保留原对象。业务迁移要在能接受新字段/回滚的窗口保留未知字段（用 `z.looseObject`），仅对新合同内需要拒绝未知键的子对象显式 `.strict()`；这会作为兼容性测试用例，而不是想当然。
- `D4` 已确认 per-record 的坏记录/缺记录在普通读取中可能表现为缺席，且官方 bootstrap 对表 key 没有保护性校验。迁移必须预检 key、逐条比对迁移前后计数/哈希，失败不创建 v2 目录、不改 v1 文件；这与 CMP-07 的 schema 契约同属 R2-4 验收。
- 记录写入走单个 `domain.table('sessions'|'workbenches').put(key, record)`，不整表重建；写回原文/快照大字节按 D4 外置到 CAS，JSON 只保留 `sha256/size` 引用。Storage Domain 本身**没有跨进程单写者所有权**，不能把“改用官方 schema”当并发保证；写者租约按 D4。

### 5.2 迁移步骤

1. **R2-4a**：固定 v1 schema 的完整语义测试（承载现 validator 全用例），把 zod 定义放进共享包；`defineDomain` 在加载期校验；坏的领域名/版本/schema 通过加载测试。
2. **R2-4b**：实现 v2 声明、`compatibleVersions:[1]`、`compatibleVersions` 混合记录 schema、迁移器（只改记录不改布局）、预检和回滚。用合成夹具覆盖正常/旧格式混合/坏记录/缺表/重名 key/版本不符；此时不迁 Remote、不接 `ctx.fs`。
3. **R2-4c**：显式 repair 走单独 `invalidRecords:'backup-and-skip'` 入口，用户确认与备份可追溯；普通 open 绝不 backup-and-skip。迁移后的元数据不含 base64 原文。
4. **R3 后续**：Host 业务改读 v2 领域；客户端仅通过 Controller/Remote 看到状态，不接触存储 spec。CMP-07 不依赖 CMP-02 才能完成；不要把两者捆成一个不可回滚的发布。

---

## 6. 共同验收与回滚（交 ADR-003、R3 计划）

**本轮已核实。** 上述官方 API 名称、服务注入名、`ctx.fs` 签名、`defineDomain` 形状、没有二进制 stream、watch 直接子项、Remote unary/stream 返回约定、生成器 monorepo 前提、Node 24 与 engines 只作声明。**未做**真实装载、生成器运行、策略围栏、跨版本兼容或外部包解析验证；本文不含任何“已修复/已迁移”的结论。

**R3 进入条件（顺序依赖）：**

1. D3 签 ADR-003（每项官方接口/兼容层/阻断三选一、兼容声明与浏览器范围、是否发布 npm），R3-1 只做 §2.4 PoC；PoC FAIL 时先决定上游/豁免，不暗留旧实现。
2. 浏览器基线：安装包文档没有给出最小 Chromium 版本号；官方只说明部分 conversation/composer 毛玻璃效果**仅在 Chromium 验证**、WebKit 未验证。因此不自造数值最低版本，**工程验收矩阵至少为发行版 Chromium 中的 DSH 真实页面**；Safari/Firefox 不列为已支持，若纳入需单独签矩阵。R3 至少验证主题切换、中文/英文切换、输入插入冲突、事件回包、iframe 通信、卸载重载；证据保留宿主版本、OS、浏览器版本、构建 SHA。
3. 迁移不改变现有安全与数据不变量：`baseRevision` `^rv-[0-9a-f]{64}$`、receipt/seq 防重放、写回先持久并校验、失败可见、不自动重发、不绕过 cwd/符号链接边界。改用官方接口不能成为放宽旧检查的理由。
4. 每个阶段有回滚：R3-1 保留旧路由直到 Remote 客户端验收；R2-4 v2 保留 v1 文件和备份，迁移失败不创建 v2 目录；CMP-05 端口先双适配器测试，再切生产，内部 Node 适配器不删。回滚路径与清理脚本都过合成夹具。

**跨报告签项（D3 已于 2026-12-27 全部批准；以 ADR-003 为准）：**

- D3-1：签 §0 的 `engines`/peer/Node 24/不发布 npm 基线；是否同意预发布范围的保守声明。
- D3-2：同意 CMP-03 的**删除宿主输入框列宽对齐需求**；若产品认为不可删，转为向 DSH 提上游能力需求（不批准 DOM 猜测）。
- D3-3：签 CMP-05 以 `ctx.sessions.get` → `ctx.sandboxPolicy.resolve({session})` → `ctx.fs.writeBytes` 为生产路径，以及“缺策略即可见失败、无 Node 回退”。
- D3-4：同意浏览器验收最低矩阵为发行版 Chromium 中的真实 DSH；不承诺 Safari/Firefox。
- D3-5：同意 R3-1 PoC 是 CMP-02 的唯一入口；如果生成器不支持当前单包形态，先形成阻断结论/上游需求，**不把 13 条路由改写成另一套 Fetch 适配就宣称完成**。
- D3-6：与 D4 对齐 CMP-07 v2 及 CAS/内部 Node 适配器边界；若 D4 的 schema 细节与本文件示例身份/冻结要求冲突，以实测官方 0.4.0-rc.1 和 D4 图为准后回填 ADR-003。

---

## 附录：本轮关键官方依据索引（安装包相对路径）

| 主题 | 安装包内位置（`@deepseek-ai/`） |
| --- | --- |
| Remote service / decorator / 返回 | `dsh-typert-protocol/src/index.ts`；`dsh-api-session-controller/src/index.ts`（`follow` 与 `@Remote` 真实用法）、`src/client/transport.ts`（unary/stream 消费）；`dsh-tool-typert` 生成器文档与 `tsconfig.*` 要求 |
| Slots / 注入 / 主题 / 语言 / 输入 / 会话 | `dsh-client-ui-slots/src/client/*`；`dsh-client-ui-theme/README.zh.md`；`dsh-client-ui-locale/README.zh.md`；`dsh-client-ui-input/src/*` 的 `InputActions`；`dsh-api-session-controller/src/client/contract/*` 与 `dsh-client-store` 的 `ObservableSnapshot` |
| FS 与沙箱 | `dsh-fs/src/index.ts`、`src/types.ts`；`dsh-sandbox-policy/README.zh.md`；`dsh-fs-sandbox`、`dsh-fs-local`；`dsh-storage-domain` |
| Storage 领域 | `dsh-storage-domain/src/spec.ts`、`src/index.ts`、`README.zh.md`；其 `package.json` 的 `zod: 4.6.6` |
| 清单/兼容/发布 | `dsh-util-package-manifest` 的类型与 `README.zh.md`；本仓库三个插件 `package.json`；[storage-fs-budget.md](./storage-fs-budget.md) §2.3–§3.6 |
