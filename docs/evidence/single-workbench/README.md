# 单插件收敛回归证据（2026-12-30）

> **决策与范围**：项目负责人裁定取消独立评审插件，`@local/dsh-review-workbench` 退役，其批注壳构建源、测试与三份资源并入唯一的 `@local/dsh-workbench`（见 [ADR-006](../../adr/ADR-006-single-workbench-plugin.md)）。本目录只记录这次收敛的验证；M0–M6h 的历史报告与证据保持原样，历史计数不当作当前口径。
>
> **日志约定**：仓库 `.gitignore` 保护性忽略 `*.log`，本目录的 `.log` 跑批日志不入库；永久证据以 `.json`、`.png` 与本文记录为准。表中命令可按需重跑生成本地日志。

## 首轮结果摘要

| 验证 | 命令 / 入口 | 结果 | 证据 |
| --- | --- | --- | --- |
| 根全链回归 | `npm test` | exit 0；`verify:core`、`verify:m4b`、`verify:r1-security`、`verify:r2a`、`verify:r2b`、`verify:r3m1` 全部通过 | 本地日志 `root-npm-test.log`（不入库） |
| 批注壳包级测试 | `npm run verify:review --workspace=@local/dsh-workbench` | 47 tests / 47 pass / 0 fail | 本地日志 `review-tests.log`（不入库） |
| 单插件隔离真实 DSH + Chrome | `npm run verify:m2b-live` | 7/7 PASS；B0 实测 `/health` 返回 `reviewAssets.available=true`，B1 核对 profile 不再包含旧 `html-live-preview` 与已退役评审包 | [`m2b-live/result.json`](m2b-live/result.json)、[`08-builtin-html-entry.png`](m2b-live/08-builtin-html-entry.png)；本地 `m2b-live/run.log`（不入库） |
| `check:profile` 行为冒烟 | 隔离单插件 profile 与含旧评审包的负例（`--no-health`） | 单插件配置 exit 0；残留 `@local/dsh-review-workbench` exit 1 | 本地日志 `check-profile-smoke.log`（不入库） |
| 真实桌面 profile 重启前检查 | `npm run check:profile` | 清单/资源/store 通过；`node_modules` 残留旧链接警告；运行中 Host 未登记批注资源，exit 1 | 本地日志 `profile-check-before-restart.log`（不入库） |

上表保留首轮收敛的跑批记录；根日志中的门禁计数以该次运行输出为准。重启后与独立评审后的最新计数见下文两节（当前批注壳测试为 49 项）；完整来源清单见根 [README 的验证段](../../../README.md#验证)。

## 重启后复核（2026-12-30）

用户完整重启 DSH 并确认功能正常后，本轮再次运行：

| 验证 | 命令 | 结果 | 证据 |
| --- | --- | --- | --- |
| 真实桌面 profile | `npm run check:profile` | exit 0；仅 1 项警告（`node_modules` 残留旧评审包链接）；Host 已登记三份批注资源 | 本地日志 `profile-check-after-restart.log`（不入库） |
| 根全链回归 | `npm test` | exit 0；`verify:core`、`verify:m4b`、`verify:r1-security`、`verify:r2a`、`verify:r2b`、`verify:r3m1` 全部通过 | 本地日志 `root-npm-test-after-restart.log`（不入库） |
| 隔离单插件真实 DSH + Chrome | `npm run verify:m2b-live` | 7/7 PASS；B0 仍为 `reviewAssets.available=true`；浏览器异常记录为空 | [`m2b-live-after-restart/result.json`](m2b-live-after-restart/result.json)、[`08-builtin-html-entry.png`](m2b-live-after-restart/08-builtin-html-entry.png)；本地 `run.log`（不入库） |

## 独立评审与复核（2026-12-30）

独立只读复核认为单插件迁移完整、无 Critical，指出 1 项 Important：默认 `npm test` 没有直接验证主插件 `apply(ctx)` 是否真的登记了三份批注壳资源，该路径此前只在手动 `verify:m2b-live` 中覆盖。已修复：

- 在 [`review/test/host-assets.test.mjs`](../../../packages/dsh-workbench/review/test/host-assets.test.mjs) 新增 `apply(ctx)` 级断言：三份资源登记、owner 为 `dsh-workbench`、`ctx.effect` 返回的卸载函数可清空注册表；原 helper 级测试改名，避免被误读为已验证 `apply`。
- 主插件 [`index.js`](../../../packages/dsh-workbench/index.js) 的批注壳 `ctx.effect` 注册增加失败回滚：注册抛错时先撤销本次已登记资源再抛出，恢复旧评审包的回滚语义。
- 补一条默认门禁测试：`ctx.effect` 登记失败时，`apply(ctx)` 抛出错误并撤销本次已登记的三份批注壳资源，注册表不残留条目；批注壳测试由 48 项增至 49 项。
- 低风险项按边界记录：profile 检查的正负例仍为手工冒烟；日志前缀与跨帧事件名仍保留旧 `dsh-review-workbench` 标识（不依赖旧包）；历史验收报告中的旧包路径按 [ADR-006](../../adr/ADR-006-single-workbench-plugin.md) 作为历史快照保留。

| 验证 | 命令 | 结果 | 证据 |
| --- | --- | --- | --- |
| 批注壳包级测试 | `node --test packages/dsh-workbench/review/test/*.test.mjs` | 49 tests / 49 pass / 0 fail | 本地日志 `docs/evidence/ui-batch2-correction/root-npm-test.log`（不入库） |
| 根全链回归 | `npm test` | exit 0；`verify:core`（含 49 项批注壳测试）、`verify:m4b`、`verify:r1-security`、`verify:r2a`、`verify:r2b`、`verify:r3m1` 全部通过 | 本地日志 `docs/evidence/ui-batch2-correction/root-npm-test.log`（不入库） |
| 隔离单插件真实 DSH + Chrome | `npm run verify:m2b-live` | 7/7 PASS；B0 为 `reviewAssets.available=true`；浏览器异常记录为空 | [`m2b-live-after-review-fix/result.json`](m2b-live-after-review-fix/result.json)、[`08-builtin-html-entry.png`](m2b-live-after-review-fix/08-builtin-html-entry.png)；本地 `run.log`（不入库） |
| 真实桌面 profile | `npm run check:profile` | exit 0；仅 1 项警告（残留旧评审包链接）；运行中 Host 已登记三份批注资源 | 本地日志 `profile-check-after-review-fix.log`（不入库） |

## 结构与性能复核

- 主插件 `apply` 新增的运行时工作只有三项批注壳的一次性登记与一个 `ctx.effect` 卸载钩子；没有新增服务、定时器、监听器或请求热路径分支，`M2Server.reviewAssetsReady()` 仍是 3 项注册表查询。本机 2000 次抽样平均约 0.009 ms/次（仅启动时一次，非 CI 门禁）。
- 批注壳仍只经 `WorkbenchAssetRegistry` 登记，`M2Server` 以该注册表为唯一权威；主包不写旧 `globalThis` 回退，旧符号仅供历史读取。协议权威源仍是 `packages/workbench-core/protocol.js`，本次只改路径注释。
- 失败边界：三份资源任一缺失或与其它受信扩展重名时，主插件在 `apply` 阶段 fail-closed 并先回滚本次登记，工具、呈报与写回随主插件不可用；该影响面已在 [ADR-006](../../adr/ADR-006-single-workbench-plugin.md) 的消极方面记录。

## 单插件隔离 live（M2b）

脚本在临时 `DSH_HOME` 与独立端口上启动 DSH，并创建隔离 workspace 与 profile 链接；不读写真实 `~/.dsh/profiles/desktop`。7 项覆盖：

- B0 `/health.reviewAssets.available=true`（主插件自登记 `review.html` / `review.css` / `review-shell.js`）
- B1 profile 不再包含已下线的 `html-live-preview` 与已退役的评审包
- B2–B6 内置 HTML 入口点击后的自动登记、画布加载、正常选区、只登记一份成果且不改写源 HTML

输出目录可用 `M2B_LIVE_OUT` 改写；首次隔离结果的时间为 2026-12-30T02:56:15Z–02:56:27Z，重启后复跑结果见上表。

## profile 检查

`npm run check:profile` 是只读检查，不写 profile、不启动服务。它现在只要求 `@local/dsh-workbench`，拒绝旧评审包残留，并核对主包自带的三份批注资源、`node_modules` 链接、pnpm store 与运行中 `/health`。隔离冒烟证明正负例都会给出对应退出码；用户完整重启 DSH 后，真实 profile 检查已通过（exit 0，1 项警告），运行中 Host 已登记三份批注资源。

真实 profile 的 `node_modules` 仍残留 `@local/dsh-review-workbench` 链接（警告，不是清单错误）。清理需要按根 README 的安装流程，用与 `.modules.yaml` 一致的 pnpm 版本重新安装一次依赖，然后**完整退出并重开 DSH**，再运行 `npm run check:profile`。本目录不记录任何代用户执行的重启或 profile 写入。

## M6h 历史真机探针

`docs/evidence/m6h/verify-live.mjs` 是历史探针，**未作为单插件收口门禁**。本次为排查单插件环境做了两轮尝试：

- 第 1 轮在查找成果 iframe 的 CDP 上下文时超时；定位到原实现的 `href.includes(filename)` 会把壳地址 `?entry=…` 误认为成果，且成果 iframe 可能是 out-of-process iframe，需要单独连接 target。已按“URL pathname 匹配 + 独立成果 target”修正脚本。失败记录保留在本地 `m6h-live-attempt.log`（不入库）与 [`m6h-live-attempt/`](m6h-live-attempt/)。
- 第 2 轮脚本已能进入真实产物并依次通过 M6H-1 至 M6H-3，但随后仍在 `clickShellControl('#dockLauncher')` 处失败：该顶栏控件在去顶栏设计中已移除，脚本后续交互仍未同步。记录见本地 `m6h-live-attempt2.log`（不入库）与 [`m6h-live-attempt2/`](m6h-live-attempt2/)（含失败画面 `99-failure-1440.png`）。

两轮都没有改写历史 `out/`，输出均指向临时目录。当前真实 DSH 门禁以 M2b 隔离 live 为准（见上）；若要恢复 M6h live，需要继续更新其选择器与交互假设后再作为门禁。

## 未纳入本次验证

- R4-5a 的 57 PASS / 0 FAIL 历史 live 结果仍是 2026-12-29 的单插件前记录；本轮只调整了相关 live 脚本的 profile 形态与默认输出目录，未重新运行 R4-5a。
- 真实 AI 回执、写回与撤销：本轮是单插件迁移与 profile/资源回归，未纳入端到端模型调用。
