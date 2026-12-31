# UI 第 2 批撤回与交互基线恢复（2026-12-30）

> **状态：** 已按负责人确认的范围完成代码、测试与文档整改；根 `npm test` 退出码 0，真实 Chrome M3/M4a/M4b 132 项通过。**改动已提交并推送到 origin/main，待负责人验收。**
>
> **背景：** UI 第 2 批曾把新批注输入从 M6d 的选区就地输入改为常驻右栏。负责人评审后明确要求恢复就地输入并检讨防再发。事故、根因与规则见 [20 号检讨](../../audit-20261227/20-ui-batch2-composer-regression-review.md) 与 [批注交互基线](../../ui-interaction-baseline.md)；已被撤回的尝试存档见 [UI 第 2 批尝试存档](../ui-polish-batch2/README.md)。

## 本批改了什么

1. **恢复选区就地批注**：成果壳恢复 `#annotationComposer`、`#selectionAnnotate`、`openAnnotationComposer`、`positionAnnotationComposer`、保存/取消/Escape、空批注报错与草稿保留；评审壳恢复非 `wb-drawer` 模式的内联输入分支。
2. **撤回右栏输入主流程**：撤回“选区确认 → 右栏输入”接线，移除 `new-comment` 临时锚点/虚线与仅为该流程新增的 `set-composer-hidden` / `composerHidden`；成果壳恢复就地输入，评审壳 `wb-drawer` 右栏兼容路径保持原样。
3. **保留独立改进**：批注卡次级菜单 Tab/Shift+Tab 在菜单内首尾环绕、不逃逸成果 iframe、重绘/重排保焦与 Escape 还焦点；主插件 `apply(ctx)` 的 `ctx.effect` 登记失败回滚测试（48 → 49）。
4. **恢复验收契约**：M6d/M6h/M3 的“必须存在内联输入”正向断言全部恢复；M3 真实 Chrome 走回就地输入路径，并新增 8 条次级菜单键盘断言。M6h 保留菜单键盘断言。
5. **防再发文档**：新增 [批注交互基线](../../ui-interaction-baseline.md) 与仓库 [AGENTS.md](../../../AGENTS.md)，固定“已确认交互变更先停下、单列决策、禁止把正向验收断言反向改写、收口核对测试变更”的规则。

## 已验证结果

| 验证 | 命令 | 结果 |
|---|---|---|
| 根全链 | `npm test` | 退出码 0；M6d 58、M6h 654、M6g 239、M6 Host 写回 121、R3-2 语言快照 162、R1-4 资源回收 109、批注壳 49、M3/M4a/M4b 真实 Chrome 132、R1 安全 20/20、R2a/R2b/R3-M1 全链通过 |
| 批注壳包级 | `node --test packages/dsh-workbench/review/test/*.test.mjs` | 49 pass / 0 fail |
| 真实 Chrome 版本线 | `M4B_SHOTS_DIR="$PWD/docs/evidence/ui-batch2-correction/out" node packages/dsh-workbench/verify-m3.mjs` | 132 项通过；含就地输入、菜单 Tab 环绕、重绘保焦与 Escape 还焦点 |
| M6d / M6h 离线 | `node packages/dsh-workbench/verify-m6d.mjs` / `verify-m6h.mjs` | 58 项 / 654 项通过 |
| 语法与空白 | `node --check ...`、`git diff --check` | 通过 |

完整根日志见本地 `root-npm-test.log`（`.log` 被仓库忽略，不入库）；M3 局部日志见 `m3-chrome.log`。当前计数与根 [README 的验证段](../../../README.md#验证) 一致。

## 证据索引

| 文件 | 内容 |
|---|---|
| `m3-chrome.log` | 真实 Chrome 的 M3/M4a/M4b 局部日志（`.log` 不入库） |
| `root-npm-test.log` | 根级全链日志（`.log` 不入库） |
| `out/m4b-*.png` | 本轮真实 Chrome 的版本面板、窄栏与旧版回看截图；不含已撤回的右栏新批注输入 |
| [UI 第 2 批尝试存档](../ui-polish-batch2/README.md) | 已撤回的右栏输入尝试截图与历史日志说明 |

## 复跑命令

```bash
# 根默认门禁
npm test

# 批注壳包级测试
node --test packages/dsh-workbench/review/test/*.test.mjs

# 真实 Chrome 的 M3/M4a/M4b 验收
M4B_SHOTS_DIR="$PWD/docs/evidence/ui-batch2-correction/out" \
  node packages/dsh-workbench/verify-m3.mjs
```

## 边界与未覆盖项

- 本次只恢复批注输入主流程并保留菜单键盘与回滚测试；未改动写回协议、权限、R2a/R2b 存储。
- 本批**未重跑** `npm run verify:m2b-live` 的真实 DSH 隔离 live；未重截明/暗 × 1024/900/768/560 全量视觉矩阵；读屏器、触屏、IME、Safari/Firefox 与真实 OS 缩放仍按原边界未覆盖。
- 右栏新批注输入不再作为当前交互；如果后续仍要做，必须按 [批注交互基线](../../ui-interaction-baseline.md) §2 另立交互变更决策，不得以实现细节夹带。
- 负责人已要求先提交并推送；验收前不视为验收通过。
