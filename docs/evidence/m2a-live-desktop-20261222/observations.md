# M2a 真实 DSH 桌面复验现场记录（2026-12-22 16:51–）

- 环境：本机 macOS 真实 `DeepSeek Harness.app`，桌面已解锁；Host 启动于 16:51:24，加载提交 `d8af56c`（`fix: allow DSH desktop ancestor for workbench artifact frames`）；固定成果端口 `45831`。
- 会话：`session-e61081c1-67e6-41b4-8a48-2f7ee608aab3`，cwd `AI 统一`。
- 测试页：同目录 `m2a-live-check/alpha.html`、`beta.html` 与相对 `probe.css` / `probe.js`。
- 现场工作区证据目录 `m2a-live-evidence/desktop-20261222` 的 `.webp` 是 CUA 从真实 DSH 窗口取得的完整原样副本；状态快照来自 `~/.dsh/storages/side_workbench.json` 的只读摘录。
- 提交到仓库 `docs/evidence/m2a-live-desktop-20261222/` 的 5 张截图只裁出右侧共享案台，避免把左侧会话/其他工作区画面带入代码仓库；工作区证据目录保留完整 CUA 原图。裁切仅去掉无关的左侧区域，右侧内容仅做 WEBP 重新编码。

## 1. 重启后加载与存储（通过）

| 时间 | 操作 | 实测结果 | 证据 |
|---|---|---|---|
| 16:51 | 重建 CUA 句柄，读取真实窗口 | 锁 `sessionLocked=false`；右侧共享案台外壳和内层 `alpha.html` 两个 `AXWebArea` 均在，内层有正文，不是 `chrome-error` | 文字树；步骤 02 |
| 16:51 后 | 开启「允许操作成果」，点击 A 页「写入真机标记」 | A 页面显示 `localStorage · 有记录`、`IndexedDB · 有记录`，均为 `{"artifact":"alpha","token":"ALPHA-DESKTOP-7B2F","count":1,...}` | 步骤 02 文本输出；后续 04/05 |
| 16:52:57 左右 | `workbench_present` 呈报 B，切到 B | B 获得独立 origin `wb-20e9a685.localhost:45831`（A 为 `wb-e328e113.localhost:45831`）；B 初始两库均「空（该 origin 还没有写入）」 | 步骤 03；`03-B-written.webp` |
| 16:52:57 | 在 B 点击「写入 B 的真机标记」 | 两库均为 `{"artifact":"beta","token":"BETA-DESKTOP-41C9","count":1,"writtenAt":"2026-12-22T08:52:57.470Z"}` | `03-B-written.webp`；`06-B-after-A-second-write.webp` |
| 16:53 | 切回 A | A 的 origin 不变；两库仍为 ALPHA，`count:1`，`writtenAt:"2026-12-22T08:52:26.109Z"`；证明切走重载后站点存储仍在 | `04-A-after-switch-back.webp` |
| 16:53 | 再点 A「写入真机标记」 | A 页面显示累计第 2 次；两库 `count:2`，`writtenAt:"2026-12-22T08:53:37.039Z"` | `05-A-second-write.webp` |
| 16:54 | 切回 B | B 两库仍为 BETA，`count:1`，未出现 ALPHA 数据或计数串扰 | `06-B-after-A-second-write.webp` |
| 16:54:18.661 | 在 B 用「选取元素」点击 `#subject` | 案台显示「已选元素」及文字“验收主题：切换与站点存储隔离”；服务端 target `WB-d9d3b085`，`stale:false`，`targetStatus:current`（带 receipt 调 `workbench_context`） | `07-B-valid-element-selection.webp`；下文状态快照 |

注意：无参数调用 `workbench_context` 按设计返回 `target:null,targetStatus:none`；带 `receipt:"WB-d9d3b085"` 才返回 current。不能把无参数结果误当作没有选区。

## 2. 运行期「改非当前 A」——发现真实缺陷（未通过）

1. 改前：A、B revision 同为 `rv-a17ff345b8eb8d543b3e2698eb0f040675d036f6014039a88985e8cbcd55b944`；current=`wb-20e9a685`（B）；B 的 `viewedRevision` 相同，`WB-d9d3b085` 为 current；B 页面身份（加载时间）为 **16:53:53**（`06`、`07` 截图与截图内裁剪核对）。
2. 仅将 `alpha.html` 第 13 行 `A 成果 · 构建 1` 改为 `构建 2`，未改 `beta.html`、`probe.css`、`probe.js`。`fixture-sha256-after-A-edit.txt` 记录改后哈希，`alpha.html` 改前哈希 `fb259441…`、`beta.html` 仍为 `73202053…`。
3. 约 1.4 秒后读取真实窗口：A 列表项「有新修订」；但当前 B 被整页重载——B 的「页面身份」由 **16:53:53** 变为 **16:54:44**；B 页面仍是「构建 1」，却出现「原指认已失效 · 回执 WB-d9d3b085」。
4. 服务端状态摘录 `state-after-only-alpha-edit.json`：A、B 的 `revision` 同时变为 `rv-270bb9530f7fd6896e2be246f9de61b1aaa849d2ae31a15425249b1595cdf90f`；B 的 `viewedRevision` 也变成新修订且 current 仍是 B；B 的 target `WB-d9d3b085` 被标 `stale:true, staleReason:"revision-changed"`，`insertedAt:null`。这违反 C1「当前看非当前更新不得刷新当前」。
5. 之后点击列表里有更新的 A：成功载入「A 成果 · 构建 2」，A 两库仍为 ALPHA `count:2`；原 A target 回执 `WB-cc71a09e` 显示失效。此步只证明新版内容可载入，不抵消上一步的串扰缺陷。
6. 初步根因：`m2-manager.js` 的修订摘要 `_digest(dirname(entry))` / `_walk` 把同目录所有文件都计入该成果，同目录另一 HTML 入口被当成本成果依赖；两成果 watcher 根相同。既有真机夹具将 A/B 放入 `m2a-live-a` / `m2a-live-b` 不同目录，未覆盖同目录多入口。已派修复执行者补同目录回归；修复载入前不把 C1 或 M2a 记为通过。

### 截图与时间

- `07-B-valid-element-selection.webp`：改前 B 有效选区，页面身份 16:53:53。
- `08-noncurrent-A-edit-B-auto-reloaded-BUG.webp`：仅改 A 后，当前 B 页面身份变为 16:54:44 并显示失效。
- `09-A-new-revision-loaded-build2.webp`：手动切到 A 后载入构建 2，ALPHA 存储计 2。
- `state-after-only-alpha-edit.json`：只改 A 后的即时服务端快照（无伪造，由真实存储读取）。
- `fixture-sha256-after-A-edit.txt`：当时四个 fixture 文件 SHA-256。

（本文件是现场工作记录，最终结论待修复、重启复验后另写 report。）

## 3. 修复后的真实桌面复验（17:18–17:24）——通过

### 3.1 同目录修订隔离

- 修复后，alpha 的内容闭包只含 alpha.html、probe.css、probe.js，不再包含同目录的 beta.html；beta 的修订保持 `rv-86a21547…`。
- 17:20:55 UTC+8 左右只把 `alpha.html` 的构建标记从 2 改为 3；当前仍是 B，B 的 revision、viewedRevision、页面身份（17:20:21）和有效回执 `WB-7a8ca4ae` 均未变化，页面未重载。切到 A 后载入「构建 3」，A 的两库仍是 ALPHA、count 2。
- 17:21:37 UTC+8 左右再只把 `alpha.html` 的构建标记从 3 改为 4；当前 A 立即显示旧回执 `WB-849d9f3f` 失效（`staleReason=revision-changed`），并自动载入「构建 4」。B 仍是 `rv-86a21547…`，回执 `WB-7a8ca4ae` 仍有效。
- 切换到 A 当前构建 4 后重新选取 `#subject`，获得有效回执 `WB-38e30bd5`；A/B 两个回执在服务端均为 `stale:false`，A 的 `viewedRevision` 与 `revision` 都是 `rv-d3b7d082…`。
- 证据：`15-fixed-C1-A-noncurrent-update-B-unchanged.webp`、`18-current-A-self-update-old-target-stale-banner.webp`、`15-state-after-alpha-noncurrent-watch.json`、`18b-state-after-current-A-reloaded-build4.json`。

### 3.2 第一次完整重启（17:19，重载已修复代码）

- 真机窗口重新载入后当前仍是 A 的「构建 2」，页面仍显示两个 ALPHA 存储均为 count 2、writtenAt `2026-12-22T08:53:37.039Z`；A 的稳定 origin 仍是 `http://wb-e328e113.localhost:45831`。
- 切到 B 后仍是独立 origin `http://wb-20e9a685.localhost:45831`，两库仍是 BETA-DESKTOP-41C9、count 4，没有 A 的数据；B 的「页面身份」更新为重载后的时间，但站点存储仍在。
- 证据：`11-after-final-restart-A-build2-storage-persisted.webp`、`12-after-restart-B-latest-origin-storage.webp`、`13-state-after-restart-B-latest.json`、`14-B-fresh-valid-target-after-restart.webp`。

### 3.3 第二次完整重启（17:22，宿主新进程）

- 退出旧宿主并重新打开 DeepSeek Harness.app；新宿主进程 13842，新 GUI 地址 `http://127.0.0.1:55078`。这是实际重新启动的应用，不是浏览器刷新。
- 当前仍是 A「构建 4」，`revision=viewedRevision=rv-d3b7d082…`，ALPHA 两库仍是 count 2、writtenAt `2026-12-22T08:53:37.039Z`，A 的页面身份更新为 17:22:47。页面上的“相对 CSS 已加载 / 相对 JS 已执行 / 成果 iframe”均正常。
- 服务端持久状态中 A 回执 `WB-38e30bd5`、B 回执 `WB-7a8ca4ae` 的 revision 没变，`stale:false`、`staleReason:null`；带 A 回执查询 `workbench_context` 返回 `targetStatus:"current"`。B 的 `viewedRevision=revision=rv-86a21547…`。
- 界面中实际点击“引用到下一句”：只出现一条可见引用，状态显示“已放入输入框（未发送）”，服务端 A 的 `insertedAt` 从 null 变为 `1797931418529`（2026-12-22 17:23:38.529 +08:00）；未发送消息。B 的 `insertedAt` 仍为 null。证据：`23`、`24`、`25` 截图及 `26-state-after-second-restart-and-insert.json`。

### 3.4 已知的非阻断界面提示差异

- 完整重启后，成果页内层壳自己的“已选概要”（aria-label）显示“尚未选取”，因为内层页面重载后清空了它的局部选区状态；外层共享案台的“已选元素 `#subject`”与“引用到下一句”已正确恢复，服务端回执有效，点击后引用确实只进入真实输入框。
- 因此功能上的 A1-2（上一有效指认可再次点击带入输入框）通过，但两处提示文案在重启后的第一眼并不一致，属于非阻断的界面毛边；未在本轮再改代码。用户于 2026-12-22 17:39 确认接受现状、M2a 通过，并把重启后同步高亮/统一内层提示留作后续小修 NF-1，见仓库 `docs/m2a-acceptance-report.md` 第 10 节。

### 3.5 复验结论

同目录 A/B 串扰缺陷在真实桌面已闭合：非当前更新不扰动当前；当前成果自身更新后旧回执立即失效并载入新修订；两次完整重启后修订、有效回执和站点存储保留；恢复的指认能真实带入输入框且不自动发送。最终机检与报告见仓库 `docs/m2a-acceptance-report.md` 第 9 节。
