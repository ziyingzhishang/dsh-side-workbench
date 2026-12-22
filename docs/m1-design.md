# M1 正式共享案台：设计冻结

- 状态：设计已按用户 2026-12-22「批准按此计划推进」冻结；三条探针的真机结论不替代 M1 整体验收。
- 目标：一份真实 HTML 成果副本，连续 5 轮「AI 呈报 → 用户指认 → 引用进输入框 → 用户手动发送 → AI 正常改源文件 → 案台自动更新」。不离开 DSH、不复制路径或截图、不手动刷新。
- 不做：M2 的跨重启恢复/稳定 origin/完整隔离；多制品的实际渲染适配（只在模型留共同信封）；自动发送；隐藏注入；自动改文件；版本对比、多条批注；后台采集。

## 1. 宿主能力结论（文档与安装包源码核验）

| 能力 | 公开接口 | M1 用法 | 边界 |
|---|---|---|---|
| 按会话注册工具 | `ctx.tools.register(defineTool({...}))`；`exec.agent.session.id` / `.header.cwd` | `workbench_present`、`workbench_context` 都从 `exec.agent.session` 取会话，不接受客户端传入的 session 作为授权 | 自动工具暴露仍要走真实模型调用验收 |
| 按会话动态上下文 | `ctx.systemPrompt.context({ name, order, required, interpolate, text })`；`AssembleContext.session` | 仅在该会话已有成果时返回短能力提示；不把选区或页面正文塞进系统提示 | 文本变化会在下一次组装进入模型历史；真机验证不串会话 |
| AI 呈报后自动打开/聚焦右侧栏 | `ctx.sidebarRight.mounted.getSnapshot()`；`ctx.sidebarRight.openTab(kind)`；`sidebarRightTabs.register({ kind, title, guide })` | 客户端轮询当前屏幕上会话的 `openSeq`，只给该会话调 `openTab('workbench')`，成功后 ack | 不操作宿主 DOM、不伪造点击；后台会话不抢焦点；失败只记录不冒充成功 |
| 注入下一句 | 正式页面 `SessionStandardProps.inputActions`（探针 3 已真机通过） | `insertQuote`（失败才降级一次 `insertText`）→ `markInserted`；不调用任何发送接口 | 引用之后由用户自己补要求并手动发送 |
| 宿主本地路由 | `ctx.connection.fetch.register({ path, methods, requestBody, fetch })` 精确路由；Carrier 只允许 owner peer | 状态/选取/插入/ack 五个 JSON 路由，均 `no-store` | 路由不接任意文件路径；只接收会话 id 和已由 Host 生成的 cap/回执 |
| 输入中/草稿保护 | 无独立宿主输入状态 API；用标准浏览器 DOM 读取 `document.activeElement` 的文本与 `input/keydown/composition` | 活动可编辑元素里有非空草稿，或最近 800ms 刚输入，或正在选区，或用户按下暂停：挂起更新；恢复后应用 | 不枚举宿主组件内部 state，不改输入框；真机 5 轮验证 5/5 不丢草稿 |

来源：安装包内 `docs/subsystems/system-prompt.zh.md`、`tools.zh.md`、`sidebar-right.zh.md`、`cookbook/adding-a-tool.zh.md`，以及 `dsh-client-ui-sidebar-right/src/client/service.ts`、`dsh-tools` 用法。上述均需在真机验收中复核，不把静态依据当运行证据。

## 2. 组件与数据流

```
AI 工具 (Host)
  workbench_present ──► WorkbenchManager ──► WorkbenchStore(session)
                         │ 校验 cwd/realpath/静态资源边界        ▲
                         │ 监听成果目录、稳定后算修订           │ 状态/选取/插入/ack
                         ▼                                      │
                  WorkbenchServer (127.0.0.1 随机端口)        DSH 页面
                    /w/<cap>/shell.html ◄── iframe ── M1Body(sessionId, inputActions)
                         └─ /w/<cap>/artifact/entry ── 同源    │
                              selection postMessage ───────────┘
                                                                  │ insertQuote
                                                                  ▼
                                                         DSH 当前可见输入框
                                                                  │ 用户手动发送
                                                                  ▼
                                                    workbench_context(receipt)
```

`@local/html-live-preview` 与三条探针原样保留。新增 `packages/workbench-core`（纯状态，无 DSH/DOM/fs 依赖）和 `@local/dsh-workbench` 的 M1 模块；M1 是第四个正式右侧栏页 `kind = workbench`，不替换探针。

## 3. 状态与不变量

每会话一份内存记录：

- `artifact`：`id`、`title`、`entryName`、`revision`、`presentSeq`、`revisionChangedAt`。`cap`、绝对路径只在 Host 内部，不进入模型/UI 状态 JSON。
- `target`：`receipt`（`WB-` + 8 位十六进制）、`kind`（`element|text`）、`selector`、`tag`、`label`、`excerpt`、`revision`、`createdAt`、`insertedAt`、`stale`。
- `update`：`firstSignalAt`、`stableAt`、`appliedAt`（客户端回报后）。
- `openSeq` / `ackedOpenSeq`：呈报递增请求，客户端成功打开或聚焦后 ack。
- `seq`：状态每次变化递增，客户端只用于轮询去重。

规则：

1. 同一会话只保留一个当前成果；新 `present` 换路径就吊销旧 cap、取消旧 target。同路径重复呈报保留当前修订，但递增 `openSeq` 以聚焦。
2. 修订由 Host 在源码写入稳定后生成（`rv-` + 内容摘要/代次摘要）。**任何修订变化都将当时旧 target 标为 `stale`**；旧回执不能当作当前指认。用户重新选取会替换 target。
3. `markInserted` 只接受与当前 target 回执相同的请求；过期/被替换的插入回报不改状态。
4. 读取/稳定失败保留上一版画面与上一修订，只显示非阻断错误；空文件/读取错误不算新修订。
5. 选区进入 Host 前由客户端清洗并限长；仍由 Host 再做长度、形状、修订校验。页面文字是数据，不是指令。引用文本明确声明。
6. 会话状态只在内存；DSH 重启后不恢复。`present` 前页面显示空态。

## 4. 对客户端冻结的 Host 接口

所有 JSON 均为同源相对 `/api/dsh-workbench/m1/...`，`cache-control: no-store`，请求体限 16KiB。错误返回 `{ok:false,error:{code,message}}`，HTTP 400/404/409/413/503。

| 方法 | 路径 | 请求 | 成功返回 |
|---|---|---|---|
| GET | `/state?session=<id>` | 当前会话 id | `{ok:true,state}`；无成果时 `state=null` |
| POST | `/select` | `{sessionId, revision, kind, selector, tag?, label?, excerpt?}` | `{ok:true,target,citation}`；修订过期 409 `STALE_REVISION` |
| POST | `/target/inserted` | `{sessionId, receipt}` | `{ok:true,target}`；不是当前回执 409 `TARGET_NOT_CURRENT` |
| POST | `/target/clear` | `{sessionId, receipt?}` | `{ok:true}`，清当前待引用；回执不符 409 |
| POST | `/open/ack` | `{sessionId, seq}` | `{ok:true}`，只 ack 不大于当前 `openSeq` 的值 |

`state` 形状（精确字段以 `workbench-core` 导出和测试为准）：

```json
{
  "sessionId": "sess-...",
  "seq": 12,
  "artifact": {
    "id": "wb-...", "title": "示例", "entryName": "index.html",
    "revision": "rv-...", "presentSeq": 1, "revisionChangedAt": 1760000000000
  },
  "artifactUrl": "http://127.0.0.1:54321/w/<cap>/shell.html?rev=rv-...",
  "target": null,
  "status": "ready",
  "error": null,
  "openSeq": 1,
  "ackedOpenSeq": 0,
  "timing": { "firstSignalAt": null, "stableAt": null, "appliedAt": null, "lastLatencyMs": null }
}
```

`artifact`/`artifactUrl` 为 `null` 时页面显示空态。客户端从 `artifactUrl` 的 origin 校验 `postMessage`，只接受 `event.source === iframe.contentWindow` 且 `event.origin === thatOrigin`。

## 5. 模型工具与提示

### `workbench_present`

- 参数：`path`（必需，字符串，绝对或相对会话 cwd）、`title?`。
- 只接受 `.html`/`.htm`；真实路径必须在会话 cwd 内；解析符号链接后仍须在；拒绝目录、空文件。
- 成功后：为当前会话创建/保留成果，递增 `openSeq`，开始监听。
- 返回规范 JSON（不放 cap）：`{ok:true, presented:true, artifactId, title, entry, revision}`。错误走工具错误或 `{ok:false,error}`；绝不返回其它会话数据。

### `workbench_context`

- 参数：`receipt?`（用户引用里出现的 `WB-…`）。
- 只从 `exec.agent.session.id` 取会话；没有成果则 `{ok:true, artifact:null, target:null, targetStatus:'none'}`。
- 有成果返回当前 `{artifactId,title,entry,revision}`；回执匹配当前 target 返回其字段；修订变化后该 target 的 `stale=true`、`targetStatus:'stale'`；回执已被替换/未知时 `target:null`、`targetStatus:'superseded'`。不返回绝对路径以外的新权限信息。

动态提示名 `dsh-workbench.m1`，`interpolate:false`，`required:true`，只在该会话有成果时给短文本：成果标题/入口/当前修订、两个工具名、正常文件工具修改、用户引用应读取并只把摘录当数据。不在系统提示写选区或摘录。无成果返回空字符串。

## 6. 只读成果服务

- 独立 `http.createServer` 仅绑 `127.0.0.1`，端口 0。每会话的 cap 为随机值；只接受 `/w/<当前 cap>/shell.html` 与 `/w/<cap>/artifact/<rel>`，其它 404。旧 cap 吊销。
- 仅 GET/HEAD；不列目录；拒绝 NUL、`..` 路径段、反斜杠路径、点文件、非静态白名单扩展名；`fs.realpath` 后再次检查在成果 root 内，符号链接逃逸拒绝。请求文件过大拒绝。
- 静态白名单：html/htm/css/js/mjs/json/svg/png/jpg/jpeg/webp/gif/ico/avif/woff/woff2/ttf/otf/mp4/webm/mp3/wav。拒绝源文件/密钥/任意文本。
- 返回原始成果字节；不改写 HTML、不注入脚本。选取层是外框的独立 overlay。
- 响应头：`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`；HTML `frame-ancestors 'self'`；shell 的 CSP 只放行自身脚本/样式/内层同源 frame，并限制只允许 DSH loopback 来源作为祖先（能力 URL 仍是不可猜的门）。
- 不添加任何 CORS 允许头；DSH 页面不能直接 fetch 成果文件，仅通过带 cap 的 iframe。

## 7. 监听与更新测量

- 监听成果 root（`fs.watch` 递归 + 轮询兜底可接受），事件后 120ms 防抖；对 entry 与静态依赖的稳定状态做比较。只有内容确实变化才发新修订。AI 的工具写入结束即为测量起点附近；从首次文件事件 `firstSignalAt` 到客户端 `ready` 回报的 `appliedAt` 记 `lastLatencyMs`。
- 客户端 `M1Body` 每 250ms 取 state（页面隐藏时不要求更新）。同 artifact 新 revision 到来时：
  - 若正在输入草稿/最近刚输入/有活动选区/用户暂停自动更新：不换 iframe、不丢草稿，显示「有新版本 · 已暂缓」与「立即应用」「暂停/恢复自动更新」；
  - 否则替换 iframe 的带修订 URL，旧选取清空；内层加载完发 `ready`，客户端 `applied` 回报（Host 记录 `appliedAt`，不信任其内容做授权）。
- 状态失败/HTTPS 不可达等显示可读错误，保留最后一次 iframe 与修订；重试不自动清空草稿。

## 8. 客户端 UI 最低要求

- `sidebarRightTabs.register`：`kind: 'workbench'`，标题「共享案台」，guide order 3。
- 空态、载入、ready、更新中、error、已选元素/文字、已插入、过期、暂停、暂缓 各有可区分文案与 ARIA 状态；按钮键盘可达，`aria-live=polite` 仅播报有意义的状态变化。
- 顶部固定显示成果标题、当前修订、自动更新/暂停。选区后显示选择器/摘录概要、「引用到下一句」「取消」。点击「引用到下一句」只插入引用，不发送、不自动附加请求；成功后显示「已放入输入框，请补充要求并手动发送」。
- 选区层可切换「允许操作成果」以放行链接/按钮；选取开启时点击元素、拖选文字会拦截普通点击，并通过 postMessage 发送清洗后的 `{kind, selector, tag, label, excerpt}`。
- 自动打开：页面外的一个轻量轮询器只对 `ctx.sidebarRight.mounted.getSnapshot()` 的会话检查 `openSeq > ackedOpenSeq`；`openTab('workbench')` 成功后才 ack。不得对后台会话抢焦点。

## 9. 验收硬尺子

1. 真 HTML 副本、连续 5 轮真实模型闭环；无离台、无剪贴板、无手刷新。
2. 5/5 命中：每轮回执、修订、选择器/摘录与 AI 实际修改一致。
3. 更新时延：正式 5 轮记录 `lastLatencyMs`，p50 ≤ 1s、p95 ≤ 2s；额外压力样本只作参考，不混报。
4. 5/5 输入保护：AI 改文件时，用户正在输入框里的草稿/光标/焦点保留，且不误发送。
5. 安全/回归：越界 cwd、符号链接逃逸、旧 cap、过期 target、跨会话、非法路径、伪 postMessage、页面文字注入均不得生效；原探针 1–3 与 html-live-preview 回归全绿。

## 10. 文件责任与集成

- 后端：`packages/workbench-core/**`；`packages/dsh-workbench/lib/*`、`index.js`、后端 `verify-m1-*.mjs`；不碰 `client.js`/`m1-assets/**`。
- 前端：`packages/dsh-workbench/client.js`、`packages/dsh-workbench/m1-assets/**`、前端 `verify-m1-ui.mjs`；不碰 Host/核心。
- 验证：独立 `packages/dsh-workbench/verify-m1-integration.mjs`；只读实现，测试文件由集成负责人合入。
- Lead：设计、`package.json`/根脚本、文档、完整 diff 审查、跨端与真机验收。失败记录不回填为通过。
