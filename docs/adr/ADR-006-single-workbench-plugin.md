# ADR-006：批注壳并入主包，收敛为单插件

**状态：** 已接受（2026-12-30，项目负责人）
**日期：** 2026-12-30
**决策者：** 项目负责人
**关联：** [ADR-005 profile 清单与就绪诊断](ADR-005-profile-manifest-store-and-readiness.md)、[批注分栏 Not found 事故](../evidence/notfound-incident/README.md)

## 背景

此前共享案台拆成两个本地插件：`@local/dsh-workbench` 提供 Host、客户端、状态与共享案台画布；`@local/dsh-review-workbench` 只登记三份同源批注壳资源。第二份插件没有独立客户端、服务、工具或状态，却让 profile 多出一条依赖、bundle 与 `node_modules` 链接的管理面。

2026-12-29 的 Not found 事故中，插件管理对评审包执行 remove 后清单与链接处于半完成状态，重启后批注壳资源没有登记。ADR-005 先把清单、链接、资源与 store 的一致性列为硬性要求；随后项目负责人裁定，不再保留第二个插件，直接消除这条独立的失败面。

## 决策

1. **唯一插件。** `@local/dsh-workbench` 是共享案台唯一需要安装和启用的插件；`@local/dsh-review-workbench` 退役，不再作为 workspace 包、依赖、bundle 或独立 npm 入口存在。
2. **源码与产物归主包。** 原评审包的构建源、测试与构建输出迁入主包的 `review/` 与 `review-assets/`。主包 `files` 白名单包含 `review-assets`，不包含仅供开发/测试的 `review/`；`package-lock.json` 不再登记退役包。
3. **主插件自登记。** 主包 `apply` 调用 `registerReviewAssets(assets, { owner: name })`，把 `review.html`、`review.css`、`review-shell.js` 经 `ctx.workbench.assets.register` 登记。注册失败回滚本模块已登记项并抛出；卸载只撤销本模块 owner 的条目，且保持幂等。`M2Server` 仍以注册表为唯一权威，并保留原有扩展名、realpath 与同源 CSP 校验。
4. **profile 只保留主包。** `dependencies`、`dsh.profile.bundles` 与 `node_modules` 链接中只应保留 `@local/dsh-workbench`。`npm run check:profile` 会拒绝仍包含旧评审包的 profile，并继续核对主包自带的三份资源、pnpm store 与运行态 `/health.reviewAssets`。
5. **旧符号只作限期兼容。** `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 仍由 `M2Server` 作为历史回退读取，但当前主包不再写入；旧 profile 清零后按 R3-M1 的删除任务移除。该兼容不代表保留第二个插件的交付方式。
6. **门禁与文档同步。** 根 `verify:core` 包含并入主包的批注壳测试，其中默认门禁直接调用主插件 `apply(ctx)`，验证三份资源登记、owner 归属与 `ctx.effect` 卸载；`npm run verify:m5e` 仍作为历史别名指向同一套测试。真实浏览器 live 脚本的隔离 profile 只链接主包；当前安装、profile、兼容性与模块说明统一指向单插件口径。历史验收报告保留当时的两包事实，不追改结果；其中指向旧包的路径链接只是历史快照，不再指向现存文件。

## 考虑的替代方案

- **保留两个插件，只加固安装流程。** 可以降低事故概率，但第二份插件仍然只登记资源，继续增加依赖/bundle/链接三条需人工对账的状态，且本次事故正发生在这条管理面上；未采纳。
- **把批注壳直接并入客户端 bundle，取消资源注册表。** 批注壳必须在成果的独立 origin 下加载才能读取成果 iframe DOM；取消受信资源注册表会放弃已有的 MIME、CSP、路径与注册表边界；未采纳。
- **把评审包保留为主包的依赖，但不再作为 bundle。** 仍需要安装并升级第二份包，依赖/链接层面仍可能半完成；与“单插件”裁定不符；未采纳。
- **删除旧 `globalThis` 回退。** 会让尚未清理旧 profile 的过渡状态失去诊断余地；本轮保留限期兼容并在 R3-M1 跟踪删除；未采纳立即删除。

## 后果

### 积极方面

- profile 只需启用一个插件，安装、升级、回滚与排障面减少。
- 批注壳随主包生命周期登记/卸载，不再出现“主包在、资源包没装”的独立缺件态。
- 源码、测试、资源与模块说明都归主包，当前交付口径与历史记录可以明确区分。

### 消极方面与边界

- 主包发布产物包含三份批注壳资源，包体积与 `files` 白名单需随主包维护。
- 已有 profile 必须移除旧评审包；`check:profile` 会失败直到清单清理完毕。
- 三份批注壳资源任一缺失或与其它受信扩展重名时，主插件在 `apply` 阶段 fail-closed（已登记的本次条目先回滚），工具、呈报与写回随主插件一并不可用；这比两包时期的“批注栏缺件降级”影响面更大，是单插件与 ADR-005 就绪诊断共同接受的边界。
- 该决定解决的是插件边界与资源登记，不改变 R3/R4 尚未完成的控制面、文件访问、CI 与全量兼容事项。
- 旧 `globalThis` 回退仍在代码中，是限期兼容，不是推荐路径。

## 迁移与回滚

- **迁移：** 备份 profile；从 `dependencies` 与 `dsh.profile.bundles` 移除 `@local/dsh-review-workbench`（并清理其 `node_modules` 残留链接）；安装或重新 link `@local/dsh-workbench`；运行 `npm run check:profile`；完全退出并重开 DSH；再检查 `/health.reviewAssets.available` 与批注栏。
- **回滚：** 恢复迁移前的提交与 profile 备份，重新安装原版本组合。回滚会回到两包交付，必须重新面对 ADR-005 的失败对账要求；不建议在未备份时把旧包手工塞回单插件 profile。

## 证据

- 源码迁移：`packages/dsh-workbench/review/`、`packages/dsh-workbench/review-assets/`、`packages/dsh-workbench/lib/review-assets.js`、`packages/dsh-workbench/index.js`。
- 包与锁：`packages/dsh-workbench/package.json`、根 `package-lock.json`、已移除的 `packages/dsh-review-workbench/`。
- 检查与门禁：`scripts/check-workbench-profile.mjs`、`packages/dsh-workbench/review/test/*.test.mjs`；2026-12-30 根 `npm test` 退出码 0，批注壳 49 项通过（含 `apply(ctx)` 级登记/卸载与 `ctx.effect` 登记失败回滚断言）。
- 隔离真机：2026-12-30 `npm run verify:m2b-live` 在只链接主包的隔离 profile 上 7/7 通过，B0 实测 `/health.reviewAssets.available=true`，证据见 [单插件回归证据](../evidence/single-workbench/README.md)；历史两包 live 证据保留原处。`docs/evidence/m6h/verify-live.mjs` 仍是未同步去顶栏形态的历史探针，不作为本次门禁。
