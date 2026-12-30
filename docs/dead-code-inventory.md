# 死代码 / 兼容 / 测试夹具 / 历史资产清单 v1（R4-1）

> **状态：R4-Prep 准备包交付（2026-12-28），只读定性，不执行删除。** 基线 `77e62dc`（R2a/R2b 已冻结）；负责人暂标 **lead**。全量 R3/R4 尚未批准/关闭；本清单为 R4-2/R4-3 的输入，不构成删除授权。
>
> **结论先行：** 当前 `@local/dsh-workbench` 的 `npm pack` 为 **42 文件**，仍含 M1 回退/探针相关文件；`index.js:21,105` 有 `!ctx.storageDomain` 回退分支，但 `index.js:24` 的 `inject` 已声明 `storageDomain`，真实 DSH profile 缺该服务时不会进入 `apply`；该分支实际由直接调用 `apply` 的离线测试/旧假 ctx（如 `verify-probe2`）到达。M1 链仍不是可无脑删除的死代码。`probe3-harness/` 只是测试夹具且不在 pack 内。**v1 未确认任何可立即删除的死代码**；所有删除/搬迁都留到 R4-2/R4-3，并在 R3 完成相关改写后再复核。
>
> **2026-12-28 复核更正：** 本清单 R4-Prep 提交时的“生产可达回退”表述过度；`index.js:24` 注入声明已把真实运行时的缺服路径挡在 `apply` 之前。M1 链当前的保留理由是默认测试/旧探针/兼容假 ctx 仍依赖，而不是真实 profile 会走到该回退。

> **2026-12-30 单插件合并后注记：** 原 `@local/dsh-review-workbench` 已整体并入 `@local/dsh-workbench`（见 [ADR-006](adr/ADR-006-single-workbench-plugin.md)），workspace 包由三个变为两个；主包新增 `review/` 构建源/测试与 `review-assets/` 发布产物。本文的包清单、pack 文件数、`verify:m5e` 别名及评审包条目保留为 R4-Prep 当时快照，不再代表当前；当前门禁以根 README 与主包说明为准。

## 0. 方法与分类口径

- **入口引用图**：检查包 `exports`、`dsh.bundle.patch`、`dsh.client`、`package.json` scripts、根 `workspace` 脚本、`index.js` / `index-m1.js` 的 import 与 `apply()` 分支、`server` 路由与静态白名单。
- **打包清单**：`npm pack --dry-run --json --workspace=<pkg>`。基线 42 文件，逐包快照见 [docs/evidence/r4-prep/README.md](evidence/r4-prep/README.md)。R4-Prep 仅在包目录补 `README.md`/`LICENSE`，pack 变为 workbench 44、workbench-core 11、review 13；未改 `files` 中任何运行时代码条目。
- **测试/文档引用**：检索 package scripts、`verify-*.mjs`、`tests/`、`docs/*.md`、`packages/*/README.md`、`README.md`、`CHANGELOG.md`。`docs/evidence/**` 仅作为历史证据，不参与“当前是否死代码”的否定判断。
- **分类**：
  - **生产**：从生产入口（`exports` / `dsh.*` / `apply`）可达且默认路径会执行。
  - **兼容**：只在回退/旧行为路径可达，或为保留旧契约而存在；当前不删除，需明确退出条件。
  - **测试夹具**：只被离线验证/夹具读取或挂载，生产入口不引用。
  - **历史证据**：旧里程碑的验证脚本/日志/截图/报告；可追溯但不接入当前门禁。**不删除证据内容。**
  - **死代码**：无生产/兼容/测试/文档引用且确认安全可删。v1 无确认项。
- **限制**：未在本轮运行 `npm test` / live（任务边界为 R4-Prep 文档与元数据）；已有 R2a/R2b 台账用于门禁现状。静态结论须在 R3 改写后复核；R3 可能删除/替换部分引用。

## 1. 打包清单与包级元数据（R4-Prep 后）

| 包 | R4-Prep 前 pack | R4-Prep 后 pack | 说明 |
| --- | ---: | ---: | --- |
| `@local/dsh-workbench@0.2.0` | 42 文件 / 252,415 B | 44 文件 / 255,474 B | 仅新增 `README.md`、`LICENSE`；M1/探针文件仍在 |
| `@local/workbench-core@0.1.0` | 9 文件 | 11 文件 / 10,619 B | 新增 `README.md`、`LICENSE` |
| `@local/dsh-review-workbench@0.1.0` | 12 文件 | 13 文件 / 111,908 B | 新增 `LICENSE`（README 原已在 `files`） |

workbench 的 44 文件仍包含 `index-m1.js`、`client.js`、`server.js`、`lib/m1-server.js`、`lib/workbench-manager.js`、`m1-assets/shell.html`、`probe2/*`（6 文件）。`probe3-harness/*`、`verify-*.mjs` 不在 `files` 白名单，故不在 pack。`npm pack` 是内部烟测；当前**不支持 npm/tarball 对外分发**。

## 2. 运行时入口与 M1 回退链（生产/兼容）

| 候选 | 定性 | 入口引用证据 | pack | 测试 / 文档引用 | 负责人 | 处理建议 · R3 后再复核 |
| --- | --- | --- | --- | --- | --- | --- |
| `packages/dsh-workbench/index-m1.js` | **兼容**（测试/旧假 ctx 可达；真实 profile 受 `inject` 保护不进入该分支） | [`index.js:21`](../packages/dsh-workbench/index.js#L21) `import * as m1`；[`index.js:105`](../packages/dsh-workbench/index.js#L105) `if (!ctx.storageDomain) return m1.apply(ctx)`；[`index.js:24`](../packages/dsh-workbench/index.js#L24) `inject` 含 `storageDomain`；[`index-m1.js:57`](../packages/dsh-workbench/index-m1.js#L57) `apply` | 随 `files` 打包；是 42 文件之一 | [`verify-probe2.mjs:122`](../packages/dsh-workbench/verify-probe2.mjs#L122) 导入 `index.js`，随后以无 `storageDomain` 的 ctx 直接调用 `apply`（`verify-probe2.mjs:133`），**经回退路径间接覆盖**并注册 probe2 路由；默认 `verify` 运行该套件。没有独立针对 `index-m1.apply` 全量 M1 路由的单测。文档：`docs/m2a-acceptance-report.md:71`、审计 03/06/15 | lead | 保留为测试/兼容回退，但先决定产品是否继续保留“测试/旧假 ctx 的 M1 回退”；若保留，建议补 M1 回退专门的行为测试与退出期限。R3 改 `index.js`/`m2-*` 后再复核引用与测试。 |
| `packages/dsh-workbench/server.js`（`Probe2Server`） | **兼容 + 测试夹具** | [`index-m1.js:20`](../packages/dsh-workbench/index-m1.js#L20) import；[`index-m1.js:58`](../packages/dsh-workbench/index-m1.js#L58) `new Probe2Server()`；[`index-m1.js:142-145`](../packages/dsh-workbench/index-m1.js#L142-L145) 返回 shell/fixture URL；[`index-m1.js:241`](../packages/dsh-workbench/index-m1.js#L241) 注册 probe2 路由 | 随 `files` 打包 | [`verify-probe2.mjs:18`](../packages/dsh-workbench/verify-probe2.mjs#L18)、[`verify-probe3.mjs:9`](../packages/dsh-workbench/verify-probe3.mjs#L9) 直接 import；默认 `verify` 运行 probe2/3。文档：`docs/m1-probe2.md`、`docs/m1-probe3.md` | lead | 与 `index-m1.js` 同生命周期；若删除 M1 回退，可整体退役 probe2 路由/服务与 `probe2/`。R3 后确认不再需要 probe 的路由入口。 |
| `packages/dsh-workbench/lib/m1-server.js` | **兼容** | [`index-m1.js:22`](../packages/dsh-workbench/index-m1.js#L22) import；[`index-m1.js:61`](../packages/dsh-workbench/index-m1.js#L61) 构造 `M1Server` | 经 `lib` 打包进 44 文件 | [`verify-m1-host.mjs:27`](../packages/dsh-workbench/verify-m1-host.mjs#L27)、[`verify-m1-integration.mjs:48`](../packages/dsh-workbench/verify-m1-integration.mjs#L48) import；默认 `verify` 运行 `verify-m1-host` | lead | 与 M1 链同留同退。审计 03 指出 M1 server 无 Host 校验；当前仅测试/旧假 ctx 回退可达。R3/R4 若要彻底删除，需先迁移/退役 `verify-m1-host` 与 M1 fallback 测试。 |
| `packages/dsh-workbench/lib/workbench-manager.js` | **兼容**（旧状态管理器） | [`index-m1.js:21`](../packages/dsh-workbench/index-m1.js#L21) import；[`index-m1.js:59`](../packages/dsh-workbench/index-m1.js#L59) `new WorkbenchManager()` | 经 `lib` 打包 | [`verify-m1-host.mjs:26`](../packages/dsh-workbench/verify-m1-host.mjs#L26)、[`verify-m1-integration.mjs:47`](../packages/dsh-workbench/verify-m1-integration.mjs#L47) import；默认 `verify` 运行 `verify-m1-host` | lead | 预判为“过期模块”候选，但当前仍被回退路径与测试引用，**不是死代码**。R3-6/R3-8 后与 M1 链一起处置。 |
| `packages/dsh-workbench/m1-assets/`（`shell.html`） | **兼容** | [`index-m1.js:60`](../packages/dsh-workbench/index-m1.js#L60) `shellAssetsDir = ./m1-assets/`；[`index-m1.js:61`](../packages/dsh-workbench/index-m1.js#L61) 交给 `M1Server` | 随 `files` 打包（1 文件） | [`verify-m1-host.mjs:47`](../packages/dsh-workbench/verify-m1-host.mjs#L47)、[`verify-m1-ui.mjs:592`](../packages/dsh-workbench/verify-m1-ui.mjs#L592)、[`verify-m1-integration.mjs:52`](../packages/dsh-workbench/verify-m1-integration.mjs#L52)；默认 `verify` 运行 host/UI | lead | M1 回退的壳资源。保持现状；删除顺序必须在 `index-m1.js` 退役、相关 verify 迁移之后。R3 后复核是否仍被样式/UI 套件引用。 |
| `packages/dsh-workbench/client.js` | **测试夹具 + 历史遗留**（非生产入口） | 包 `exports["./client"]` 指向 `./client-m2.js`（[`package.json:12-15`](../packages/dsh-workbench/package.json#L12-L15)）；`client.js` 未被 `index.js`/`index-m1.js` 加载；只被验证脚本读取/加载 | 随 `files` 打包（42/44 文件之一） | [`verify-probe1.mjs:4`](../packages/dsh-workbench/verify-probe1.mjs#L4)、[`verify-probe2.mjs:68`](../packages/dsh-workbench/verify-probe2.mjs#L68)、[`verify-probe3.mjs:33`](../packages/dsh-workbench/verify-probe3.mjs#L33)、[`verify-m1-ui.mjs:44`](../packages/dsh-workbench/verify-m1-ui.mjs#L44)、[`verify-m1-integration.mjs:1260`](../packages/dsh-workbench/verify-m1-integration.mjs#L1260)；文档：`docs/m1-design.md:148`、`docs/m2a-acceptance-report.md` 等 | lead | 不是 `"./client"` 导出，也不是当前生产客户端；但仍是多个默认探针/M1 套件的源码夹具。等 R4-2 迁移 probe/M1 测试到明确 `test/fixtures/` 或退役后再删；R3 客户端重构后复核这些测试是否还需读旧 `client.js`。 |
| `packages/dsh-workbench/probe2/`（6 文件） | **兼容 + 测试夹具** | [`server.js:26`](../packages/dsh-workbench/server.js#L26) `DIR=.../probe2`；[`server.js:43-48`](../packages/dsh-workbench/server.js#L43-L48) 固定白名单含 shell/fixture；经 `index-m1.js:241` 的 probe2 路由可达 | 随 `files` 打包（6 文件） | [`verify-probe2.mjs:157`](../packages/dsh-workbench/verify-probe2.mjs#L157) 读取 `fixture.html`；`verify-probe2/3` 均运行于默认 `verify`；`docs/m1-probe2.md` | lead | 保留为 M1/probe 兼容测试资源；R4-2 若要“生产包不含探针”，需先决定删除 probe2 路由与对应测试，或作为测试夹具移出生产包。R3 后复核。 |
| `packages/dsh-workbench/probe3-harness/`（2 文件） | **测试夹具** | 仅 [`verify-probe3.mjs:384`](../packages/dsh-workbench/verify-probe3.mjs#L384) `harnessDir = join(here,'probe3-harness')`；无生产入口引用 | **不在 pack**（不在 `files` 白名单） | 默认 `verify` 运行 `verify-probe3.mjs`；`docs/m1-probe3.md` | lead | 已在生产包之外。R4-2 可移到 `test/fixtures/` 或保留原位但继续排除打包；R3 后复核 verify-probe3 的去留。 |

## 3. 未接入当前脚本的验证脚本（历史/待决策）

| 候选 | 定性 | 入口引用证据 | pack | 测试 / 文档引用 | 负责人 | 处理建议 · R3 后再复核 |
| --- | --- | --- | --- | --- | --- | --- |
| `packages/dsh-workbench/verify-m6f.mjs` | **历史证据**（未接入） | 根/包 `package.json` 无直接脚本；根 `verify:m6f`（[package.json:23](../package.json#L23)）→ 根 `verify:m6g`（[27](../package.json#L27)）→ 包 `verify:m6g`（[package.json:50](../packages/dsh-workbench/package.json#L50)）最终运行 `verify-m6h.mjs`；包 `verify:m6f`（[45](../packages/dsh-workbench/package.json#L45)）也直接映射 `verify-m6h.mjs` | 不在 pack | 文档：`docs/m6f-acceptance-report.md:21,109` 记录其为当时 350 项门禁；当前离线断言已并入 `verify-m6h.mjs`（该脚本文件头声明回归 M6f/M6g） | lead | **不要仅因未接入就删除**：它是历史门禁脚本/证据。R4-3 决定“归档到 evidence 或标 deprecated”后再处置；R3 改写客户端后旧静态断言大概率失效。 |
| `packages/dsh-workbench/verify-m6g.mjs` | **历史证据**（未接入） | 当前 `verify:m6g` 最终运行 `verify-m6h.mjs`（根 [package.json:27-28](../package.json#L27-L28)、包 [package.json:50](../packages/dsh-workbench/package.json#L50)）；本文件无脚本引用 | 不在 pack | 文档：`docs/m6g-acceptance-report.md:21-22` 记录 406 项历史门禁；`verify-m6h.mjs` 文件头声明回归 M6f/M6g | lead | 同 `verify-m6f.mjs`：作为历史脚本保留；R4-3 与 M6f 一并决定归档/退役与别名提示。R3 后复核。 |
| `packages/dsh-workbench/verify-m2-live.mjs` | **历史证据**（旧 live） | 无 package script；根 README/包 scripts 不再引用；当前 live 入口为 `verify:m2b-live`（[根 package.json:26](../package.json#L26)）；本文件无调用者 | 不在 pack | 文档：`docs/m2a-acceptance-report.md:72,82`（手动运行）；审计 04 指出固定端口 45831、被新 live 取代 | lead | 旧固定端口 live，已被 `verify-m2b-live.mjs` 的隔离端口/临时 `DSH_HOME` 取代。建议 R4-3 标注 deprecated 或移入历史脚本清单；R3 改动端口/入口后复核。 |
| `packages/dsh-workbench/verify-m1-integration.mjs` | **历史证据**（手动集成脚本） | 无 package script；仅手动 `node packages/dsh-workbench/verify-m1-integration.mjs`；不在默认 `verify` | 不在 pack | 文档：`docs/m1-acceptance-report.md:89`、`docs/m1-design.md:149`、`docs/m2a/m2b-acceptance-report.md`；历史日志 398/398；审计 04 记为未重跑 | lead | 保留为 M1 历史验收脚本；R4-2 若删除 M1 链，需同步迁移/归档其证据引用。R3 后复核。 |
| `packages/dsh-workbench/verify-nf1-harness.js` | **测试夹具**（活跃） | 被 [`verify-m2.mjs:1249`](../packages/dsh-workbench/verify-m2.mjs#L1249) 与 [`verify-m3.mjs:561`](../packages/dsh-workbench/verify-m3.mjs#L561) 读取并作为浏览器脚本服务；默认 `verify`（`verify-m2` 与 `verify:m4b` 的 `verify-m3`）使用 | 不在 pack | 文档：`docs/m2b-acceptance-report.md:23`；默认门禁（M2a/M3）运行 | lead | 活跃测试夹具，不可删。R3 DOM 去依赖后复核是否仍需要 M2Body 的 mini-React 挂载。 |

## 4. 历史命名/兼容别名（建议保留，不做静默替换）

| 别名 | 当前实际执行 | 入口证据 | 定性 | 处理建议 · R3/R4-3 后再复核 |
| --- | --- | --- | --- | --- |
| 根 `verify:m6b` | `verify:m6d` | [根 package.json:20](../package.json#L20) → 包 `verify:m6d`（[package.json:43](../packages/dsh-workbench/package.json#L43)）→ `verify-m6d.mjs` | 兼容/历史别名 | 容易误以为运行 M6b；R4-3 统一命名或明确输出“实际执行 verify-m6d”。本轮不改。 |
| 根/包 `verify:m6e`、`verify:m6f` | 最终 `verify-m6h.mjs` | 根 [package.json:22-23](../package.json#L22-L23) → 根/包 `verify:m6g`（[包 package.json:44-45,50](../packages/dsh-workbench/package.json#L44-L50)） | 兼容/历史别名 | 当前指向当前门禁，不误导“M6e/M6f 独立门禁”；保留并在 R4-3 规划 deprecation 与移除日期。 |
| 根 `verify:m6g` | `verify:m6h.mjs` | 根 [package.json:27](../package.json#L27) → 包 [package.json:50](../packages/dsh-workbench/package.json#L50) | 兼容/历史别名 | 同上。 |
| 根 `verify:m6e:live`、`verify:m6f:live` | `docs/evidence/m6g/verify-live.mjs` | 根 [package.json:24-25](../package.json#L24-L25) | 兼容/历史别名（别名指向 m6g live） | 明确说明；R4-3 统一 live 命名/移除计划。 |
| 根 `verify:m5e` | `test --workspace=@local/dsh-review-workbench` | 根 [package.json:17](../package.json#L17) | 兼容别名（review 包测试） | 文档、包 README 与历史报告仍用此入口；保留并在 R4-3 说明实际运行套件。 |
| 根 `verify:m4a`、`verify:m4b` | `verify-m3.mjs`；`verify-m4b-core.mjs && verify-m3.mjs` | 根 [package.json:18-19](../package.json#L18-L19)、包 [package.json:46-47](../packages/dsh-workbench/package.json#L46-L47) | 历史命名，但当前活跃（根 `verify` 依赖 `verify:m4b`） | 不改名，除非 R4-3 一并处理 M3/M4 旧命名；不是死代码/别名。 |

## 5. 模块级/其他候选结论

- **`@local/workbench-core` 9 个模块**：`index.js` 重导出 `citation/errors/prompt/receipt/revision/store/m2`，`dsh-workbench` 的 `vendor/workbench-core/` 副本与 `verify-m1-core.mjs` 同步守卫逐文件引用；无未引用模块。`dsh-workbench` 的 `lib/*` 均至少被生产入口、回退链或离线门禁引用（逐文件扫描见 R4-Prep 记录），**未发现新的死模块**。
- **`@local/dsh-workbench` 的 `probe2/` 已在打包白名单，`probe3-harness/` 不在**；任务评估中把两者并列为“候选”，需按实际 pack 区分（见 §1）。
- **历史证据 `docs/evidence/**`**：不是运行时死代码；本轮不删除、不移动、不修改旧文件。R4-Prep 只新增 `docs/evidence/r4-prep/`。
- **未发现可立即删除的纯死代码**。如果 R4-2 要清理，需先回答：是否保留“无 `storageDomain` 的 M1 回退”、是否接受 probe2 路由退役、哪些旧 verify 断言已被 `verify-m6h.mjs`/live 覆盖。这些都是产品/兼容决策，不在 R4-Prep 授权内。

## 6. 建议的后续顺序（仅建议，不执行）

1. **R3 先完成并复核引用**：尤其 R3-6（`node:fs` 端口）会改 manager/writeback/watcher，R3-2/R3-3 会改 `client-m2.js` 与客户端拆法；`client.js` 的测试夹具引用可能变化。
2. **决策 M1 fallback**：若产品接受“无 `storageDomain` 即不可用”，先补/改行为测试，再移除 `index.js` 回退、`index-m1.js`、`m1-server.js`、`workbench-manager.js`、`m1-assets/`、`client.js`、`server.js`、`probe2/`；否则保留兼容并写退出日期与测试。
3. **R4-2/R4-3 搬迁/归档**：迁移仍需要的 probe 夹具到 `test/fixtures/`，或把历史 verify 脚本标为归档并更新 README；不把测试夹具留在生产包。
4. **删除前门禁**：删除任一项必须有 `npm pack` 前后清单对比、默认门禁与 `verify:m6h:live`/`verify:m2b-live` 回归；历史证据不删除。

## 7. 证据索引

- R4-Prep pack 前后清单与检查日志：[docs/evidence/r4-prep/README.md](evidence/r4-prep/README.md)
- 门禁现状与 R2a/R2b 数字：[R2b 执行报告](audit-20261227/14-r2b-execution-report.md)、[R2b 最终 npm-test.log](evidence/remediation-r2b/final/npm-test.log)
- 评估依据：[15 下一迭代评估](audit-20261227/15-r3-r4-next-iteration-assessment.md)、[06 §10/§13.3](audit-20261227/06-remediation-iteration-plan.md)、[04 发布质量审查](audit-20261227/04-release-quality.md)
- R3 热文件/风险边界：[15 §2](audit-20261227/15-r3-r4-next-iteration-assessment.md)
