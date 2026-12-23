# 共享案台 M4b · 版本线生产接线验收说明

- 日期：2026-12-23
- 状态：**实现与自动化验收完成；仍待用户验收，不写入验收结论**
- 范围：已批准的 M4b 语义版本线、版本面板、原地只读旧版与旧版→当前文字对照。不恢复写回，不扩展制品类型。

## 交付范围

在同一份 HTML 成果上提供一条可追溯的版本线：

- 连续自动保存经空闲边界归并为一个版本；内容没变不新增，改回当前版内容不新增，改回更早版本内容仍新增。
- 初始版、连续版本号、当前版、提交时间和中性变化摘要；最多保留 20 个版本 / 30 天，当前版保留，版本号不复用。
- 捕获失败、快照缺失或原有 `not-captured` / `incomplete` 记录使用不可用占位，不拿当前版或相邻版冒充旧内容。
- 旧 M4a 历史数据迁移为版本线，保留原顺序、快照、时间、入口和不可用原因；不在迁移时假装重新归并。
- 右上控制簇保留版本身份与「案台」把手；版本面板使用非模态 Popover，支持 ↑/↓、Home/End、Enter、Esc 和焦点返回；面板与工具坞互斥。
- 旧版在同一阅读区用受隔离的只读快照呈现；变化视图只对照所选旧版 → 当前版的入口页可见文字，并说明文件变化；不可用版不提供内容或「看变化」。
- 看旧版或变化期间当前版推进不自动切帧；回到当前后按正常流程应用，并恢复原有滚动位置与指认（失效按 M3 规则诚实标注）。
- 390 窄栏不横向溢出，版本身份入口保留；有指认时面板内部滚动，不遮住选区条，也不取消指认。

## 验证命令与结果

### 1. M4b 专用验收

```bash
npm run verify:m4b
```

该命令依次运行核心验收与真实 Chrome 验收。本次最终结果：

- `packages/dsh-workbench/verify-m4b-core.mjs`：**237 项断言通过**。
  - 覆盖首版、空摘要归并、稳定边界、相同内容不新增、改回当前不新增、改回更早内容新增、中性摘要回退。
  - 覆盖无快照存储的不可用占位、`activate` / `present` 切换 flush、启动恢复遗留 pending、移除时清计时器。
  - 覆盖 M4a 历史迁移与持久化、20 版 / 30 天裁剪、版本号不复用、快照与历史回收、元数据合法性。
  - 覆盖快照文件缺失时不回退到当前页。
- `packages/dsh-workbench/verify-m3.mjs`：**真实 Chrome（CDP）+ 真实 Manager/Server 122 项通过**，包含 M3/M4a 既有回归与 M4b 新流程。
  - 覆盖真实保存归并、无变化不新增、改回当前与改回更早版本、版本顺序与当前版。
  - 覆盖版本面板开关、互斥、当前版/正在看标记、说明与保留策略文案、键盘导航、Esc 只返回到入口焦点。
  - 覆盖旧版只读、链接与表单中和、真实快照的文字变化对照、不可用占位与快照缺失降级。
  - 覆盖可见文字完全未变但资源变化时，版本摘要如实写「更新了页面资源」；变化视图显示「入口页可见文字没有变化」、无编造改动块、列出变化的资源文件，且不用相邻版本替代。
  - 覆盖选中后的版本身份入口、面板不遮选区条、指认与选区保持、旧版期间自动更新门控、返回后滚动和选区恢复。
  - 覆盖当前版推进后的版本身份同步、390 窄栏与完整流程无未处理脚本错误。
  - 截图捕获前等待过渡稳定，避免动画残影混入证据图。

### 2. 全量离线回归

```bash
npm test
```

本次最终结果（退出码 0）：

- `html-live-preview`：`verify:route`、`verify:client`、`verify:host` 全部通过。
- `dsh-workbench`：**280 项通过**。
- `dsh-workbench` M2b 入口：**75 项通过**。
- 无顶层/嵌套测试失败。

> `npm test` 会刷新 `docs/evidence` 下 6 张既有探针截图。最终已按 M4a 的交付约定恢复这些动态产物，避免把测试运行的像素差异混入本次改动。M4b 新增的 8 张证据图由真实 Chrome 验收生成并保留。

## 证据文件

真实 Chrome 本次生成的 M4b 证据（位于 `docs/evidence/`）：

- `m4b-panel.png`：版本面板与归并说明。
- `m4b-old-version.png`：只读旧版与版本上下文条。
- `m4b-diff.png`：旧版 → 当前版文字对照。
- `m4b-unavailable.png`、`m4b-panel-unavailable-row.png`、`m4b-snapshot-missing.png`：不可用占位与快照缺失。
- `m4b-narrow-panel.png`、`m4b-narrow-old.png`：390 窄栏面板与旧版阅读。

验证脚本：`packages/dsh-workbench/verify-m4b-core.mjs`、`packages/dsh-workbench/verify-m3.mjs`。专用命令入口：根目录与工作台包的 `verify:m4b`。

## 主要改动位置

- `packages/dsh-workbench/lib/m4-versions.js`：版本线纯模型、归并、迁移、回收与对外版本形状。
- `packages/dsh-workbench/lib/m4-history.js`、`lib/m2-manager.js`、`lib/m2-server.js`、`index.js`：版本状态接入、提交边界、能力保护的快照/差异复用。
- `packages/workbench-core/m2.js`、`packages/dsh-workbench/client-m2.js`：父级状态与 `versions` / `versionPolicy` 转发。
- `packages/dsh-workbench/m2-assets/shell.html`、`m3-shell.js`、`m3-shell.css`、`m4-history.css`：控制簇、Popover 版本面板、上下文条、只读/变化/不可用视图与窄栏样式。
- `packages/dsh-workbench/verify-m4b-core.mjs`、`verify-m3.mjs`、`verify-m2.mjs`：M4b 新验收与既有安全回归适配。
- `package.json`、`packages/dsh-workbench/package.json`：新增 `verify:m4b` 专用入口；保留 `verify:m4a` 兼容别名。
- `docs/m4b-production-design.md`：本轮实现与验收契约。

## 已知边界与遗留

- 本次不包含把旧版写回/恢复为当前版、编辑旧版、任意两版对比、分支/标签/导出或其它制品类型。
- 版本是自动保存归并后的语义版本，不是每次保存的修订列表；M4a 迁移保留每条旧历史为独立版本，不重新归并。
- 变化视图只比较两个完整快照的入口页可见文字并给出文件变化说明，不是像素、样式或通用代码级 diff。
- 版本线只读取版本快照，不修改当前源文件或旧快照；不新增写接口。
- 浏览器边界仍为现行 localStorage/ESM 场景；不引入 Service Worker 或 PWA。
- 自动化测试通过只是执行侧证据，**不代表用户验收**。
