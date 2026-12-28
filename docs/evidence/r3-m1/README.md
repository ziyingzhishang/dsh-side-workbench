# R3-M1：协议/上限单一来源与资产注册 Cordis 服务

日期：2026-12-28（CST）
状态：实现与自动化验证完成，待负责人验收；R3-M1 不等于整个 R3 关闭。

## 结论

- **R3-5 协议/上限单一来源**：`packages/workbench-core/protocol.js` 成为协议常量、`CHANGE_LIMITS`、派生的 `WRITEBACK_LIMITS`、严格 `baseRevision` 与回执/改稿解析的唯一权威源；评审包、Host 客户端内联块、vendor 副本与 Host 重导出由 `scripts/sync-protocol.mjs` 生成并受反漂移门禁守卫。严格 `baseRevision` 要求 `rv-` + 64 位 hex；历史 revision 兼容校验仍接受 8–64 位 hex。
- **R3-4 资产注册 Cordis 服务**：新增 `WorkbenchAssetRegistry`，名称按 `^[a-z0-9][a-z0-9._-]{0,63}$` 校验，仅允许 `.html` / `.css` / `.js`，按 owner 登记/撤销、失败回滚。`@local/dsh-workbench` 提供 `ctx.workbench.assets` 服务，`@local/dsh-review-workbench` 以 `inject = ['workbench']` 依赖并登记三份固定壳资源；`M2Server` 优先读取服务注册表。
- **兼容策略**：旧版评审包写入 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 的路径仅作为限期兼容回退保留；新评审包不再写该全局符号。新评审包配旧 Host 时因 `inject` 缺少 `workbench` 服务而不登记，两侧包须同版本升级。
- **验证**：R3-M1 门禁 184 项（R3-5 134 + R3-4 50）、评审包 46 项、M4b 237 项 + 真实 Chrome 124 项、R1 浏览器安全 20/20；根级默认门禁与隔离 DSH 的 Cordis 注入 PoC 结果见下文。
- **未关闭边界**：R3 其余项（CMP-02/03/05）与 R4 主体、CI 仍未完成，不能宣称完全符合 DSH 规范或可发布。

## 改动索引

| 范围 | 关键路径 |
| --- | --- |
| 协议权威源与同步 | `packages/workbench-core/protocol.js`、`scripts/sync-protocol.mjs`、`packages/dsh-workbench/verify-r3m1-protocol.mjs` |
| 客户端/评审壳/写回收口 | `packages/dsh-workbench/client-m2.js`、`packages/dsh-review-workbench/src/{protocol.mjs,review-shell-core.js}`、`packages/dsh-workbench/lib/{m2-manager.js,m6-writeback.js}` |
| 资产注册服务 | `packages/dsh-workbench/lib/asset-registry.js`、`packages/dsh-workbench/index.js`、`packages/dsh-workbench/lib/m2-server.js`、`packages/dsh-review-workbench/index.js`、`packages/dsh-workbench/verify-r3m1-assets.mjs` |
| 测试装配 | `packages/dsh-workbench/verify-m3.mjs`（注入真实注册表并传入 `M2Server`）、`tests/r1-security/run.mjs`、`packages/dsh-review-workbench/test/{host-assets,build}.test.mjs` |

## 验证结果

| 命令 | 结果 | 日志/证据 |
| --- | --- | --- |
| `npm run verify:r3m1` | 通过：R3-5 **134** 项 + R3-4 **50** 项 | [r3m1-gate.log](r3m1-gate.log)、[protocol/protocol-gate.log](protocol/protocol-gate.log) |
| `npm test --workspace=@local/dsh-review-workbench` | **46** 项通过 | [review-tests.log](review-tests.log) |
| `npm run verify:m4b` | M4b 核心 **237** 项 + 真实 Chrome **124** 项通过 | [protocol/core-verify.log](protocol/core-verify.log) 及根级日志 |
| `npm run verify:r1-security` | 真实浏览器 **20/20** 通过（含键盘无障碍 KEY-01） | [protocol/r1-security.log](protocol/r1-security.log) |
| `npm run verify:r2b` | manager 90 项；各子组 34/14/50/253/131 项通过 | [protocol/r2b.log](protocol/r2b.log) |
| `npm run sync:protocol`（连续两次） | 幂等通过，已提交产物与重建结果一致 | [protocol/sync.log](protocol/sync.log) |
| 根级 `npm test` | 退出码 **0**；`verify:core`、M4b、R1 安全、R2a、R2b、R3-M1 全部通过 | [root-npm-test.log](root-npm-test.log)、[root-npm-test.exit](root-npm-test.exit) |
| 隔离 DSH Cordis 注入 PoC | `ok: true`（服务注入、登记、重名拒绝、effect 清理、owner 撤销等） | [service-injection/result.json](service-injection/result.json) |

## 隔离 DSH 的 Cordis 服务注入 PoC

[`service-injection/run-poc.mjs`](service-injection/run-poc.mjs) 在临时 `DSH_HOME` 与临时工作区中安装两个最小本地插件（provider / consumer），启动隔离 DSH。结果确认：

- provider 的 `ctx.provide('workbench', { assets })` 能通过 consumer 的 `inject: ['workbench']` 注入；
- consumer 能在 `apply` 内登记资产，重名、非法名称与相对路径被拒绝；
- `ctx.effect` 清理与 owner-scoped disposer 能撤销登记，最终只保留登记的三份固定资源。

该 PoC 验证的是 Cordis 服务注入与资产注册语义，不等同于真实桌面 profile 的完整 GUI 真机验收；未读取或修改真实 `~/.dsh`，未调用模型凭据。

## 兼容与删除任务

**保留中的旧符号回退**：`M2Server` 在服务注册表无对应资源时仍读取 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]`，以兼容尚未升级的旧版评审包；该符号不是新接口，宿主与评审包不应再写入。

**删除触发条件**：当真实 DSH profile 中 `@local/dsh-workbench` 与 `@local/dsh-review-workbench` 都已升级到包含 R3-M1 的版本，并完成一次升级后的全量门禁/真机复核，或负责人明确批准提前删除时，执行以下清理（本轮未做）：

1. 删除 `packages/dsh-workbench/lib/m2-server.js` 中 `EXTRA_SHELL_ASSETS_KEY` 的定义与旧符号读取回退，只保留显式注册表路径。
2. 清理 `packages/dsh-workbench/verify-r3m1-assets.mjs` 中针对旧全局符号的兼容断言，改为只断言“旧符号不会生效/已被拒绝”（按当时契约）。
3. 精简 `packages/dsh-review-workbench/README.md`、包 README 与根 README 中的“限期兼容”说明，保留新 `ctx.workbench.assets` 契约。
4. 重跑 `npm test` 与 `verify:r3m1`，确认无代码/测试再依赖旧符号。

**其他可另开小项的边界**：历史 8–64 位修订正则仍存于 `lib/m2-server.js`、`lib/m4-history.js`、`lib/r2b-intent.js` 的既有历史兼容路径；本轮只统一严格 `baseRevision` 并保留历史 `isValidRevisionId` 的 8–64 位兼容。人类可读的 `REPLY_SCHEMA_HINT` 说明文案保持不变，机器契约与上限已统一。

## 证据目录

- `protocol/`：R3-5 证据（README、result.json、门禁/同步/回归日志；`root-test.log` 保留当时 `verify:m3` 装配尚未适配资产服务的失败现场）。
- `service-injection/`：R3-4 的隔离 DSH Cordis 注入 PoC（`run-poc.mjs`、最小 provider/consumer、`result.json`）。
- `r3m1-gate.log`、`review-tests.log`、`root-npm-test.log`：本轮最终门禁原始输出。

## 边界

- 测试使用临时目录、离线 fake 存储与隔离 Chrome/DSH；未改真实用户 profile、未调用真实模型凭据、未推送/发布。
- 两包均为本地 `link:` 私有包；R3-M1 完成不代表可发布，R3 其余项与 R4 主体、CI 仍未完成。
