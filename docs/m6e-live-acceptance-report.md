# M6e 真机验收报告：批注只追加到对话、控制簇入口与画布 callout

日期：2026-12-25

## 结论

M6e 全链路隔离真机验收脚本已完成，并在真实 DSH + Chrome（headless / CDP）环境中**修复后连续四次 12/12 通过**。验收过程中发现并修复了一个拖选竞态：拖动文字时每个 `selectionchange` 都发布一个选区请求，多个异步回执乱序返回后会把最终选区清掉，导致批注编辑器偶发不出现。修复后连续复跑稳定通过，全仓 `npm run verify` 退出码 0。

## 交付物

| 交付物 | 说明 |
| --- | --- |
| [verify-live.mjs](evidence/m6e/verify-live.mjs) | M6e 全链路真机脚本，复用 M6d 的隔离 DSH_HOME、临时 DSH、headless Chrome/CDP 基础设施 |
| [evidence.json](evidence/m6e/out/evidence.json) | 最近一次通过的结构化证据（12 项检查、锚点、callout 几何、输入框与聊天流快照等） |
| [live-run-npm.log](evidence/m6e/live-run-npm.log) | 最近一次通过 `npm run verify:m6e:live` 的真机日志 |
| [通过证据](evidence/m6e/evidence-pass-b3.json) | `evidence-pass-a.json`、`evidence-pass-b2.json`、`evidence-pass-b3.json` 及对应日志均在同一目录；最近一次 `evidence.json` 对应第四次通过 |
| [真机截图](evidence/m6e/out/00-initial-no-notes-1440.png) | `00`–`06` 共 7 张，依次覆盖初始态、就地编辑器、首条 callout、双 callout 避让、抽屉入口、仅入框未发送、手动发送与回执状态 |
| [全仓回归日志](evidence/m6e/verify-full-after-race-fix.log) | `npm run verify` 全仓离线门禁记录 |

运行方式（仓库根目录）：

```bash
npm run verify:m6e          # M6e 离线静态门禁，245 项
npm run verify:m6e:live     # M6e 真实 DSH + Chrome 全链路真机验收
npm run verify              # 全仓离线回归
```

真机脚本用 `M6E_OUT` 指定证据目录，`--keep` 可保留临时隔离目录用于排查。它不读写真实 `~/.dsh`，不触碰真实工作区。

## 12 项真机检查

| 编号 | 验收点 | 结果 |
| --- | --- | --- |
| M6E-1 | 无批注时右上「批注」触发器隐藏、抽屉默认关闭；旧选区带入入口与旧 pin 均不存在；只有一张共享案台 | 通过 |
| M6E-2 | 主窗真实输入框可建立已有草稿作为后续「只追加不覆盖」基线 | 通过 |
| M6E-3 | 真实拖选第一段标题文字被识别为 `text`，原地自动打开批注编辑器，且贴近选区、不溢出画布 | 通过 |
| M6E-4 | 第一条批注只写入文字范围锚点（`#headline`，`textStart=0,textEnd=6`）；画布只为该范围高亮，显示编号+截断摘要 callout | 通过 |
| M6E-5 | 第二条部分重叠文字（`textStart=2,textEnd=10`）保存后两条范围各自准确；两个 callout 自动上下错开、不互相遮挡且不出画布 | 通过 |
| M6E-6 | 点击控制簇「批注 2」打开默认收起抽屉；唯一批次级主按钮为「添加到对话」；两条批注默认勾选；抽屉高度不超页面 | 通过 |
| M6E-7 | 触发器可再次收起；点击画布第一条摘要 callout 可按需打开抽屉并选中对应批注 | 通过 |
| M6E-8 | 点击「添加到对话」后批次与两条批注状态为 `inserted`，完整批次文字只追加到真实输入框并保留已有草稿；等待后仍未发送，没有新增用户消息、状态不前移 | 通过 |
| M6E-9 | 用户手动发送后，真实聊天流新增带本批标记的用户消息；批次对账为 `submitted`、两条批注为 `sent`，输入框不再保留未发送批次 | 通过 |
| M6E-10 | 发送后注入的助手回执夹具按两条 `noteId` 归位：批次 `replied`、批注 `waiting`；抽屉显示逐条回应，画布范围与摘要 callout 同步为待确认 | 通过 |
| M6E-11 | 全流程不写回成果：入口 HTML、CSS、JS 字节与入口权限保持原样，无 writeback 凭据 | 通过 |
| M6E-12 | 全流程无未捕获页面异常；最终仍只有一张共享案台与同一套批注 UI，callout 与抽屉状态一致 | 通过 |

## 验收发现与修复：拖选期间并发发布选区

**现象**：脚本连续运行时，真实分步拖动后偶尔只留下选区栏，批注编辑器不自动出现；状态诊断显示父级 `S.selected.receipt` 已是最终选区回执，但壳内 `L.selection` 与 `L.selectionReceipt` 已被清空。

**原因**：`captureTextSelection()` 在每个 `selectionchange` 都调用 `publishSelection()`。拖动过程的中间选区与最终选区会产生多个异步选指认请求；较早请求的回执晚到时被父级收为 `selected`，壳的 `applyState` 检测到回执不匹配后调用 `clearLocalSelection()`，连带清掉最终选区与刚打开的编辑器。真实用户慢速拖选更容易触发。

**修复**：[m3-shell.js](../packages/dsh-workbench/m2-assets/m3-shell.js) 在 `L` 中增加 `textPointerDown` 发布门闩：

- 文字模式下按下指针时置为 `true`；拖选期间 `selectionchange` 只更新本地预览、高亮和编辑器的实时文字范围，不发布请求。
- 松开鼠标后置为 `false` 并调度最终捕获，只发布一次最终选区。
- 切换模式、进入新成果、卸载成果监听时重置门闩；元素点选路径不受影响。

**回归保护**：`packages/dsh-workbench/verify-m6e.mjs` 增加门闩初始化、按下/松开处理、捕获时的发布条件以及重置点断言；M6e 离线门禁增至 245 项全部通过。

## 验证记录

| 验证 | 结果 |
| --- | --- |
| `npm run verify:m6e` | 245 项断言全部通过，退出码 0 |
| `npm run verify:m6e:live`（修复后第 1 次） | 12/12，证据 `evidence-pass-a.json` |
| 同上（第 2 次） | 12/12，证据 `evidence-pass-b2.json` |
| 同上（第 3 次） | 12/12，证据 `evidence-pass-b3.json` |
| `npm run verify:m6e:live`（修复后第 4 次，验证新增脚本入口） | 12/12；最近一次 `evidence.json` 与 `live-run-npm.log` 即此轮 |
| `npm run verify` | 退出码 0，含 M6e 245 项及评审工作台 24 项测试全部通过 |

## 边界与遗留

- 真机环境是隔离 DSH + headless Chrome，用工作区夹具 HTML 驱动，不依赖线上模型；助手回执采用注入夹具验证归位与状态机，未验证真实模型输出质量。
- 修复针对拖选发布竞态；未改变批注状态机、写回、会话或真实用户数据。
- 当前无未解决的验收阻塞项。`verify-m3.mjs` 是遗留可选脚本，不在 `npm run verify` 门禁内。
