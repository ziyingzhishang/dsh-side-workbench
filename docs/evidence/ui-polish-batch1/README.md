# UI 打磨第 1 批（WI-430）：写回确认窄栏布局与首次使用引导

## 当前状态（2026-12-30，含滚动选区跟随补充）

- **隔离 live 实测通过**：`out/result.json` 为 `ok=true, completed=true`；共 72 条记录 = **63 PASS / 0 FAIL**（硬断言）+ 5 exploratory + 2 limitation + 2 info。2 项 limitation 仍是 R4-5a 的 K18/K19 合成键盘限制，需真人键盘复核。
- **根级 `npm test` 退出码 0**：M6h **639**、M6g **239**、评审包 **47**、R1-4/R3-2 资源 **109**、R3-2 语言快照 **162**、R3-M1 协议 **134** + 资产 **56**，以及 M4b/M3 **124**、R1 安全 **20**、R2a/R2b 全链全部通过。
- 状态：实现与自动化回归完成；按负责人批准的路线 A，本批与 Not found 修复分别本地固化（不推送）。本批不改变 R4-5a 的边界结论。

## 本批改动

### 产品

1. **写回确认卡在窄栏内不再挤压**：标题/摘要改为上下分层；摘要允许换行（`pre-wrap` + `overflow-wrap:anywhere`，最高 72px 后可滚动）；「确认应用/取消」同排均分、最小高度 36px、按钮文案不折行。实测 560/768 视口与 200% 等效缩放下，213px 批注栏内的 212px 卡宽无横向溢出，摘要可读且按钮完整。
2. **首次使用引导**：成果没有批注且处于浏览模式时，底栏提示先切到「批注」再点选文字或元素；批注模式仍保留原有左右/上下布局提示。新增中英文 `footerHintBrowse` 文案，并同步 i18n 快照。
3. **批注选区随成果滚动跟随**：批注态在成果内选中元素或文字后滚动，选区框与就地气泡跟随当前选区移动；只重算几何，不重开气泡、不清输入草稿。详见下文「滚动选区跟随」。

### 测试与证据对齐

- **R4-5a live 探针**：在既有 57 项通过基础上补写回确认卡在 1440/560/768 与 200% 等效缩放下的布局断言（`R5B1-C-*`），并保留 R4-5a 回归；见 `verify-live.mjs` 与 `verify-r4-5a-probes.mjs`。
- **M6h 静态门禁**：新增确认卡布局、浏览空态提示与滚动选区协议断言，计数由 612 增至 **639**（本批初版 627，滚动跟随修复 +12）。
- **M3**：R4-5a 后最小档版本身份收进「更多」菜单，旧断言「版本入口直接可见」已改为核对菜单入口并实际经菜单打开；M3 + M4b 仍为 **124** 项通过。
- **R1 安全回归**：修复迷你 React 测试夹具复用节点时未清理上一阶段内联样式的问题（曾把顶栏误压成 203px 内容宽，造成假失败）；KEY-01 按 R4-5a 用户锁定约束更新为「Tab 在『更多』内环绕不逃逸到成果 iframe，Escape 关闭并把焦点还给触发器」。R1 安全回归 **20/20** 通过。
- **M3 ResizeObserver 告警**：`verify-nf1-harness.js` 只过滤 Chrome 的良性 `ResizeObserver loop ...` 通知，不吞业务/React 错误；过滤前的复现日志保存在 `baseline-m3-repro.log`。

### 滚动选区跟随（2026-12-30 补充）

- **现象与根因**：批注态在成果内选中元素/文字并滚动后，选区框与气泡停留在旧位置；根因是产物桥没有在滚动/尺寸变化后重算当前选区几何，壳层继续使用打开气泡时的旧 `bridgeRect` / `bridgeRects`。修复前元素选区红测 `out-scroll-red` 为 **61 PASS / 1 FAIL**，失败明细已归档为 `scroll-red-baseline.json`。
- **修复**：`wb-bridge.js` 记录 `activeSelection`，在滚动/尺寸变化后重测当前选区，经 `bridge-selection-geometry` 只回传几何；`m3-shell.js` 校验选区身份后原地更新 `L.selection.bridgeRect` / `bridgeRects` 并重绘。处理器不调用 `prepareComposerForAnchor`、`publishSelection`，也不写 `L.composer`，因此不会重开气泡或清空草稿。
- **回归**：`verify-live.mjs` 在 Stage B1b/B1c 新增元素与文字两条滚动断言（`R45-B1b` / `R45-B1c`）：滚动 100px 后选区框、气泡与锚点几何同步移动，草稿保留。修复后最终 **63 PASS / 0 FAIL**；红测只覆盖元素选区，文字断言为修复后加入。截图：`out/state-02a-scroll-follow.png`、`out/state-02b-text-scroll-follow.png`。
- **静态门禁**：`verify-m6h.mjs` 增加桥/壳协议、选区身份校验与“只更新几何、不重开/不清稿”断言（+12），防止未来回退。

## 复跑命令

```bash
# 隔离 live（真实 DSH + 单插件 workbench 包 + Chrome/CDP；默认写回 ../single-workbench/ui-polish-batch1-live/，不覆盖本目录历史 out/）
node docs/evidence/ui-polish-batch1/verify-live.mjs

# 离线门禁与全链
npm run verify --workspace=@local/dsh-workbench
npm run verify:review --workspace=@local/dsh-workbench
npm test
```

> 单插件收敛（2026-12-30）后探针的隔离 profile 已改为只链接 `@local/dsh-workbench`；本目录 `out/` 的 63 PASS / 0 FAIL 是单插件前的历史结果，本轮未重跑。需要复查时可用 `R45A_LIVE_OUT` 指向新的输出目录。

## 证据索引

| 文件 | 内容 |
|---|---|
| `out/result.json` | 隔离 live 权威结果（含 63 项硬断言、两条滚动跟随测量与写回确认布局原始测量） |
| `out/run.log` | live 逐条摘要 |
| `out/*.png` | 亮/暗主题、写回确认、键盘、滚动跟随、多视口与缩放截图（23 张） |
| `scroll-red-baseline.json` | 修复前元素选区滚动红测（61 PASS / 1 FAIL）与失败明细；原探针 ID 与语义断言重名，归档时改为 `R45-B1b` |
| `root-npm-test.log` | 本批当时的根级全链日志（M3 124 / R1 20 / M6h 639 等；历史快照） |
| `workbench-verify.log` | 本批当时的 `@local/dsh-workbench` 全量 verify 日志 |
| `review-tests.log` | 本批当时的 `@local/dsh-review-workbench` 单测日志（47/47） |
| `baseline-m3-repro.log` | ResizeObserver 告警过滤前的 M3 复现（历史对照，不代表当前失败） |
| `verify-live.mjs`、`verify-r4-5a-probes.mjs` | 本批 live 探针与共享探针表达式 |
| `driver-plugin/`、`port-remap.mjs` | 隔离 live 的测试驱动插件与端口映射 |

## 边界

- 写回确认卡只调整窄栏布局与信息层次，不改写回协议、权限或确认流程。
- 首次使用引导目前是底栏就地提示，未新增弹窗、课程或持久化新手状态。
- 滚动跟随 live 断言覆盖文档级滚动的元素与文字选区；红测只覆盖元素选区；嵌套滚动容器、真实 OS 缩放与读屏器仍未实测。
- R4-5a 仍不等于 R4-5 全量完成；读屏器、触屏、IME、Safari/Firefox、真实 OS 缩放与 K18/K19 真人键盘复核不在本批范围。
