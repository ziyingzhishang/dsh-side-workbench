# 共享案台 M2a 代码审查：运行期失效路径

- 日期：2026-12-22（Asia/Shanghai）
- 范围：`packages/dsh-workbench` M2a 新增/改动（`client-m2.js`、`lib/m2-manager.js`、`lib/m2-server.js`、`m2-assets/shell.html`）
- 方法：逐行读码 + 3 个只在 `/private/tmp` 运行的最小复现（不写仓库、不启 DSH）
- 结论：**机检已经覆盖的「重启 / 单成果」路径成立；运行期另有 1 条 P0、3 条 P1 与 2 条 P2。** 其中 R-1 直接违反 A2/C1「旧回执不能带入」。

> 说明：本轮只出审查结论，未修改实现、未改验收报告。以下行号对应当前工作树。

> **后续处置（2026-12-22）**：本文件保留审查当时的缺陷快照与行号，不追改历史结论。R-1～R-6 已在实现中修复并补回归，修复映射、最终 21 条真机断言与 177 项离线断言见 [m2a-acceptance-report.md](m2a-acceptance-report.md) 第 3 节。R-1 另外补了「他窗替换选区」的真机 R1-4。

## R-1 [P0] 运行期修订变更后，旧指认仍可被带入输入框（M2 新引入）

**位置**：`client-m2.js:331`（暂缓条件新增 `cur.selection && !cur.inserted`）、`:346`（过期时直接 return）、`:451`（有 selection 时不渲染 stale 警示）、`:221-245`（带入前不核对服务端状态，先写输入框再回报）。

**复现序列**（读码可证，不需要真实浏览器）：

1. 当前修订 R1 下元素选取成功，`ui.selection.target` 为 R1 的回执，`ui.inserted=false`。
2. 文件在运行期更新。服务端 `refreshArtifact` 把成果 `revision` 改成 R2，并把 `target.stale=true, staleReason='revision-changed'`（`m2-manager.js:688-690`）。
3. 客户端快照到达：`cur.frame.revision !== artifact.revision`，但 `:331` 因 `cur.selection && !cur.inserted` 只设 `deferred`，不换帧；`:346` 因 `target.stale` 直接 return，**不清本地 selection**。
4. `staleTarget` 的计算（`:451`）带 `!ui.selection`，于是失效横幅、原因、旧回执与「清除失效指认」都不显示；选区面板照常渲染，`data-m2-insert` 按钮仅按 `ui.busy || ui.inserted` 禁用（`:550` 附近），仍可点。
5. 点「引用到下一句」：`insertCitation` 先把引用文本（含 R1 旧回执与旧修订）写入输入框（`:229`），之后才 POST `/target/inserted`；服务端返回 409，`.catch` 只清 selection 并提示，**输入框里的旧引用不会撤回**（`:236-243`）。

结果：用户看到的是 R1 画面（暂缓中），但服务端当前是 R2；旧回执最终进入输入框，违背 A2「旧指认明确失效，不能带入旧回执」与 C1「失效指认不沿用」。

这是相对 M1 的回归：M1 的 `client.js:1000-1007` 只在 `cur.paused || detectActiveDraft()` 时暂缓，没有「工作台自身有待带入选区」这一条，修订变化会 `applyRevision` 并清掉旧选区。

同一洞的另一个入口：另一个窗口/标签把 target 换成新回执（修订不变）时，本地旧 selection 也不会被快照对账清掉（`:346` 对非空 target 只检查 stale），旧回执仍可带入。

**建议修法**：
- 先恢复 M1 的失效优先：修订变化时可换帧并清选区；如果保留「有选区暂缓」，一旦快照判定本选区已 stale / 缺失 / 被替换，就必须清 `ui.selection` 并展示失效原因（用服务端快照做权威，注意在途轮询的旧响应，可用请求序号或「选区创建后才开始的快照」判定）。
- `insertCitation` 在写输入框前应确认「最新快照 target 与本地 receipt 相同、且 `stale=false`、revision 等于当前修订」。最稳的是加一个服务端预检（或调整 `target/inserted` 的时序）后再写；仅凭快照仍有最长一个轮询间隔的竞态。
- 补一条客户端单测/浏览器用例：有选区未带入 → 改文件 → 新修订进入 → 断言旧回执既不在输入框里，也无法触发 `insertQuote`。

## R-2 [P1] 运行期文件缺失/不可读不会标 unavailable，旧指认会「复活」

**位置**：`m2-manager.js:674-677`（`refreshArtifact` 的 catch 只设 `rt.status='error'`）；对比 `activate` 的 `:429-433` 会 `_setAvailability(false)` 并标 `staleReason='unavailable'`。

**实测**（最小内存 storageDomain + 真实临时文件）：

```
present A → select A（回执 X）→ 删掉 A/index.html
await refreshArtifact('s', A.id)
state.artifact.available = true   artifactUrl 仍为 string
state.target.stale = false        context(X).targetStatus = 'current'
把 A 写回同样内容 → activate(A) → target.stale 仍为 false，context(X)='current'
```

也就是说 A2 的「不可用 → 旧指认明确失效」只在**重启**路径成立（重启走 `_recoverSession`，离线测试覆盖的正是它）；运行期删文件、改权限导致不可读时：capability 不撤销（`state()` 因 `av.available` 仍为 true 继续签发/保留 URL）、`workbench_context` 仍说 current、文件恢复后旧回执自动重新有效（没有重新指认）。

**建议修法**：`refreshArtifact` 失败分支与 `activate` 对齐——`_setAvailability(sessionId, artifactId, false, msg, code)`，若该成果有 target 则标 `staleReason='unavailable'` 并持久化；文件恢复只能通过 `activate` 重新校验为 available，但不得清 stale。补运行期删除用例（不重启）。

## R-3 [P1] 移除当前成果后，新 current 未重算修订/可用性，会用旧修订当「当前」

**位置**：`m2-manager.js:449-482` 的 `remove()`；`:461-467` 只是把 `session.currentId = session.order[0]`，没有像 `activate` 那样实算摘要。

**实测**：

```
present B → select B（回执 Y）→ present A（current=A）
改 B/index.html（B 非当前，不触发刷新）
remove(A)
state.currentId === B.id
state.artifact.revision 仍 == B 的旧修订（hasUpdate=true）
state.target.stale === false；context(Y).targetStatus === 'current'
用旧修订 select(B) → 成功
```

影响：破坏 C1「切到 B 才载入最新修订；若它原有指认已过期，明确显示失效」。并且此刻 iframe 已加载磁盘上的新内容，而服务端仍按旧 revision 接受指认，会签发「旧修订」的回执。如果新 current 的文件已缺失，同样会显示可用的假象。

**建议修法**：`remove()` 在 `wasCurrent` 分支里对 `session.order[0]` 执行与 `activate` 相同的 `_checkArtifact` + digest + availability 计算（或把 `activate` 的内部逻辑抽成无切换时的重算函数复用），再 `_put`。补多成果移除后的断言。

## R-4 [P1] watcher 上限 8 时按登记顺序截断，当前成果可能没有监听 → 当前页不自动更新

**位置**：`m2-manager.js:604-627`。`desired` 按 `session.order` 遍历，`:625` 到 8 个就 break，无按当前成果优先。

**实测**：同一会话 present 9 个成果，`state.currentId` 是第 9 个；`state.host.watchers = {active:8, limit:8}` 且 `_watchers` 不含第 9 个。之后 `activate` 第 1 个再 `activate` 第 9 个，仍不含第 9 个（第 9 个未 watched 且名额已满，第 1 个仍在）。改第 9 个文件后等 600ms，`state.artifact.revision` 未变化。当前成果因此丢失 M1 的自动更新（E1 的范围更广时）。

**建议修法**：两遍分配——先把每个会话的 current 及其余按优先级排好，再截满 8；或在 `_syncWatchers` 中先保证 current 有位置（必要时淘汰最久未用）。补 >8 成果时「当前必被监听」的断言。若认为 8 件上限就是产品约束，也应在 UI 明说「当前成果停止自动更新」，不能静默。

## R-5 [P2] 存储打开失败后的残留内存状态仍会被 `context()` 当有效

`init()` / `repairStorage()` 失败会 `_domain=null`，但 `_afterDomainOpen` 已经写进去的 `_sessions`（部分加载）没有清空；`state()`（`:760` 起）虽然把 status 置为 error，仍照常返回 artifacts/target；`context()`（`:808-834`）完全不检查 `storageUp`，会对这些未经恢复校验的记录返回 `targetStatus='current'`。触发条件较窄（域打开/恢复中途抛错），但方向与 D1「损坏记录显式失败」相反。建议 init/repair 失败时回滚本次装入的 `_sessions/_runtime`，或 `context` 先检查 `this._domain && this._storage.status==='ready'`。

## R-6 [P2] 摘要深度由 M1 的 8 降为 6

`m2-manager.js:15 MAX_WALK_DEPTH = 6`，M1 `workbench-manager.js:14` 为 8。深度 7–8 的静态资源不再参与 digest：改它们不会换 revision、不标旧指认失效。建议回到 8 或在文档明确这一收窄。

## 已关闭的两个待确认项

- **`shell.html:238` 的 `postMessage(..., '*')`**：不是可利用的跨源泄密。接收方 `client-m2.js` 严格校验 `event.source === frameRef.current.contentWindow` 且 `event.origin === new URL(frame.src).origin`；shell 自身**没有任何 `message` 监听**（grep 只有 `ready` / `selection` 两处 `postToParent`），无法被 `'*'` 反向注入；要嵌入 shell 需知道 192 位 capability，且 CSP `frame-ancestors` 只允许 `127.0.0.1/localhost`。可改为精确 `targetOrigin` 作为纵深防御，但当前不是缺陷。
- **`_serveFile` 边界**：逐请求 `realpath` 后同时校验 root 包含关系、入口 `entryReal === info.path`、后缀白名单、`stat.size > MAX_BYTES` 拒绝、点文件拒绝；`_decodeSegments` 拒绝 `..`、编码斜杠、反斜杠、NUL/控制符。符号链接逃逸与超大文件路径均已被覆盖，未发现问题。

## 测试盲区（建议补进 verify-m2.mjs）

现有 142 条离线断言覆盖的是重启后的缺失/变更；以下运行期路径没有断言，正是 R-1~R-4 的来源：

1. 有选区未带入时运行期改文件（客户端层，现有测试只在服务端层）；
2. 运行期删除/恢复当前成果，不重启；
3. remove 当前成果切到「离线已改」的下一成果；
4. 同一会话 >8 个成果时，当前成果必被监听。

复现脚本（可重跑）：`/private/tmp/wb_m2_probe.mjs`（R-2、R-3）、`/private/tmp/wb_m2_watch.mjs`（R-4）。均只在 `/private/tmp` 写临时目录，未改仓库实现。
