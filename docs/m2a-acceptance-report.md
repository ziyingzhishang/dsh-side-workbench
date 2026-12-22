# 共享案台 M2a 机检验收报告

- 执行日期：2026-12-22（Asia/Shanghai）
- 状态：**M2a 已由用户确认通过（F1，2026-12-22 17:39 +08:00）；内层“已选概要”提示统一列为非阻断后续小修 NF-1**
- 范围：按已批准的 `a7f581e` 修订，只做稳定 origin、跨重启恢复、多成果切换/更新提示、安全生命周期与多类型展示的结构边界
- 机器可读汇总：[result.json](evidence/m2a-live/result.json)（`ok=true`）
- 离线/旧链路日志：[npm-test.log](evidence/m2a-live/npm-test.log)、[m1-integration.log](evidence/m2a-live/m1-integration.log)
- 真机日志：[live-verify.log](evidence/m2a-live/live-verify.log)
- 真实桌面补验（2026-12-22 17:18–17:24）：见第 9 节；[现场记录](evidence/m2a-live-desktop-20261222/observations.md)、[最终根测试日志](evidence/m2a-live-desktop-20261222/final2-root-npm-test.log)、[最终 M1 独立集成日志](evidence/m2a-live-desktop-20261222/final2-m1-integration.log)

## 1. 最终结果摘要

在全新临时 `DSH_HOME` 中启动真实 DSH 应用与 headless Chrome，使用真实 `storageDomain`、真实文件监听、真实 HTTP 与跨站 iframe，不调用模型、不需要模型凭据。最终轮通过 **21/21** 条真机断言，包含原有的 A1/A2/A3 与新增 R1 运行期失效回归。

| 检验 | 最终结果 |
|---|---|
| M2a 真机全链路（A1/A2/A3 + R1） | **21/21 通过**，`result.json#ok=true` |
| M2a 离线套件（含审查 R-1～R-6 与静态引用闭包回归） | **276/276 通过**，已纳入 `npm test` |
| 仓库根 `npm test` | **通过**（最终代码 17:25 复跑，12.05 秒）；覆盖 `@local/html-live-preview`、探针 1～3、M1 core/host/ui 与 M2a |
| M1 独立集成（真实浏览器） | **398/398 通过**，本轮最终代码重跑 |
| 代码审查 finding | P0×1、P1×3、P2×2 均已修复并补断言 |
| 真实桌面补验（非 headless） | **通过**；同目录 A/B、运行期更新、两次完整重启、恢复指认带入输入框，详见第 9 节 |

最终真机运行记录：`2026-12-22T03:27:32.887Z`–`2026-12-22T03:27:55.987Z`，共 23.1 秒；会话 `session-48d30095-304a-463f-9317-d311cdf8ea11`，独立 DSH 端口 `62215`，成果端口 `45831`。

关键修订：重启恢复修订 `rv-2a2842…`；离线更新后 `rv-3642d7…`；运行期更新后 `rv-8fe618…`。对应旧回执 `WB-8055ac38`、重新指认回执 `WB-822649c3`、他窗替换后回执 `WB-463c43d4`，完整值见 `result.json`。

## 2. 验收尺子逐项对账

| 尺子 | 本轮实测依据 | 状态 |
|---|---|---|
| A1 完整重启后恢复 | A0/A1-1：全新隔离 `DSH_HOME` 停机重启后，同一真实会话、成果 A 与修订恢复；A1-2：上一有效指认可再次点击带入输入框；A1-3：只进入输入框、提示未发送、会话记录无新增。真实桌面第二次完整重启后也实测恢复指认并带入输入框，页面内层局部概要有一处非阻断文案差异（第 9.4 节） | 通过 |
| A2 离线期间文件变化 | A2-1/A2-6：停机后改真实 HTML/CSS，重启显示最新修订与样式；A2-2/3：旧指认明确失效、展示原因与旧回执、不提供带入；A2-4/5：旧回执与旧修订提交均 409，拒绝后不静默重锚；A2-7/8：可清除并从当前修订重新指认 | 通过 |
| A3 站点存储留得住 | A3-1/2：重启前写入 localStorage 标记/计数与 IndexedDB；A3-3/4：完整重启后同源仍可读；A3-5：origin 未变且为新加载页面 | 通过 |
| B1 跨成果隔离 | 离线套件验证 A/B 独立 id、独立稳定子域 origin 与 capability；HTTP 服务校验 Host/路径边界。实现期间补充人工真机探针确认 A/B 同端口不同源互不可见、非当前实例跨源 fetch 被拒 | 离线自动；真机人工补充 |
| C1 换成果不串台 | 离线验证当前/非当前成果独立修订、有更新提示、切换后载入新修订、失效指认不沿用；R3 回归覆盖移除当前后重算下一成果修订/可用性；R1-4 覆盖他窗替换选区时本窗同步撤销。真实桌面补验：非当前 A 更新时当前 B 的 revision/页面/回执不变；当前 A 自身更新时旧回执立即失效并载入新构建，B 不受影响（第 9 节） | 通过 |
| D1 安全与撤销 | 离线覆盖错误/旧/已撤销 capability、错误 Host、目录穿越、符号链接逃逸、跨会话访问、端口冲突、损坏记录显式失败与修复、不静默换 origin。R5 回归确保打开失败不残留半套内存态 | 通过 |
| E1 M1 不回归 | 根 `npm test` 通过；M1 独立浏览器集成 398/398；M2 客户端静态断言不允许自动发送；A1-3 真机确认未发送。M2 分支真实模型往返与草稿暂缓更新的真实浏览器复跑仍沿用前轮结论 | 回归通过；真实模型链路未重跑 |
| F1 结论 | 机检、代码审查回归与真实桌面复验完成；用户于 2026-12-22 17:39 明确确认“接受现状，让 M2a 通过并把内层提示统一留作后续小修”。**M2a 通过**；内层提示文案统一登记为后续小修 NF-1（第 10 节） | 已通过 |

## 3. 代码审查 R-1～R-6 修复对账

审查原文见 [m2a-code-review-20261222.md](m2a-code-review-20261222.md)。

| Finding | 处置 | 回归证据 |
|---|---|---|
| R-1 P0 运行期修订变化后旧指认仍可带入 | 修复失效优先：服务端 stale 或他窗替换/清空选区时立即清本地选区并展示说明；快照按请求序号不倒退；`insertCitation` 改为先由服务端 `markInserted` 原子确认再写输入框，失败不写；成功后才标记 inserted | 真机 R1-1～R1-3（运行期改文件后新修订进入、旧选区撤销、stale 且无 `insertedAt`）；R1-4（他窗换选区同步撤销）；最终离线 276 项（含后续闭包与 watcher 回归） |
| R-2 P1 运行期缺失不撤销可用性、旧指认可复活 | `refreshArtifact` 失败分支与 `activate` 对齐：撤销该成果可用性、把未失效 target 标为 `staleReason=unavailable` 并持久化，移除其 watcher | 离线审查回归段：present→select→删除→refresh 后 `available=false`、target stale、context 非 current，恢复不自动复活旧回执 |
| R-3 P1 移除当前后新 current 用旧修订 | `remove()` 在当前成果被移除后，对新的 current 重算摘要、可用性或缺失状态，并刷新运行时 | 离线 R3 常规与缺失两分支：新 current revision 更新、旧 target 失效原因正确 |
| R-4 P1 8 个 watcher 上限下当前成果未监听 | 监听分配改为当前成果优先，满额时按优先级淘汰最低的非当前项 | 离线 R4：9 个成果时第 9 个成为 current 必被监听且总数仍为 8；切回后被挤掉者优先恢复 |
| R-5 P2 打开失败残留内存态被当有效 | `init()`/`repairStorage()` 失败回滚并清理内存会话、运行时、watcher、capability；`state()`/`context()` 要求存储可用 | 离线 R5：坏记录打开失败后内存清空；恢复流程后重新可用 |
| R-6 P2 摘要深度由 8 降为 6 | 恢复 M1 的 `MAX_WALK_DEPTH=8` | 离线 R6：第 7 层目录资源（超过旧 6 层上限）参与 digest 并使修订变化 |

## 4. 真机截图

- [重启后上一有效指认恢复](evidence/m2a-live/a1-restored-selection.png)
- [引用只进入输入框、未发送](evidence/m2a-live/a1-inserted.png)
- [离线修改并重启后旧指认失效](evidence/m2a-live/a2-stale.png)
- [清除后从当前修订重新指认](evidence/m2a-live/a2-reselected.png)
- [运行期改文件后立即展示旧回执失效](evidence/m2a-live/a2-runtime-stale.png)
- [另一窗口替换选区后本窗同步撤销](evidence/m2a-live/a2-other-window-replaced.png)
- [第二次完整重启后的页面与站点存储](evidence/m2a-live/a3-after-restart.png)
- 真实桌面补验：[第一次完整重启后 A 的站点存储](evidence/m2a-live-desktop-20261222/11-after-final-restart-A-build2-storage-persisted.webp)、[B 的独立站点存储与修订](evidence/m2a-live-desktop-20261222/14-B-fresh-valid-target-after-restart.webp)、[非当前 A 更新时当前 B 不变](evidence/m2a-live-desktop-20261222/15-fixed-C1-A-noncurrent-update-B-unchanged.webp)、[当前 A 更新后旧回执失效并载入构建 4](evidence/m2a-live-desktop-20261222/18-current-A-self-update-old-target-stale-banner.webp)、[第二次完整重启后恢复的指认带入输入框](evidence/m2a-live-desktop-20261222/25-second-restart-restored-citation-clean.webp)

## 5. 实现范围

- `packages/workbench-core/m2.js`：M2 纯状态、持久成果与修订、指认/回执、过期与更新提示规则。
- `packages/dsh-workbench/lib/m2-manager.js`：`ctx.storageDomain` 持久登记、单进程异步队列、文件监听优先级、capability/失效、损坏显式失败与修复。
- `packages/dsh-workbench/lib/m2-server.js`：稳定成果子域、只读页面与资源服务、Host/capability/CSP/路径校验、端口复用。
- `packages/dsh-workbench/client-m2.js` 与 `m2-assets/`：多成果切换、更新提示、移除确认、失效原因与清除、跨窗口选区对账、草稿暂缓、非阻断失败界面、受信壳与同源成果 iframe。
- `packages/dsh-workbench/index.js`、`index-m1.js`：M2 装配与缺少持久域时的 M1 回退；保留原工具与只读/不自动发送约束。
- `packages/dsh-workbench/verify-m2.mjs`、`verify-m2-live.mjs`：离线与真实环境可重复验收。
- 多类型成果只落 `kind`/`viewer`/`layout`/`adapterId` 等结构边界；本轮不实现其他查看器、版本对照、回退或标注。

## 6. 复跑方式

在仓库根目录执行：

```sh
npm test
node packages/dsh-workbench/verify-m1-integration.mjs
node packages/dsh-workbench/verify-m2-live.mjs
```

离线与 M1 集成使用临时文件、内存 `storageDomain` fake、真实 HTTP 与无头 Chrome，不需要模型凭据。真机脚本使用本机 DSH 应用与 Google Chrome，创建隔离临时 `DSH_HOME`、空白真实会话和固定端口 `45831`，结束时回收子进程；`45831` 须空闲。可用 `DSH_APP_BIN`、`DSH_BIN`、`CHROME_BIN`、`M2A_LIVE_WORKSPACE`、`M2A_LIVE_OUT` 覆盖本机路径；`--keep` 保留临时环境供排查。脚本只验证 A1/A2/A3/R1，不调用模型。

## 7. 未纳入本轮

- 其他查看器适配器、版本对照/回退、标注；M2b 及后续迭代。
- M2 分支下真实模型 5 轮往返与草稿暂缓更新的真实浏览器复跑；本轮跑 M1 独立集成、根回归和 M2 离线/真机隔离环境。
- F1 已由用户于 2026-12-22 17:39 明确确认，M2a 通过；内层提示统一留作后续小修 NF-1（第 10 节），不属于本轮功能交付。

## 8. 修订范围修复：静态引用闭包（2026-12-22 补记）

M2a 真机验收发现：同目录呈报 A/B 两件 HTML 时，原实现把入口所在目录的整棵目录树算作每件成果的修订。只改 A 的入口，B 的 revision 也会变，当前 B 被自动重载，B 的有效指认被标为 `stale(revision-changed)`（违反尺子 C1）。此后修订范围改为**入口文件 + 它静态可达的相对引用闭包**：

- 入口 HTML 的 `src`/`href`/`poster`/`data`/`srcset` 等引用；`url()`/`@import` 只从真正的样式来源读取：外链 CSS 文件、`<style>` 块与 `style` 属性（含 SVG 的 `style` 属性；CSS 注释先忽略）；JS 的静态 `import`、`export ... from`、动态 `import()`（支持多行、注释与空白）；图片等叶资源。引用可传递（如 CSS → 图片、JS → JS）。
- 另一个 HTML 入口是独立成果边界。兄弟入口、它的私有资源与无关文件不进入本成果摘要；被多件成果共同引用的共享资源变化则同时影响两者。
- 成果登记、切换、移除不参与摘要计算，不会让未改文件的成果 revision 变化或使有效指认失效。

当前适用边界（没有自动发现清单，后续可在 `m2-manager.js#_references()` 上按需扩展）：

- **运行时拼接 / fetch**：脚本运行时拼出的 URL（如 `fetch("./data.json")`、变量拼接或模板插值后的地址）不在闭包内，改这类文件不会触发新修订。
- **绝对 URL**：`http(s)://`、根路径 `/...`、`data:` 不跟踪。
- **HTML 入口边界**：iframe、链接或 include 的另一个 HTML 视为独立入口；它内部资源变化不会自动传给父入口。
- **JS 词法近似**：不是 JS 解析器。扫描前把注释换成空白、字符串/模板字面量整体换成占位符，因此模板表达式 `${...}` 内不扫描 import；正则字面量未做专门词法处理，其中形似引号或注释的文本可能干扰识别。
- **内联 `on*` 事件属性不扫**：`onclick` 等内联事件属性中的代码不解析；脚本引用只从 `<script>` 正文与外链 JS 文件读取。普通 HTML 文本、注释及非 `style` 属性里的 `url(...)`/`@import` 文本不是样式引用；运行时由 DOM 写入的样式/脚本也不跟踪。
- **根内符号链接不跟踪**：依赖路径任一级遇到符号链接（即使指向根内）都会跳过，只解析根内普通文件。
- **截断上限**：单件成果的引用闭包最多 **1000** 个文件、路径深度最多 **8** 层（`MAX_WALK_FILES`/`MAX_WALK_DEPTH`）；达到上限后剩余资源静默不计入摘要。`node_modules`、`.git`/`.hg`/`.svn` 与点开头的路径段会被跳过。
- **其他静态扫描边界**：`<base href>`、import maps、Worker/Service Worker 内部加载，以及不含相对字面量的复杂动态加载不在本轮范围。

回归：`verify-m2.mjs` 增加了同目录多成果隔离（入口/私有资源/传递依赖/共享 CSS、JS/兄弟增删/登记切换与移除）、多行 ESM（含多行 import、多行 export-from、跨行动态 import，及注释/字符串/模板/普通语句不误判）、样式来源边界（外链 CSS、`<style>`、`style` 属性与 SVG 样式为真实来源；脚本正文、HTML 文本、注释、其他属性与 CSS 注释里的 `url(...)` 文本不进入闭包；共享 CSS 与传递引用保留）、真实 fs.watch 同目录回归（写 A 入口后，A/B watcher 收到事件并完成重算，B revision/viewedRevision/target 不变、status 回 ready）、根内符号链接文件/目录链接不进入闭包的断言，以及非文本资源不做 UTF-8 解码的断言。本次补充后 M2 离线套件 276 项通过。

## 9. 真实桌面补验（2026-12-22 17:18–17:24）

本节补的是自动化隔离环境之外的、本机 macOS 已解锁桌面上的真实 `DeepSeek Harness.app` 侧栏实测：当前会话 `session-e61081c1-67e6-41b4-8a48-2f7ee608aab3`，cwd `AI 统一`，夹具为同目录 `m2a-live-check/alpha.html`、`beta.html` 与相对 `probe.css` / `probe.js`。截图、状态摘录、逐条现场记录和最终日志在 [evidence/m2a-live-desktop-20261222/](evidence/m2a-live-desktop-20261222/observations.md)。

### 9.1 同目录 A/B 与运行期更新

| 验收点 | 真实桌面观察 | 判定 |
|---|---|---|
| B1 独立 origin 与站点存储隔离 | A origin `http://wb-e328e113.localhost:45831`，localStorage/IndexedDB 均为 `artifact:"alpha"`、`token:"ALPHA-DESKTOP-7B2F"`、`count:2`、`writtenAt:"2026-12-22T08:53:37.039Z"`；B 初始为空，写入后为 `artifact:"beta"`、`token:"BETA-DESKTOP-41C9"`、`count:4`；A 再写第 2 次后 B 仍只有 BETA，没有 ALPHA 数据 | 通过 |
| C1 修复后，只改非当前 A 不扰动当前 B | 17:20:55 +08:00 左右只把 A 的构建标记 2→3；current 仍是 B，B 的 revision `rv-86a21547…`、viewedRevision、页面身份（17:20:21）和有效回执 `WB-7a8ca4ae` 均不变，B 未重载；A 列表项出现新修订提示。手动切到 A 后载入「构建 3」，ALPHA 两库仍 count 2 | 通过 |
| C1 当前 A 自身更新：旧回执失效并载入新修订 | 17:21:37 左右只把 A 的构建标记 3→4；A 立即显示旧回执 `WB-849d9f3f` 失效、原因 `revision-changed`，页面自动载入「构建 4」；B 仍 `rv-86a21547…`，`WB-7a8ca4ae` 仍有效。随后在 A 构建 4 重新选取 `#subject`，获得有效回执 `WB-38e30bd5`；A 的 `revision=viewedRevision=rv-d3b7d082…`，A/B 两个 target 均 `stale:false` | 通过 |

### 9.2 两次完整重启与最终恢复

| 验收点 | 真实桌面观察 | 判定 |
|---|---|---|
| A3 第一次完整重启（17:19） | 真机窗口重载后当前仍是 A「构建 2」，稳定 origin 未变，ALPHA 两库仍 count 2、writtenAt 不变；切 B 后两库仍为 BETA/count 4，未出现 A 数据；B 重载后能重新指认，回执 `WB-7a8ca4ae` | 通过 |
| A1/A3 第二次完整重启（17:22） | 退出旧宿主重开真实应用：宿主新进程 13842、新 GUI 地址 `http://127.0.0.1:55078`。当前仍是 A「构建 4」，`revision=viewedRevision=rv-d3b7d082…`；ALPHA 两库仍 count 2、writtenAt `2026-12-22T08:53:37.039Z`，A 页面身份更新为 17:22:47；相对 CSS「已加载」、相对 JS「已执行」。服务端持久状态中 A 回执 `WB-38e30bd5`、B 回执 `WB-7a8ca4ae` 均 `stale:false`、`staleReason:null`，带 A 回执查询 `workbench_context` 得 `targetStatus:"current"` | 通过 |
| A1-2/A1-3 恢复的指认能带入且不发送 | 在重启后的真实窗口点击“引用到下一句”：输入框出现一条引用，状态显示“已放入输入框（未发送）”；服务端 A 的 `insertedAt` 从 null 变为 `1797931418529`（2026-12-22 17:23:38.529 +08:00），B 的 `insertedAt` 仍 null；未发送消息 | 通过 |

现场原始状态（未提交，因含本机已呈报会话的运行时信息）保存在工作区的 `m2a-live-evidence/desktop-20261222/`；本报告提交了截图、现场记录与最终日志副本。为免把左侧会话和其他工作区画面带入仓库，提交的 5 张截图只裁出右侧共享案台（工作区保留完整原图），包括第一次重启后的 [A 存储](evidence/m2a-live-desktop-20261222/11-after-final-restart-A-build2-storage-persisted.webp)、[B 独立 origin 与存储](evidence/m2a-live-desktop-20261222/14-B-fresh-valid-target-after-restart.webp)、[非当前 A 更新时 B 不变](evidence/m2a-live-desktop-20261222/15-fixed-C1-A-noncurrent-update-B-unchanged.webp)、[当前 A 自身更新旧回执失效](evidence/m2a-live-desktop-20261222/18-current-A-self-update-old-target-stale-banner.webp) 和 [第二次完整重启后指认带入输入框](evidence/m2a-live-desktop-20261222/25-second-restart-restored-citation-clean.webp)。

### 9.3 最终代码机检复跑

在报告收尾时再次以最终代码运行：

- `npm test`：退出码 0，12.05 秒；最终 M2a 离线 **276 项通过**；日志见 [final2-root-npm-test.log](evidence/m2a-live-desktop-20261222/final2-root-npm-test.log)。
- `node packages/dsh-workbench/verify-m1-integration.mjs`：退出码 0，29.25 秒；**398/398 通过**；日志见 [final2-m1-integration.log](evidence/m2a-live-desktop-20261222/final2-m1-integration.log)。

### 9.4 已知非阻断毛边与 F1

第二次完整重启后，**成果页内层壳自己的“已选概要”区域**显示“尚未选取”（页内壳的局部选区随页面重载清空），与此同时**外层共享案台**的“已选元素 `<span>：#subject`”、“引用到下一句”和服务端有效回执均已恢复，点击后确实只进入真实输入框。这是同一事实的两处提示文案不一致，属非阻断的界面毛边；功能尺子 A1-2 仍满足，本轮没有为它继续改代码。用户已于 2026-12-22 17:39 接受该现状并确认 M2a 通过，将内层提示统一留作后续小修 NF-1（第 10 节）。

**没有被本轮观察到的**：指认误失效、重启丢失有效回执、站点存储丢失、A/B 数据串扰、旧回执被用于写入输入框。上述均为真实桌面实测结果；用户已于 2026-12-22 17:39 基于该结果明确确认 F1 通过。确认仅接受已记录的现状，不改变上述证据范围，也不表示 NF-1 已完成。

## 10. F1 用户确认与后续项

2026-12-22 17:39（Asia/Shanghai），用户对 F1 的确认原文：

> 接受现状，让 M2a 通过并把内层提示统一留作后续小修

- **F1：通过。** 用户接受第二次完整重启后内层局部“已选概要”提示不一致的现状，明确确认 M2a 通过。
- **NF-1（后续小修，不属于 M2a 阻断项，尚未开工；已登记为工单 WI-362）：** 重启后内层壳应同步说明页面已重载、外层已恢复的指认仍可引用，或恢复页内选区高亮；仍需保持实际引用只进入输入框、不自动发送。本报告提交时不改功能代码，也不将 NF-1 记为已完成。
- **范围边界：** 本次 F1 确认不包含工作区点击 `.html` 自动进入共享案台的入口集成，该范围仍独立待定；不改变已批准的 M2a 范围。
