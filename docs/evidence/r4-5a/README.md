# R4-5a 桌面可访问性与兼容基线实测

> **单插件收敛注记（2026-12-30）**：`verify-r4-5a-live.mjs` 等探针的隔离 profile 已改为只链接 `@local/dsh-workbench`，默认输出改到 `docs/evidence/single-workbench/` 下的专用子目录，避免覆盖本报告的历史产物。本文的 `out-fix/` 57 PASS / 0 FAIL 是 2026-12-29 两包时期的历史 live 结果，本轮未重新运行；复跑请使用 `R45A_LIVE_OUT=/tmp/r45a-recheck node docs/evidence/r4-5a/verify-r4-5a-live.mjs`。单插件迁移本身的门禁与证据见 [单插件回归证据](../single-workbench/README.md)。

> **后续更新（UI 打磨第 1 批，WI-430；2026-12-30 滚动跟随补充）**：在 R4-5a 之上补了写回确认卡窄栏布局、浏览模式首次使用引导，并完成 M3/R1 旧断言对齐；另修复批注选区在成果滚动后不跟随的问题（滚动/尺寸变化时重算几何，不重开气泡、不清草稿）。本报告记录的 `verify:m6h` 612 项在该批及滚动跟随修复后增至 **639** 项；UI 第 1 批 live 最终为 **63 PASS / 0 FAIL**。证据与最新全链日志见 [UI 打磨第 1 批](../ui-polish-batch1/README.md)。本报告仍保留 R4-5a 当时的修复前后对照。

## 当前状态（R4-5a 修复批次之后，权威结果）

> **状态**：修复后完整复测通过（2026-12-29T03:56:49.463Z → 03:57:57.001Z UTC，本地 11:56–11:57；单次独立运行，未与其它 live 并行；在最终源码整理后重新生成，`out-fix/` 共 24 个文件，含 21 张截图）。
> **结论**：`out-fix/result.json`：`ok=true, completed=true`，66 项记录 = **57 PASS / 0 FAIL** + **2 limitation**（K18/K19 合成键盘限制，需真人键盘复核）+ 5 探索 + 2 信息。`out-fix/run.log` 为逐条摘要。
> **基线保留**：下面 §0–§8 及 `out/` 记录的是修复前基线（34 PASS / 16 FAIL / 3 limitation），只作对照，不再代表当前状态。**本批已改产品代码与探针**（见下）。

### 本批修改（产品代码 + 探针）

1. **写回确认栏**：`role=dialog` + `aria-modal=true` + `aria-labelledby/aria-describedby` + `aria-live`；打开时焦点移入确认栏，评审区可按 Tab / Shift+Tab 双向到达确认按钮；Escape 取消并还焦点；取消后焦点恢复评审区（W1–W8 全过，亮/暗对比度各 4 组全过）。
2. **顶栏「更多」菜单**：打开后焦点进入首个菜单项（`menuitem*` 角色）；ArrowDown / ArrowUp / Home / End 在菜单项间移动；**Tab / Shift+Tab 在菜单项间首尾环绕并 `preventDefault`，菜单保持打开、焦点绝不进入成果 iframe**（用户锁定约束；单项时保持在该项，焦点不在菜单项时 Tab→首项 / Shift+Tab→末项）；Escape 关闭并把焦点还给「更多」触发器。宽栏单项与窄栏多项（版本 / 浏览 / 批注 / 自动更新）均实测。
3. **对比度（WCAG AA）**：活动文本亮色 104 组、暗色 72 组全部达标；9–11px 小字亮 35 组、暗 29 组全部达标；无失败项（C-L / C9-L / CW-L / C-D / C9-D / CW-D 全过）。
4. **窄栏顶栏**：改为按**顶栏容器实际宽度**（`clientWidth` + ResizeObserver）分档 full(≥640) / compact(≥420) / minimal，不再用窗口宽度媒体查询。900 窗口（工作台栏 443px → compact）版本 / 浏览 / 批注仍可见、隐藏品牌标题与选择器标签、无横向溢出；768 窗口（311px → minimal）版本 / 浏览 / 批注收进「更多」菜单，菜单键盘环绕、Escape 还焦点、键盘切换批注↔浏览均通过；1440 恢复 full。`R45-V-HARD`、五档基线视口与四档探索视口不再有横向溢出失败。
5. **探针修订**：`TOP_ACTIVE_EXPR` 补 `role`（K5 可判 `menuitem*`）；K6 改为断言「Tab / Shift+Tab 后焦点仍是菜单项、菜单仍在、不是 iframe/body」；新增 R45-N1–N6（容器密度分档与窄栏菜单等价入口 / 环绕）；`verify-m6h` 增加容器分档与 Tab 环绕静态断言。

### 本批复跑命令与结果

| 检查 | 命令 | 结果 |
|---|---|---|
| live 实测（权威） | `R45A_LIVE_OUT=/tmp/r45a-recheck node docs/evidence/r4-5a/verify-r4-5a-live.mjs`（结果已原样归档到 `out-fix/`；可按同一命令复跑，或把输出目录改为 `out-fix`） | exit 0；57 pass / 0 fail / 2 limitation / 5 exploratory / 2 info |
| M6g 静态门禁 | `npm run verify:m6g --workspace=@local/dsh-workbench` | 239 项全部通过 |
| M6h 静态门禁 | `npm run verify:m6h --workspace=@local/dsh-workbench` | 612 项全部通过 |
| 包全量 verify | `npm run verify --workspace=@local/dsh-workbench` | exit 0 |

**未覆盖 / 遗留**：K18/K19（成果区内真实 `Cmd+A` 选区）仍为合成键盘限制，需真人键盘复核；读屏器、触屏、IME、真实 OS 缩放仍未实测；窄栏菜单的多项键盘环绕为新增实测，宽栏 full 密度下菜单只有「自动更新」一项（K6 验证单项保持）。证据摘要：`result.json` SHA-256 `167245ee…c78f3134b`，`run.log` SHA-256 `f7a5d2ee…97a913a`。

---

> **状态**：实测完成（第 4 次完整运行；前 3 次因脚本/测量时序缺陷作废，结果不对外引用）。
> **结论**：`ok=true, completed=true`；60 项记录 = 硬断言 **34 PASS / 16 FAIL** + **3 项 limitation（未判定，需人工/真人键盘复核）** + 5 探索 + 2 信息。
> 本目录只产出证据与脚本，**未改产品代码**；下列缺陷留待下一批统一修复。
> 本文件为本次实测的文字结论；`out/result.json` 为唯一权威原始数据，`out/run.log`（同 `run.log`）为据其生成的逐条摘要。

## 0. 一句话摘要

真实隔离 DSH + 真实 workbench/review 插件 + Chrome headless（CDP）下，键盘进入工作台、Tab 顺序、focus-visible、**评审批注「⋯」菜单键盘全链路（打开→焦点入首项→ArrowDown/ArrowUp→Escape 回焦→确认解决）**、批注索引键盘切换、顶栏「批注」Enter 进入批注态、Tab 进入成果文档、**合成 Cmd+A 后的成果壳就地输入栏 + 键盘保存**、未捕获异常与 CSP 均为**通过**；200% 等效缩放的 720×500 / 560×500 两个硬验视口**通过**。仍然失败的是三块：**写回确认栏键盘与语义不可用**（6 项）、**亮/暗对比度大面积不达 AA**（亮 30/104、暗 10/68 组；9–11px 小字亮 9/35、暗 4/28）、**窄工作台栏顶栏横向溢出**（窗宽 ≤900 时工作台栏只有 343/443/311px）。另有顶栏「更多」菜单 Esc 后不归还焦点（1 项）。

**重要更正（上一版结论作废）**：上一版把「评审批注 ⋯ 菜单打开后焦点落 body、键盘完全不可操作」记为 P1 产品缺陷，本轮证明是**测量脚本缺陷**：旧 `pressKeySmart` 在「按键已生效但焦点未变」时兜底重发 Enter（菜单被自己的第二次 Enter 又关掉），并直接向 OOPIF 派发键绕过浏览器路由；且 headless 无帧时 rAF 焦点/选区回调不执行。修正为「真实顶层路由优先 + 结果谓词兜底 + 逐帧等待」后，K10–K13 **连续两次完整往返均通过（两次都只走 top 路由，未用兜底）**。产品代码在本轮未改。读代码仍可见一处健壮性隐患（菜单打开期间若收到 railAnchors/尺寸重绘会重建菜单节点），但本轮静息/重绘窗口下未复现，**不作为已证实的缺陷**，列入 §8 观察项。

---

## 1. 运行方式与环境（可复现）

| 项 | 值 |
|---|---|
| 入口 | `node docs/evidence/r4-5a/verify-r4-5a-live.mjs`（`--keep` 保留隔离目录；可用 `R45A_LIVE_OUT` 改输出目录） |
| 仓库 | `/Users/xudong/Documents/deepseek-harness/dsh-side-workbench` |
| 隔离 | 独立 `DSH_HOME`、独立 workspace、本机随机端口 64051–64054（dsh / debug / workbench / llm）；真实 DSH App 进程 + 真实 workbench/review 包 symlink 挂载（不复制、不改源码） |
| LLM | 本地 fake Anthropic 端点（不访问外部模型），固定脚本化回复（含 5 条批注回复与改稿建议） |
| 浏览器 | `/Applications/Google Chrome.app`：`headless=new`，`Emulation.setDeviceMetricsOverride` 设视口；CDP 直连 |
| DSH | `/Applications/DeepSeek Harness.app`（`dsh-app`）；bundles：`dsh-base`、`dsh-web-app`、`@local/dsh-workbench`、`@local/dsh-review-workbench`、`@local/dsh-r45a-driver` |
| Runtime | Node v24.14.1，darwin/arm64 |
| 时间 | started 2026-12-29T03:16:22.220Z → finished 03:17:43.976Z（UTC；本地 11:16–11:17） |
| 驱动 | `driver-plugin/`：仅用公开 `ctx` 服务与 props（`inputActions` / `useInput`）切主题、切语言、读取状态；**不读宿主真实数据、不点宿主真实工作区** |
| 端口重映射 | `port-remap.mjs` 预加载（隔离端口） |
| 证据 | `out/result.json`、`out/*.png`（19 张）、`out/dsh-log-redacted.txt`（脱敏日志）、`out/run.log` |

### 1.1 实测口径
- **硬验基线视口**：1440×1000、1024×768、900×768、768×768、560×900（窗宽即 D3-4「≥560」基线）。
- **200% 硬验收（等效）**：720×500 与 560×500 —— 即 1440×1000 / 1120×1000 物理窗口在 200% 页面缩放下的 CSS 有效视口（dpr=1，视口减半模拟）。**未用** `deviceScaleFactor=2`：早期隔离复现确认 Chromium CDP 在 `dsf=2` + 跨源 OOPIF + viewport meta 时会把 iframe 视口错误减半（模拟器缺陷），会使读数失真。
- **探索视口**：512×384、450×384、384×384、320×568 —— 只记录布局事实，不计硬通过。
- **对比度**：WCAG AA，正文 4.5:1、大字 3:1；排除 disabled 控件；覆盖三份文档——主文档 `[data-side-workbench-m2]`、评审 iframe、成果壳 `#annotationComposer`；按可见性过滤。亮/暗两主题各测一次。
- **键盘**：真实键盘语义从页面（浏览器）层经 CDP `Input.dispatchKeyEvent` 进入，由浏览器路由到当前焦点所在的 OOPIF；仅在结果谓词未达成时向焦点所在文档补发一次（`pressKeyRouted`）。Enter 打开菜单后焦点仍在触发器上属于正常中间态，兜底判据必须是**结果**而不是「焦点是否变化」。
- **200% 缩放、读屏器、触屏、IME**：读屏器/触屏/IME **本轮未实测**（无 VoiceOver/NVDA 实证、无真实触屏、无 IME 候选窗），只留下 DOM/ARIA 语义快照（§6）作为「现状记录」；200% 为等效模拟，未测真实 OS 显示缩放/真实 DPI。

### 1.2 无帧生成与测量时序（必须知道的测量前提）
`headless=new` 在无驱动时**不产帧**：CSS transition 不结算、`requestAnimationFrame` 不回调。本轮脚本的取数规则：
- 主题切换后、写回确认栏渲染后、每步键盘断言前均泵帧并等待稳定态，再取对比度/焦点/几何读数；
- 菜单打开后焦点入首项（rAF）、Escape 后还焦点（rAF）、成果区 Cmd+A 后的选区发布（`selectionchange → scheduleTextCapture → requestAnimationFrame`）全部改成**逐帧等待**（`pumpWait`），不再用固定 `sleep`；
- 评审菜单键盘往返做**两次**完整尝试，两次都通过才判 `stableOk`；不稳定则记 limitation 而不是 fail（本轮两次都通过）。

> 实测中曾被无帧状态误导的点：不泵帧时主题切换后的中间色被误读为对比度失败；键已生效但 rAF 未跑时焦点读到「还在触发器上」；Direct-OOPIF 派发则绕过浏览器默认动作与路由。本文件所有结论以**泵帧后的稳定态 + 真实路由**为准。

---

## 2. 结果总览

| 领域 | PASS | FAIL | 其他 | 结论 |
|---|---:|---:|---|---|
| A 启动与挂载（A0–A2） | 3 | 0 | — | 公开 props、真实点击文件进入唯一 workbench、成果壳与宿主跨源 |
| B 批注建立与回复（B1、D1–D2） | 3 | 0 | — | 真实拖选 5 条进入评审栏（超 4 条索引阈值）；回复按 ref 归属、baseRevision 取批次修订 |
| 顶栏 / 「更多」菜单键盘（K1–K9、K7b） | 9 | 1 | — | Tab 顺序、focus-visible 2px outline、Enter/Space 激活、Escape 关闭均 OK；**Esc 后不归还焦点（K7b）**；菜单内无方向键导航（K5 记录现状） |
| 写回确认栏（W1–W8） | 2 | 6 | — | 外观/取消可点击（W1、W7），但键盘与语义 6 项全 FAIL |
| 视口矩阵（V） | 5 | 3 | 4 探索 | 1440、1024、200% 等效两档 PASS；900/768/560 因顶栏溢出 FAIL；512×384 探索项另有纵向溢出 |
| 评审菜单键盘（K10–K13） | 4 | 0 | — | **两次完整往返稳定通过**；各断言 `attempts:2`（两次都 top 路由成功） |
| 评审索引与成果进入（K14–K16） | 3 | 0 | 1 探索 | 「只看当前」键盘可切并选中（K14）；批注态键盘进入（K15）；Tab 可入成果文档（K16）；K17 探索 |
| 成果内 Cmd+A 批注（K18–K19） | 0 | 0 | 2 limitation | **合成键盘限制，需真人键盘复核**；选区后的成果壳输入栏与键盘保存已实测通过（见 §7.1） |
| 语义快照（S1–S5） | 3 | 0 | 1 limitation + 1 信息 | 主文档/评审列表/成果壳输入栏语义完整；S3 信息；S5 未测得（评审输入栏采样时为关闭态） |
| 对比度（C，6 条断言） | 0 | 6 | — | 亮 30/104 组、暗 10/68 组不达 AA；9–11px 小字 9/35 与 4/28 不达标 |
| 运行时（R1–R3） | 2 | 0 | 1 信息 | 主文档 + 三份内嵌文档 0 未捕获异常、0 CSP 违规、console error 0 |
| **合计** | **34** | **16** | **3 limitation + 5 探索 + 2 信息** | 60 项记录 |

> 计数口径：`pass/fail` 为实测断言（含硬项与已判定项）；`limitation` 为探针前提不满足或合成键盘无法可靠判定、**需人工/真人键盘复核**的项，既不计通过也不计产品缺陷；`exploratory`、`info` 不计通过。

---

## 3. 通过项（可依赖的现状）

- **挂载与隔离**（A0–A2）：公开 props 暴露 `inputActions`/`useInput`；真实点击宿主文件树打开 `r45a-fixture.html`，登记成果 `wb-022a749e` 并挂载唯一 workbench；成果壳 origin `http://wb-022a749e.localhost:64053` 与顶层 `http://127.0.0.1:64051` 跨源。
- **顶栏键盘基线**（K1–K4、K6–K9）：Tab 顺序「版本按钮 → 浏览 → 批注 → 成果选择 → 更多」；Tab 聚焦时 `:focus-visible=true` 且 2px 实线 outline；Shift+Tab 反向回「版本→浏览」；「更多」Enter/Space 均打开（`aria-expanded=true`）；唯一菜单项可由 Tab 到达；「添加到对话」Enter/Space 各触发一次点击（click 计数 +1、批次 inserted，不重复建批）。
- **评审批注菜单键盘**（K10–K13）：⋯ 触发器聚焦后 Enter 打开（`role=menu`、`aria-label="批注操作"`、2 个 `menuitem`：定位到成果 / 确认解决；`aria-expanded=true`），**下一帧焦点落入首个 menuitem「定位到成果」**；ArrowDown →「确认解决」、ArrowUp →「定位到成果」（互为反向）；Escape 关闭菜单并把焦点还给对应 ⋯ 触发器（`aria-label="批注 1 的更多操作"`）；再次打开后 ArrowDown + Enter 可激活「确认解决」（路径 `locate → resolve-note`，批注 1 状态变 `resolved`）。两次完整往返均通过，且两次的 Enter 都只走了顶层真实路由（`attempts:["top"]`）。
- **评审索引**（K14）：超 4 条批注时「只看当前」索引可切换（5 项），Tab 进入首个索引项（`data-action=focus-index`、`aria-label="定位批注 1：第一段 …"`），Enter 选中 `n-1-1`。**说明**：本次运行的录制代码在拼接 K10–K13 时漏掉了 K14 的断言语句（测试代码缺陷，已修正 `verify-r4-5a-live.mjs` 并通过 `node --check`）；K14 的原始观测 `keyboard.review.indexFlow` 已落盘，事后按其原判定谓词补记为 pass（`result.json.summary.derivedAfterRun` 有记录），未重跑。
- **批注态键盘进入**（K15）：顶栏「批注」仅用 Enter 即切到 annotate 态。
- **成果内可聚焦内容**（K16）：顶栏起 Tab 后焦点进入成果文档的原生按钮（`#cta`），不离开工作台。
- **成果内选区发布 + 键盘保存**（K18 的合成命令部分 / K19 的键入与保存部分）：合成 `commands:['SelectAll']` 在成果文档产生 80 字符选区（`ranges:1`），**泵帧后**成果壳就地输入栏 `#annotationComposer` 打开且焦点自动进入 textarea（`autoFocusedByDefault=true`）；`Input.insertText` 键入 `R45A_KB_SELECTALL 键盘全选创建的批注` 后，Meta+Enter 经顶层真实路由（`attempts:["top"]`）保存成功——评审栏批注数 5 → 6，新批注 `n-1-6`（number 6、status `draft`）。详见 §7.1（K18 整体仍记 limitation，因为真实 Meta+A 合成键未能建立选区）。
- **语义**（S1、S2、S4）：主文档 `role=toolbar`（共享案台工具栏）+ `group`（版本与操作方式）+ `aside`（批注栏）、按钮/选择器均有可访问名称、无未命名可聚焦控件；评审栏 `role=list`（批注列表）、索引 `aria-label`、无未命名可聚焦控件；成果壳批注输入栏 `section role=dialog aria-label="就地写批注"`，textarea 有关联 label/placeholder，按钮有名称。**信息项 S3**：批注卡片本身不可聚焦（0/5），操作经卡片内「⋯」按钮进入。
- **运行时**（R1–R3）：运行期主文档与三份内嵌文档均无未捕获异常；无 CSP 违规/拒绝加载；console error 计数 0。
- **视口**：1440×1000、1024×768 无溢出、无重叠；720×500、560×500（200% 等效）无违规；560×900 布局正确切到上下堆叠（成果在上、评审在下），仅顶栏内容溢出（见 §4 D-5）。

---

## 4. 实测缺陷（需修复）

### D-1【P1】写回确认栏键盘不可用、缺模态语义（6 FAIL）
证据：`R45-W2` `R45-W3` `R45-W4` `R45-W5` `R45-W6` `R45-W8`（W1、W7 通过：点击「应用此建议」能出现确认栏、点击「取消」能关闭且 changeStatus=error 可重试）。

| 检查 | 实测 |
|---|---|
| W1 | 点击「应用此建议」→ 出现 `role=dialog`，含「确认应用」「取消」 |
| W2 | 确认栏出现时焦点**未移入**：顶层 active 仍是 `iframe`（marker=`review-frame`），评审 frame 内 active 为 `body`，`focusInsideConfirm=false` |
| W3 | `role=dialog` 但 `aria-label=null`、`aria-labelledby=null`、`aria-modal=null`（`aria-live=polite`） |
| W4 | 从评审区正向 Tab 6 步，焦点先留在 review 内，最终落到宿主顶层 `body`，**从未进入确认栏** |
| W5 | 反向 Shift+Tab 8 步，最终停在宿主「分栏」按钮，未到达确认栏 |
| W6 | 确认栏打开时按 Escape：`afterExists=true`，确认栏仍在（未取消/关闭） |
| W8 | 点击「取消」后焦点落宿主顶层 `body`，未回到评审区/「应用此建议」触发点 |

代码位置：`packages/dsh-workbench/client-m2.js:2161` 起（`data-dsh-writeback-confirm`，`role: 'dialog'`、`'aria-live': 'polite'`，无标题 id 绑定、无 `aria-modal`、无打开时聚焦/关闭后归还/Esc 处理）。
影响：键盘与读屏用户既无法确认写回，也无法安全取消；焦点被抛回宿主，后续 Tab 路径丢失上下文。

### D-2【P2】顶栏「更多」菜单两处键盘推进缺口
证据：`R45-K7b`（FAIL）、`R45-K5`（记录现状）。
- K4/K6/K7 通过：Enter/Space 打开、Tab 到达唯一菜单项、Escape 可关闭。
- **K7b FAIL**：Escape 关闭后焦点落宿主顶层 `body`，未回到「更多」触发器。代码 `client-m2.js:2398` 的 `onKey = (event) => { if (event.key === 'Escape') setTopbarMenuOpen(false); }` 只关状态不还焦。
- **K5 现状**：菜单打开后焦点留在触发器，ArrowDown 不移动（无方向键导航/焦点管理；Roving tabindex 未实现）；K6 证明仍可用 Tab 到达唯一项。

### D-3【P2】对比度大面积未达 AA（尤其 9–11px 小字与按钮）
断言：`R45-C-L` `R45-C9-L` `R45-CW-L` `R45-C-D` `R45-C9-D` `R45-CW-D` 全 FAIL。汇总（泵帧后稳定态）：

| 主题 | 测点 | 达标 / 测试 | 失败数 | 9–11px 小字（失败/测试） |
|---|---|---|---|---|
| 亮色 | 104 | 74 / 104 | 30 | 9 / 35 |
| 暗色 | 68 | 58 / 68 | 10 | 4 / 28 |
| 合计 | 172 | 132 / 172 | 40 | 13 / 63 |

亮色主题失败清单（按探针域，括号为对比度，字号）：
- 成果壳输入栏：占位符「例如：把标题前半句改得更具体…」3.06（12px）；「取消」按钮 1.79（11px，`#b7c3d1` on 白）。
- 评审栏草稿：`"5 条"` 4.5→**<4.5**（11.5px）；「只看当前」同色 4.5→<4.5；`⋯` 2.82（15px，白底）/ 2.48（选中蓝底）。
- 主文档：顶栏计数徽标 `5` 4.04（10px，`#2f63d6` on rgb(210,223,250)）。
- 评审栏已回复态：`5 条`/「只看当前」<4.5；批注序号 4.31（11px）；`⋯` 2.82 / 2.48；「AI 回应」2.93（**8px**）；改稿建议箭头 `→` 4.12（9px）；「应用此建议」4.07（14px，`#101216` on `#3b70de`）。
- 顶栏「更多」菜单：说明小字「新修订到达时自动应用」3.82（10px）；「只更新这份成果的画面，不会发送消息。」3.82（10px）。
- 写回确认栏：「确认应用」3.68（13px，白字 on `#3b82f6`，**硬编码、两主题一致**）。

暗色主题失败清单：
- 评审栏：改稿箭头 `→` 3.64（9px）；「重试应用此建议」2.1（14px，`rgb(243,243,244)` on `rgb(122,170,255)`）；批注序号 2、3、4 均 4.43（11px）；`⋯` 3.29（15px，`rgb(37,37,40)` 底）/ 2.9（选中底 rgb(30,47,75)）。
- 写回确认栏：「确认应用」3.68（13px，白字 on `#3b82f6`）。

> 说明 1：`rail-total` / `rail-mode__btn` 报告值显示 4.5 但判定为 fail（精确比值低于 4.5 阈值），按未达标计。
> 说明 2（暗色底色谱系核对）：`effectiveBg` 自元素向上累加半透明底直到不透明白底默认值；暗色 68 组中 65 组的有效底为暗色（如 `rgb(50,43,43)`、`rgb(53,53,56)`、`rgb(37,37,40)`、`rgb(20,26,35)`、`rgb(34,48,68)`），其余 3 组为有意的亮蓝主按钮/徽标底 `rgb(122,170,255)`（「重试应用此建议」「保存批注」按钮与序号徽标，配深色字或浅色字）。暗色下未出现「暗色文字误落白底」的探针假象；亮色下也没有把暗色底读成亮底的条目。对比度结论以 `result.json.contrast.*.failItems` 为准。

### D-4【P2】窄工作台栏顶栏横向溢出、成果选择器被裁切
证据：`R45-V-900x768` `R45-V-768x768` `R45-V-560x900`（FAIL）；`R45-V-explore-320x568`（探索，同违规）。

| 视口 | 工作台栏实际宽 | 布局 | 顶栏内容宽 | 违规 |
|---|---:|---|---:|---|
| 900×768 | 343 | stacked | 453 | `topbar-content-overflow`；`select:r45a-fixture.html` 出视口，被宿主容器 `div.Dv5QdW_tabBody` 裁切 |
| 768×768 | 443 | stacked | 453 | 同上 |
| 560×900 | 311 | stacked | 337 | 同上 |
| 1440×1000 | 647 | split | — | 无 |
| 1024×768 | 647 | split | — | 无 |
| 720×500（200% 等效） | 720 | split | — | 无 |
| 560×500（200% 等效） | 560 | split | — | 无 |
| 512×384（探索） | 512 | split | — | 成果高 320 > 阶段高 252：`artifact-exceeds-stage-vertically`，与 footer 重叠（`overlap:artifact_footer=14950`） |
| 450×384 / 384×384（探索） | 450 / 384 | stacked | — | 无溢出违规，但阶段高仅 252 |
| 320×568（探索） | 320 | stacked | — | 同顶栏溢出 + select 被裁 |

要点：窗口变窄时宿主左侧栏仍在，工作台栏只剩 343/443/311px；顶栏按钮行不换行/不折叠 → 「更多」及成果选择器被推出并被宿主容器裁掉（select 实测已在视口外）。布局切换阈值 `STACK_BREAKPOINT=520`（`client-m2.js:3102`，按阶段宽）。在 split 且宽度 560/720 时（200% 等效）反而无违规。**探索项 512×384 的纵向重叠**：split 下成果 pane 高度 320 超过阶段 252（`stacked = stageW < 520` 未考虑高度），短视口会与 footer 重叠。仅探索，不计硬通过。

---

## 5. 通过但需注意的现状（不算缺陷，也不等于合规）

- W1：确认栏可由鼠标打开并以鼠标取消；W7：取消后建议状态变 `error`、按钮可重试。
- K5：顶栏「更多」菜单没有方向键导航与焦点管理（当前可 Tab 到达唯一项）。
- S3：批注卡片不可 Tab 聚焦，操作集中在「⋯」按钮。
- 焦点样式：K2 证实顶栏 Tab 聚焦有 2px 实线 outline 且 `:focus-visible=true`；其余区域未逐控件核对 outline。
- **评审批注菜单的健壮性观察（读代码，非本轮实测缺陷）**：`review-shell.js` 的 `focusNoteMenu()` 用 rAF 把焦点放到首个菜单项，而 `renderNoteMenu()`（`review-shell.js:1112`）每次重绘都重建 `menu.innerHTML`；`renderAll()`、`onResize`、`setRailAnchors`（宿主推送 railAnchors/railLayout 消息）都会再次调用它。若菜单打开后恰好落进一次这样的重绘，已聚焦的 menuitem 被替换 → 焦点落 `body`；此时键盘监听挂在 `root` 上（焦点在 body 时事件不经过 root 子树），方向键/Escape 会失效。本轮在稳定态与首次打开窗口下两次往返均未触发，故不判缺陷；建议做防御性加固（见 §8）。

---

## 6. 语义快照（读屏器未实测，仅记录现状）

- 主文档（S1）：landmarks = `div[role=toolbar]{共享案台工具栏}`、`div[role=group]{版本与操作方式}`、`span[role=separator]`、`aside{批注栏}`、`footer`；选择器 `aria-label="选择成果"`，值为 `r45a-fixture.html`；按钮文本 v1 当前 / 浏览 / 批注 5 / 更多；底部「添加到对话」有名称。
- 评审栏（S2）：`ol role=list aria-label="批注列表"`；索引 `ol aria-label="批注索引"`（≤4 条时隐藏）；live regions：`#docLoading`(status)、`#railNotice`(status)、`#batchBar`(status)、`#liveRegion`(aria-live=polite)；无未命名可聚焦控件。
- 成果壳输入栏（S4）：`section role=dialog aria-label="就地写批注"`（未设 aria-modal，属就地非模态）；textarea `#annotationComposerText` label 文本、placeholder、取消（title「取消批注（Esc）」）/保存批注按钮均有名称。
- 评审侧输入栏（S5）：**未测得**（见 §7.2）。
- 未覆盖：VoiceOver/NVDA 实测朗读、焦点顺序朗读、触屏点击/长按、IME 输入（本轮只做 CDP 键鼠与 DOM/ARIA 快照）。

---

## 7. 未判定项 / 探针局限（不得当作产品缺陷，也不得计为通过）

1. **K18 / K19（成果区 Cmd+A → 输入栏 → 键盘保存）——合成键盘限制，需真人键盘复核**（status=limitation）。
   - 真实路由的 Meta+A 尝试：顶层路由 + 焦点文档补发（`attempts:["top","artifact"]`，不带合成编辑命令），成果文档选区仍为 0 字符；随后泵帧，成果壳/评审输入栏均未打开。即 **CDP 合成的 Meta+A 不能触发浏览器原生全选**（焦点位于成果内按钮上）。
   - 合成 `Input.dispatchKeyEvent(KeyA, meta, commands:['SelectAll'])`（等价于真实 Cmd+A 命中的浏览器命令）**确实产生选区**（`text` 80 字符、`ranges:1`，命中文档全文）。
   - 上一版所谓「输入栏没打开」的根因已查明并修正：成果壳的选区发布是 `selectionchange → scheduleTextCapture() → requestAnimationFrame(captureTextSelection)`（`packages/dsh-workbench/m2-assets/m3-shell.js`）；上一版派发 SelectAll 后只 `sleep(900)` 未泵帧，rAF 不回调 → 选区未发布。本轮改成**逐帧泵帧**（6 帧）后，成果壳就地输入栏 `#annotationComposer` 打开、焦点自动进入 `#annotationComposerText`（`autoFocusedByDefault=true`）；`Input.insertText` 键入批注文字，Meta+Enter 经顶层路由保存成功——评审栏批注 5 → 6，新批注 `n-1-6`（number 6、`status:"draft"`、`comment:"R45A_KB_SELECTALL 键盘全选创建的批注"`）。
   - 口径更正：宽布局下成果区内选区**只**打开成果壳就地输入栏（阶段 B 的 5 条真实拖选即如此），评审 `#composer` 不随之打开；上一版同时要求两者 `open` 与产品交互模型不符。
   - 仍未验证：**真实键盘 Cmd+A** 在成果内（焦点在按钮上）是否能建立选区并打开输入栏（需真人键盘）；以及键盘保存出的新批注其选区锚点/摘录是否正确（落盘证据只存了 id/number/status/comment/notesCount，未存 anchor/excerpt）。这两点需补测/人工复核，故 K18、K19 一并记 limitation。
   - 对应脚本：`verify-r4-5a-live.mjs` 的 `testAnnotateKeyboard` 与主流程 K18/K19 记录段（本轮已改为泵帧 + 成果壳输入栏 + Meta+Enter）。
2. **S5（评审侧输入栏语义）**：取数时评审 `#composer` / `#railComposer` 均处于关闭态，`reviewSemantics().composer=null`。**探针前提不满足，未测得**（status=limitation）；评审输入栏的 label/快捷说法/aria-describedby/按钮名称未在本次实测中评估。
3. **评审输入栏对比度**：`contrast.light.reviewComposer` / `contrast.dark.reviewComposer` 均 `tested=0`（同因，未打开）；两主题下评审输入栏的对比度**未测量**。
4. **K17 探索**：Tab 首先落在成果内原生按钮上，Shift+方向键不形成文本选区 —— 符合非编辑文档的浏览器常规；键盘选文路由见第 1 条（K18/K19）。
5. **读屏器 / 触屏 / IME**：本轮只记录 DOM/ARIA 现状（§6），无实测结论。
6. **真实 OS 200% 缩放 / 真实 DPI / 真实窗口（非 headless）**：未测；200% 以 CSS 有效视口减半等效模拟。
7. **只覆盖 macOS + Chromium/Electron（DSH 内嵌）**：Firefox/WebKit、Windows/Linux 未测，超出本轮范围。

---

## 8. 建议修复批次（单批，按优先级）

1. **P1 写回确认栏**（`client-m2.js`）：打开时把焦点移到「确认应用」（或 dialog 自身 `tabindex=-1`）；给标题唯一 id 并绑定 `aria-labelledby`，模态写回时补 `aria-modal="true"`（非模态则保留 dialog 语义与可读名称）；Esc 触发取消；取消/完成后焦点归还评审区「应用此建议」触发点（或批注卡片）；确保 Tab 顺序进入确认栏两个按钮（必要时 trap 于 dialog 内）；修复后用 W2–W6、W8 原断言回归。
2. **P2 顶栏「更多」菜单**：Esc/关闭后回焦触发按钮（K7b）；支持方向键在菜单项间移动（K5 现状缺口）；可考虑打开时把焦点移入首个菜单项。
3. **P2 对比度令牌**：为 9–11px 小字与按钮建立统一语义令牌（正文/次级/弱提示/主按钮/反色按钮），替换硬编码色（重点：写回确认「确认应用」3.68 两主题；成果壳「取消」1.79；暗色「重试应用此建议」2.1；`⋯` 2.82/3.29；「AI 回应」2.93；批注序号 4.31/4.43；箭头 4.12/3.64；占位符 3.06；菜单说明 3.82；顶栏计数 4.04；`rail-total`/`rail-mode` 边缘 4.5）；亮/暗各回归一次全部探针。
4. **P2 窄栏顶栏**：栏宽 <~460px 时折叠/换行（如把「版本/浏览/批注」收进菜单或允许横向滚动并保证 select 不被宿主裁切）；按工作台栏 343/443/311 三档回归 V-900/V-768/V-560；顺带评估短视口（stage 高 < artifact 最小高）的 split 纵向溢出（探索项 512×384）。
5. **P3 健壮性加固（评审菜单，非本轮缺陷）**：菜单打开期间 `renderNoteMenu`/`renderAll`/`setRailAnchors`/`onResize` 不重建菜单 DOM，或重建后按 `data-action` 恢复焦点到原菜单项；`keydown` 监听挂到 `document` 层级（用 `openMenuId` 守卫）以覆盖焦点落 body 的情况；Esc 关闭后焦点回对应 ⋯ 触发器。可作为防回归加固，不是本轮的失败项。
6. **探针补齐（不计产品缺陷）**：K18/K19 的「真实键盘 Cmd+A」需真人键盘复核（或换可信的浏览器级键盘注入方式）；保存批注时把 anchor/excerpt 一并落盘；S5 改为在评审输入栏真实打开时取样（窄抽屉模式或触发编辑已存在批注），否则标注 unmeasured；评审输入栏对比度同样补测；K14 断言已补回脚本。

> 本轮只做基线与证据，未实施上述修复。

---

## 9. 附录：逐条断言（来自 out/result.json）

- **PASS（34）**：R45-A0、R45-A1、R45-A2、R45-B1、R45-D1、R45-D2、R45-K1、R45-K2、R45-K3、R45-K4、R45-K5、R45-K6、R45-K7、R45-K8、R45-K9、R45-K10、R45-K11、R45-K12、R45-K13、R45-K14、R45-K15、R45-K16、R45-W1、R45-W7、R45-V-HARD、R45-V-1440x1000、R45-V-1024x768、R45-V-zoom-720x500、R45-V-zoom-560x500、R45-S1、R45-S2、R45-S4、R45-R1、R45-R2。
- **FAIL（16）**：R45-K7b、R45-W2、R45-W3、R45-W4、R45-W5、R45-W6、R45-W8、R45-V-900x768、R45-V-768x768、R45-V-560x900、R45-C-L、R45-C9-L、R45-CW-L、R45-C-D、R45-C9-D、R45-CW-D。
- **LIMITATION（3）**：R45-K18、R45-K19、R45-S5。
- **EXPLORATORY（5）**：R45-V-explore-512x384、R45-V-explore-450x384、R45-V-explore-384x384、R45-V-explore-320x568、R45-K17。
- **INFO（2）**：R45-S3、R45-R3。

### 产物清单
| 文件 | 说明 |
|---|---|
| `out/result.json` | 唯一权威原始数据（checks、contrast 明细、geometry、keyboard、semantics、writeback、viewport、runtime） |
| `out/run.log`（另有同内容 `run.log`） | 据 `result.json` 重建的逐条摘要（`SUMMARY: {"pass":34,"fail":16,"exploratory":5,"limitation":3,"info":2}`）；本次运行的控制台原始 stdout 未落盘 |
| `out/state-*.png` | 阶段截图：初始 / 5 条批注 / 已回复亮 / 已回复暗 / 写回确认栏暗 / 亮色往返 / 评审键盘亮 / 收尾 |
| `out/viewport-*.png` | 11 个视口截图（5 基线 + 2 个 200% 等效 + 4 探索） |
| `out/dsh-log-redacted.txt` | 隔离 DSH 日志（token/capability 已脱敏） |
| `verify-r4-5a-live.mjs`、`verify-r4-5a-probes.mjs` | 复现脚本（本轮修正：键路由/结果谓词 `pressKeyRouted`、逐帧等待 `pumpWait`、K10–K13 两次往返稳定性判定、K14 断言补回、K18/K19 改为泵帧 + 成果壳输入栏 + Meta+Enter、S5 改 limitation 分类） |
| `driver-plugin/`、`port-remap.mjs` | 测试驱动插件与端口预加载 |
