# M6h 宿主融合 UI 与锚点栈真机验收（WI-401）

验收日期：2026-12-27

基座：当前工作树的 M6h 生产代码（宿主统一顶栏 + 批注栏 UI 简化 + 成果壳嵌入适配 + ≤4 锚点落位）。本轮补齐 UI 语义、锚点落位与双向定位的隔离真机验收。

## 结论

- 隔离真机：**14/14 通过**（[out/result.json](./out/result.json)，`ok: true`）；同一套件连续两次通过（[live-final.log](./live-final.log)、[live-repeat.log](./live-repeat.log)）。
- 离线门禁：`npm run verify:m6h` **579 项断言通过**（[offline-m6h.log](./offline-m6h.log)）。
- 全仓回归：`npm test` 退出码 0；评审包 26 pass / 0 fail（[npm-test.log](./npm-test.log)）。
- 验证环境：隔离 DSH origin + 隔离 DSH_HOME/workspace + headless Chrome 1440×1000 + 夹具成果；未重启用户当前桌面 DSH，未在真实会话新建批注，未调用真实模型。

## 本轮实现要点

1. **宿主统一顶栏**：宿主页绘制唯一的 44px 工具栏（品牌标题、版本、浏览/批注、成果选择、更多）；成果壳在 `hostTopbar` 模式下隐藏旧悬浮坞和模式按钮，只保留画布。版本面板开关、模式切换经跨帧 `topbar-command` 下发，状态经 `topbar-state` 回传；更多菜单集中自动更新开关与当前/已查看修订。
2. **批注栏单一汇总与卡片菜单**：栏头只保留一个汇总状态（冻结/待确认/等待回应/已入框/已解决/待添加），移除重复汇总和逐卡状态胶囊；卡片正文不再重复操作按钮，定位/纳入本批/编辑/删除统一收进卡片头部 `⋯` 菜单。
3. **浏览空态与顶栏联动**：抽屉模式且为浏览态的空栏显示说明与「开始批注」按钮；点击回到宿主顶栏的批注态，入口收起；切回浏览态时入口恢复。
4. **索引语义收敛**：超过四条才显示模式控件；「全部展开」时列表完整显示且索引不占位，「只看当前」时只保留当前卡片并显示编号索引，点击索引切换当前批注、更新卡片与正文锚点。
5. **≤4 条锚点落位**：仅当抽屉模式、非上下堆叠、非聚焦、批注数不超过 4 且宿主传入可见锚点坐标时启用；按锚点纵坐标排序，卡片头部中心对齐锚点，后续只向下避让并保持 8px 间距。
6. **重渲染滚动与焦点保持**：重排前保存右栏 `scrollTop`，重建卡片后按 `data-focus-key` 恢复焦点。本轮真机暴露出两处问题并已修复：打开 `⋯` 菜单只局部更新菜单、不再整表重渲染（否则滚动监听会立刻关闭菜单）；锚点重排使用重渲染前保存的滚动值，不再读取被中间布局夹持后的 `scrollTop`。
7. **空态文案排版**：浏览空态说明改为短句并增加 `word-break: keep-all; overflow-wrap: anywhere`，避免「批注」被拆行。

## 真机断言

| 检查 | 断言 | 实测 |
| --- | --- | --- |
| `UI-0` | 宿主页绘制唯一的 44px 统一顶栏，成果壳旧坞及模式按钮隐藏；首次进入为浏览空态并显示开始批注入口 | 顶栏 1 个、高 44px、底边 82 与画布顶边一致；旧坞隐藏；空态按钮可见 |
| `UI-1` | 顶栏版本入口开合成果壳版本面板并回传 `aria-expanded`；更多菜单展示自动更新与当前/已查看修订 | 打开后 `versionPanelOpen=true` 且版本按钮 `expanded=true`；更多菜单可见、自动更新 `checked=true` |
| `UI-2` | 空态「开始批注」与顶栏批注态双向联动：切批注入口收起，切回浏览入口恢复 | `startVisible` true→false→true |
| `UI-3` | 加入批注后顶栏批注数与栏头条数同步；栏头单一汇总，逐卡状态胶囊与重复汇总移除 | 顶栏「批注4」、栏头「4 条」；状态胶囊 0、菜单触发器 4 个、重复汇总 `display=none` |
| `STACK-0` | 右栏以抽屉模式挂载、与成果顶边对齐，四条批注与四个可见锚点就绪 | `drawer=true`、`offset=0`；成果与右栏顶边均为 82 |
| `STACK-1` | 四条以内按可见锚点落位；首条头部对齐锚点，后续只向下避让，相邻间距不小于 8px，顺序一致 | 首条头中心 309 vs 锚点 309；3 条被向下避让；顺序、间距全部通过 |
| `STACK-2` | 正文滚动后卡片按新锚点重新落位，右栏 `scrollTop` 与卡片焦点保持 | 正文 `scrollY` 0→120；卡片 2 顶边 511→391；右栏 `scrollTop` 140→140；焦点仍在批注 2 卡片 |
| `STACK-3` | 编辑中拉高卡片触发重新测量：后续卡片向下让位、不叠压，右栏 `scrollTop` 与文本框焦点保持 | 卡片 1 高 222.23→504.23；卡片 2 顶边 519.23→801.23；间距 8px；`scrollTop` 70→70；焦点在 `#noteEditText` |
| `STACK-4` | 纳入状态切换触发完整重渲染后，右栏 `scrollTop` 与卡片焦点保持，正文滚动不变 | `scrollTop` 110→110；焦点仍在批注 2 卡片；正文 `scrollY` 0；滚动中的 `⋯` 菜单可完成动作 |
| `LINK-1` | 超过四条取消锚点落位，显示模式控件；完全展开时索引隐藏 | 8 张卡片外边距/排序为空；`controlsHidden=false`、`indexHidden=true` |
| `LINK-2` | 「全部展开」下正文与右栏各自滚动，互不改变对方 `scrollTop` | 右栏滚到 260 时正文仍在 0；正文滚到 760 时右栏仍在 260 |
| `LINK-3` | 点击右栏卡片：右栏选中，正文滚到对应锚点并可见，右栏 `scrollTop` 不变 | 点击批注 8 卡片后正文 0→1262；锚点可见；右栏 1003→1003 |
| `LINK-4` | 点击正文锚点旗标：右栏滚到对应卡片并选中，正文 `scrollTop` 不变 | 点击批注 1 旗标后右栏 1003→0；卡片 1 顶边与列表顶边均为 77；正文仍在 0 |
| `LINK-5` | 「只看当前」才显示索引；点索引切换当前批注、只保留当前卡片并定位正文 | 初始索引隐藏；切换后索引可见、卡片数 1；点批注 5 后正文 0→662、索引当前项与选中态均指向批注 5 |

## 证据文件

- [verify-live.mjs](./verify-live.mjs)：独立隔离真机脚本（内嵌高正文夹具、8 个锚点、4/8 条批注场景与顶栏 UI 断言）
- [out/result.json](./out/result.json)：14 项断言的完整 JSON 明细
- [out/repeat-result.json](./out/repeat-result.json)：复跑的 14 项 JSON 明细（与 result.json 同为 `ok: true`）
- [out/ui-00-browse-empty.png](./out/ui-00-browse-empty.png)：统一顶栏 + 浏览空态与「开始批注」入口
- [out/ui-01-version-panel.png](./out/ui-01-version-panel.png)：宿主顶栏开启成果版本面板
- [out/ui-02-more-menu.png](./out/ui-02-more-menu.png)：顶栏更多菜单（自动更新与修订摘要）
- [out/stack-01-four-notes.png](./out/stack-01-four-notes.png)：四条以内卡片按锚点落位、单一汇总与 `⋯` 菜单
- [out/stack-02-edit-reflow.png](./out/stack-02-edit-reflow.png)：编辑中拉高卡片后下游卡片重新避让
- [out/link-01-card-reveals-anchor.png](./out/link-01-card-reveals-anchor.png)：点击卡片把正文滚到对应锚点
- [out/link-02-flag-reveals-card.png](./out/link-02-flag-reveals-card.png)：点击正文锚点旗标把右栏滚到对应卡片
- [out/link-03-index-switches-current.png](./out/link-03-index-switches-current.png)：「只看当前」显示索引，点击索引切换当前批注并定位两端

## 复现

```bash
npm run build --workspace=@local/dsh-review-workbench
npm run verify:m6h
npm test
node docs/evidence/m6h-anchor-stack/verify-live.mjs
```

## 未纳入本轮 / 已知边界

- 窄屏上下堆叠、主题切换与真实改稿写回不在本次 14 项真机断言内；本轮覆盖的是 1440×1000 下的宿主顶栏、批注栏与锚点行为。
- 四条以内不显示模式控件、不做索引聚焦；超过四条才启用「全部展开/只看当前」。索引只在「只看当前」出现。
- 四条以内点击卡片只选中卡片、不自动滚动正文（正文与卡片此时已按锚点对齐）。
- 真机验收为隔离环境，不等同于用户验收；未在真实桌面会话、真实模型与真实改稿流程中复测。
