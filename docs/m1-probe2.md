# M1 探针 2：同源外框内的元素 / 文字选取

- 状态：**真机通过（2026-12-21 23:25 CST，用户回复「探针2通过」）。**
- 先决条件：探针 1 已于 2026-12-21 17:21 CST 真机通过（见 [m1-probe1.md](m1-probe1.md)）。
- 范围：只回答一个问题——**在「外框」与「成果」同源时，能否稳定指认元素与文字，并用不写进成果的描边把它们标出来，同时不放松成果自己的 CSP？**
- 不回答：指认如何上传到 Host、如何进入下一次模型上下文（探针 3），以及 M2 的稳定 origin、跨重启恢复和完整隔离。

## 真机结论

用户按本文的真机步骤完整重启 DSH 后，从右侧栏 `+` 引导页打开「探针 2 · 同源外框」并完成确认；2026-12-21 23:25 CST 用户回复 **「探针2通过」**。据此确认：**在 DSH `0.3.0-rc.4` 桌面端的正式 `sidebarRightTabs` 页面标签里，同源外框能稳定指认元素与文字，并把逐元素 / 逐行的描边画在成果之外，同时保留成果自带的严格 CSP 与按钮脚本。** 这不等于 M2 的稳定 origin / 跨重启恢复，也不等于指认已经进入下一次模型上下文（探针 3）。

本节的离线证据全部来自 headless Chrome 的合成夹具；DSH 真机结论来自用户上述确认，没有把离线截图冒充真机截图。

## 要回答的技术问题

要准确指认元素/文字，代码需要读到**渲染后**的 `document`、`getSelection()`、`Range.getClientRects()` 和元素矩形。DSH 页面标签在 `dsh-app` origin，HTML 预览在独立的 `127.0.0.1:<port>` origin；页面标签不能直接读预览文档。

探针 2 因此把职责拆成两层：

```text
DSH 页面标签（dsh-app origin）
  └─ iframe：外框 shell.html（http://127.0.0.1:<random>/probe2/<token>/shell.html）
       └─ iframe：成果 fixture.html（同一 127.0.0.1、同一端口、同一 token 路径）
```

1. DSH 页面标签正文只负责从 Host 取一个临时本地 URL，并嵌一层外框 iframe。
2. 外框和成果落在**同一个真实 origin**，所以外框脚本能直接读成果文档、监听成果手势、计算真实矩形。
3. 所有描边都画在外框自己的 overlay 上；不往成果里注入脚本、样式或高亮节点，也不放松成果自带的 `meta` CSP。

这不是把 DSH 页面标签与成果说成同源：**DSH 页签对成果仍是跨源**。同源的是「外框」和「成果」这一对。

## 最小实现

全部位于 `@local/dsh-workbench`，`@local/html-live-preview` 的预览行为与代码未改。

- [client.js](../packages/dsh-workbench/client.js)：新增第二个正式 `sidebarRightTabs` 页面 kind `workbench-probe2`（id `@local/dsh-workbench/probe2`）与引导入口「探针 2 · 同源外框」；正文只拉 Host URL、嵌外框。探针 1 的 kind、标题判读与引导入口保留。
- [index.js](../packages/dsh-workbench/index.js)：Host 注册 `POST /api/dsh-workbench/probe2/open`（`connection.fetch.register`，`requestBody: 'buffered'`）；懒启动以下临时服务并返回 `shellUrl`。
- [server.js](../packages/dsh-workbench/server.js)：单次插件加载内随机端口 + 128 位随机 token；只服务六个固定夹具文件，不读用户工作区、不接受任意路径；提供外框响应自己的紧 CSP；错误 / 过期 token 返回 403；插件卸载时先摘路由再关端口。
- [probe2/shell.html](../packages/dsh-workbench/probe2/shell.html)、[shell.css](../packages/dsh-workbench/probe2/shell.css)、[shell.js](../packages/dsh-workbench/probe2/shell.js)：外框界面与选取逻辑；`选取元素` / `选择文字` / `暂停选取` 三态，外加 `清除`、定位与文字详情、未改写审计行。
- [probe2/fixture.html](../packages/dsh-workbench/probe2/fixture.html)、[fixture.css](../packages/dsh-workbench/probe2/fixture.css)、[fixture.js](../packages/dsh-workbench/probe2/fixture.js)：一份带标题、核心指标、渠道条、行动清单和可点按钮的示范经营简报；HTML 内自带 `meta CSP`（`default-src 'none'; script-src 'self'; style-src 'self'; …`，无 `unsafe-inline` / `unsafe-eval`），脚本是外部 ES module，并用 `MutationObserver` 记录自身 DOM 变更次数。
- [verify-probe2.mjs](../packages/dsh-workbench/verify-probe2.mjs)：离线装配、CSP / token 静态检查，以及真实 Chrome（DevTools Protocol + `Input.dispatchMouseEvent`）真实鼠标点击和拖选的 65 项检查。

### 选取如何工作

- **元素**：在成果 `document` 上以 capture 监听 `click`，阻止成果自己的链接 / 按钮激活；用 `getBoundingClientRect()` 取元素框，画到外框 overlay。定位优先使用**唯一 id**（`#report-title`）；没有唯一 id 时，从最近的唯一 id 祖先向下拼 `tag:nth-of-type(n)` 路径（实测 `#report > section:nth-of-type(1) > article:nth-of-type(1) > p:nth-of-type(1)`），并由 `querySelectorAll` 复验只命中一个元素。
- **文字**：不阻止浏览器原生拖选；在 `selectionchange` 的下一帧读 `getSelection()`，复制 `Range`，用 `toString()` 取文字、`getClientRects()` 取每一行矩形并逐行画描边；定位显示为 `#insight · 文字节点 [0, 56)` 这样包含容器和文字节点偏移的形式。选区跨行、容器宽度变化时，`Range` 的实时矩形会跟着变，overlay 重新计算。
- **暂停**：不拦截任何事件，成果恢复原生交互——用来证明外框的选取没有破坏成果自己的脚本、按钮与滚动。
- **未改写审计**：每次指认前后读一次成果 `outerHTML` 并比较；同时比较成果的 `meta CSP` 字符串，并读取成果自身 `MutationObserver` 记录的变更计数。这三个数只作探针证据，真实工作台在大页面上不应每次指认都做完整 `outerHTML` 序列化。

### 范围与安全边界（探针级）

- 随机端口和一次性 token 表示**每次加载都是新 origin**；探针 2 不承诺跨重启同源，也不实现 M2 的 per-workbench 稳定 origin。
- 外框只服务六个固定夹具文件；不是任意成果文件的预览器，不读取用户工作区。
- 外框的 `frame-ancestors` 只允许 `'self'`、本机 `127.0.0.1` / `localhost` 和 `dsh-app` 壳来源，不含 `*`。
- 外框与成果同源意味着**外框能读成果**，也意味着必须信任成果不反过来破坏外框；这是探针 2 为验证读取能力主动选择的前提，不是最终安全模型。
- 只验证标准 HTML DOM 的文本节点与元素；未验证跨段落/表格的自然文字选区、Shadow DOM、嵌套 iframe、图片内文字（OCR）、视频时间范围、其他制品格式。

## 离线验证（已完成）

运行：`npm test`（由根脚本依次跑既有预览三组回归、探针 1、探针 2）。探针 2 的检查项 **65 项全部通过**，环境为 macOS + Node v24.14.1 + 真实 headless Google Chrome；不是替 DSH 真机做结论。

实测要点：

| 检查 | 结果 |
|---|---|
| 外框与成果的真实 origin | 完全一致（例如 `http://127.0.0.1:64624`），外框能读内层 `document` |
| 成果自带 CSP | `default-src 'none'`、`script-src 'self'`、`style-src 'self'`；无 `unsafe-*`；外部 module 脚本正常执行 |
| 标题元素选取 | 点 `h1` 得到 `#report-title`；overlay 框 `x=34, y=185.58, w=290.77, h=72.53`（外框页坐标）与「元素 rect + iframe 左上角」逐项一致 |
| 无 id 标签选取 | 结构路径经 `querySelectorAll` 复验唯一命中，overlay 旧框被替换为新目标框 |
| 文字拖选 | 真实鼠标拖选整段 56 字；外框读到与原生选区**完全一致**的文字；480 宽下 3 行 = 3 个描边框，每个框与 `Range.getClientRects()` 的对应行框一致 |
| 480 → 380 窄宽重排 | 文字内容不变；行框从 3 行变 4 行，overlay 跟随更新且无残留旧框；外框与成果均无横向溢出 |
| 未改写 | 每次指认前后 HTML 未改、CSP 未改；成果自身 observer 的变更计数保持 0；夹具源文件 SHA-256 流程前后一致 |
| 暂停模式 | 成果自己的「记录一次已读 · 0」按钮被真实鼠标点到后变为「记录一次已读 · 1」，说明脚本和点击仍工作 |

证据截图（真实 headless Chrome 截图，模拟右侧栏宽度）：

- 元素选取：[probe2-element-480.png](evidence/probe2-element-480.png)
- 文字拖选 + 逐行描边：[probe2-text-480.png](evidence/probe2-text-480.png)
- 380px 窄宽重排：[probe2-text-380.png](evidence/probe2-text-380.png)

说明：这些截图来自合成的示范经营简报夹具，不是用户真实成果，也不是 DSH 真机截图。

## DSH 真机操作（已通过，供复核）

以下步骤已于 2026-12-21 23:25 CST 由用户确认通过，保留为复核步骤。

探针 2 改的是已通过 profile `link:` 接入的 `@local/dsh-workbench` 包的代码；**没有新增 profile 依赖**。由于插件客户端代码在 DSH 进程里加载，需要一次完整退出再重启才会拿到新页面 kind 与 Host 路由（仅刷新页面不够）。

1. **正常退出 DSH，再重新打开 DSH**。回到任一会话，展开右侧栏。
2. 点右侧标签条末尾的 **`+`**，引导页现在应有两条入口：「探针 1 · 页面标签」和「**探针 2 · 同源外框**」。点「探针 2 · 同源外框」。
3. 页面标签应打开深色外框：左上写「共享案台 M1 · 探针 2 / 同源外框选取」，右上绿色胶囊应写「**同源可读 · 127.0.0.1:<port>**」，中间是暖色经营简报，底部是指认详情与审计行。
4. **元素选取**：默认「选取元素」应高亮。点大标题「周末复购，才是这个冬天的增量」：
   - 整个标题外侧出现橙色描边框；
   - 底部出现「已指认元素」、「定位 `#report-title`」、标题文字；
   - 审计行显示「本次指认前后 HTML 未改：是 · 成果自带 CSP 未改：是」。
   再点任一指标小标题「周末复购率」，描边应移动到该标签，定位变成结构路径（`#report > section:nth-of-type(...) > …`）。
5. **文字选取**：点「选择文字」，从「十二月的增长」开始按住拖到「…更划算。」（整段），松开：
   - 每一行文字上都有矩形描边（右侧栏窄时，行数会随容器宽度变化）；
   - 底部显示「已指认文字」、「文字 · 56 字」、`#insight · 文字节点 [0, 56)`、整段文字；
   - 审计行仍显示 HTML 未改、CSP 未改。
6. **暂停选取**：点「暂停选取」（或先「清除」），点简报底部按钮「记录一次已读 · 0」。按钮文字应变成「**记录一次已读 · 1**」。这说明暂停后成果自己的点击与脚本没有被外框锁死。
7. 如果右侧栏可以拖动改宽，可在一次文字选区仍高亮时把栏改窄：描边应跟随重排，不能停在旧的行位置。

### 判读与停止条件

| 真机现象 | 结论 | 下一步 |
|---|---|---|
| 引导页出现「探针 2 · 同源外框」并正常打开；右上显示绿色「同源可读」；标题/指标/整段文字都能准确描边；暂停后成果按钮计数从 0 到 1 | **探针 2 通过** | 记录用户原话与截图，才进入探针 3 的设计 |
| 引导页没有探针 2 入口、Host 路由报错、页面空白、iframe 被拒绝嵌入，或外框显示「未接通成果」 | **探针 2 未通过** | 保留原始报错与截图，停在方案层；不要进入探针 3 |
| 能打开但某些指认不准（例如文字框错位、无描边、描边滞留旧位置），或点击仍被拦截导致成果按钮不动 | **探针 2 未通过 / 部分未通过** | 记录具体失败项，不把局部成功当通过 |
| 插件加载失败、右侧栏异常 | 立即停止 | 回滚本次代码变更并正常退出重启；不继续 |

如果重启后旧探针 1 标签还在（探针 1 的恢复结论已通过），不需要关闭它；探针 2 从 `+` 引导页新开即可。

## 这还没有证明什么

- 没有验证「指认进入下一次真实模型上下文」——那是探针 3，见 [m1-probe3.md](m1-probe3.md)（实现完成、离线通过，DSH 真机待确认）。
- 没有真实 HTML 成果的连续 5 轮修改、写后自动更新、最小安全护槛、撤销/生命周期或文件写入；这些不属于探针 2。
- 没有实现 M2 的稳定 origin 或跨重启恢复；当前随机端口仅用于探针 2。
- 没有验证多制品（Markdown、图片、视频、Word、PPT、Excel）的指认方式；本轮只验证标准 HTML DOM 的元素和文字选区。
