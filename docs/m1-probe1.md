# M1 探针 1：页面标签在 DSH 重启后恢复

- 状态：**真机通过（2026-12-21 17:21 CST，用户回复「探针1通过」）。**
- 日期：2026-12-21
- 范围：只回答一个问题——**正式 `sidebarRightTabs` 页面标签的布局，是否在 DSH 完整退出并重启后还在？** 不验证预览内容、表单、滚动、指认或模型上下文。

## 真机结论

用户按文末操作完成两次完整重启：第一次加载并从引导页打开 `M1 探针 1 · P1-…`；第二次重启后，旧标签自动还在，界面判为「已恢复」——打开时固定的旧标题与本次插件加载标识不同。据此确认：**DSH `0.3.0-rc.4` 桌面端完整重启后，正式 `sidebarRightTabs` 页面标签布局会恢复。** 这不等于页面内状态、临时内容标签或浮窗会恢复，也不等于 M2 的稳定 origin 承诺。

## 为什么先做这个探针

安装包 `@deepseek-ai/dsh-client-ui-sidebar-right`（DSH desktop `0.3.0-rc.4`）的 README 写明：每个会话的布局、标签身份与选中项保存在当前浏览器的 localStorage `dsh.sidebar-right.v1.<sessionId>`，**刷新**时在渲染前恢复；临时内容标签与浮窗刷新后关闭。文档没有把「DSH 完整重启」列为已验证事实，因此这里不把「刷新会恢复」写成「重启会恢复」。探针 1 只测这个边界。

页面类型必须走正式的两段注册，而不是用 `openContent` 的临时内容：

1. `ctx.sidebarRightTabs.register({ id, kind, title, guide })`；
2. `ctx.slots.register` 到 `sidebar.right.pane.tab`，key 等于 `definition.id`。

## 最小实现

新增独立 workspace 包 `@local/dsh-workbench`（`packages/dsh-workbench/`），不修改 `@local/html-live-preview` 的任何行为：

- `kind`: `workbench-probe1`；`id`: `@local/dsh-workbench/probe1`。
- 引导页入口：**探针 1 · 页面标签**。
- 正文只显示两项：打开时被布局记录固定的标签标题、本次插件加载标识。
- 每次插件加载生成新的 `LOAD_TAG`（形如 `P1-ABC123`）；标签标题在打开时固定成 `M1 探针 1 · P1-ABC123`。
- 如果重启后打开的是旧标签，标题仍是**旧** `LOAD_TAG`，正文显示**新** `LOAD_TAG`，并显示「已恢复」。
- 如果从引导页重新打开，新标签的标题等于当前 `LOAD_TAG`，正文显示「本次加载中新打开」。
- Host 入口为空操作；没有路由、文件读取、工作台内容或指认为探针 1 预支。

离线检查 `npm test` 会同时跑既有预览回归（route / client / host）与新包 `verify-probe1.mjs`。离线检查只能证明注册形状与判读逻辑，不是真机证据。

## 真机操作（需要两次完整重启）

### A. 让 DSH 加载探针包

1. **先正常退出 DSH，再重新打开 DSH**（不是刷新页面）。这一步让新包进入运行中的进程。
2. 在任一会话里，打开右侧栏。点右侧标签条末尾的 **`+`**（新增/引导页），应出现「**探针 1 · 页面标签**」入口。
3. 点它，应该打开一个名为 `M1 探针 1 · P1-…` 的页面标签。正文应显示：
   - 提示：「本次加载中新打开：重启 DSH 后再看，标签应仍在且本次加载标识会变化。」
   - 「打开时固定的标签标题」与「本次插件加载标识」两行的 `P1-…` **相同**。
4. **保持这个标签在右侧栏（不要关闭）**，然后进入 B。

### B. 真正的重启恢复探针

5. **再次正常退出 DSH，再重新打开 DSH**（完整退出，不是刷新）。
6. 回到同一个会话，**不要先从 `+` 引导页点开探针**。直接看右侧栏：上次那个 `M1 探针 1 · P1-…` 标签是否还在。

### 判读

| 现象 | 结论 | 下一步 |
|---|---|---|
| 标签自动还在，标题是旧 `P1-…`；正文显示新 `P1-…` 且提示「已恢复」 | **探针 1 通过** | 记录截图/原话，再进入探针 2 的调研与设计 |
| 标签不在了，但引导页还能点开；或标签在但正文显示「本次加载中新打开」、标题与本次加载标识相同 | **探针 1 失败/未被证明** | **停在方案层**改「重启后如何恢复布局」的方案，不以重开冒充恢复，不开始探针 2 |
| 插件加载报错、右侧栏异常，或同一会话找不到 | 记录原始报错，回滚本次 profile 变更后回到方案层 | 不在错误状态下继续 |

如果重启后右侧栏是收起状态，先展开右侧栏再观察同一个会话；不要从引导页重新点探针标签。只收起/展开不会创建新标签。

## Profile 接线与回滚

2026-12-21 16:39 CST，在 `~/.dsh/profiles/desktop`：

- `package.json` 的 dependencies 增加 `"@local/dsh-workbench": "link:/Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench"`（14/14 直接依赖均在）。
- `dsh.profile.bundles` 在 `@local/html-live-preview` 后增加 `@local/dsh-workbench`。
- 用 profile 指定的 `pnpm@11.28.5` 运行 `install --ignore-scripts --prefer-offline`；新链接指向本仓，顶层 `node_modules` 条目数与备份一致（155）。
- 切换前备份：`/Users/xudong/Documents/deepseek-harness/.m1-probe1-backup-20261221-163945/`（含 `package.json`、`pnpm-lock.yaml`、锁与 `node_modules.before-probe1` 克隆）。备份不进仓库。

若探针或加载异常，先正常退出 DSH，再恢复备份中的 profile 文件与链接状态；具体路径和哈希见该备份目录。不要在该 profile 里做其他插件的升级。

## 代码记录

- `@local/dsh-workbench` 初版提交：`108fa64 probe: add minimal right sidebar page tab for restart test`
- 既有 `@local/html-live-preview` 在 M1 探针 1 中零行为修改。
