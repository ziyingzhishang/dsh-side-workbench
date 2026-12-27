# M6h 内联批注 composer、编号旗标与编辑窗式样真机验收

验收日期：2026-12-26

前置提交：`1dfefa3`（内联 composer 与编号旗标）；`3e7991f`（WI-399 编辑窗式样）。本轮 WI-400 修正宽元素居中与圆角避让。

## 结论

- 隔离真机：**28/28 通过**（`out/evidence.json`，`ok: true`）；同一套件连续两次通过。
- 离线门禁：`verify-m6d.mjs` **56 项通过**；`verify-m6h.mjs` **414 项通过**。
- 全仓回归：`npm test` 退出码 0；评审包 26 pass / 0 fail。
- 验证环境：独立 DSH origin + Chrome/CDP 隔离环境 + 隔离工作区，不影响当前会话；入口 HTML / CSS / JS 字节与权限保持原样，未写回成果。

## 本轮 WI-399 编辑窗式样修正

| 检查 | 断言 | 实测 |
| --- | --- | --- |
| `M6H-P1` | 元素批注没有文字摘录时隐藏摘录行，不再出现“此元素无文字” | `excerptHidden=true`，编辑窗文本中不再出现该占位；标题与输入区保留 |
| `M6H-P2` | 编辑窗由 420px 收窄至 360px；顶部标题单行，短标签完整可见 | `width=360`、`headHeight=16`；短标签 `77/77`，`white-space=nowrap` |
| `M6H-P3` | 下方放置时，气泡尾巴在顶部向上指向选中元素 | `placement=below`；12px 菱形尾巴中心与选区中心均在 x=106.5（`--composer-tail-x` 钳制后） |
| `M6H-P4` | 上方放置时，气泡尾巴在底部向下指向选中元素 | `placement=above`；尾巴中心与选区中心均在 x=209 |
| `M6H-P5` | 长元素标签在 360px 编辑窗中仍完整单行、不换行不截断 | 完整标签 `275/275`；`headHeight=16`；标题 `title` 保留全文 |

实现要点：

- 元素没有 `excerpt` 时，`#annotationComposerExcerpt` 直接 `hidden`，无摘录占位文本；元素只保留 `label` 作为标题。
- 编辑窗宽度 420px → 360px；顶部标题改为单行收缩，超长时省略号并保留 `title` 全文。为给标题让位，移除了顶部冗余的「Esc 收起」视觉提示；Esc 仍可收起，取消按钮的 `title` 保留键盘提示。
- 下方放置的尾巴使用顶部 `::before`、上方放置使用底部 `::before`，均为 12px 旋转菱形并继承编辑窗边框；位置由 `--composer-tail-x` 钳制到编辑窗内，水平中心跟随选区中心；overlay / 无尾巴场景不显示。

## 本轮 WI-400 宽元素居中与圆角避让

问题：编辑窗此前按元素左缘对齐。在宿主右栏全屏或成果较宽时，独占一行的元素中心会超出编辑窗右侧安全区，尾巴只能被夹到接近圆角的位置。

修正：

- 尾巴水平安全内缩由 16px 提升到 **28px**（14px 圆角 + 12px 旋转尾巴半对角线约 8.5px + 留白），避免尾巴切到圆角半径。
- 元素宽度不小于编辑窗（例如独占一行）时，整窗直接居中到选区中心；窄元素保持左对齐，仅当尾巴会被挤到圆角安全区外时再尝试居中。居中/收拢均限制在视口边距内。
- 新增 `M6H-P6`，用宿主右栏「全屏」的真实场景验证：成果栏 1187px、独占一行元素 760px 时，编辑窗 360px 整体居中（`x=414`、中心 `594`，选区中心 `593.5`），尾巴中心 `594`，左右安全区各 `180px`。

## 既有内联贴合与旗标专项

| 检查 | 断言 | 实测 |
| --- | --- | --- |
| `M6H-I1` | 保存文字批注后输入框收起，文字范围右上缘出现编号旗标 | 旗标 `1` 中心与锚点右缘、顶部 12px 内缩位置误差 ≤ 4px；输入框 `hidden=true` |
| `M6H-I2` | 点击元素 `#cta` 时输入框出现在元素边缘而非右栏 | `placement=below`；输入框左缘按成果栏边界收拢、纵向紧跟元素底部 10px；高度内收，不越出视口 |
| `M6H-I3` | 保存元素批注后输入框收起，元素右上缘出现对应编号旗标 | 元素 `#cta` 的旗标 `2` 与元素锚点框状态同步；右栏同步出现对应卡片 |

## 其余回归覆盖

`M6H-1`、`M6H-2`、`M6H-3`、`M6H-4`、`M6H-5`、`M6H-6`、`M6H-7`、`M6H-8`、`M6H-9`、`M6H-10`、`M6H-11`、`M6H-12`、`M6H-13`、`M6H-14`、`M6H-15`、`M6H-16`、`M6H-17`、`M6H-18`、`M6H-19` 全部通过，包括联动双窗、>4 条索引、10 条压力、入框/更新/冻结、主题与窄屏门禁。原 19 项 live 断言之外，新增 3 项 I 专项、5 项 P 专项与 1 项宽屏 P6，共 28 项。

## 复现

```bash
node docs/evidence/m6h-inline/verify-live.mjs
node packages/dsh-workbench/verify-m6d.mjs
node packages/dsh-workbench/verify-m6h.mjs
```

## 文件

- [verify-live.mjs](./verify-live.mjs)：隔离真机脚本（基于原 M6h live 脚本，适配内联 composer、旗标、编辑窗式样与卡片菜单）
- [live-final.log](./live-final.log)：最终真机运行日志
- [live-repeat.log](./live-repeat.log)：同套件复跑日志（稳定性验证）
- [offline-m6d.log](./offline-m6d.log)、[offline-m6h.log](./offline-m6h.log)：离线门禁日志
- [npm-test.log](./npm-test.log)：全仓 `npm test` 通过日志
- [out/evidence.json](./out/evidence.json)：结构化证据（28 项断言与明细）
- [out/02a-composer-bubble-1440.png](./out/02a-composer-bubble-1440.png)：下方放置、顶部尾巴向上指向按钮
- [out/02b-composer-bubble-above-1440.png](./out/02b-composer-bubble-above-1440.png)：上方放置、底部尾巴向下指向文字选区，长标签完整单行
- [out/02c-composer-full-row-centered-1440.png](./out/02c-composer-full-row-centered-1440.png)：宿主右栏全屏、独占一行元素的编辑窗整体居中，尾巴离开圆角
- [out/02-two-notes-rail-connectors-1440.png](./out/02-two-notes-rail-connectors-1440.png)：文字旗标 `1` 与元素旗标 `2` 实景
- [out/04-index-focus-selected-connector-1440.png](./out/04-index-focus-selected-connector-1440.png)：索引聚焦与选中态联动

## 未纳入本轮 / 已知边界

- 成果内容滚动到最顶部时，悬浮的版本/模式工具条会覆盖最上方内容（既有工具条布局行为）。本轮未改动该布局，不影响编辑窗式样与旗标同步结论。
- Timeline 中 `m6h-anchor-stack`（4 条以内锚点避让/滚动补偿）在本轮时仍保持 paused；后由 WI-401 于 2026-12-27 补齐，见 [锚点栈真机验收](../m6h-anchor-stack/README.md)。
- 真机为隔离 DSH origin + Chrome/CDP + 夹具成果；未重启用户当前桌面 DSH、未在真实会话新建批注、未调用真实模型。
