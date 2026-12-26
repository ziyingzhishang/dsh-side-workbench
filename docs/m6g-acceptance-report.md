# M6g 验收报告：宿主主题、紧凑批注栏、底部工具条与未发送批注持续编辑

日期：2026-12-25

## 结论

M6g 已按批准方案实现，并通过 **406 项离线门禁、全仓回归和 13/13 隔离真机验收**。批注界面跟随宿主明暗主题；批注条目收进右侧预留栏，以单行紧凑 callout 呈现；批注总数、待添加状态与唯一的「添加到对话」主按钮收到底部工具条；批注从草稿到已入框仍可修改、删除、调整纳入范围，修改后显式「更新到对话」；输入框内批次被用户手动改动后整批冻结，不再覆盖用户文字。

最终交付状态：**实现、离线门禁与隔离真机验收完成，待用户验收。** 本轮真机使用隔离 `DSH_HOME`、临时工作区、headless Chrome 与夹具 HTML，不读写真实 `~/.dsh`，未重启用户当前桌面 DSH，未在真实会话创建批注，也未调用真实模型。本轮未创建提交、未发布。

## 交付物

| 交付物 | 说明 |
| --- | --- |
| [verify-live.mjs](evidence/m6g/verify-live.mjs) | M6g 隔离真机全链路脚本：隔离 DSH、真实 Chrome/CDP、真实宿主输入框与确定性夹具 |
| [out/evidence.json](evidence/m6g/out/evidence.json) | 最终通过的结构化证据：`ok=true`，13 项检查，含主题计算色、几何、输入框与批次/批注状态 |
| [out/run.log](evidence/m6g/out/run.log) | 最终真机运行日志，13/13 |
| [out/](evidence/m6g/out/) | `00`–`07` 及 `03b` 共 10 张真机截图，含浅/深主题两态、右侧预留栏、抽屉、已入框更新与手动改动冻结 |
| [verify-m6g.log](evidence/m6g/verify-m6g.log) | `npm run verify:m6g` 通过日志，406 项 |
| [npm-test.log](evidence/m6g/npm-test.log) | 最终 `npm test` 全仓回归日志，退出码 0 |
| [verify-m6g.mjs](../packages/dsh-workbench/verify-m6g.mjs) | M6g 离线门禁 406 项，替换原 `verify-m6f.mjs` 并更新旧断言 |
| 根 [package.json](../package.json) 与工作台 [package.json](../packages/dsh-workbench/package.json) | 新增 `verify:m6g`、`verify:m6g:live`；`verify:m6e` / `verify:m6f` 及 live 别名保留并指向 M6g |
| [M6g 变更记录](../CHANGELOG.md) | 根变更日志新增 `0.1.0-m6g` |

运行方式（仓库根目录）：

```bash
npm run verify:m6g       # 离线静态与回归断言，406 项
npm run verify:m6g:live  # 隔离 DSH + headless Chrome，13 项
npm test                 # 全仓离线回归
```

真机脚本可用 `M6G_OUT` 指定证据目录，`--keep` 保留临时隔离目录。截图与结构化证据由最后一次通过运行写出。

## 实现要点

### 1. 批注界面跟随宿主主题

- 客户端以 `useHostTheme` 读取宿主 `body[data-ds-dark-theme]`，经既有 `postMessage` 通道把主题同步到 m3 共享案台壳与评审壳；`data-m2-theme`、工作台 `data-theme`、评审根 `data-review-theme`、`.m5d-shell[data-theme]` 保持一致。
- m3 与评审 CSS 补齐浅色变量：工具条、callout、右侧预留栏、批注卡、正文/弱化文字均在浅色下可读。真机实测浅色工作台背景 `rgb(244,244,240)`、评审卡 `rgb(255,255,255)` 配深色文字；暗色工作台 `rgb(17,22,30)`、评审卡 `rgba(24,36,48,0.82)` 配浅色文字。

### 2. 右侧预留栏与单条紧凑 callout

- 批注条目不再使用绝对坐标碰撞避让或大块悬浮卡片；每条为高 30px、单行、宽度 178px 的编号 + 摘要按钮，摘要最多 26 字并以省略号截断。点击仍打开同一右栏抽屉并定位同一条批注。
- 存在批注时，成果 iframe 实际缩窄 `194px` 为右栏预留空间，成果内容自然重排，rail 不再覆盖标题或正文；窄容器（≤520px）收窄为 `150px` 预留、142px 条目。真机 1440 宽下成果 iframe 宽 **453px**，两条 callout 位于 x=**461–639**，全部在预留栏内。

### 3. 底部批注工具条与唯一主入口

- 底部工具条固定居中，无批注时隐藏；显示「批注 N」列表开关、待添加/已入框/已冻结摘要以及主按钮。列表开关展开或收起原右栏抽屉，抽屉仍显示同一批批注卡。
- 抽屉批次条不再渲染第二枚「添加到对话」按钮，只保留勾选计数与「用画布底部的『添加到对话』」提示；主操作唯一归底部工具条。按钮文案随状态切换为「添加到对话 / 更新到对话 / 已冻结」，无批注、处理中、连接阻断或冻结时禁用或按状态处理。

### 4. 未发送批注的持续编辑与原地更新

- 生命周期：`draft（待添加）→ inserting（添加中）→ inserted（已入框，可编辑）→ updating（更新中）→ inserted`。`inserted` 仍可编辑、删除、切换纳入；有改动时状态仍标「已入框 · 未发送」，但底部主按钮显式变为「更新到对话」，不会自动覆盖输入框。
- 首次添加只发 `insert-draft`，把整批作为自然语言追加到主窗输入框并保留已有草稿与批次外文字；更新只发 `replace-draft`，经宿主 `captureInsertion` / TokenSpan 精确替换原批次，不追加新批次、不重复、不自动发送。
- 用户在主窗手动修改该批次后，更新时宿主返回 `manual-edit`：整批与全部批注转 `frozen` 只读，显示「已手动改动 / 请到主窗编辑」，底部按钮「已冻结」禁用。输入框保持用户版本，不再被新评论覆盖；卡片不再提供编辑/删除/纳入勾选。

### 5. 安全与既有边界

- 整个流程只读取成果、只操作共享案台和主窗输入框；不触发 writeback、不修改成果入口 HTML/CSS/JS 字节或权限。真机核对入口三文件字节与写回凭据均未变。
- 可见消息仍是编号目标、用户批注与改动意图，不出现内部标记、哈希或 JSON。批注/批次草稿仍存于页面内存与父端缓存，完整退出 DSH 后不恢复，与既有里程碑一致。

## 真机验收：13 项

| 编号 | 检查点 | 结果 |
| --- | --- | --- |
| M6G-1 | 初始只有「浏览 / 批注」两态；旧右上批注触发器不存在，底部工具条在无批注时隐藏，抽屉默认收起且只有一张共享案台 | 通过 |
| M6G-2 | 宿主 body 主题、案台 `data-m2-theme`、m3 工作台与评审壳初始 `data-theme` 一致，初始主题来自真实宿主而非写死 | 通过 |
| M6G-3 | 真实主窗输入框可建立已有草稿基线，聊天流无新增消息，供后续核对不覆盖、不自动发送 | 通过 |
| M6G-4 | 批注态真实拖选并保存文字批注：锚点 `0..6` 与摘录准确；仅出现紧凑 rail callout；底部工具条显示总数/待添加且不占右上控制簇 | 通过 |
| M6G-5 | 再保存元素批注，文字与元素共存；两条 callout 都在右侧预留栏内、单行紧凑、摘要≤26 字；成果 iframe 实际缩窄，无大块悬浮卡片 | 通过 |
| M6G-6 | 宿主切换浅色/暗色时，m3 与评审壳相关主题属性、计算背景/文字色实时一致 | 通过 |
| M6G-7 | 底部列表开关打开同一右栏抽屉；两条批注列出并勾选、可编辑；抽屉不再保留重复「添加到对话」按钮 | 通过 |
| M6G-8 | 底部「添加到对话」把两条批注作为自然语言追加到真实主窗输入框并保留已有草稿；不自动发送；工具条转「已入框 · 未发送 / 更新到对话」 | 通过 |
| M6G-9 | 已入框未发送仍可编辑；保存后仍有差异，输入框与聊天流保持原样，底部主按钮为显式「更新到对话」而非自动覆盖 | 通过 |
| M6G-10 | 「更新到对话」只在原位置替换本批；已有草稿/批次外哨兵文字保留，新消息含新批注不含旧文字，不发送、不追加重复批次，状态回已入框 | 通过 |
| M6G-11 | 用户在真实输入框批次末尾手动追加后点击更新触发 `manual-edit`：整批与两条批注冻结只读；输入框逐字保持手动版本，不被新评论覆盖，不发送 | 通过 |
| M6G-12 | 全流程不写回：入口 HTML/CSS/JS 字节与权限不变，未产生 writeback 凭据 | 通过 |
| M6G-13 | 全流程无未捕获页面异常；最终仍只有一张共享案台、一个底部工具条与一个右栏抽屉；冻结卡片与紧凑 callout 状态一致 | 通过 |

关键截图：

- [两条紧凑批注与右侧预留栏（暗色）](evidence/m6g/out/02-two-compact-callouts-1440.png)
- [同样布局（浅色）](evidence/m6g/out/03-light-theme-callouts-1440.png)
- [底部开关打开同一右栏抽屉](evidence/m6g/out/04-drawer-from-bottom-toolbar-1440.png)
- [已入框，主按钮变为更新到对话](evidence/m6g/out/05-inserted-update-toolbar-1440.png)
- [原地更新后输入框与批次](evidence/m6g/out/06-updated-in-place-1440.png)
- [手动追加后整批冻结只读](evidence/m6g/out/07-manual-edit-frozen-1440.png)

## 真机联调发现与修复

这轮不是只补断言：最终通过前，真机实际暴露并修复了以下产品问题，并把回归锁进离线门禁。

1. **底部「添加到对话」点击无效果（主因）**：评审壳的消息分发只处理 `init/theme/insert-result/writeback-result/create-note/select-note/measure-layer/sync`，缺少 M2 转发的 `add-batch` 分支，命令到壳即被静默忽略。已在评审壳接收同会话同成果的 `add-batch`，调用既有 `addBatchToConversation()`（只入框/更新、不发送）；门禁断言接收分支存在。修复后 M6G-8 首次真实追加成功。
2. **初始无批注时评审壳缺 `data-theme`**：`boot()` 首次主题应用发生在 `createReviewApp` 之前，根节点尚空；应用挂载后未补写。现挂载后立即按已解析主题再写一次 `.m5d-shell[data-theme]`，初始深色与后续浅/深切换均实测通过。
3. **右侧 Rail 实际仍压住正文**：旧实现只把 callout 绝对定位到右边，iframe 没有缩窄，截图可见标题仍被遮。现按 Rail 存在状态真正缩窄成果 iframe，并随容器宽度调整预留；真机同时重测成果 iframe 边界、callout 几何与正文可重排。
4. **抽屉保留第二枚「添加到对话」**：底部工具条已有唯一主操作，抽屉批次条仍渲染旧按钮。已移除抽屉按钮和 `data-action="add-batch"` 的重复入口，保留计数与指向底部主按钮的说明；旧事件分发仅作兼容保留，不生成按钮。真机确认 `addBatchVisibleInDrawer=false`。
5. **证据口径校正**：首版 `03-light-theme` 截图实际在切回暗色后截取，虽主题计算色断言已通过但图证与文件名不符。已将截图移到浅色态当场采集，并补暗色对照 `03b`，重跑最终 13/13。

## 验证记录

| 验证 | 结果 |
| --- | --- |
| `npm run verify:m6g` | **406 项**断言全部通过，退出码 0；[verify-m6g.log](evidence/m6g/verify-m6g.log) |
| `npm run verify:m6g:live` / `node docs/evidence/m6g/verify-live.mjs` | **13/13**，退出码 0；[out/run.log](evidence/m6g/out/run.log) 与 [out/evidence.json](evidence/m6g/out/evidence.json) 即最终通过轮 |
| `npm test` | 退出码 0；M2a 284、M2b 入口 76、M6 Host 121、M6d 56、M6g 406；评审包 25 tests / 25 pass / 0 fail；[npm-test.log](evidence/m6g/npm-test.log) |
| `node --check` | 改动客户端、m3 壳、评审核心/视图/构建产物、离线门禁与真机脚本全部通过 |

验证环境：macOS、隔离 DSH + headless Chrome/CDP、1440×1000 桌面视口。真机证据为确定性夹具，不表述为真实模型输出复验；离线套件使用静态内省与真实浏览器夹具，不替代用户实际使用体验。

改动的生产文件：

- 共享案台：[client-m2.js](../packages/dsh-workbench/client-m2.js)、[m3-shell.js](../packages/dsh-workbench/m2-assets/m3-shell.js)、[m3-shell.css](../packages/dsh-workbench/m2-assets/m3-shell.css)、[shell.html](../packages/dsh-workbench/m2-assets/shell.html)。
- 评审资源包：[review-shell-core.js](../packages/dsh-review-workbench/src/review-shell-core.js)、[view.js](../packages/dsh-review-workbench/src/view.js)、[view.css](../packages/dsh-review-workbench/src/view.css) 及同源提交产物 `review-assets/review-shell.js`、`review-assets/review.css`。
- 门禁与脚本：[verify-m6g.mjs](../packages/dsh-workbench/verify-m6g.mjs)、[verify-m6d.mjs](../packages/dsh-workbench/verify-m6d.mjs)（适配新 UI 口径）、[verify-live.mjs](evidence/m6g/verify-live.mjs)、根与工作台 `package.json`。

## 待用户确认

- 请在真实桌面 DSH 刷新/重载后实际体验：浅色与暗色主题切换、底部批注工具条、抽屉展开、入框后修改并「更新到对话」、手动编辑输入框后的冻结保护。当前交付为自动化与隔离真机完成，尚待用户验收。
- 本轮未创建提交、未推送、未发布 npm；工作区改动待验收后再决定提交范围。
