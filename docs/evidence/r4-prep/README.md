# R4-Prep 证据索引（方案 A · 2026-12-28）

> **范围：** R4-1 死代码清单 v1、R4-4 包级元数据/README/本地 link 交付定位、R4-6 证据索引与基线卫生的准备部分。基线 commit `77e62dc`（工作树改动未提交、未推送）。
>
> **不做/未做：** 不删除 M1/探针，不触碰 R3 热文件，不改生产行为、默认 v1/R2b gate、`package-lock.json`、`docs/audit-20261227/**` 或 `docs/evidence/**` 旧文件；不运行会写仓库的 `npm test`；不创建 tag、registry 或发布 CI。
>
> **结论：** R4-Prep 已交付文档与元数据。根 `npm test` 及 live 未在本准备包重跑；门禁数字均引用 R2b 关闭时归档的实测日志。R3/R4 主体仍未关闭，不能据此宣称可发布。

## 1. 本准备包交付物

| 交付物 | 内容 |
| --- | --- |
| [docs/dead-code-inventory.md](../../dead-code-inventory.md) | R4-1：M1/探针/未接入 verify 脚本/别名的引用图、分类、pack/测试/文档证据、负责人（lead）、处理建议与“R3 后复核” |
| [README.md](../../../README.md) | R4-4/R4-6：本地 link 定位、不支持 npm/tarball 对外分发、R2b 默认 v1 开关、当前门禁/依赖/已知限制与事实修正 |
| [CHANGELOG.md](../../../CHANGELOG.md) | R2a/R2b 关闭记录、R4-Prep 交付、当前已知限制；历史条目保留 |
| [docs/compatibility.md](../../compatibility.md) | 当前环境（DSH 0.4.0-rc.1 / Node v24.14.1）、支持边界、smoke 清单、R2b 默认关闭、已下线 html-live-preview/39417 说明 |
| [packages/dsh-workbench/README.md](../../../packages/dsh-workbench/README.md) | 新包级 README：入口、依赖、安装（仅本地 link）、验证、保留的兼容路径 |
| [packages/workbench-core/README.md](../../../packages/workbench-core/README.md) | 新包级 README：纯状态核心、vendor 副本关系、验证 |
| [packages/dsh-review-workbench/README.md](../../../packages/dsh-review-workbench/README.md) | 更新：当前计数 589/44、结构性门禁与 live 边界、仅本地 link |
| 三个包 `LICENSE` | 从根 [LICENSE](../../../LICENSE) 复制的 MIT 原文（Copyright 2026 Stone Ray） |
| 三个包 `package.json` | `files` 纳入 `README.md`/`LICENSE`；`dsh-workbench` description 更新；`workbench-core` description 去掉“M1”限定 |

## 2. Pack 快照（`npm pack --dry-run --json --workspace=<pkg>`）

命令均为只读、退出码 0；JSON 原文件在本目录。

| 阶段 | 包 | 文件数 | 压缩后 | 解包后 | 快照 |
| --- | --- | ---: | ---: | ---: | --- |
| 改前（基线 `77e62dc`） | `@local/dsh-workbench@0.2.0` | 42 | 252,415 B | 992,279 B | [pack-before-dsh-workbench.json](pack-before-dsh-workbench.json) |
| 改前 | `@local/workbench-core@0.1.0` | 9 | 8,913 B | 29,116 B | [pack-before-workbench-core.json](pack-before-workbench-core.json) |
| 改前 | `@local/dsh-review-workbench@0.1.0` | 12 | 110,709 B | 447,120 B | [pack-before-review-workbench.json](pack-before-review-workbench.json) |
| 改后（R4-Prep） | `@local/dsh-workbench@0.2.0` | **44** | 255,474 B | 997,761 B | [pack-after-workbench.json](pack-after-workbench.json) |
| 改后 | `@local/workbench-core@0.1.0` | **11** | 10,619 B | 32,077 B | [pack-after-core.json](pack-after-core.json) |
| 改后 | `@local/dsh-review-workbench@0.1.0` | **13** | 111,908 B | 448,871 B | [pack-after-review.json](pack-after-review.json) |

- workbench 改前 42 文件确认包含 `index-m1.js`、`client.js`、`server.js`、`lib/m1-server.js`、`lib/workbench-manager.js`、`m1-assets/shell.html`、`probe2/*`（6）；**不包含** `probe3-harness/*`、verify 脚本。
- 改后仅多出 `README.md` 与 `LICENSE`（workbench 的 `README.md` 与 `LICENSE`、core 同、review 仅 `LICENSE`），运行时代码文件未增删。
- `npm pack` 仅内部烟测；当前不支持 npm/tarball 对外分发。

## 3. 检查记录

| 检查 | 命令 | 退出码 | 结果 |
| --- | --- | :---: | --- |
| 改前 pack ×3 | `npm pack --dry-run --json --workspace=<pkg>` | 0 | 捕获上表快照；见 `pack-before-*.json` |
| 改后 pack ×3 | 同上 | 0 | 捕获上表快照；见 `pack-after-*.json` |
| 空白/冲突检查 | `git diff --check` | 0 | 无输出（无空白错误）；见 [checks.log](checks.log) |
| 新改文档相对链接 | `node docs/evidence/r4-prep/check-links.mjs <changed docs>` | 0 | 8 个 Markdown 文件、195 个链接、缺失 0；见 [link-check.log](link-check.log) |
| 链接检查脚本 | 本目录 [check-links.mjs](check-links.mjs) | — | 只检查相对文件链接是否存在（不验证远程 URL/标题锚点） |

说明：

- 未运行 `npm test` / `verify:*` / live（R4-Prep 不涉及生产代码；避免工作树写入与对证据的副作用）。R2b 归档日志（751 行、`EXIT=0`）在 [../remediation-r2b/final/npm-test.log](../remediation-r2b/final/npm-test.log)；其中 M6h 589、评审包 `tests 44 / pass 44`、R1 安全 20/20、R2a 1467、R2b 572、R2b pack 20 均可检索。
- 本准备包新增 `README.md`/`LICENSE` 后未重跑打包烟测 `verify:r2b:pack`；只做了 `npm pack --dry-run` 清单核对。tarball 安装/导入验证保留 R2b 关闭时的 20/20 记录（[r2b-pack.log](../remediation-r2b/final/r2b-pack.log)）。
- 其他并行任务在本工作树产生的 `docs/evidence/r3-m0/` 未跟踪目录不属于本包；R4-Prep 未读写其内容。

## 4. 既有整改证据索引（只读引用，未修改）

| 阶段 | 主报告 / 索引 | 证据目录 | 备注 |
| --- | --- | --- | --- |
| 审计与计划 | [04 发布质量](../../audit-20261227/04-release-quality.md)、[06 整改计划](../../audit-20261227/06-remediation-iteration-plan.md)、[07 门禁评估](../../audit-20261227/07-iteration-gate-assessments.md)、[15 下一迭代评估](../../audit-20261227/15-r3-r4-next-iteration-assessment.md) | — | R4 候选、预算与风险依据 |
| R0 | [08 R0 交付/G0 决策包](../../audit-20261227/08-r0-g0-decision-pack.md) | [../remediation-r0/](../remediation-r0/) | 基线、研究、PoC、发现登记 |
| R1 | [09 R1 执行报告](../../audit-20261227/09-r1-execution-report.md) | [../remediation-r1/](../remediation-r1/) | 安全回归、包闭包、m2b live、最终日志 |
| R2a | [10 R2a 执行报告](../../audit-20261227/10-r2a-execution-report.md) | [../remediation-r2a/final/](../remediation-r2a/final/) | 1467 项、npm-test、R2a 门禁、隔离 live |
| R2b | [11 R2b 评估](../../audit-20261227/11-r2b-gate-assessment.md)、[12 实施拆解](../../audit-20261227/12-r2b-detailed-implementation-plan.md)、[13 契约](../../audit-20261227/13-r2b-contract.md)、[14 R2b 执行报告](../../audit-20261227/14-r2b-execution-report.md) | [../remediation-r2b/final/](../remediation-r2b/final/) | 572 项、pack 20、隔离 live、最终 npm-test |
| R4-Prep | 本目录 | 本目录 | 2026-12-28 |

> 注：上表链接相对 `docs/evidence/r4-prep/` 解析到 `docs/audit-20261227/`。历史证据文件本身**未在本轮修改**；其内部 448/26 等数字是当时快照，当前门禁以 R2b 日志 589/44 为准。

## 5. 未完成 / 待后续

- **R3 主体**：CMP-02/03/05、R3 结构拆分/协议单一来源等未完成；R3-M0 PoC 由并行任务另行归档，不在本包。
- **R4-2**：未删除 M1/探针/包内历史文件；删除顺序与前置决策见 [死代码清单 §6](../../dead-code-inventory.md)。
- **R4-3**：未清理别名、未建 `verify:full`/`verify:live`/CI、未替换 REL-06 源码内省；未接入的 `verify-m6f.mjs`/`verify-m6g.mjs`/`verify-m2-live.mjs`/`verify-m1-integration.mjs` 仍保留。
- **R4-5/R4-7**：兼容/无障碍矩阵与最终验收未做。
- **待复核**：`engines.node = "^24.22.3 || >=26.13.1"` 与实际验证 Node `v24.14.1` 不一致；负责人 lead。
- **未在真实默认 profile 启用 R2b**；真实 profile 迁移另需批准。

## 6. 复现命令

```bash
cd /Users/xudong/Documents/deepseek-harness/dsh-side-workbench
npm pack --dry-run --json --workspace=@local/dsh-workbench
npm pack --dry-run --json --workspace=@local/workbench-core
npm pack --dry-run --json --workspace=@local/dsh-review-workbench
git diff --check
node docs/evidence/r4-prep/check-links.mjs README.md CHANGELOG.md docs/compatibility.md docs/dead-code-inventory.md docs/evidence/r4-prep/README.md packages/dsh-workbench/README.md packages/workbench-core/README.md packages/dsh-review-workbench/README.md
```

`npm test` 不在本准备包复现范围；如需当前门禁结果，按根 README 在可写工作树中另行运行并归档，不要覆盖旧证据。
