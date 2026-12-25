# M6f 验收报告：单一批注模式与对话消息去噪

日期：2026-12-25

## 结论

M6f 已实现并通过离线门禁、全仓回归和隔离真机验收：界面收敛为「浏览 / 批注」两态；在同一批注态内可连续完成「文字 → 元素 → 文字」混合批注，正常选区不再出现底部指认条与第二套写批注入口；「添加到对话」只显示编号目标、用户批注与改动意图，内部批次标记、noteId、选择器、修订号和回执格式已移入隐藏系统提示。

最终交付状态：**实现、离线门禁与隔离真机验收完成，待用户验收。** 本轮未重启当前桌面 DSH，也未在用户当前会话制造批注或调用真实模型；真机证据均来自隔离 `DSH_HOME`、临时工作区和 headless Chrome。

## 交付物

| 交付物 | 说明 |
| --- | --- |
| [verify-live.mjs](evidence/m6f/verify-live.mjs) | M6f 隔离真机脚本：复用 M6e 的隔离 DSH 与 Chrome/CDP 基础设施，重写为单一批注态与自然消息验收 |
| [evidence.json](evidence/m6f/out/evidence.json) | 最近一次通过的结构化证据：15 项检查、批注锚点、callout、抽屉、输入框、聊天流与隐藏回执归位 |
| [live-run-npm.log](evidence/m6f/live-run-npm.log) | 通过 `npm run verify:m6f:live` 的最终日志，15/15 |
| [live-run-direct.log](evidence/m6f/live-run-direct.log) | 直接以 `node docs/evidence/m6f/verify-live.mjs` 运行的最终日志，15/15；与 npm 入口连续两次通过 |
| [out/](evidence/m6f/out/) | `00`–`08` 共 9 张真机截图：两态初始态、文字就地编辑器、首条文字批注、同态点选元素、混合批注、三条批注、抽屉、仅入框消息、手动发送后的回执状态 |
| [verify-full.log](evidence/m6f/verify-full.log) | 最终 `npm run verify` 全仓回归日志，退出码 0 |
| [verify-m6f.mjs](../packages/dsh-workbench/verify-m6f.mjs) | M6f 离线门禁 350 项，替换原 `verify-m6e.mjs` 并同步更新断言 |
| [M6d 门禁](../packages/dsh-workbench/verify-m6d.mjs) | 56 项回归；仅将「编辑时隐藏选区条」的旧断言对齐到 M6f「选区条只在旧指认失效时出现」 |
| 根 [package.json](../package.json) 与工作台 [package.json](../packages/dsh-workbench/package.json) | 新增 `verify:m6f`、`verify:m6f:live`，并保留 `verify:m6e`、`verify:m6e:live` 为指向 M6f 的兼容别名 |

运行方式（仓库根目录）：

```bash
npm run verify:m6f          # M6f 离线静态门禁，350 项
npm run verify:m6f:live     # 隔离 DSH + 真实 headless Chrome，15 项
npm run verify              # 全仓离线回归
```

真机脚本可用 `M6F_OUT` 指定证据目录，`--keep` 保留临时隔离目录。它不读写真实 `~/.dsh`，不触碰真实工作区。

## 实现要点

### 1. 浏览 / 批注两态

- 控制簇只保留 `data-mode="browse"` 与 `data-mode="annotate"` 两个模式按钮，标题为「浏览 / 批注」；不再暴露「选元素 / 选文字」两个竞争入口。旧持久化状态中的模式值归一为 `annotate` 或 `browse`。
- 批注态不再在 `pointerdown` 上阻止默认行为，浏览器可自然拖选；同一指针处理器按移动距离区分单击元素与拖选文字，两条路径共用同一张就地批注卡。
- 正常选区直接就地编辑；底部 `selectionBar` 只在旧指认 stale 时出现，`selectionAnnotate` 始终隐藏。旧的底层单行带入与重复写批注入口保持移除。
- 保存后仍留在批注态，可立即点选元素或再次拖选文字，不要求切模式或点击额外按钮。

### 2. 连续混用的两处竞态修复

- **点「批注」后 dock 被 hover 原地带回**：`m3-shell.js` 增加 `dockHoverSuppressed`。由批注入口收起 dock 时置位，hover 处理器在置位期间不再重开；真实指针移动或显式点击 launcher 才解除。真机确认进入批注态后 dock 保持收起，页面不出现第三态。
- **旧文字选区劫持下一次元素点选**：保存文字批注后清理临时原生选区与本地 `selection`；在 `pointerdown` 记录手势开始前的 `pointerSelection`，`click` 仅当本次手势产生了新选区（拖选后松手或双击选词）才走文字路径，否则仍可直点元素。真机确认第一条文字批注保存后，直接单击 CTA 元素会换成元素批注卡，而不是重开旧文字卡。

### 3. 可见对话消息去噪

- `client-m2.js` 的同步消息生成器与 `dsh-review-workbench/src/protocol.mjs` 的 `buildBatchMessage` 统一为自然语言模板：成果标题、编号目标、用户批注、克制的改动意图（先理解、只提必要建议、不确定先问、不直接改文件）。
- 可见消息不再包含 `[[M5D_BATCH]]`、`noteId`、`batchId`、选择器、修订号、JSON 代码块、`oldText/newText` 或 `needsConfirmation`。这些回执规约只保留在 Host 注入的隐藏系统提示 `buildM2Prompt` 中。
- 隐藏回执改为使用可见消息序号 `ref: 1..3`，客户端按本批 `noteIds` 顺序映射回真实批注；不合法或越界序号被拒绝。改稿建议仍以本地批次 `baseRevision` 兜底，写回仍须用户逐条确认。
- 实测三条批注（合计用户原文 118 字）的最终可见消息为 **267 字 / 10 行**；按同内容重建旧协议格式约 **1053 字 / 19 行**，可见长度下降约 75%。消息仍只追加到输入框、不自动发送，也不改动成果文件。

## 真机验收：15 项

| 编号 | 检查点 | 结果 |
| --- | --- | --- |
| M6F-1 | 初始仅「浏览 / 批注」两个模式入口，底部指认条隐藏，无旧带入按钮或 pin，抽屉默认关闭且只有一张共享案台 | 通过 |
| M6F-2 | 主窗真实输入框已有草稿，作为后续「只追加不覆盖、不自动发送」的基线 | 通过 |
| M6F-3 | 浏览态点击「批注」进入单一批注态，dock 自动收起且不因 hover 重开，不出现第三态 | 通过 |
| M6F-4 | 批注态直接拖选首段文字即自动打开就地批注卡，底部条与第二套写批注按钮全程隐藏 | 通过 |
| M6F-5 | 首条保存为文字批注，标题范围偏移 `0..6` 准确，画布仅高亮该范围并显示编号摘要，保存后仍为批注态 | 通过 |
| M6F-6 | 不切模式、不点额外入口，直接单击 CTA 即可选中元素，目标从旧文字切换为元素 | 通过 |
| M6F-7 | 元素批注以 `#cta` 与可见文字为锚点保存，同一批注集合同时容纳前一条 text 批注，两条 callout 共存 | 通过 |
| M6F-8 | 元素批注后仍在批注态，再次拖选部分重叠文字立即打开文字卡，文字/元素目标可逆切换 | 通过 |
| M6F-9 | 第三次保存为独立文字批注，重叠范围偏移准确；最终为文字 + 元素 + 文字三条 draft，模式与唯一 UI 未分叉 | 通过 |
| M6F-10 | 点击右上「批注 3」打开默认收起的抽屉，三条均列出并勾选，唯一批次级主按钮为「添加到对话」，无逐条重复入口 | 通过 |
| M6F-11 | 可见消息仅三段「我的批注」及改动意图，不含批次标记、noteId、选择器、修订号、JSON/改稿字段；只追加输入框并保留草稿，等待后仍为 inserted 且无用户消息 | 通过 |
| M6F-12 | 用户手动发送后聊天流新增自然消息全文，仍无内部字段；批次转 submitted、三条批注 sent，输入框不保留未发送批次 | 通过 |
| M6F-13 | 隐藏夹具回执只用 `ref` 1/2/3，映射回文字/元素/文字三条 noteId：批次 replied、批注 waiting，抽屉与 callout 逐条一致 | 通过 |
| M6F-14 | 全流程不写回成果：入口 HTML、CSS、JS 字节与入口权限不变，未产生 writeback 凭据 | 通过 |
| M6F-15 | 无未捕获页面异常；最终仍只有一张共享案台、一套批注 UI 与右栏抽屉，三条摘要 callout 与抽屉状态一致 | 通过 |

对应截图：

- [初始两态](evidence/m6f/out/00-initial-two-modes-1440.png)
- [同一批注态点选元素](evidence/m6f/out/03-point-element-same-mode-composer-1440.png)
- [文字 + 元素混合批注](evidence/m6f/out/04-mixed-text-element-notes-1440.png)
- [三条混合批注与抽屉](evidence/m6f/out/06-drawer-three-mixed-notes-1440.png)
- [仅入框的自然消息](evidence/m6f/out/07-natural-message-in-input-only-1440.png)
- [手动发送后的回执状态](evidence/m6f/out/08-sent-replies-ref-only-waiting-1440.png)

## 验收发现与修复

真机联调中发现并修复的产品问题：

1. 正常选区下旧的底部「批注」按钮仍可能暴露，形成重复入口。已统一为 `selectionBar` 仅 stale 出现、`selectionAnnotate` 始终隐藏，并保留拖选发布门闩，选区/元素在批注态内连续可用。
2. 从 dock 点击「批注」进入后，dock 会因指针仍停在 launcher 上立刻 hover 重开。已增加 `dockHoverSuppressed`，仅真实移动或显式点击后解除。
3. 保存第一条文字批注后再点元素，仍被上一段非折叠原生选区误判为继续选文字，导致元素批注卡不出现。已增加「保存后清理选区 + 按下前选区快照 + 本次手势是否产生新选区」判定，并在离线门禁锁住行为。

真机脚本也以新交互口径重写了旧 M6e 断言，并修正了消息字数/草稿保留的对账口径；早期调试运行的失败记录未作为最终证据归档，最终只保留两次通过日志与同轮证据。

## 验证记录

| 验证 | 结果 |
| --- | --- |
| `npm run verify:m6f` | 350 项断言全部通过，退出码 0 |
| `npm run verify:m6f:live` | 15/15，`live-run-npm.log` 与 `out/evidence.json` 即此轮 |
| `node docs/evidence/m6f/verify-live.mjs` | 15/15，`live-run-direct.log`；与 npm 入口连续两次通过 |
| `npm run verify` | 退出码 0；M2a 284、M2b 入口 76、M6 Host 写回/撤销 121、M6d 56、M6f 350；评审工作台包 25 tests，25 pass / 0 fail |
| `node --check`（改动源码） | 语法检查通过（见下方清单） |

改动的生产文件：

- 共享案台：[m3-shell.js](../packages/dsh-workbench/m2-assets/m3-shell.js)、[m3-shell.css](../packages/dsh-workbench/m2-assets/m3-shell.css)、[m4-history.css](../packages/dsh-workbench/m2-assets/m4-history.css)、[shell.html](../packages/dsh-workbench/m2-assets/shell.html)、[client-m2.js](../packages/dsh-workbench/client-m2.js)、[index.js](../packages/dsh-workbench/index.js)。
- 评审资源包：[protocol.mjs](../packages/dsh-review-workbench/src/protocol.mjs)、[review-shell-core.js](../packages/dsh-review-workbench/src/review-shell-core.js)、[view.js](../packages/dsh-review-workbench/src/view.js)、[view.css](../packages/dsh-review-workbench/src/view.css) 及同源提交产物 `review-assets/review-shell.js`、`review-assets/review.css`。
- 测试：[protocol.test.mjs](../packages/dsh-review-workbench/test/protocol.test.mjs)、[writeback-protocol.test.mjs](../packages/dsh-review-workbench/test/writeback-protocol.test.mjs)、[verify-m2.mjs](../packages/dsh-workbench/verify-m2.mjs)、[verify-m2b-entry.mjs](../packages/dsh-workbench/verify-m2b-entry.mjs)、[verify-m6d.mjs](../packages/dsh-workbench/verify-m6d.mjs)、[verify-m6f.mjs](../packages/dsh-workbench/verify-m6f.mjs) 及旧 `verify-m6b.mjs` 的移除。

## 边界与遗留

- 真机环境是隔离 `DSH_HOME` + headless Chrome，用工作区夹具 HTML 驱动；助手回执采用明确标记的确定性夹具，验证序号映射、状态机与展示，不表述为真实模型输出质量或真实模型复验。
- 未对当前桌面会话执行完整重启或新建批注；本轮生产文件已更新，是否需要重启当前 DSH 以加载新客户端由用户验收时决定。
- 仅验证 M6f 设计的自然消息、单一批注态与组合批注；不扩大为真实模型改稿质量、写回精度或跨重启持久化。写回/撤销由 121 项 M6 Host 门禁及既有 M6a 真机记录覆盖，本轮真机只确认不写回。
- 累计 M6d–M6f 改动仍在工作区（基线提交 `b81a460`，M6c），本轮未自行创建 Git 提交。当前无未解决的验收阻塞项。
