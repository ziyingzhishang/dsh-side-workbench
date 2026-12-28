# R3-M0 准入 PoC 总报告（方案 A 准备包）

- **日期：** 2026-12-28
- **范围：** 方案 A 已批准的 R3-M0 三项准入 PoC；R4-Prep 另有 [证据索引](../r4-prep/README.md)
- **环境：** macOS arm64，已安装 DSH **0.4.0-rc.1**，Node **v24.14.1**，headless Google Chrome
- **结论：** 三项 PoC 均取得可复现的通过结果；Remote 生成链为**带协议工作区源码前提的 PASS**（见 §2.1），不是“第三方单包零配置”通过。R3-1 方向仍待负责人在全量 R3/R4 开工前确认；本次不实施生产迁移。
- **边界：** 所有 PoC 均使用隔离 `DSH_HOME`/临时工作区/随机端口，不触碰真实 `~/.dsh` 与桌面 profile；未改生产源码、未删 M1/探针、未改 R2b 默认 v1 门槛、未迁移真实数据、未提交/推送。通过 PoC 不等于关闭 CMP-02/03/05 或 G3。

## 1. 结果总览

| PoC | 结论 | 关键实测 | 证据 |
| --- | --- | --- | --- |
| Remote 生成链（Typert unary + stream） | **PASS（有前提）**：`verdict: "PASS"`，12/12 断言 | 单包 `@local/typert-poc` 生成 `poc/state` 与 `poc/watch`；真实浏览器经 DSH Web Gateway 完成 HTTP 一元调用与 WebSocket 流式调用；console error 0 | [README](remote/README.md)、[result.json](remote/out/result.json) |
| `ctx.fs` + `sandboxPolicy` 写入/策略/监听 | **PASS**：探针 42/42 + 独立 oracle 4/4 | 真实活跃 Session 下解析策略、条件写、过期版本拒绝、越界/符号链接写拒绝、只读策略拒绝且零落盘、watch 直接子项与释放 | [README](fs/README.md)、[result.json](fs/out/result.json) |
| 事件/输入/主题/语言去 DOM | **PASS**：假 provider 与无凭据两场景各 15/15 | `eventSource` 持久/瞬态事件、`inputActions` 插入守卫、`useTheme`、locale `t()` 均在无宿主 DOM 依赖的探针中工作 | [README](dom-free/README.md)、[fake-provider/result.json](dom-free/out/fake-provider/result.json)、[no-credential/result.json](dom-free/out/no-credential/result.json) |

## 2. 关键发现与 R3 设计输入

### 2.1 Remote 生成链：可行，但不是零配置

- 已安装的 DSH `0.4.0-rc.1` 内**没有** Typert 生成器包；PoC 从 npm 安装锁定版本的 `@deepseek-ai/dsh-typert-generator@0.4.0-rc.1` 后运行成功（`npm ci` 依赖锁见 [poc-workspace/package-lock.json](remote/poc-workspace/package-lock.json)）。
- 生成器有硬前提：**`@deepseek-ai/dsh-typert-protocol@0.4.0-rc.1` 必须作为工作区包参与分析**。只在 `node_modules` 安装发布包时，`generate()` 报 `publishes Remote artifacts but has no Remote methods`。PoC 将未修改的协议源码副本登记为工作区包并加入根 `tsconfig.host.json` 后才生成成功。
- 因此 R3-1 必须在两条路径中明确选择：  
  1. **生成链**：把协议源码工作区登记/版本同步纳入 R3-1 交付，按生成物迁移；或  
  2. **唯一适配层 + 豁免 ADR**：不承担协议源码 vendoring 与升级同步成本。  
  在本报告完成时，尚未由负责人选定；不得把“已生成”当成“生产 13 条路由已迁移”。
- Client 挂载顺序：`package.json` 的 `dsh.client.inject` 声明 `@deepseek-ai/dsh-api-remotes`；Client 插件 `inject = ['remote']`，`ctx.remote.$mount(TYPERT_REMOTE)` 后通过 `ctx.inject(['remote:poc'])` 取命名空间服务。生成 remote 是**默认导出** `TYPERT_REMOTE`，不是命名导出。
- 线路：一元走 `POST /api/<namespace>/<method>`；流式走 WebSocket `/api/remote.mux` 的 `open`/`item`/`end` 帧。Client bundle 必须保持 `zod` 由宿主 ModuleLoader 解析（PoC 用 `--external:zod`），不能重复打进 bundle。
- 本次**未验证**：uplink 流、错误帧、取消/提前 dispose、背压/重连、多流并发、鉴权失败、跨版本兼容、真实桌面 profile 的升级/卸载、正式发布打包与签名。这些需在 R3-1 实现验收中补齐。

### 2.2 `ctx.fs` + `sandboxPolicy`：写围栏有效，读需自行校验

- **每次 mutation 必须显式传会话级 `sandboxPolicy`**。实测 `read-only` 会话下省略 `writeBytes` 第 5 参数仍成功，因为底层回退到部署默认策略；生产写入必须先 `ctx.sessions.get(sessionId)` fail-closed，再用 `ctx.sandboxPolicy.resolve({ session })`，无活跃 Session 不调用 fs。
- 条件写：`replaceIfVersion` 正确版本成功；过期版本以 `FS_STALE_VERSION` 失败且不覆盖；`createIfAbsent` 命中已存在文件返回 **`FS_NOT_OBSERVED`**，不是 `FS_ALREADY_EXISTS`；越界/策略拒绝返回 `FS_SANDBOX_DENIED`；超大读取返回 `FS_TOO_LARGE`。错误映射需覆盖这些码。
- 写围栏对越界写、越界新建、工作区内 symlink 指向工作区外的写入均有效且哨兵零落盘；但**读取不在写围栏内**，经符号链接读取工作区外文件成功（源码注释也明确 reads pass through）。浏览、diff、下载等读端点必须自行 canonicalize 并校验工作区包含性。
- macOS 路径比较用 canonical 形式（`/var` → `/private/var`）；PoC 首次失败是测试路径比较未 canonicalize，不是产品缺陷。
- `ctx.fs` **没有二进制流 API**：只有有界 `readBytes`、`readByteRange`、文本 `streamText`；`writeBytes` 精确保留 NUL/CRLF/0xFF，不规范化字节。
- `watch` 只报告直接子项，不递归；一次操作可能多次回调，通知后应重新 `stat/read`；`await close()` 后无残留回调。目录 watch 测试中未报告孙级变化。
- 未逐一断言 `editText`/`patchText`/`deleteFile`/`moveFile`，也未验证 Linux/Windows、多会话并发与生产路由。

### 2.3 去 DOM：公开接口可用，需正确处理事件语义

- 第三方 client 插件以 profile bundle 挂载并只用标准 props + `ctx` 服务即可工作；两次场景均无宿主 DOM 读取参与断言，不需要真实 API key。假 provider 覆盖纯文本成功路径，无凭据场景覆盖失败 turn。
- **transcript 读 `eventSource` 的 `entries`**，不是 DOM。durable 与 transient 必须分开：`assistant/live-chunk` 是瞬态展示；回复落盘后 `change.kind='settle-assistant'` 移除/替换该 attempt 的 transient 行。`change` 有 `replace | prepend | append | settle-assistant` 四种。
- **一次提交产生 4 条 `user/message`**：1 条 `source.kind='user'`（带 `rpcId`），另 3 条为 `runtime-context`、`skill-catalog`、`time-context`。R3-2 必须按 `source.kind === 'user'` 或 `rpcId` 归因，否则会多渲染三条系统注入。
- 成功回复的 `assistant/message.data.message.content[]` 含文本 block；失败 turn **没有** `assistant/message`，错误在 `turn/end.data.reason.error`（如 `MISSING_CREDENTIAL`）。
- `inputActions.captureInsertion()` 返回 `{start,end,draftRev}`；用户编辑后旧 span 的 `insertText` 返回 `false` 且不覆盖用户内容，调用方必须视为冲突并重新 capture。`setDraft`/`submit` 可驱动完整 turn（draft 清空、`sessionRunning` 回 false）。
- `useTheme(s => s.active.colorScheme)` 随 `setTheme` 重渲染；slot 声明 `locale` 命名空间后 `t()` 随 `setLocale` 切换。`ctx.sessions.binding(sessionId)` 是借用，可能返回 `undefined`，不延长会话生命周期。
- 未覆盖 `tool_use`、多 block/多轮、reasoning、附件、refusal；探针 client 是手写 ModuleLoader shim，不是正式 npm 构建包；仅 macOS + DSH 0.4.0-rc.1。

### 2.4 R0 包名引用修订

R0 文档中的以下包名在安装包内不存在，按 R3-M0 实际源码/实测更正：

| 领域 | R0 旧引用 | 安装包 0.4.0-rc.1 实际 |
| --- | --- | --- |
| 输入 / 会话标准 props | `dsh-client-ui-input` | `@deepseek-ai/dsh-client-ui-conversation`（`SessionStandardProps`、`inputActions`、`useConversation`/`useInput`） |
| 主题 | 对应 UI 包 | `@deepseek-ai/dsh-client-ui-theme`（`useTheme(selector)`） |
| 语言 | `dsh-client-ui-locale` | `@deepseek-ai/dsh-client-locale`（`ctx.locale.register`、`t`） |
| 会话事件窗口 | `dsh-api-session-controller/client` | `@deepseek-ai/dsh-api-session-controller`（`SessionEventSource`、`binding`） |
| Slots | `dsh-client-ui-slots` | `@deepseek-ai/dsh-client-ui-slots` |

[ADR-003](../../adr/ADR-003-dsh-integration.md) 已追加复核记录并更正官方依据包名；R0 研究/证据文件保留为历史原文，不回改旧证据。R3-2 的设计以本表与 [dom-free/README.md](dom-free/README.md) §7 的实际契约为准。

## 3. 门禁与重估

- **R3-M0 门禁：** 三项 PoC 均通过，满足“已运行验证”的准入要求；但 Remote 生成链的 `PASS` 以协议工作区源码为前提，R3-1 的路径选择是**全量 R3/R4 开工前的待决项**。
- **不关闭任何 CMP/P1/P2 项：** CMP-02/03/05、G3 仍需生产实现与验收；R4-Prep 只交付清单/元数据/索引，R4-2/R4-3/R4-5/R4-7 未做。
- **预算重估：** M0 结果不支持下调原估算。按 [15 号评估](../../audit-20261227/15-r3-r4-next-iteration-assessment.md) 分项：M0–M5 规范偏离闭环 **15–24 人日**（Remote 生成链通过）/ **13–21 人日**（唯一适配层+豁免）；R3c 结构拆分 **5–8 人日**；R4 **12–20 人日**。合计：生成链路径 **32–52 人日**，适配层路径 **30–49 人日**。原文摘要的“27–44 人日”未计入 R3c 的 5–8 人日，已在本报告与 15 号文末复核中更正；采用生成链时，协议源码工作区登记与版本同步成本计入 R3-1 的 4–6 人日，不另加成。
- **R4-Prep：** 三包新增 README/LICENSE，pack 仅增加文档条目；M1 回退/探针文件仍在 workbench 包内，未确认可立即删除的纯死代码；R4-2 前置决策（是否保留无 `storageDomain` 的 M1 回退）与 R4-3 未做。详见 [R4-Prep 证据索引](../r4-prep/README.md) 与 [死代码清单](../../dead-code-inventory.md)。

## 4. 下一步（待负责人）

1. 审阅 R3-M0 三项证据与 R4-Prep 产物；确认是否将准备包本地提交（当前未提交、未推送）。
2. 决定全量 R3/R4 是否开工；若开工，先定 R3-1 路径：生成链（纳入协议源码工作区登记与版本同步）或唯一适配层+豁免 ADR。
3. 保持 R2b 默认 v1、真实 profile 不迁移，直到单独批准备份/回滚与迁移窗口；R4-2 删除前先决定 M1 回退去留。

## 5. 复现入口

```bash
# 在仓库根执行；均使用隔离临时目录
node docs/evidence/r3-m0/remote/run-poc.mjs
node docs/evidence/r3-m0/fs/run-poc.mjs
# DOM PoC 见 dom-free/README.md「复现」：假 provider 与无凭据两场景
```

证据目录：[remote](remote/)、[fs](fs/)、[dom-free](dom-free/)；R4-Prep：[r4-prep](../r4-prep/)。
