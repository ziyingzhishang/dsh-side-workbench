# M6h 内联批注 composer 与编号旗标真机验收

验收日期：2026-12-26

## 结论

- 隔离真机：**22/22 通过**（`out/evidence.json`，`ok: true`）
- 离线门禁：`verify-m6d.mjs` **56 项通过**；`verify-m6h.mjs` **388 项通过**
- 验证环境：独立 DSH origin + 独立 Chrome 窗口 + 隔离工作区，不影响当前会话；入口 HTML / CSS / JS 字节与权限保持原样，未写回成果。

## 本轮专项断言

| 检查 | 断言 | 实测 |
| --- | --- | --- |
| `M6H-I1` | 保存文字批注后输入框收起，文字范围右上缘出现编号旗标 | 旗标 `1` 中心与锚点右缘、顶部 12px 内缩位置误差 ≤ 4px；输入框 `hidden=true` |
| `M6H-I2` | 点击元素 `#cta` 时输入框出现在元素边缘而非右栏 | `placement=below`；输入框左缘按成果栏边界收拢（栏宽 418px 时 `x=10`）、纵向紧跟元素底部 10px；高度内收，不越出视口 |
| `M6H-I3` | 保存元素批注后输入框收起，元素右上缘出现对应编号旗标 | 元素 `#cta` 的旗标 `2` 与元素锚点框状态同步；右栏同步出现对应卡片 |

## 其余回归覆盖

`M6H-1`、`M6H-2`、`M6H-3`、`M6H-4`、`M6H-5`、`M6H-6`、`M6H-7`、`M6H-8`、`M6H-9`、`M6H-10`、`M6H-11`、`M6H-12`、`M6H-13`、`M6H-14`、`M6H-15`、`M6H-16`、`M6H-17`、`M6H-18`、`M6H-19` 全部通过，包括联动双窗、>4 条索引、10 条压力、入框/更新/冻结、主题与窄屏门禁。原 19 项 live 断言之外新增 3 项专项断言。

## 复现

```bash
node docs/evidence/m6h-inline/verify-live.mjs
node packages/dsh-workbench/verify-m6d.mjs
node packages/dsh-workbench/verify-m6h.mjs
```

## 文件

- [verify-live.mjs](./verify-live.mjs)：隔离真机脚本（基于原 M6h live 脚本，适配内联 composer、旗标与卡片菜单）
- [live-final.log](./live-final.log)：最终真机运行日志
- [offline-m6d.log](./offline-m6d.log)、[offline-m6h.log](./offline-m6h.log)：离线门禁日志
- [out/evidence.json](./out/evidence.json)：结构化证据（22 项断言与明细）
- [out/02-two-notes-rail-connectors-1440.png](./out/02-two-notes-rail-connectors-1440.png)：文字旗标 `1` 与元素旗标 `2` 实景
- [out/04-index-focus-selected-connector-1440.png](./out/04-index-focus-selected-connector-1440.png)：索引聚焦与选中态联动

## 未纳入本轮

测试中发现：成果内容滚动到最顶部时，悬浮的版本/模式工具条会覆盖最上方内容（既有工具条布局行为）。本轮未改动该布局，不影响 composer 贴边与旗标同步结论。
