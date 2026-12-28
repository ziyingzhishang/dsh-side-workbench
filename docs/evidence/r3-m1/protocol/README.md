# R3-M1 / R3-5：协议与上限单一来源

日期：2026-12-28（CST）
状态：实现完成；R3-5 相关门禁通过。根级 `npm test` 的最终重跑结果见上级证据 [R3-M1 证据](../README.md)；本目录 `root-test.log` 保留此前并行 R3-4 资产服务改造后 `verify:m3` 测试装配尚未注入服务的失败现场。

## 结论

- `packages/workbench-core/protocol.js` 成为协议、上限、结构与修订号的唯一权威源。
- 评审包 `src/protocol.mjs`、Host 客户端 `client-m2.js` 中的内联协议块、`vendor/workbench-core/protocol.js` 与控制台 `index.js` 的重导出，全部由 `scripts/sync-protocol.mjs` 生成或保持同步。
- `CHANGE_LIMITS` 只在权威源定义一次；`WRITEBACK_LIMITS` 用其展开派生；评审壳 `normalizeChangeField` 的截断上限也改为引用 `CHANGE_LIMITS`。
- 当前 `baseRevision` 严格要求 `rv-` + 64 位 hex，统一由 `isValidBaseRevision` 判定；历史修订 `isValidRevisionId` 保持 `rv-` + 8–64 位 hex 兼容。
- 写回入口（manager）、M2 校验、评审壳、Host 客户端不再各自维护一份严格 `baseRevision` 正则；`m6-writeback` 专注编辑执行，其上限改由 `CHANGE_LIMITS` 派生。

## 改动清单

| 路径 | 改动 |
| --- | --- |
| `packages/workbench-core/protocol.js` | 新增权威源：`CHANNEL`、`MESSAGE_TYPES`、`REPLY_SCHEMA_HINT`、`CHANGE_LIMITS`、`WRITEBACK_LIMITS`（派生）、严格/历史修订判定、`normalizeChange`、`isChangeBasedOnOldRevision`、`parseReplyItems` 等 |
| `packages/workbench-core/{index.js,m2.js,revision.js,package.json}` | 重导出协议；M2 校验改用 `isValidRevisionId`；新文件纳入发布清单 |
| `scripts/sync-protocol.mjs` | 单一同步脚本：生成评审包协议副本、Host 客户端内联协议块、vendor 副本与控制台重导出，并重建评审壳资源；幂等 |
| `package.json` | 新增 `sync:protocol`、`verify:r3m1` |
| `packages/dsh-review-workbench/src/protocol.mjs` | 改为权威源逐字副本（去掉 `export`） |
| `packages/dsh-review-workbench/src/review-shell-core.js` | 截断上限引用 `CHANGE_LIMITS`，去掉 8/64000 硬编码 |
| `packages/dsh-review-workbench/review-assets/review-shell.js` | 由评审包 build 重新生成 |
| `packages/dsh-review-workbench/test/build.test.mjs` | 增加协议副本一致性断言 |
| `packages/dsh-workbench/client-m2.js` | 生成的内联协议块替换原重复实现 |
| `packages/dsh-workbench/lib/m6-writeback.js` | `WRITEBACK_LIMITS` 从 `CHANGE_LIMITS` 派生，去掉 8/64000/192000 硬编码 |
| `packages/dsh-workbench/lib/m2-manager.js` | 写回/应用建议入口的严格 `baseRevision` 校验改用 `isValidBaseRevision` |
| `packages/dsh-workbench/vendor/workbench-core/{protocol.js,index.js,m2.js,revision.js}` | 同步生成/重导出，保持与源一致 |
| `packages/dsh-workbench/verify-m1-core.mjs`、`verify-m6h.mjs` | 断言随单一来源调整 |
| `packages/dsh-workbench/verify-r3m1-protocol.mjs` | 新增 134 项跨端契约与反漂移门禁 |

## 门禁设计（`verify-r3m1-protocol.mjs`，134 项）

1. 权威源存在、导出集合完整、包清单/重导出/vendor 副本与评审包副本逐字一致。
2. `CHANGE_LIMITS`/`WRITEBACK_LIMITS` 数值与派生关系正确；运行时模块无第二份上限字面量。
3. 严格 `baseRevision` 正则只在权威源出现；评审壳、客户端、写回、manager 调用 `isValidBaseRevision`；历史 `isValidRevisionId` 仍接受 8–64 位 hex、拒绝短于 8 位与非法字符。
4. 同步脚本连续执行两次结果不变（幂等）；已提交评审壳资源与当前源重建结果一致。
5. 跨端消息类型与回执解析（含合法/非法 change、历史回执、基础修订落后判定）行为一致。

## 验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run sync:protocol`（连续两次） | 通过；全部文件「已最新」，重建后工作区内容稳定 |
| `npm run verify:r3m1` | R3-5 部分 134 项全部通过（根级脚本当前还包含 R3-4 的 50 项资产注册门禁，见上级报告） |
| `npm run verify:core` | 通过（dsh-workbench verify 全链 + 评审包 46 项测试） |
| `node packages/dsh-workbench/verify-m6-writeback.mjs` | 121 项通过 |
| `node packages/dsh-workbench/verify-m1-core.mjs` | 通过（含 workbench-core 纯状态） |
| `npm run verify:r2b` | 通过（manager 90 项；各子组 34/14/50/253/131 项全过） |
| `npm run verify:r1-security` | 20/20 通过（含键盘无障碍 KEY-01） |
| `npm pack --dry-run`（dsh-workbench / workbench-core / review-workbench） | 三个包均包含各自协议产物 |
| `npm test` | 最终重跑结果见上级 [R3-M1 证据](../README.md) 与 `../root-npm-test.log`；本目录 `root-test.log` 保留并行 R3-4 接入前 `verify:m3` 因缺少 `workbench.assets` 服务而退出的现场 |

日志：`protocol-gate.log`、`core-verify.log`、`r2b.log`、`r1-security.log`、`m6h.log`、`sync.log`；`root-test.log` 保留根级失败现场。

## 边界与待办

- **根级回归装配已补齐**：`verify-m3.mjs` 在测试装配中注入真实 `WorkbenchAssetRegistry` 并把注册表传给 `M2Server`；这属于测试装配对 R3-4 服务契约的适配，R3-5 生产协议实现无需改动。
- 历史 8–64 位修订正则仍存在于 `lib/m2-server.js`、`lib/m4-history.js`、`lib/r2b-intent.js` 的既有历史兼容路径：本轮只统一严格 `baseRevision`，未改动 R3-4 正在编辑的 `m2-server.js`；若后续要求历史路径也全部调用 `isValidRevisionId`，可作为独立小项收口。
- 报告/宿主系统提示中的人类可读回执示例（`REPLY_SCHEMA_HINT` 的说明文案）仍保留已有表述，未纳入生成链；机器判定与上限已全部统一。
