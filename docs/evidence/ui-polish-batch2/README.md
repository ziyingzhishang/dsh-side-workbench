# UI 第 2 批尝试存档：右栏新批注输入（已撤回）

> **状态：已撤回，不是当前交互。** 2026-12-30 负责人评审后明确：恢复 M6d 选区就地批注，撤回以常驻右栏替代新批注输入主流程的改动。当前交互与防再发规则见 [批注交互基线](../../ui-interaction-baseline.md)，事故与根因见 [20 号检讨](../../audit-20261227/20-ui-batch2-composer-regression-review.md)，整改验证见 [UI 第 2 批撤回证据](../ui-batch2-correction/README.md)。
>
> 本目录只保留当时尝试的截图与日志，用于事故追溯，**不作为验收依据**。旧版 README 中“当前状态 / 已验证结果”等描述已作废。

## 当时尝试

- 移除成果壳选区旁的就地批注输入卡与选区按钮，改由评审壳右栏 `#railComposer` 作为新批注输入。
- 把既有的 `annotation-compose` / `open-composer` 接到右栏路径，引入 `new-comment` 临时锚点与虚线、`set-composer-hidden` / `composerHidden` 隐藏态，并删除评审壳非 `wb-drawer` 模式的内联输入分支。
- 相应把 M6d/M6h/M3 的“必须存在内联输入”断言改成“必须不存在内联输入”，根门禁全绿但保护契约被换掉。
- 同批还有与输入位置无关的独立改进：批注卡次级菜单的 Tab/Shift+Tab 环绕、重绘保焦与 Escape 还焦点；主插件 `ctx.effect` 登记失败回滚测试。这些改进已保留在整改后的代码中。

## 为什么撤回

已交付并被负责人确认的批注主流程是“选区确认后自动在选区旁就地输入”。M6h 设计稿中“新批注在右栏输入”的设想与该已确认交互冲突，但实现时把它当成了批次实现细节，没有走交互变更决策；测试又被反向改写，导致门禁无法发现交互缺失。详见 [20 号检讨](../../audit-20261227/20-ui-batch2-composer-regression-review.md)。

## 历史截图与日志

- `out/batch2-rail-composer.png`、`out/batch2-rail-composer-selection.png`：当时右栏输入卡与 `new-comment` 虚线的截图。
- `out/m4b-*.png`：当时版本面板与窄栏截图；其中输入卡行为已不再代表当前实现。
- `m3-chrome-133.log`、`root-npm-test.log`：当时跑批的本地日志（`.log` 被仓库忽略，不入库）。这些计数对应已撤回的实现，不能作为当前口径。

当前口径与复跑命令见 [UI 第 2 批撤回证据](../ui-batch2-correction/README.md)。
