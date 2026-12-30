# ADR-005：DSH profile 插件清单一致性、pnpm store 固定与资源就绪诊断

**状态：** 已接受（2026-12-30，项目负责人批准）
**日期：** 2026-12-30
**决策者：** 项目负责人
**关联：** [事故记录](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/notfound-incident/README.md>)、[ADR-003 DSH 集成](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-003-dsh-integration.md>)

> **后续修订（2026-12-30，单插件收敛）：** 项目负责人随后裁定不再保留第二个插件，`@local/dsh-review-workbench` 已退役并整体并入 `@local/dsh-workbench`（见 [ADR-006](ADR-006-single-workbench-plugin.md)）。本文关于四层一致性、store 固定、失败对账与只读检查的决策继续适用；决策 5 中提示用户检查 `@local/dsh-review-workbench` 的文案已改为检查主包；备选方案里的“取消独立 bundle”已被采纳。事故经过、证据与历史恢复记录保留原样。

## 背景

2026-12-29 22:51（CST），DSH 插件管理对 `@local/dsh-review-workbench` 执行 remove，操作以 `phase: settled / application: failed / changed: true` 结束。profile 的 `dsh.profile.bundles` 已移除评审包，但 `dependencies` 与 `node_modules` 链接仍在。下一次完整重启后，共享案台的批注壳资源没有登记，批注分栏的 `review.html` iframe 收到 404 并显示裸 `Not found`。

此前安装/升级只要求“profile 的 `dependencies` 与 `bundles` 同时包含两个包”。但同一份 profile 还有第三条一致性轴：`node_modules/.modules.yaml` 记录的 pnpm store 与 `pnpm-workspace.yaml` 的配置。该 profile 的 `.modules.yaml` 记录 `packageManager: pnpm@11.28.5` 与本地 store，而 `pnpm-workspace.yaml` 未固定 `storeDir`；插件管理操作因此存在在改动清单后才失败的条件。现有操作日志没有保存底层 pnpm 错误输出，本 ADR 不把 store 错配写成唯一已证明原因，只把三者一致列为必须消除的结构性风险。

## 决策

1. **profile 四层一致性。** 一次本地 link 安装/升级/移除必须同时满足：`package.json.dependencies`、`package.json.dsh.profile.bundles`、`node_modules` 链接、`pnpm-workspace.yaml` 与 `node_modules/.modules.yaml` 的 store 一致。任一层缺失或不一致，都不允许以“插件已安装”或“配置已改”宣布成功。
2. **安装/升级前先固定 store。** 在 profile 的 `pnpm-workspace.yaml` 写入与现有 `node_modules/.modules.yaml` 相同的 `storeDir`，并使用 `.modules.yaml` 记录的 pnpm 版本执行安装。禁止为了修一次加载失败而切换 pnpm 版本、清空 `node_modules` 或改全局 store。
3. **失败但已改动的操作必须对账。** 插件管理操作返回 `application: failed` 且 `changed: true` 时，按半完成操作处理：先备份，再核对上述四层，恢复后必须完整退出并重开 DSH；不得只刷新页面或继续重复安装。
4. **Host 暴露只读就绪态。** `@local/dsh-workbench` 在 `/health` 与每个 `state` 响应的 `host.reviewAssets.available` 中报告“评审资源包登记的三份批注壳资源是否齐全”。它是只读诊断，不改变权限、不启动第二个服务、不读取任意路径。
5. **客户端按就绪态降级。** 只有 Host 明确报告 `reviewAssets.available === false` 时，批注栏显示缺件提示并停止加载批注 iframe；旧 Host 或独立测试缺少该字段时保持原行为。提示明确告诉用户检查唯一的 `@local/dsh-workbench`（单插件收敛前为 `@local/dsh-review-workbench`）、完整退出并重开 DSH。
6. **只读 profile 检查进入操作规则。** 仓库提供 `npm run check:profile`（`scripts/check-workbench-profile.mjs`）。它只读 profile 与操作日志、访问本机 `/health`，不写 profile、不启动服务；发现四层不一致、资源缺失或运行态未就绪时退出码 1。
7. **安装与排障文档同步。** 根 README、兼容性 smoke 与评审包 README 的安装/404 排查路径都指向这套检查；事故证据与恢复记录归档到 `docs/evidence/notfound-incident/`。

## 考虑的替代方案

- **只手工把 bundle 加回 `package.json`：** 能恢复本次加载，但下一次插件管理操作仍可能半失败；否决为完整方案，只作为恢复步骤之一。
- **客户端捕获 iframe 404 后自动重试：** 资源未登记时重试只会持续 404，且掩盖配置问题；否决。改为显式就绪态与可诊断提示。
- **把评审包改成常驻 Host 依赖、取消独立 bundle：** 会改变 M5e/M6b 的插件边界与加载/卸载语义；不在本次事故修正范围，需另行决策。
- **在检查脚本里自动修复 profile：** 自动写 profile 会在用户不知情时改变插件清单；检查保持只读，修复必须走备份与明确步骤。
- **要求刷新页面即可：** Host 插件与资源登记只在进程启动时加载；完整退出并重开是必要验证条件。

## 证据

- 事故操作日志摘录：[operations-review-workbench.jsonl](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/notfound-incident/operations-review-workbench.jsonl>)
- profile 恢复前后差异：[profile-diff-vs-backup.txt](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/notfound-incident/profile-diff-vs-backup.txt>)
- 只读检查输出：[check-profile-before-restart.log](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/notfound-incident/check-profile-before-restart.log>)
- 代码：`packages/dsh-workbench/lib/m2-server.js` 的 `reviewAssetsReady()` 与 `/health`；`packages/dsh-workbench/index.js` 的 `withReviewAssets`；`packages/dsh-workbench/client-m2.js` 的 `reviewReady` 降级；`scripts/check-workbench-profile.mjs`
- 离线回归：`verify-r3m1-assets` 56 项、`verify-r3m2-i18n` 162 项、`verify-m6h` 627 项、评审包 47 项通过（2026-12-30）。
- 运行态：待完整重启后由 `/health.reviewAssets.available=true` 与界面批注列表确认；重启结果回写事故记录。

## 后果

### 积极方面

- 安装失败不再只表现为“插件加载后页面 404”；安装前、重启后都能用同一份只读检查确认四层一致性。
- `failed + changed` 的半完成操作有明确对账规则，减少“看起来已安装、实际未登记”的状态。
- 批注缺件时用户看到可执行的恢复提示，成果查看与批注不可用的原因被区分。

### 消极方面与边界

- `check:profile` 只检查本机约定路径；其他 profile 目录与操作日志位置需通过参数指定。
- 插件管理日志没有底层 pnpm 输出，store 错配与本次失败的因果关系仍只能作为高风险条件，不能伪装成完整还原。
- 就绪态是进程启动时的登记快照；插件热卸载后的运行态需要完整重启或后续机制才能恢复，检查脚本不会自动修复。
- 资源登记正确不等于所有批注交互通过验收；完整重启后的界面复核仍是必要步骤。

## 迁移与回滚

- 备份：本次 profile 备份在 `~/.dsh/backups/20261230-review-notfound/`，含 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`node_modules/.modules.yaml`。
- 恢复：本次只补回 `dsh.profile.bundles` 的 `@local/dsh-review-workbench` 并在 `pnpm-workspace.yaml` 固定 `storeDir`；`.modules.yaml` 与依赖链接未改。回滚到备份会重新丢失评审包 bundle，不建议作为正常运行状态。
- 验收：先运行 `npm run check:profile`，再完整退出并重开 DSH；重启后再次检查必须无硬性失败，且 `/health` 的 `reviewAssets.available` 为 `true`。
