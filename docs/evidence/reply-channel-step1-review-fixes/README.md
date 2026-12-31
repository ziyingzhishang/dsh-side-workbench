# 批注回应工具卡通道（第 1 步）评审修复证据（2026-12-30）

> **状态：** lead 确认并由评审返回补充的 **4 项阻塞/重要问题**（含 1 项 Critical、2 项 Important 与 1 项追加 Important）均已修复；按 TDD 补 RED 测试并确认失败原因后再最小修复。定向测试与门禁全部通过：批注壳 **79/79**（client 19 + host 9，共新增 9 项）、`verify-m6h` **660**、`verify-m2b-entry` **76**、根级 `npm test` **exit 0 全链通过**。**lead 已独立复核上述测试与 `git diff --check`，结果一致；改动已提交并推送到 origin/main，待负责人验收。**
>
> **关联：** WI-436、AT-285 第 1 步后续；[第 1 步实施证据](../reply-channel-step1/README.md)、[批注回应原型证据](../review-reply-channel/README.md)。本批处理 lead 确认的 3 项，以及独立评审返回的 1 项 Important；评审 Minor #4 已被卸载清理修复自然消除，#6 已包含在提示词修复中，#5（宿主 TTL/会话白名单）按 lead 要求暂不扩范围、保留为限制。

## 本批修复的 4 项问题

### 1. 更新批次后宿主活跃批次仍是旧 `noteIds`

- **旧行为**：`handleReviewReplaceRequest` 成功后调用 `syncReviewHostBatch(..., { ...batch, message })`，`batch` 是更新前快照，`message` 不参与宿主同步，导致用户增删“纳入本批”的批注后，宿主仍拿着旧 `noteIds`。
- **修复**：
  - 新增 `syncReviewHostBatchAfterReplace(sessionId, artifactId, batch, noteIds)`：以本次 `data.noteIds` 为准，过滤非字符串/空字符串并按出现顺序去重；结果为空时调用 `clearReviewHostBatch(sessionId, batch.id)` 按 `batchId` 条件清除，否则同步 `{ ...batch, noteIds: nextNoteIds }`。
  - handler 在 `insertText` 成功（且未在 catch 中）后调用该 helper，再 `reply(true)`；替换失败不会发送任何宿主同步请求。
  - 测试导出：`review.hostBatch.syncAfterReplace`。
- **接线锚点测试**：handler 源码中不得再出现直接 `syncReviewHostBatch(`；helper 调用必须位于 `insertedBatchBoundaries.set` 之后、`reply(true)` 之前，且处于 `catch` 之前的成功路径。

### 2. 离开评审窗时误清宿主活跃批次

- **旧行为**：`activeFrames` 的 effect cleanup 调用 `clearReviewHostBatch(sessionId, latest.id)`。用户在批次进入输入框后切走/关闭评审窗，宿主活跃批次即被清掉；之后回到主窗发送时无法再走 `workbench_reply`（原注释所称“提交时重新同步”在评审窗已卸载时并不成立）。
- **修复**：删除 cleanup 中的清除逻辑，只保留 `activeFrames.delete(sessionId)` 与 `reviewNotify()`，并更新注释说明保留缘由。活跃批次保留到以下任一条件：全部回应回填后按 `batchId` 条件清除 / 新批次替换 / 更新时清空选择 / 宿主卸载。
- **测试**：
  - 用最小 React 挂载真实执行 `ReviewWorkbenchView` 的 render 与 effect，定位维护 `activeFrames` 的生命周期 effect，触发 unmount cleanup，断言不发 `batch:null` 请求；RED 时实际收到 1 个清除请求。
  - 源码锚点确认 `syncReviewFrameFromEvents` 的 `allReplied` 分支仍按 `clearReviewHostBatch(sessionId, latest.id)` 清除且仍在 `reviewNotify()` 之前；host 侧 `hostBatch.clear` 行为由既有测试覆盖。

### 3. 活跃批次提示词丢失评审质量约束

- **旧行为**：`buildM2Prompt` 的 active 分支只讲 `workbench_reply` 参数/回填，丢了 legacy 分支的评审口径（围绕真正问题、只给必要具体建议、不顺手全篇审查/重写、意图不明确先问、不直接改文件、只能给可应用改稿、改稿仅限入口 HTML 文字/不支持 CSS/JS/资源）。
- **修复**：active 分支保留工具卡交付的同时补回上述约束，并说明“工具卡只替代回应参数的承载位置，不改变这些约束”；未恢复 JSON 模板或“输出一个 JSON 对象”要求。
- **测试**：`buildM2Prompt(ARTIFACT, BATCH)` 断言 8 段关键约束存在；原有 active/legacy 的 JSON 相关断言保持通过（`!active.includes('输出一个 JSON 对象')`、`!active.includes('"items":[{"ref":1,')`）。

### 4. 宿主批次同步失败后签名去重让瞬时失败永久化（评审新增 Important）

- **旧行为**：`syncReviewHostBatch` / `clearReviewHostBatch` 在 `fetch` 发出前就把 signature 写入 `reviewHostBatchSignatures`，`postReviewHostBatch` 静默吞掉网络拒绝/异常，且不检查 `response.ok`。如果 insert 的 `set` 失败一次，或提交检测时同签名 payload 被去重，宿主永远学不到该批次；`clear` 失败也会留下旧活跃批次。例如 DSH 重开后 `fetch` 路由尚未就绪导致首个 `set` 失败，后续提交检测不会重试。
- **修复**（`client-m2.js`）：
  - 新增 `sendReviewHostBatch`：以会话为单位维护单调序号；新意图发出时立即作废旧成功签名，部分接受重复的在途请求（接口幂等）。
  - `postReviewHostBatch(body, onSettled)`：`Promise.resolve(fetch(...))` 后仅在 `response.ok !== false` 时回调成功；网络拒绝/同步异常/非 2xx 均视为失败并静默。只有 `ok === true` 且该序号仍是会话最新意图时才写入签名；迟到的旧成功/失败结果不会覆盖新签名或清除新状态。
  - 清除仍严格携带 `batchId`，失败不写签名，可重试；成功状态保持去重。
  - 同步失败继续静默，不弹错、不阻断评审；未新增宿主 TTL 或会话白名单（Minor #5 不做）。
- **测试**（4 项，均 await 微任务/延迟到请求完成后断言）：
  - 网络失败后同签名重试，重试成功后去重。
  - `response.ok === false` 视为失败并允许重试。
  - `clear` 失败后同签名重试，成功后去重。
  - 旧请求迟到成功不覆盖新签名（新签名仍去重、旧签名不被误记）；该用例在旧实现下也能通过，作为本次异步化的回归守护。
- **RED 证据**：把当时修复版 `client-m2.js` 复制到临时目录并把同步函数恢复为修复前写法（签名在请求发出前记录、静默吞错），用当前测试运行，3 项重试测试按预期失败（`1 !== 2`）；随后对工作区修复版运行全部 GREEN。日志：`out/sync-red.log`。

## TDD 过程（RED → GREEN）

第 1–3 项：RED 阶段（修复前）定向运行 `node --test .../reply-channel-client.test.mjs .../reply-channel-host.test.mjs`，4 项新测试按预期失败：

| 新测试 | RED 失败原因（实测） |
|---|---|
| 更新批次后宿主同步：发送新 noteIds… | `TypeError: review.hostBatch.syncAfterReplace is not a function` |
| 更新到对话接线：仅在替换成功后调用新的宿主同步 helper… | `AssertionError: 更新 handler 不得再用旧 batch 快照直接同步` |
| 离开/卸载批注窗不清宿主活跃批次… | `AssertionError: 离开评审窗不得清除宿主活跃批次… 1 !== 0`（cleanup 实际发出 1 个清除请求） |
| buildM2Prompt：活跃批次走工具卡时仍保留评审质量… | `AssertionError: 活跃批次提示应保留原约束：先理解并围绕用户真正想解决的问题` |

第 4 项：使用上述临时副本（修复前同步语义）运行当前测试，3 项按预期失败：

| 新测试 | RED 失败原因（实测） |
|---|---|
| 网络失败不记录签名、同签名可重试… | `AssertionError: 网络失败后同签名应重试 1 !== 2` |
| `response.ok===false` 视为失败… | `AssertionError: response.ok === false 同样视为失败并允许重试 1 !== 2` |
| 宿主批次清除：失败后可重试… | `AssertionError: 清除失败后同签名应重试 1 !== 2` |

全批回应后条件清除的源码锚点、以及“迟到旧成功不覆盖新签名”用例在旧实现下即成立（属回归守护）。第 1–3 项修复后 24/24（client 15 + host 9）；第 4 项修复后 **28 tests / 28 pass / 0 fail**（client 19 + host 9，共新增 9 项）。

## 生产改动

| 文件 | 变更 |
|---|---|
| [`packages/dsh-workbench/client-m2.js`](../../../packages/dsh-workbench/client-m2.js) | 新增 `syncReviewHostBatchAfterReplace` 并导出为 `review.hostBatch.syncAfterReplace`；替换成功路径改用新 helper；删除离开评审窗 cleanup 中的 `clearReviewHostBatch` 并更新注释；`postReviewHostBatch`/`sendReviewHostBatch` 改为成功后才记录签名、失败可重试、序号防迟到覆盖 |
| [`packages/dsh-workbench/index.js`](../../../packages/dsh-workbench/index.js) | `buildM2Prompt` 活跃分支补回评审质量、不直接改文件、改稿范围约束 |
| [`packages/dsh-workbench/review/test/reply-channel-client.test.mjs`](../../../packages/dsh-workbench/review/test/reply-channel-client.test.mjs) | 新增 8 项（helper 行为、handler 接线锚点、真实 unmount cleanup、全批清除锚点、网络失败重试、`response.ok` 失败重试、清除失败重试、迟到结果不覆盖）；fetch stub 支持失败/非 2xx/手动延迟，最小 React effect 挂载器 |
| [`packages/dsh-workbench/review/test/reply-channel-host.test.mjs`](../../../packages/dsh-workbench/review/test/reply-channel-host.test.mjs) | 新增 1 项活跃批次提示约束测试 |
| [`CHANGELOG.md`](../../../CHANGELOG.md) | 新增本批评审修复记录，并更正第 1 步“离开批注窗时也清除”的旧表述 |
| [`../reply-channel-step1/README.md`](../reply-channel-step1/README.md) | 更正第 6 条关于离开批注窗清除的表述，指向本证据 |

本批未改动：UI 第 3 批改动、`lib/reply-channel.js`、协议源与生成副本、`verify-m6h.mjs`、`verify-m2b-entry.mjs`、工具/路由 schema；全部改动已提交并推送到 origin/main。

## 验证结果

| 验证 | 命令 | 结果 |
|---|---|---|
| 定向 client+host | `node --test packages/dsh-workbench/review/test/reply-channel-client.test.mjs packages/dsh-workbench/review/test/reply-channel-host.test.mjs` | **28 tests / 28 pass / 0 fail**（新增 9 项） |
| 批注壳全套 | `node --test packages/dsh-workbench/review/test/*.test.mjs` | **79 tests / 79 pass / 0 fail**（70 → 79） |
| M6h 离线门禁 | `node packages/dsh-workbench/verify-m6h.mjs` | **660 项断言全部通过** |
| M2b 入口门禁 | `node packages/dsh-workbench/verify-m2b-entry.mjs` | **76 项通过** |
| 根级全链 | `npm test` | **exit 0，全链通过**（日志 `out/root-npm-test.log`） |
| 语法 | `node --check packages/dsh-workbench/client-m2.js && node --check packages/dsh-workbench/index.js` | 通过 |

日志：`out/client-host.log`、`out/review-suite.log`、`out/sync-red.log`、`out/verify-m6h.log`、`out/verify-m2b-entry.log`、`out/root-npm-test.log`（`.log` 被 `.gitignore` 忽略，长期结论保存在本文件与 [result.json](out/result.json)）。

Lead 复核记录：2026-12-30 独立复跑定向 client+host（28/28）、批注壳全套（79/79）、`verify-m6h`（660）、`verify-m2b-entry`（76）、根 `npm test`（exit 0）与 `git diff --check`（通过），与执行器结果一致；文档校准后再次复跑 `npm run verify:core`（exit 0，批注壳 79/79）。同时校准了第 1 步证据/本文件/CHANGELOG/根与包 README/兼容性说明中过时的“70 项”与“不改消息格式”表述。

## 边界与未验证项

- 仍未在真实桌面 profile / 真实模型上完成“入框 → 更新批次 → 工具卡 → 回填”往返；本批为离线行为测试与门禁。
- 评审的 4 项阻塞/重要问题均已处理；Minor #5（宿主 TTL/会话白名单）按 lead 决定暂不做，保留为限制：页面刷新/DSH 重启后宿主内存中的旧活跃批次可能仍在，直到新批次同步/清除、TTL 或宿主卸载；客户端无法仅凭内存恢复批次。
- 批次仍只在页面/插件内存；页面刷新或重启不恢复，宿主卸载后批次随内存消失。
- 不做自动重试；本批评审修复不改批注回应协议/消息格式、不写用户成果文件；UI 第 3 批的自然文本头/目标行改动保留（待验收），本批未改动它们；全部改动已提交并推送到 origin/main。
