# 09 R1 执行报告：安全边界与发布止血

> **状态：G1 已于 2026-12-28 由负责人通过，R1 关闭；本报告记录 R1 关闭时的历史状态（当时 R2 尚未评估；后续 R2a 已获准、完成实施并于 2026-12-28 验收关闭，见 [10 R2a 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/10-r2a-execution-report.md>)；R2b 后于 2026-12-28 按方案 A 获批并完成实施与自动化验证、G2b 验收通过并关闭，见 [11 R2b 二次开工评估](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/11-r2b-gate-assessment.md>) 与 [14 R2b 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/14-r2b-execution-report.md>)）。R1 关闭不等于“可发布”。**
> 审批依据：2026-12-27 用户选择 A 方案，批准 R1 预算 8–13 人日（硬上限 13）、安全/发布双线并行（[07 §7](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)）。
> 基线：commit `51a452a0b6fc7aaa1b035e88ad1051e76c2cb22d`；R1 改动以收口提交为准，未推送、未发布。

## 1. 结论

R1-1–R1-6 的实现与验证已完成：

- **SEC-01 关闭（R1-1/R1-3/R1-6）：** 产物、外框壳、评审壳与 Host 分属不同 origin；产物不能读取受信任壳/Host DOM 或全局，不能伪造写回消息；写回与撤销的最终确认由 Host 所有权 UI 发起。真实 Chrome 安全回归 **20/20** 通过。
- **SEC-02 关闭（R1-2）：** 删除 `@local/html-live-preview` 包、路由与 39417–39428 静态服务；普通 HTML 点击走共享案台，未安装共享案台时回退内置预览。真实 DSH 隔离环境 **6/6** 通过。
- **REL-01/02/03/04、REL-07、CMP-04 的 R1 部分关闭（R1-5）：** `verify:m4b` 恢复并连续 3 次通过；三个包 tarball 在干净目录导入成功；`engines` 可读取；默认 `npm test` 不修改已跟踪证据。
- **R1-6 套件已纳入默认门禁：** 根 `npm test` = `verify:core` + `verify:m4b` + `verify:r1-security`，本次退出码 0。

**仍未关闭：** PERF-01、R0 未关闭的其它性能/存储项，以及 R2–R4 范围；本报告不宣称“完全符合 DSH 规范”或“可发布”。

## 2. 逐项交付

| 任务 | 实现要点 | 验证／证据 |
| --- | --- | --- |
| **R1-1 跨源隔离** | `m2-manager.js`/`m2-server.js` 为 Host、外框壳、产物分配独立 origin；新增产物桥 `m2-assets/wb-bridge.js`，仅通过带来源校验的消息上报选区、测量与意图；`m3-shell.js`、`client-m2.js`、`review-shell.js`、`view.js` 不再读取产物 DOM；评审壳只提交写回意图，Host 确认条/顶栏撤销拥有最终动作 | 安全回归 ISO-01–03、ATK-01–04、WB-01–06、NORMAL-01；[安全证据](../evidence/remediation-r1/security/README.md)；[隔离探针](../evidence/remediation-r1/review-shell-origin-probe/README.md) |
| **R1-2 下线遗留预览** | 删除 `packages/html-live-preview/` 全部文件、Host `/api/html-live` 路由与 `documentPreviews` 注册；入口回归共享案台，无共享案台时回退内置 HTML 预览 | `verify:m2b-entry` 76 项；[真实 DSH live 证据](../evidence/remediation-r1/m2b-live/result.json)（B1–B6） |
| **R1-3 协议与注入加固** | 评审壳解析精确父源；出站 `postMessage` 不使用 `"*"`，取不到 origin 即 fail-closed；入站校验 source/origin/channel；Host 回执按未决 requestId 与字段 schema 校验；批注卡、编号、改稿建议与确认条文本转义 | 评审包 44 项单测；POLICY-01、ATK-03、XSS-01/02；[评审壳 origin 探针](../evidence/remediation-r1/review-shell-origin-probe/README.md) 30/30 |
| **R1-4 客户端生命周期** | 释放客户端定时器、观察器、窗口/消息监听与调试全局；新增资源回收回归 | `verify:r1-resources` **146 项**通过 |
| **R1-5 发布止血** | 修复 `verify:m3` 的版本面板等待与窄视口真实布局；版本面板按壳实际视口钳制；`workbench-core` `files` 补 `m2.js`；`dsh-workbench` 用 `vendor/workbench-core` 8 文件内嵌并加一致性守卫；三包补 `engines`；默认截图/安全证据写临时目录；`verify:r1-security` 接入默认门禁 | `verify:m4b` 连续 3 次通过；[包闭包证据](../evidence/remediation-r1/package-closure/README.md)；[最终根门禁日志](../evidence/remediation-r1/final/npm-test.log) |
| **R1-6 安全回归** | 新建 `tests/r1-security`，覆盖隔离、伪造消息、合成点击、写回/撤销确认、XSS、CSP、精确 origin、正常全链路与基本键盘流程；旧实现 F-01 定向探针可按预期复现漏洞 | [用例与命令](../../tests/r1-security/README.md)；[结果](../evidence/remediation-r1/security/result.json) **20/20**；[旧/新对照](../evidence/remediation-r1/security/baseline-origin-r0.log) |

## 3. 最终验证结果（2026-12-27）

| 命令 | 结果 | 关键计数 |
| --- | --- | --- |
| `npm test`（= `verify`） | **EXIT 0** | core 全通过（M2a 293、M2b 入口 76、M6 Host 121、M6d 58、R1-4 146、评审包 44 tests pass）；`verify:m4b` 中 M4b 核心 237 + M3/M4a/M4b 真实 Chrome 124；R1-6 **20/20** |
| `npm run verify:m4b` × 2（根门禁之外复跑） | 两次均 **EXIT 0** | 每次 M4b 核心 237 + M3/M4a/M4b 124；加上根门禁共连续 3 次通过 |
| `npm run verify:m2b-live` | **EXIT 0** | 真实 DSH 隔离 profile + headless Chrome，B1–B6 全通过 |
| 三包 `npm pack` → 干净目录 `import()` | **全部 IMPORT_OK** | core 35 导出（含 `m2.js`）、dsh-workbench 6 导出（vendor 8 文件、无跨包相对导入）、review-workbench 3 导出 |
| `git diff --check` | **EXIT 0** | 无空白错误 |
| 默认门禁后工作树核对 | 无已跟踪证据被改写 | 安全套件默认输出到系统临时目录；R1 证据均位于新增目录 |

原始日志：

- [最终根门禁日志](../evidence/remediation-r1/final/npm-test.log)
- [verify:m4b 两次复跑日志](../evidence/remediation-r1/final/m4b-reruns.log)
- [真实 DSH live 日志](../evidence/remediation-r1/final/m2b-live.log)
- [安全回归 result.json](../evidence/remediation-r1/security/result.json)
- [Tarball 导入日志](../evidence/remediation-r1/package-closure/tarball-import.log)

## 4. 范围偏差与残余限制（如实披露）

1. **R1-6 的执行载体：** 20 项安全回归在 headless Chrome + 真实 `client-m2.js`/`M2Manager` 路由的最小 Host 夹具中运行，**不是真实 DSH Web GUI 端到端**。真实 DSH 隔离环境的 live 验收覆盖入口、共享案台加载、选区恢复、完整重启与存储稳定，但不重复攻击用例；因此不能把 live 验收当作攻击面已覆盖的替代证据。
2. **旧实现对照范围：** 仅用 F-01 定向探针对旧树 `51a452a` 复现“同源可读壳状态”；未在旧树全量运行新套件（旧树缺少跨源评审壳与 R1-3 夹具）。其余攻击用例的“旧实现失败”是设计目标而非逐条旧树实测结果。
3. **KEY-01 是基本键盘流程：** 只验证 Tab 可达/焦点样式、Enter/Space 切换批注、Escape 关闭“更多”且无焦点陷阱；不构成读屏器、对比度等全站无障碍认证。
4. **小概率时序风险：** `verify:m3` 在修复初期曾偶发一次版本面板 `aria-expanded` 等待超时；修正等待条件与窄视口布局后连续 3 次通过，未再复现，诊断输出保留以便下次定位。
5. **测试边界：** `verify:m2b-live` 依赖本机桌面 DSH 与 Chrome，保留为可单独运行的 live 脚本；纳入默认 `npm test` 的必跑安全套件为 R1-6。R1-6 还需本机 Chrome，不静默跳过。
6. **与审计建议的实现差异：** 包闭包采用 vendor 内嵌而非新增跨包 `dependencies`；同样满足“tarball 脱离仓库可独立导入”，并以 `verify-m1-core.mjs` 的 8 文件一致性守卫防漂移。
7. **不在 R1 范围：** PERF-01、D4/D5 存储迁移、Remote/`ctx.fs` 官方接缝、R4 发布工程与全面清理；历史里程碑脚本仍保留以维持旧报告引用，未纳入当前门禁。
8. **工时口径：** R1 于 2026-12-27 当日由 Lead 与并行子代理完成；AI 墙钟不能换算为工程师人日，本报告不宣称实际人日低于批准估算，亦未追加预算审批。详见 [07 §6.2](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/07-iteration-gate-assessments.md>)。

## 5. 验收结论

负责人于 2026-12-28 回复“**通过 G1、接受 R1 关闭**”。G1 通过、R1 关闭；截至本报告记录时 R2 尚未评估，不因 R1 关闭自动开始（后续 R2a 已按方案 B 另行批准并完成实施，见 [10 R2a 执行报告](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/10-r2a-execution-report.md>)）。R1 的残余限制（见 §4）继续有效，R1 关闭不等于达到发布条件。
