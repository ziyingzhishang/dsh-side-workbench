# 共享案台批注分栏「Not found」事故记录

**事故时间：** 2026-12-29 22:51 CST（操作日志 `2026-12-29T14:51:13.848Z` / `14:51:14.247Z`）
**发现时间：** 2026-12-29 DSH 重启后
**严重级别：** P1 — 共享案台批注分栏不可用，成果查看与已保存数据不受影响，无数据丢失
**当前状态：** profile 清单与 pnpm store 配置已恢复；Host/客户端就绪态诊断、离线门禁与完整重启后的运行态检查均已完成。**事故关闭。**

> **后续（2026-12-30，单插件收敛）：** 项目负责人随后裁定取消第二个插件，`@local/dsh-review-workbench` 已退役并整体并入 `@local/dsh-workbench`（[ADR-006](../../adr/ADR-006-single-workbench-plugin.md)）。本文第 4 节的“补回评审包 bundle”恢复步骤、6.2 的“双清单”检查结果与历史日志均为事故当时记录，保留不改；当前 profile 只应保留 `@local/dsh-workbench`，`npm run check:profile` 会拒绝旧评审包残留。安装与排障以根 README、ADR-006 与 `check:profile` 为准。

## 1. 现象

DSH 重启后，共享案台画布仍显示成果，但右侧批注分栏显示 **Not found**。批注栏 iframe 请求 `review.html` 返回 404；评审包的三份同源资源 `review.html` / `review.css` / `review-shell.js` 都未登记，`shell.html` 仍可由共享案台服务提供。

## 2. 直接原因

1. 2026-12-29 22:51，DSH 插件管理对 `@local/dsh-review-workbench` 执行 remove。
2. 操作日志在 `phase: settled` 时记录 `application: failed`、`changed: true`、`errorCode: operation-error`。profile 的 `dsh.profile.bundles` 中被移除该包，但 `dependencies` 中的本地 link 与 `node_modules` 链接仍在。
3. 重新启动 DSH 时，profile 只按 `bundles` 加载插件；评审包未加载，`ctx.workbench.assets` 中就没有三份批注壳资源。
4. 批注栏只检查“是否有成果”和“是否有 frame”，没有区分“资源未登记”，因此直接把 `review.html` 的 404 响应文本显示为 **Not found**。

## 3. 触发条件与结构性风险

事故 profile 的 `node_modules/.modules.yaml` 记录的 pnpm store 是 profile 本地 `.pnpm-store/v11`，`packageManager` 为 `pnpm@11.28.5`；但 `pnpm-workspace.yaml` 没有固定 `storeDir`。DSH 插件管理操作与既有 `node_modules` 使用不同 store 时，存在“操作已经改动清单、随后才失败”的条件。本次操作日志没有保存 pnpm 的底层 stderr，因此不把 store 错配写成唯一已证明原因；但本次修复同时固定 `storeDir`，以消除该风险，并把“`failed + changed` 必须对账”固化为规则。

## 4. 恢复步骤（已执行）

1. 备份 profile 的 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 与 `node_modules/.modules.yaml` 到 `~/.dsh/backups/20261230-review-notfound/`。
2. 恢复 `dsh.profile.bundles` 中的 `@local/dsh-review-workbench`，保持 `dependencies` 中的 `link:` 不变。
3. 在 profile 的 `pnpm-workspace.yaml` 固定 `storeDir`，与 `node_modules/.modules.yaml` 的 store 一致；`.modules.yaml` 与依赖链接未改。
4. 执行与 `.modules.yaml` 一致的 pnpm `install --frozen-lockfile --ignore-scripts --prefer-offline`，确认依赖树无变化。

恢复前后差异见 [profile-diff-vs-backup.txt](profile-diff-vs-backup.txt)。**恢复只改配置，不触碰插件源码、用户成果、批注数据或 `node_modules` 链接。**

## 5. 加固措施

| 层 | 改动 | 回归 |
| --- | --- | --- |
| Host 诊断 | `M2Server.reviewAssetsReady()` 检查三份资源；`/health` 返回 `reviewAssets.available`；所有 `state` 响应带 `host.reviewAssets.available` | `verify-r3m1-assets` 56 项 |
| 缺件可见 | 批注栏读取 `reviewReady`；明确缺件时停止加载 iframe，显示中英文可执行提示；旧 Host 无字段时保持原行为 | `verify-r3m2-i18n` 162 项，新增 unavailable 快照与“不加载 iframe”断言 |
| 安装/排障 | 新增只读 `npm run check:profile`；检查 dependencies、bundles、链接、三份资源、store 一致、最近插件操作与 `/health` | 本次事故 profile 输出见 [check-profile-before-restart.log](check-profile-before-restart.log) |
| 规则 | [ADR-005](../../adr/ADR-005-profile-manifest-store-and-readiness.md) 固化四层一致性、store 固定、失败操作对账与就绪态降级 | 文档 |

## 6. 验证记录

### 6.1 重启前（已完成）

- `npm run check:profile`：dependencies、bundles、两个 node_modules 链接、三份评审资源、pnpm store 一致性全部通过；保留一条历史警告：最近一次评审插件操作 `settled / failed / changed=true`，当前双清单已恢复，需要完整重启确认。
- 当前运行中的 Host 尚未重启，`/health` 仍是旧响应 `{"ok":true,"port":45831}`，没有 `reviewAssets` 字段；因此**不能**把重启前的检查当作运行态通过。
- 离线门禁：`verify-r3m1-assets` 56 项、`verify-r3m2-i18n` 162 项、`verify-m6h` 627 项、`verify-m6g` 239 项、评审包 47 项均通过。
- `npm test` 全链退出码 0（2026-12-30，含 `verify:core`、M4b/M3 真实 Chrome、R1 安全、R2a、R2b、R3-M1）；完整日志见 [root-npm-test.log](root-npm-test.log)。

### 6.2 重启后（已完成，2026-12-30）

1. 用户**完全退出并重开** DSH（不是刷新页面）。
2. `npm run check:profile` 退出码 0：dependencies、bundles、两个 node_modules 链接、三份评审资源、pnpm store 一致性与“当前运行中的 Host 已登记三份批注资源”全部通过；仅保留历史警告“最近一次评审插件操作 failed/changed=true，当前双清单已恢复”。日志见 [check-profile-after-restart.log](check-profile-after-restart.log)。
3. `GET http://127.0.0.1:45831/health` 返回 `{"ok":true,"port":45831,"reviewAssets":{"available":true}}`，见 [health-after-restart.json](health-after-restart.json)。
4. 隔离真机 Chrome 启动当前代码后，批注分栏首屏显示“这版还没有批注”空态与“开始批注”操作，不再出现 Not found；见 [review-pane-empty-state.png](review-pane-empty-state.png)。

> 说明：仓库内旧的 `docs/evidence/m6h/verify-live.mjs` 真机脚本已与当前宿主顶栏形态脱节（仍点击已移除的 `#dockLauncher`，且隔离副本未链接根依赖），本轮**不**把它作为通过门禁；只使用其启动后的真实浏览器首屏画面确认批注栏可加载。当前真实浏览器门禁仍以 `verify:m3` / M4b 等 `npm test` 链路为准（见 6.1）。

## 7. 边界与后续

- 本次修复解决“配置半完成 + 资源未就绪显示裸 404”。它不改变插件管理器的失败语义，也不自动修复其它 profile。
- 插件管理日志不保存底层 pnpm 错误输出，这次不伪造完整还原；后续操作仍以四层检查作为恢复凭证。
- 本轮未在真实 profile 中自动执行“新增批注 → AI 回应 → 写回”的完整往返；Not found 的回归判据是资源就绪与批注栏正常渲染（已由 `/health` 与隔离真机首屏确认）。真实往返可由用户在案台内补一条批注验证。
- 旧 `docs/evidence/m6h/verify-live.mjs` 属于历史探针，不在本次事故门禁内；若后续还要用它，需要单独更新选择器与隔离依赖，不应与本次修复混在一起。
