# R3-2 独立代码复核（只读）

> **后续状态（2026-12-29）：** 本文件保留复核当时的原始发现。两项 P1 已按用户批准的方案 A 收口，验证与边界见 [README §6](README.md#6-p1-收口2026-12-29)；P2 已确认属于旧评审壳选区实现的退役（当前选区路径在 `m2-assets/m3-shell.js`，由真实拖选 live D 覆盖）；P3 仍为非阻断测试修正项。

复核人：r3-2-code-review（独立只读，未修改产品代码）。复核依据：当前工作区 diff、源码、证据日志；本次只读复跑 `node packages/dsh-workbench/verify-m6g.mjs` 得 239 项通过（日志 [m6g.log](m6g.log)）。复核人未重跑 live/全量 `npm test`，根级全量结果见 [full-root-test.log](full-root-test.log)。

## 结论

R3-2 核心重构（去宿主 DOM 业务依赖、useTheme/useInput、eventSource 归属、失败/歧义语义、评审壳 replyCount/repliedAt 同步）可合并，未发现安全阻塞。但当前证据不能按“语言已完整迁移、全仓门禁已覆盖”验收；这两项为 P1，整体 R3-2 暂不宣告关闭。

## P1 发现

1. **语言迁移不完整，与证据声明不符。** `client-m2.js` 仍有固定中文/`lang: 'zh-CN'` 绕过 `tr()`：写回确认栏约 2003/2011 行；连接/更新异常标题 2446 行；选区与插入提示 2507/2580 行；“稍后提醒”2663 行。live C1/C2 只验证了顶栏英文标题和根节点 `lang`，未覆盖这些通知/确认栏，因此 22/22 未发现。需补齐文案并补断言，或在验收口径中明确限定为“仅共享案台主界面文案国际化”。
2. **`verify-m6g.mjs` 未进入根级/包级 `npm test` 门禁。** `packages/dsh-workbench/package.json` 的 `verify` 未含 `verify-m6g.mjs`，`verify:m6g` 脚本实际执行的是 `verify-m6h.mjs`；`full-root-test.log` 不覆盖它。本次独立复跑 239 项通过并归档，但 CI 若只跑 `npm test` 不会保护被修改的 m6g。需将 `node verify-m6g.mjs` 接入门禁，或正式退役并在 README 停止引用。

## 次要发现

- P2：`verify-m6g.mjs` 本轮净删约 260 行断言；`captureTextSelection`/`textOffsetIn` 在活跃的 `verify-m6h.mjs` 中已不存在，仅在未接入门禁的旧 `verify-m6f.mjs` 出现。需确认选区覆盖已转移或有意退役。
- P3：`verify-r3-2-live.mjs` A3 条件 `themeMarkersRemoved >= 0` 恒真；README §5 已披露该篡改实际为无操作，但结果表仍计通过，建议标为跳过或注明仅打开验证。C2 的 check 表达式退化为只比较 `artifactId`（前置 waitFor 仍校验 lang/文案），建议修正表达式。

## 本轮额外发现并已处理的测试夹具问题（非产品缺陷）

根级 `npm test` 首次失败于 M3 §⑥：离线夹具仍向宿主页面注入 textarea 焦点模拟草稿，而 R3-2 已改为只读公开 `useInput` 快照。已将 `verify-nf1-harness.js` 补上最小 `useInput`/`setDraft` 快照订阅，`verify-m3.mjs` §⑥ 改为驱动公开快照；断言未放宽。重跑 `npm run verify:m4b` 通过（M4b 237 项 + M3 124 项），随后根级 `npm test` 退出码 0。
