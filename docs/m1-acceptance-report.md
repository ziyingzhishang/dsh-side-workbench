# 共享案台 M1 正式验收复跑报告

- 执行日期：2026-12-22（Asia/Shanghai）
- 状态：**M1 通过**（机检全部达标，用户于 2026-12-22 09:34 CST 明确确认；按 [验收 runbook](m1-acceptance-runbook.md) 的记录）
- 范围：同一真实 HTML 工作副本、同一新会话，连续 5 轮「真实模型呈报 → 用户指认 → 引用到下一句 → 用户手动发送 → AI 改源文件 → 案台自动更新」。不扩到 M2
- 机器可读汇总：[formal-summary.json](evidence/m1-formal/formal-summary.json)
- 完整原始记录：[live-run.json](evidence/m1-formal/live-run.json)
- 完整性清单：[SHA256SUMS](evidence/m1-formal/SHA256SUMS)

## 1. 结论摘要

| 硬尺子 | 本轮实测 | 结果 |
|---|---|---|
| 连续 5 轮真实闭环 | 5/5 轮完成呈报、引用、用户手动发送、AI 编辑、案台自动更新 | 通过 |
| 5/5 命中 | 每轮 AI 的回执、修订、selector/摘录、实际修改一致；每轮源文件恰好 1 行删除 + 1 行新增 | 通过 |
| 画面更新时延 | 正式 5 轮 `lastLatencyMs`：370 / 386 / 290 / 347 / 505 ms；**p50 = 370 ms，p95 = 505 ms** | 通过（p50 ≤ 1000、p95 ≤ 2000） |
| 输入中不被打断 | 5/5 草稿、焦点、光标保留；所有轮次均先进入「有新修订，暂缓中」，草稿保持 3.9–7.6 秒；仅 1 条用户消息，无自动发送 | 通过 |
| 不刷新／不离开 DSH／不粘贴 | 同一页面 `performance.timeOrigin` 早于正式轮次开始约 444 秒，全程无 reload；验收驱动不调用剪贴板 API | 通过 |
| 最小安全护槛与回归 | `npm test` exit 0（html-live-preview 3 套 + dsh-workbench 6 套）；独立集成 `verify-m1-integration.mjs` **398/398**、exit 0 | 通过 |

> p95 采用保守的 nearest-rank（5 个样本＝最大值 505 ms）。`lastLatencyMs` 取宿主状态机 `appliedAt − firstSignalAt` 的实测值；不混入预检样本或离线压力样本。

## 2. 正式环境与输入

| 项目 | 值 |
|---|---|
| 隔离 live DSH 宿主 | `http://127.0.0.1:53356`（`DSH_HOME=/tmp/m1-live-home`，加载本轮新码） |
| 会话 | `session-3297e301-39ef-4165-acbc-6c0127c4b777`（新开会话、空态开始） |
| 成果 | `企业智能体落地提案（M1 验收副本）`，`artifactId=wb-fac82f02`，入口 `proposal.html` |
| 正式工作副本 | `/Users/xudong/Documents/deepseek-harness/default-workspace/m1-formal-20261222-0914/proposal.html` |
| 副本来源 | `examples/m1-acceptance/enterprise-agent-proposal.html`（真实交付 HTML 的验收副本），起始 SHA-256 `81dc8fd7…b7726` |
| 初始修订 | `rv-20c9856542406a6ac0cfbf5e62e871d9cdf9ee21dca3e67512a531347b5b227b` |
| 最终修订 | `rv-c5b14458ab2d42636bb0726e86893585182116cd3077b73334d499b3e07b2557` |
| 最终文件 SHA-256 | `ea191291b9669aad206de9604918312e02e6ca8d7891dd3e58ec09f565f0c827` |
| 正式起止（UTC） | 2026-12-22T01:15:27.281Z → 2026-12-22T01:16:48.651Z |
| 页面时间基准 | `performance.timeOrigin=1797901683045.1`，早于正式开始 `444235.9 ms`，说明 5 轮期间未刷新页面 |

流程：先在新副本上以空态 `workbench_present` 呈报；每轮用真实鼠标点击元素或拖选文字，点「引用到下一句」，由验收驱动以真实鼠标/键盘事件在输入框中补一句要求并按 Enter **手动发送**（不调用发送 API）；AI 完成后观察案台的暂缓与新修订，点击「立即应用」；下一轮重新在新修订上指认。本报告的「用户操作」均指该验收驱动在用户批准的复跑中执行的真实 UI 操作。

## 3. 五轮结果

| 轮 | 选区方式 | 指认目标（修改前） | AI 实际修改 | 回执 | 修订（改前→改后） | lastLatencyMs | 草稿保持 |
|---|---|---|---|---|---|---|---:|---:|
| 1 | 元素点击 | `#summary > div:nth-of-type(3) > div:nth-of-type(1) > div:nth-of-type(1)`，卡片数字「40%+」 | 同一数字 `40%+` → `45%+` | `WB-b5da2f13` | `rv-20c98565…` → `rv-74330fb7…` | 370 | 7.6 s |
| 2 | 文字拖选 | `#summary > div:nth-of-type(2)`，摘录「规模化落地元年」 | 「规模化落地元年」→「规模化价值兑现元年」 | `WB-2cc613f7` | `rv-74330fb7…` → `rv-fb652628…` | 386 | 4.2 s |
| 3 | 元素点击 | `#summary > div:nth-of-type(3) > div:nth-of-type(1) > div:nth-of-type(2)`，首张数据卡片的标签 | 「Gartner 预测：」→「Gartner 最新预测：」 | `WB-4ba11952` | `rv-fb652628…` → `rv-1ac838c0…` | 290 | 4.1 s |
| 4 | 文字拖选 | `#summary > div:nth-of-type(5) > div:nth-of-type(1)`，摘录「证据先行、可回滚、可审计」 | 「证据先行、可回滚、可审计」→「证据先行、可回滚、可审计、可验收」 | `WB-565dff9a` | `rv-1ac838c0…` → `rv-ee4ab3d3…` | 347 | 3.9 s |
| 5 | 元素点击 | `#team > div:nth-of-type(1) > h2:nth-of-type(1)`，章节标题「专家团构成与协作方式」 | 「专家团构成与协作方式」→「专家团构成与协作机制」 | `WB-2f26d2bb` | `rv-ee4ab3d3…` → `rv-c5b14458…` | 505 | 5.7 s |

完整修订对应关系：

1. `rv-20c9856542406a6ac0cfbf5e62e871d9cdf9ee21dca3e67512a531347b5b227b` → `rv-74330fb74fff654fbd888a35b671a0e312af8be7b1203432d5106e35ea0d7ca7`
2. `rv-74330fb74fff654fbd888a35b671a0e312af8be7b1203432d5106e35ea0d7ca7` → `rv-fb652628245980d89d7856286a763a20bcf1e7d818adfa7a8cca7ead72e5ac80`
3. `rv-fb652628245980d89d7856286a763a20bcf1e7d818adfa7a8cca7ead72e5ac80` → `rv-1ac838c0a8caf0c34c0bf251e612624850667639ba7f8d5373316213afdcf458`
4. `rv-1ac838c0a8caf0c34c0bf251e612624850667639ba7f8d5373316213afdcf458` → `rv-ee4ab3d3344a0c26db28efad0752d7ddabfaf7d4ce176dfb782b7f68f2951968`
5. `rv-ee4ab3d3344a0c26db28efad0752d7ddabfaf7d4ce176dfb782b7f68f2951968` → `rv-c5b14458ab2d42636bb0726e86893585182116cd3077b73334d499b3e07b2557`

### 3.1 每轮核对

- **真实工具闭环**：每轮 AI 都调用了 `workbench_context` 核对回执；每轮恰好 1 次 `edit` 工具修改；没有批量脚本、没有直接改 DOM。第 2–5 轮还可以看到上一轮回执被复核为 `superseded`，本轮回执修改前为 `current`、修改后为 `stale`。
- **修订与画面一致**：在输入框仍有草稿时，宿主状态先到新修订并显示「有新修订，暂缓中」；点击「立即应用」后，案台 iframe 加载同一新修订，页面出现新文字。旧 revision 的 target 在修改后为 `stale`；下一轮重新指认到的是新修订 `rv-…`。
- **源文件差异**：5 份 `round-N.diff` 都只有 1 行 `-` 与 1 行 `+`；逐轮校验「改前文件恰好出现一次旧文字，替换一次后等于改后文件」为真，没有夹带修改。最终文件与第 5 轮 `after` 快照字节一致。
- **回执信息**：每轮 AI 回复都包含本轮回执号、修改时修订、最终新修订、selector（文字选区还包含摘录）及修改前后文字；回复的最终新修订等于该轮状态机新修订。
- **第 3 轮备注**：模型回复没有逐字重复整段长标签（原始 `hasLabel` 布尔为 false），但给出了精确 selector、标签中实际改动的旧/新文本及完整回执链；源文件和 DOM 实际变更与该定位一致，故命中仍按实测记 true。
- **第 4 轮备注**：修改是追加式（新文本包含旧文本）。因此 DOM 中旧短语作为新短语的子串仍然存在，`domOldTextGone=null` 是刻意不适用，不是失败；真正的判定是 `domHasNewText=true` 且源文件仅追加 `、可验收`。预检中把 `hasOld===false` 当作绝对条件属于校验口径冲突，已在正式复跑脚本中修正（仅在 `newText.includes(oldText)` 时允许旧短语作为子串）。

### 3.2 输入保护明细

| 轮 | 暂缓期间草稿保留 | 回复后草稿保留 | 焦点保留 | 光标/选区保留 | 仅一条用户消息 | 自动发送 |
|---:|---|---|---|---|---|---|
| 1 | ✓ | ✓ | ✓ | ✓ | ✓ | 无 |
| 2 | ✓ | ✓ | ✓ | ✓ | ✓ | 无 |
| 3 | ✓ | ✓ | ✓ | ✓ | ✓ | 无 |
| 4 | ✓ | ✓ | ✓ | ✓ | ✓ | 无 |
| 5 | ✓ | ✓ | ✓ | ✓ | ✓ | 无 |

每轮暂缓窗口（`heldMs`）：7623 / 4159 / 4124 / 3938 / 5720 ms（展示值取整到秒；精确值见汇总 JSON）。5 轮均为用户在草稿存在时保持不应用，直到草稿清空/失焦或点击「立即应用」后才换帧；输入框中真实可见草稿文本，未发生自动发送。

## 4. 安全与回归

### 4.1 根目录 `npm test`

- 退出码：**0**；日志：[npm-test.log](evidence/m1-formal/npm-test.log)，退出码文件：[npm-test.exit.txt](evidence/m1-formal/npm-test.exit.txt)。
- 9 个子套件全部打印通过：`@local/html-live-preview` 的 verify:route / verify:client / verify:host；`@local/dsh-workbench` 的 verify-probe1 / verify-probe2 / verify-probe3 / verify-m1-core / verify-m1-host / verify-m1-ui。
- 既有探针 1–3、原 html-live-preview 回归没有退化。回归重跑时，探针脚本按当前 UI 重新生成了 6 张已跟踪的 evidence PNG（新增共享案台标签后的截图差异）；这是测试自动重拍，不是人工改图或验收截图。

### 4.2 独立 M1 集成验证

- 命令：`node packages/dsh-workbench/verify-m1-integration.mjs`
- 退出码：**0**；结果：**断言 398 条：通过 398，失败 0**。
- 日志：[verify-m1-integration.log](evidence/m1-formal/verify-m1-integration.log)，退出码文件：[verify-m1-integration.exit.txt](evidence/m1-formal/verify-m1-integration.exit.txt)。
- 覆盖（全黑盒/真实组件）：cwd 越界、符号链接逃逸、非 HTML、空文件、目录入口拒绝；旧 cap/错误 cap/未授权路由拒绝；跨会话隔离；不可信 postMessage 与页面文字注入不生成本会话 target；选区竞态丢弃旧 200 回执；输入中暂缓、焦点/草稿保护、恢复后应用；严格 CSP、服务边界与状态契约；时延/稳定性。该脚本是离线集成验证，不替代上面的真实模型 5 轮记录。

## 5. 证据索引

所有文件位于 `docs/evidence/m1-formal/`：

- [formal-summary.json](evidence/m1-formal/formal-summary.json) — 逐轮检查、完整回复、耗时、diff 判定（机器可读）。
- [live-run.json](evidence/m1-formal/live-run.json) — 正式复跑的原始逐轮运行时快照（截屏前后、宿主 state、回复）。
- [proposal-final.html](evidence/m1-formal/proposal-final.html) — 最终文件快照（SHA-256 等于第 5 轮 after）。
- `round-N-before.html` / `round-N-after.html`（N=1..5）— 每轮改前/改后源文件快照；`round-N.diff` 是统一 diff。
- 每轮 3 张截图：`round-N-inserted.png`（引用到下一句）、`round-N-deferred.png`（草稿存在，新修订暂缓）、`round-N-applied.png`（新修订已应用）。另有 `initial-empty.png`、`initial-ready.png`、`auto-open.json` / `auto-open-before.png` / `auto-open-after.png`。
- [npm-test.log](evidence/m1-formal/npm-test.log)、[verify-m1-integration.log](evidence/m1-formal/verify-m1-integration.log) — 全量回归与独立集成原始输出。
- `preflight/` — 首次预检运行（同一脚本体系、已被正式 fresh copy 复跑取代）；**不计入正式时延统计**。预检暴露的校验口径问题和会话初始化问题处理后，在正式副本上重新完成了全部 5 轮。正式原件见 [preflight/live-run.json](evidence/m1-formal/preflight/live-run.json)。

本轮未修改原始交付 HTML `examples/m1-acceptance/enterprise-agent-proposal.html`；只改验收工作副本。正式副本最终 SHA-256 为 `ea191291…f0c827`。

## 6. 结论与用户确认

- 机器验收结论：**五轮全绿、命中 5/5、p50=370ms ≤1s、p95=505ms ≤2s、输入保护 5/5、安全与回归全绿**。正式轮次没有失败检查。
- 用户确认：**2026-12-22 09:34 CST**，用户回复：
  > M1 通过， 请继续检讨接下来的迭代计划，批准后再作业
- 据此将 **M1 通过**写回本页与 [验收 runbook](m1-acceptance-runbook.md)，并关闭 WI-354。该确认只关闭 M1；M2 及之后的迭代须另行提交计划并经用户批准后才会开始实施。
