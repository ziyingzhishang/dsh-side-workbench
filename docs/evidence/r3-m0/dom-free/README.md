# R3-M0 无 DOM PoC：第三方 client 插件标准 props / eventSource / inputActions

- 结论：**通过**。第三方（非官方、非工作区）client 插件在 DSH 0.4.0-rc.1 上可以合法挂载，并通过**标准 props 与公开 `ctx` 服务**完成会话输入、事件订阅、主题与语言切换；主路径断言 **15/15 × 2 场景** 通过。
- 准入判断：R3-2 的"阅读 transcript / 驱动输入 / 读取主题与文案"三条通道都有**可运行的非 DOM 公开接口**，不必再依赖 transcript DOM。M0 不需要追加验证。
- 证据时间：2026-12-28T08:19Z（两次干净运行）；隔离 profile 与临时 home 运行后已删除（`tempRunRootRemoved: true`），未触碰真实 `~/.dsh` 与仓库生产代码。
- 受测版本：DSH `0.4.0-rc.1`（`dsh`、`dsh-client-ui-conversation`、`dsh-client-ui-theme`、`dsh-client-locale`、`dsh-client-ui-session`、`dsh-client-ui-slots` 均同版本，读自安装包 `app.asar`）。
- 环境：macOS；headless Chrome + CDP；DSH Web profile，`DSH_HOME` 指向临时目录，插件以 profile 依赖 + bundle 声明方式安装。

## 1. 范围与隔离

- 只写本证据目录（`docs/evidence/r3-m0/dom-free/`）与临时目录 `$TMPDIR/dsh-r3m0-*`；不修改仓库源码、不写真实 `~/.dsh`。
- 探针插件 `@local/dsh-r3m0-probe` 通过 `file:`/`link:` 安装进临时 profile 的 `node_modules`，并在 profile 的 `package.json` `dsh.profile.bundles` 中声明；`cordis.patch.yml` 只声明一个 `sidebar.right.pane.tab` 扩展。
- 探针本身不读取 DOM、不点击界面。它只用标准 props 与 `ctx` 服务；驱动脚本用 CDP 读取探针在 `window.__R3M0__` 上暴露的诊断，并通过公开的 `inputActions`/`theme`/`locale` 驱动界面（页面级文本读取仅保存在 `pageSnippet`，不参与任何断言）。
- 假 LLM 场景：临时 profile 通过 `cordis.patch.yml` 把 `llm-deepseek.baseURL` 指向本机回环 HTTP 服务，并设置一次性假 `DEEPSEEK_API_KEY`；服务只返回一段最小的 Anthropic Messages SSE 文本。它**只用于驱动官方客户端的成功事件路径**，不代表真实模型行为，也不证明工具调用/多轮语义。
- 无凭据场景：不设置 `DEEPSEEK_API_KEY`，用于观测失败 turn 在事件流中的形状。

## 2. 探针与驱动

| 文件 | 作用 |
| --- | --- |
| [probe-plugin/package.json](probe-plugin/package.json) | 第三方 client 插件声明：`dsh.client` + bundle 入口 |
| [probe-plugin/index.js](probe-plugin/index.js) | Host 侧空插件（`apply` 为空） |
| [probe-plugin/cordis.patch.yml](probe-plugin/cordis.patch.yml) | 引入探针 bundle |
| [probe-plugin/client.js](probe-plugin/client.js) | 浏览器侧探针：注册 tab 组件，读取标准 props，写入 `window.__R3M0__` 诊断，提供动作 |
| [run-poc.mjs](run-poc.mjs) | 驱动：建临时 home/profile/workspace → 启 DSH Web → 启 headless Chrome → 等探针挂载 → 执行动作与断言 → 写证据 → 清理 |
| [out/fake-provider/run.log](out/fake-provider/run.log) | 假 provider 场景原始输出（15 PASS） |
| [out/fake-provider/result.json](out/fake-provider/result.json) | 假 provider 场景结构化结果（checks、交互快照、订阅窗口） |
| [out/no-credential/run.log](out/no-credential/run.log) | 无凭据场景原始输出（15 PASS） |
| [out/no-credential/result.json](out/no-credential/result.json) | 无凭据场景结构化结果 |
| [out/fake-provider/08-final.json](out/fake-provider/08-final.json) / [out/no-credential/08-final.json](out/no-credential/08-final.json) | 页面诊断最终快照（含探针收到的完整订阅窗口 tail） |

探针注入的服务：`slots`、`sidebarRightTabs`、`sidebarRight`、`sessions`、`theme`、`locale`；tab 组件所在 slot 为 session 作用域（`sidebar.right.pane.tab`），并在注册时声明 `locale: 'r3m0'` 与中英文字典。

## 3. 运行时结果

两次运行各 15 项断言全部通过。关键快照（假 provider 场景，session `session-31f0553d-c025-4e7b-a194-21cc011363be`）：

| 断言 | 观测结果 |
| --- | --- |
| P-01 插件挂载 | 探针 tab 组件挂载，`window.__R3M0__` 就绪 |
| P-02 eventSource | `ctx.sessions.binding(sessionId)` 返回 `eventSource`，`getSnapshot`/`subscribe` 均为 function |
| P-03 useTheme 初值 | `useTheme(s => s.active.colorScheme)` = `light` |
| P-04 `t` | `t('probe')` = `探针文案-中文` |
| P-05 inputActions | 暴露 `captureInsertion`/`insertText`/`setDraft`/`persistDraft`/`insertQuote`/`addAttachments`/`removeAttachment`/`pruneAttachments`/`submit` |
| P-06 会话 hooks | `useSession`、`useConversation`、`useInput` 均为 function |
| P-07 captureInsertion | 返回 `{start, end, draftRev}`（当时 `draftRev=1`） |
| P-08 insertText(fresh) | 返回 `true`，draft 变为 `alpha BETA` |
| P-09 insertText(stale) | 用户随后编辑为 `user edited later` 后，旧 span 返回 `false`，用户内容未被覆盖 |
| P-10/P-11 主题 | `setTheme('dark')` → `useTheme` 重渲染为 `dark`；`setTheme('light')` → 回 `light` |
| P-12/P-13 语言 | `setLocale('en')` → `t('probe')=probe-copy-en`；`setLocale('zh')` → 恢复中文 |
| P-14 eventSource 订阅 | 一次 submit 后收到 24 次窗口更新（`revision` 2→25），`change` 为 `append` ×23 + `settle-assistant` ×1 |
| P-15 无 DOM 读 user/message | 通过 `eventSource` 窗口 tail 直接观察到 `event:user/message` 等持久事件 |

最终窗口（假 provider）：`revision=25`、`entryCount=21`、`hasMore=false`。事件类型计数：

```
turn/start, environment/change, step/start, system/message,
user/message ×4, request/header, request/context,
session/title ×2, session/title-llm-request,
assistant/message, step/end, turn/end
+ transient:assistant/live-chunk（不在 durable 计数中）
```

无凭据场景：`revision=19`、`entryCount=20`、`hasMore=false`；没有 `assistant/message`，改为 `assistant/attempt`；`turn/end` 的 `reason.kind='error'`、`error.code='MISSING_CREDENTIAL'`。

## 4. 对 R3-2 已证实的消费约束

1. **读 transcript 用 `eventSource` 的 `entries`（或增量 `change`），不要只读 `tail`。** 探针脚本的 `snapshot.tail` 只是诊断脚本为了方便做的派生切片；真实契约是 `SessionEventWindow.entries: SessionEventLikeEntry[]`。
2. **必须区分 durable 与 transient 条目。** 条目为 `{type:'event', event}` 或 `{type:'transient', event:'assistant/live-chunk'}`。transient 只用于展示流式增量，不是历史事实；一次成功回复中观察到 5 条 transient live-chunk，随后 `assistant/message` 写入 durable，再用 `change.kind='settle-assistant'` 原子替换该 attempt 的 transient 行。
3. **`change` 有四种：`replace` / `prepend` / `append` / `settle-assistant`。** R3-2 的增量投影必须处理 `settle-assistant`（带 `attemptId` 与被替换的 durable 条目），否则会出现重复或残留的流式气泡；`hasMore` 仍参与历史加载判断。
4. **一次用户提交会出现 4 条 `user/message`。** 实测序列号 9–12：
   - seq 9：`source.kind='user'`，带 `rpcId`；
   - seq 10：`source.kind='runtime-context'`；
   - seq 11：`source.kind='skill-catalog'`；
   - seq 12：`source.kind='time-context'`。
   R3-2 若把 `user/message` 一律当作用户输入，会多渲染三条系统注入。筛选条件应为 `source.kind === 'user'`（或按 `rpcId` 关联本次提交）。这与 R3-2 既有归因结论一致，并在事件层再次确认。
5. **成功回复的 durable 形状**（`assistant/message`）：`data = {turn, step, message, usage, stream}`；`message = {role:'assistant', id, content:[{type:'text', text}], source:{kind:'model', provider, model, replayState}}`；`usage` 为 `{inputTokens, outputTokens, totalTokens}`；`stream` 为该次尝试的 chunk 记录。渲染文本应取 `message.content`（按 block 类型处理），不要依赖 DOM 的 markdown/代码块结构。
6. **失败 turn 没有 `assistant/message`。** 无凭据时观察到持久事件 `assistant/attempt` 与 `turn/end.reason={kind:'error', error:{code,message}}`，过程中还有 1 条 transient live-chunk。R3-2 不能假设"有 turn/end 就有 assistant/message"，错误提示应读取 `turn/end` 的 error（或会话快照里的 `lastAgentError`），而不是解析页面文本。
7. **输入沿用 `inputActions` 的 guard。** `captureInsertion()` 返回 `{start,end,draftRev}`；`insertText(text, span)` 在 `phase` 为 frozen、编辑器已 dispose 或 `span.draftRev !== 当前 rev` 时返回 `false`。实测用户编辑后旧 span 返回 `false` 且不覆盖内容——调用方必须把它当"插入被拒绝"处理并重新 capture，而不是假定插入成功。`setDraft` 与 `submit` 实测可驱动完整 turn（`submit` 入队后 draft 清空、`sessionRunning` 回到 `false`）。
8. **主题与语言有更新钩子。** `useTheme(selector)` 读取当前 `ThemeSnapshot`（`active.colorScheme` 区分明暗；不要用 `preference` 或 theme id 判断）；`t(key)` 来自注册了 `locale` 命名空间的字典，`setLocale` 后组件会重渲染。探针实际观察到 `setTheme`/`setLocale` 后的重渲染与文案切换。
9. **`ctx.sessions.binding(sessionId)` 是借用，不延长会话生命周期。** 绑定可能为 `undefined`；R3-2 若依赖它订阅，需要确保会话已有其他持有者（或改用 retain API 自行持有），并在绑定变为 `undefined` 时重建订阅。

## 5. 未验证 / 限制

- 假 provider 只覆盖**纯文本成功路径**与无凭据失败路径；未覆盖 `tool_use`、多 block/多轮、reasoning block、图像或文件附件、拒绝/超限停止。因此本证据不宣称这些流在 eventSource 中的具体形状。
- 未在真实远端 DeepSeek API 上跑真实回合（无需也不应在本次 PoC 使用真实凭据）。R3-2 若涉及工具调用渲染，应另用受控 fake provider 增加 `tool_use` SSE 场景，或沿用既有已归档证据。
- 本次探针 client bundle 是手写的 `window.__ModuleLoader__.load(...)` 注册 shim（与 DSH 构建产物同形），不是经过 tsdown 构建的真实 npm 包；这证明"外部 profile 插件 + 标准 props"路径合法，但不替代正式发布时的打包/版本兼容测试。
- 仅 macOS + 安装版 0.4.0-rc.1；未验证其他平台或升级后的 API 兼容性（公共契约版本随 DSH 发布，升级时需重跑本脚本）。
- 主题切换测试直接调用了 `ctx.theme.setTheme`，验证的是 prop 响应，不验证 Settings 面板的持久化/`prefers-color-scheme` 逻辑（该部分有各自包测试覆盖）。

## 6. 复现

```bash
cd docs/evidence/r3-m0/dom-free

# 1) 假 provider 成功路径（15/15）
R3M0_FAKE_LLM=1 R3M0_OUT="$PWD/out/fake-provider" node run-poc.mjs

# 2) 无凭据失败路径（15/15）
R3M0_OUT="$PWD/out/no-credential" node run-poc.mjs
```

依赖：macOS 已安装 `/Applications/DeepSeek Harness.app`（0.4.0-rc.1）与 `/Applications/Google Chrome.app`；脚本自带 fake LLM（回环随机端口）。每次运行生成新的 `DSH_HOME` 与随机端口，结束后删除临时目录；`KEEP=1`（参数 `--keep`）可保留现场。`R3M0_OUT` 未设置时写到本目录 `out/`。若应用安装路径不同，用 `DSH_APP_BIN` 覆盖。

> 说明：`run-poc.mjs` 的 `--keep` 分支与 `DSH_APP_BIN` 仅用于排障；本次归档的 `out/` 来自默认清理路径（`tempRunRootRemoved=true`）。

## 7. 静态契约依据（安装包 0.4.0-rc.1 源码）

- **标准 props 定义**：`@deepseek-ai/dsh-client-ui-conversation/src/client/contract/slots.ts:456-469` 定义 `SessionStandardProps`（`useConversation`、`useInput`、`inputActions`）；同文件 `GlobalStandardProps` 及 theme/slots 包的全局标准 props 声明 `useTheme`。
- **会话 props 的发布**：`@deepseek-ai/dsh-client-ui-conversation/src/client/apply.ts:307-322` 通过 `ctx.uiSession.provide({hooks:['conversation','input'], props:['inputActions'], ...})` 提供。
- **inputActions 的 guard**：`@deepseek-ai/dsh-client-ui-conversation/src/client/input/facade.ts:174-188`（`captureInsertion` 返回 `{...caretSpan(), draftRev: this.rev}`；`insertText` 检查 `frozen(phase) || disposed`、`draftRev` 不匹配后返回 `false`）；`TokenSpan` 定义在 `@deepseek-ai/dsh-client-input-trigger/src/types.ts:14-18`。
- **eventSource 契约**：`@deepseek-ai/dsh-api-session-controller/src/client/contract/events.ts:1-112`（`SessionEventLikeEntry`、`SessionEventChange` 四种 kind、`SessionEventSource = ObservableSnapshot<SessionEventWindow>`；transient 定义与 `settle-assistant` 语义）；`binding(id)` 在 `.../contract/sessions.ts:183`；实现于 `.../sessions/service.ts:570,638`。
- **主题读取约定**：`@deepseek-ai/dsh-client-ui-theme/README.md:28`（`useTheme(selector)` 全局标准 prop；读它需注入 `theme`；按 `active.colorScheme` 分支）。
- **语言注册与 `t`**：`@deepseek-ai/dsh-client-locale/README.md:40`（`ctx.locale.register(ns, {zh,en,...})`、`t` seat）；实跑验证了 slot 注册声明 `locale` 命名空间后标准 prop `t` 可用。
- **外部 client 插件装载约定**：`@deepseek-ai/dsh-client-modules/README.md` "Declaring a client plugin"（`package.json` 的 `dsh.client`、`./client` bundle、Host 以 `/plugins` 提供 bundle）；本 PoC 走 profile bundle 声明而非 DevTools 注入。
