# 04 · 测试、构建与发布质量审查

> 审查对象：`dsh-side-workbench`，commit `51a452a`（2026-12-27）  
> 审查角色：测试 / 构建 / 发布质量审查员  
> 写入范围：仅本文件 `docs/audit-20261227/04-release-quality.md`；未修改源码、配置、测试或提交，未留下仓库内打包产物  
> 行号基准：commit `51a452a`。命令输出均为本次实际运行结果；未运行的项目在“未覆盖边界”中逐项列出。

## 0. 结论摘要

**总体判断：本地 `link:` 开发路径可用，默认 `npm test` 能通过；但“可发布 / 可分发”不成立，且“门禁全绿”只对默认门禁成立。** 本次共确认 **4 个 P1、4 个 P2、2 个 P3**，无 P0。

- 默认 `npm test` 退出码 0、耗时 12s，M6h 实际为 **579 项**（不是 README 多处声称的 448 项）。
- 两个非默认门禁问题很关键：`npm run verify:m4b` 的 M4b 核心 237 项通过后，M3 浏览器验收**确定性超时失败**（两次复跑一致）；若只看默认 `npm test` 不会发现。
- `@local/workbench-core` 与 `@local/dsh-workbench` 的 tarball 均**无法导入**（前者漏装 `m2.js`，后者用相对路径跨包访问且没有依赖声明）。当前 profile 使用 `link:` 到仓库源码，所以本地桌面路径暂不受影响。
- 默认 `npm test` 每次会**改写 6 个已提交的 PNG 证据文件**，破坏工作树与证据可信度。
- `npm test` 通过不等于真实 DSH 宿主集成通过：默认门禁主要是自包含假 Host + headless Chrome；M6h 的 579 项里 568 项（98.1%）是源码字符串/结构内省，M6h 特定交互的真机验证在非默认 live 脚本中。

| 维度 | 结论 |
| --- | --- |
| 本地 `link:` 安装 | 当前桌面 profile 正在使用，路径可用；安装说明分散在根 README 与 review 包 README，根 README 的“desktop 插件链接”一节只写了 `html-live-preview` |
| tarball / npm 分发 | **不可用**：core 与 workbench 的 tarball 导入失败（REL-02、REL-03） |
| 默认门禁 | 通过（12s），但会污染工作树（REL-04），且不覆盖 M3/M4a/M4b 与真实宿主 |
| 完整离线门禁 | **失败**：`verify:m4b`（含 M3）在 M3 初始壳等待处超时（REL-01）；`verify:m1-integration.mjs` 本次未运行 |
| 构建可复现性 | `dsh-review-workbench` 的 `review-assets` 3/3 SHA-256 与临时重建一致；`client-m2.js`、`m2-assets` 等没有仓库内构建步骤，是直接维护的源 |
| 依赖可复现性 | 零第三方运行时依赖，`package-lock.json` 只有 workspace link；无 `engines`、无 `packageManager`、无 CI、无 tag |
| 文档与证据 | M6h 数量多处过期；“verify-m6h 验证共享案台集成”的表述高于脚本实际能力 |

### 严重级别汇总

| ID | 级别 | 类型 | 一句话 |
| --- | :---: | --- | --- |
| REL-01 | P1 | 明确缺陷（测试） | `verify:m4b` / `verify:m4a` 的 M3 阶段确定性超时；根因是验证脚本仍读取已被移除的 DOM id；默认门禁不跑它 |
| REL-02 | P1 | 明确缺陷（打包） | `@local/workbench-core` 的 `files` 漏掉 `m2.js`，tarball 导入报 `ERR_MODULE_NOT_FOUND` |
| REL-03 | P1 | 明确缺陷（打包 + 依赖） | `@local/dsh-workbench` 以 `../workbench-core` 相对路径跨包导入且未声明依赖，tarball 导入失败 |
| REL-04 | P1 | 明确缺陷（测试隔离） | 默认 `npm test` 覆盖 6 个已提交证据 PNG，运行后工作树变脏 |
| REL-05 | P2 | 明确缺陷（文档） | M6h 门禁数量多处写 448，实际 579，且仓库内证据日志本身写的是 579 |
| REL-06 | P2 | 风险（测试质量） | M6h 门禁 568/579 为源码字符串/区间内省；文档对门禁能力的描述过高；真实 M6h 行为只在非默认 live 中验证 |
| REL-07 | P2 | 风险（兼容性） | 所有包缺少 `engines.dsh` / `engines.node`，官方安装/启动兼容性检查实际失效，任意宿主版本都会被接受 |
| REL-08 | P2 | 风险 / 待确认（发布定位） | 全部 `private:true`、无 CI/tag/发布流程；没有一份覆盖全部包的安装说明；按官方插件索引规则当前无法被收录 |
| REL-09 | P3 | 明确缺陷（包元数据） | 4 个包的 tarball 都没有 `LICENSE`（3 个也没有 README），也没有 repository/author；`license: MIT` 声明与分发物不一致 |
| REL-10 | P3 | 明确缺陷（维护性） | `verify-m6f.mjs` / `verify-m6g.mjs` / `verify-m2-live.mjs` 没被脚本引用；workbench 包描述仍写 M2a |

级别口径：P0 直接造成不可用/数据或安全灾难；P1 阻断发布/安装或使门禁结论失效，发布前必须修；P2 重要风险或明确但不阻断本地使用的缺陷；P3 低风险/卫生问题。

---

## 1. 命令与实测记录

运行环境：macOS `Darwin 27.3.0`，Node `v24.14.1`，npm `11.14.1`，pnpm `10.33.0`。与根 README 记录的环境（`README.md:79`）一致。

| # | 命令 | 退出码 | 结果摘要 | 耗时 | 副作用 |
| --- | --- | :---: | --- | --- | --- |
| 1 | `npm test` | 0 | 默认门禁全通过；探针 1–3、HTML 三套、M2a 284、M2b 76、M6 Host 121、M6d 56、M6h 579、评审包 26 全部通过；日志中 `❌` 计数 0，node:test `skipped 0` | 12s | **修改 6 个已跟踪 PNG**（见 REL-04），已用 `git checkout --` 恢复 |
| 2 | `VERBOSE=1 node packages/dsh-workbench/verify-m6h.mjs` | 0 | 579 项全部通过；分类：`→ 含` / `→ 不得含` 538 项，`可定位代码段` 30 项，其余 11 项 | — | 无 |
| 3 | 临时目录重建 `review-assets` 并比较 SHA-256 | 0 | `review.html`、`review.css`、`review-shell.js` **3/3 MATCH** | — | 仅 `/tmp` |
| 4 | 四个 workspace 分别 `npm pack --dry-run --json` | 0 | core 8 文件/5,410 B；workbench 26 文件/169,958 B；html 5 文件/11,183 B；review 12 文件/99,636 B | — | 未落盘 |
| 5 | `npm pack --pack-destination /tmp/...` → 解包 → Node `import()` | — | core **FAIL**、workbench **FAIL**；review、html-live-preview 成功 | — | 仅 `/tmp` |
| 6 | `npm run verify:m4b` | **1** | M4b 核心 237 项通过；M3 在“初始壳加载到 r1”等待 30s 超时；npm 报 `Lifecycle script ... failed` | 43s | 无（M4B_SHOTS_DIR 未设；临时目录） |
| 7 | 单独重跑 `VERBOSE=1 node packages/dsh-workbench/verify-m3.mjs` | **1** | 同一位点再次超时；仅前 2 项 ✅ | 41s | 无 |
| 8 | `npm ls --all`；解析 `package-lock.json` | 0 | 只有根与 4 个 workspace 的 link/包条目，无第三方包；`lockfileVersion: 3` | — | 无 |
| 9 | `git status` / 端口 / 进程检查 | — | 运行结束后 39417 空闲，45831 由正在运行的 `DeepSeek` 进程监听（非本次测试遗留）；未发现测试 Chrome 残留；报告写入前 `git status --short` 仅 `?? docs/audit-20261227/` | — | — |

关键原始输出片段：

```text
# npm test
✅ 共享案台 M2a 离线验证通过（284 项）
✅ 共享案台 M2b 入口离线验证通过（76 项）
✅ M6 Host 写回/撤销验收通过（121 项断言）
✅ M6d 无顶栏、就地批注与按需批注层离线验证通过（56 项）
M6h 门禁：579 项断言全部通过。
ℹ tests 26 / pass 26 / fail 0
EXIT=0 DURATION=12s

# npm run verify:m4b
✅ M4b 核心验收通过（237 项断言）
Error: 等待超时：M3：初始壳加载到 r1
    at waitFor (.../verify-m3.mjs:27:39)
    at async .../verify-m3.mjs:488:11
EXIT=1

# tarball import
IMPORT_FAIL: ERR_MODULE_NOT_FOUND Cannot find module '/private/tmp/audit-pack-51a452a/core/x/package/m2.js' imported from .../package/index.js
IMPORT_FAIL: ERR_MODULE_NOT_FOUND Cannot find module '/private/tmp/audit-pack-51a452a/wb/x/workbench-core/index.js' imported from .../package/lib/m2-manager.js
# @local/dsh-review-workbench、@local/html-live-preview：导入成功
```

`npm test` 运行后、恢复前的工作树状态（用于 REL-04）：

```text
 M docs/evidence/probe2-element-480.png        (149764 -> 149816 bytes)
 M docs/evidence/probe2-text-380.png           (128095 -> 128131 bytes)
 M docs/evidence/probe2-text-480.png           (155732 -> 155785 bytes)
 M docs/evidence/probe3-before-1280.png        (247206 -> 247168 bytes)
 M docs/evidence/probe3-inserted-1280.png      (297300 -> 296547 bytes)
 M docs/evidence/probe3-text-inserted-1280.png (322581 -> 322283 bytes)
```

恢复后工作树回到干净状态；后续 `verify:m4b` 与 M3 重跑未再产生文件改动。

---

## 2. 包清单、发布面与构建

### 2.1 包清单快照（根 + 4 个 workspace）

| 包 | 版本 / `private` | `type` / `main` / `exports` | `dsh` 清单 | `files` / `scripts` | 依赖 / engines |
| --- | --- | --- | --- | --- | --- |
| 根 `dsh-side-workbench` | `0.1.0` / `true` | `module`；无 `main`；无 `exports` | 无（workspace 根，不是插件） | 无 `files`；`test`、`verify` 与历史 `verify:*` 别名 | 无 dependencies/devDependencies/peerDependencies；无 `engines` |
| `packages/workbench-core` | `0.1.0` / `true` | `module`；无 `main`；`exports: { ".": "./index.js" }` | 无（库包，符合官方“供 import 的库不声明 bundle”的定位） | 7 个文件名白名单；**无 scripts** | 无任何依赖；无 `engines` |
| `packages/dsh-workbench` | `0.2.0` / `true` | `module`；无 `main`；`exports: { ".": "./index.js", "./client": "./client-m2.js" }` | `dsh.bundle.patch=./cordis.patch.yml`；`dsh.client={ platform:"web", immediately:true }` | 10 项白名单；`verify` / `test` 与 `verify:*` | **无依赖声明**；无 `engines` |
| `packages/html-live-preview` | `1.0.0` / `true` | `module`；无 `main`；`exports: { ".": "./index.js", "./client": "./client.js", "./lib/server": "./lib/server.js" }` | `dsh.bundle.patch` + `dsh.client`（`web`，`immediately:true`） | 4 项白名单；`verify:route` / `verify:client` / `verify:host` / `verify` / `test` | 无任何依赖；无 `engines` |
| `packages/dsh-review-workbench` | `0.1.0` / `true` | `module`；无 `main`；`exports: { ".": "./index.js" }` | 仅 `dsh.bundle.patch`；无 `dsh.client`（与 M6c 起“不再发布客户端”的设计一致） | 5 项白名单；`build`、`test` | 无任何依赖；无 `engines` |

补充核对：

- 4 个 workspace 与根都声明 `license: "MIT"`；均无 `repository` / `author` / `homepage`。
- 无 `main` 字段不构成问题：包都是 ESM，入口由 `exports` 给出；两个客户端包都有 `exports["./client"]` 且目标文件在 pack 中，符合官方 Client Modules 的“声明 `dsh.client` 并在 `exports["./client"]` 导出构建好的 bundle”要求（`/tmp/dsh-docs/reference__subsystems__client-modules.txt`）。
- 两个需要客户端入口的包均写 `platform:"web"`、`immediately:true`；未声明 `dsh.client.inject/external`，代码的客户端依赖走 `require('react')` 等平台模块，本次未发现缺失的跨包 client 依赖声明。本项为清单核对，不等于真实宿主加载验证。
- `npm ls --all` 仅显示 4 个 workspace；`package-lock.json` 只有根、4 个 workspace 条目与 4 个 `node_modules/@local/*` link，无外部依赖。零第三方运行时依赖成立。
- 所有 4 个包都是 `private:true`，`git tag` 为空；`.github` / `.gitlab` / `.githooks` 不存在，`core.hooksPath` 未设置，`.git/hooks` 无非 sample 脚本；无 `.nvmrc` / `.node-version`，无 `packageManager`。
- 在仓库根执行 `pnpm -v`（10.33.0）并尝试解析时会警告 `The "workspaces" field in package.json is not supported by pnpm`。仓库根 README 明确用 `npm install` / `npm test`，desktop profile 单独用 pnpm；这是两套上下文，不算 README 矛盾，但根目录没有 `pnpm-workspace.yaml`，不能用 pnpm 管理本仓 workspace。

### 2.2 `npm pack` 实际内容

| 包 | pack 文件数 / 压缩后 / 解包后 | tarball 内缺少的发布面文件 | tarball 导入 |
| --- | --- | --- | --- |
| `@local/workbench-core` | 8 / 5,410 B / 13,328 B | `m2.js`（**运行时必需**）；无 README / LICENSE | **失败**（REL-02） |
| `@local/dsh-workbench` | 26 / 169,958 B / 684,293 B | `workbench-core`（未声明依赖且不在包内）；无 README / LICENSE | **失败**（REL-03） |
| `@local/html-live-preview` | 5 / 11,183 B / 29,785 B | 无 README / LICENSE | 成功 |
| `@local/dsh-review-workbench` | 12 / 99,636 B / 406,860 B | 无 LICENSE（README 已包含） | 成功 |

tarball 实际文件列表的关键观察：

- `@local/workbench-core` 只含 `index.js`、`errors.js`、`receipt.js`、`revision.js`、`citation.js`、`prompt.js`、`store.js`、`package.json`；**没有 `m2.js`**。
- `@local/dsh-workbench` 发布 26 个文件，除生产入口/lib/资产外，还包含 `client.js`、`server.js`、`probe2/*`（6 个夹具）等 M1/探针/兼容路径文件；不包含任何校验脚本、README、LICENSE。是否保留探针资源是产品取舍，本次不据此判缺陷。
- `@local/dsh-review-workbench` 包含 `src/`（构建源）与 `review-assets/`（生成物）以及 README；包测试验证 `client.js` 已移除。该包 12 个文件中没有 LICENSE。
- `@local/html-live-preview` 含 `index.js`、`client.js`、`lib/server.js`、`cordis.patch.yml`、`package.json`；`files: ["lib/*.js"]` 实际覆盖了 `lib/server.js`，`exports["./lib/server"]` 可对应到包内文件。

### 2.3 构建与源/产物一致性

- **`dsh-review-workbench`：可复现，通过。** 将包复制到 `/tmp/audit-review-build.1DLhEU/pkg` 后执行 `node src/build.mjs`，对 3 个 `review-assets` 与仓库已提交版本计算 SHA-256，全部 MATCH：
  - `review.html`：`84b00b96b9c4a357aa42ce76836e162381a7fdce5791bf1316b99b8570f23725`
  - `review.css`：`c3d3da42ab8f903f5db36b05de0f1315010847fb012f1b1a13c457dec5f2cf0c`
  - `review-shell.js`：`294cbf4008724c28c7d2253183714863bfe707d1243649738912ddbcdc1ab822`
  - 源码函数 `renderReviewOutputs()` 只计算文本、不写盘，便于测试核对；`writeReviewOutputs()` 才写入。该设计与包的测试目标一致。
- **`dsh-workbench` / `html-live-preview`：没有“源→产物”构建步骤。** `client-m2.js`（2615 行）、`m2-assets/m3-shell.js`（2201 行）、`m1-assets/*`、`html-live-preview/client.js` 都是直接维护并随包发布的浏览器源；仓库脚本和 manifest 中没有生成它们的 build。它们不是“构建产物过期”，而是“手写/直接维护”的设计选择；代价是没有 bundle/minify/lint/自动生成检查，且默认门禁无法通过“重建后对比”验证它们与源码同步。
- `dsh-review-workbench` 的包级测试（`npm test --workspace=@local/dsh-review-workbench`，默认门禁最后一段）包含 26 项，覆盖协议、构建一致性、Host 资源边界；本次 `26 pass / 0 fail`。
- 未发现 `review-assets` 重复或过期；`client-m2.js` 与抽屉壳资源同源引用关系由脚本字符串检查与 26 项测试部分覆盖。

---

## 3. 测试体系与实际门禁

### 3.1 默认 `npm test` 构成

根 `package.json:11-12` 的顺序是：

1. `@local/html-live-preview`：`verify:route`、`verify:client`、`verify:host`；
2. `@local/dsh-workbench`：`verify-probe1/2/3`、`verify-m1-core/host/ui`、`verify-m2`、`verify-m2b-entry`、`verify-m6-writeback`、`verify-m6d`、`verify-m6h`（`packages/dsh-workbench/package.json:34`）；
3. `@local/dsh-review-workbench`：`node --test test/*.test.mjs`（26 项）。

实测结论：**退出码 0、12s、无失败标记**；但这不等于完整质量结论：

- 默认门禁的“真实浏览器”部分使用本机 headless Chrome（探针 2/3、M2a NF-1、M1 UI 等）；不是模型/GUI 端到端。没有 Chrome 时 `verify-probe3.mjs:371-380` 会失败退出；README 已在 `README.md:98` 说明 Chrome 依赖与 `CHROME_PATH`，因此这是已声明的外部环境约束，不是隐藏缺陷。
- 默认门禁没有 `verify-m3.mjs`、`verify-m4b-core.mjs`、`verify-m1-integration.mjs`；M3/M4a/M4b 只能通过根 `verify:m4a`（→ `verify-m3.mjs`）/`verify:m4b`（→ `verify-m4b-core.mjs && verify-m3.mjs`）单独跑（根 `package.json:14-15`，`packages/dsh-workbench/package.json:39-40`）。
- 默认门禁用假 Cordis `ctx`、假模块加载器、迷你 React harness、临时目录与 loopback HTTP；不加载真实 DSH Loader，也不调用真实宿主 Storage/Connection。这本身是合理的离线测试策略，README 也把真机测试放在单独 live 命令；问题在于文档有时把离线门禁与“共享案台集成验证”混写（REL-06）。
- 所有子套件完成后，默认门禁没有留下测试 Chrome 进程，也没有占用 39417。端口 45831 由正在运行的 DeepSeek 桌面进程监听；`verify-m2-live.mjs:19` 固定要求它空闲，所以该 legacy live 脚本在当前桌面运行时需要先退出 DSH；新一些的 live 脚本在临时副本中改端口。此约束不影响本次默认 `npm test`。

### 3.2 非默认门禁实测：`verify:m4b` 失败

`npm run verify:m4b` 是根脚本中真实存在的“M4b 验证”入口。实际结果：

- M4b 核心：`verify-m4b-core.mjs` **237 项断言通过**；
- 随后 `verify-m3.mjs` 在浏览器阶段等待“初始壳加载到 r1”30 秒后抛错，退出码 1；单跑 M3 同样失败（41s，仅前 2 项通过）。
- 这使 M4b 的浏览器/UI 部分完全没被验证（它卡在 M3 的第一步），也说明默认门禁不跑 M3/M4 是一个真实覆盖缺口，而不只是文档遗漏。

---

## 4. 详细发现

### REL-01 · P1 · 明确缺陷（测试门禁）

**标题：** `verify:m4b` / `verify:m4a` 的 M3 浏览器验收确定性超时；验证脚本与当前生产 DOM 脱节，且默认门禁不运行它。

**证据：**

- 命令与输出：`npm run verify:m4b` → 退出码 1、43s；先输出 `✅ M4b 核心验收通过（237 项断言）`，随后：
  ```text
  Error: 等待超时：M3：初始壳加载到 r1
      at waitFor (.../packages/dsh-workbench/verify-m3.mjs:27:39)
      at async .../packages/dsh-workbench/verify-m3.mjs:488:11
  ```
- 单独重跑 `VERBOSE=1 node packages/dsh-workbench/verify-m3.mjs` → 退出码 1、41s，只有 `M3：打开持久域` 与 `M3：初始成果已呈报并取得修订` 两项 ✅，同一超时。
- 外层状态在超时时已经正常：DEBUG 显示 `phase:"ready"`、`hasRoot:true`、`frameCount:1`，`iframeSrc` 已包含 `__wb_shell__/shell.html?rev=rv-...`；backend 的 `viewedRevision` 也已等于 r1。说明不是 Chrome 未启动或后端没建好，而是测试读取内层壳状态失败。
- 根因定位（高置信）：`verify-m3.mjs:329-357` 的 `shellSnapshotExpr` 在每次快照中直接访问：
  - `document.getElementById('selectionPrimaryLabel').textContent`（第 344 行）
  - `document.getElementById('launcherLabel').textContent`（第 350 行）
  - `document.getElementById('selectionBar').hidden`、`revisionNotice`、`revisionDetail`、`dockArtifactName` 等。
  当前 `packages/dsh-workbench/m2-assets/shell.html` 的 id 集合中**没有 `selectionPrimaryLabel` 与 `launcherLabel`**；生产文件 `m2-assets/m3-shell.js` 与 `client-m2.js` 中也没有创建这两个 id 的代码。`selectionPrimaryLabel` 为 null 时 `.textContent` 会抛 TypeError，异常经 `ifEval`（`verify-m3.mjs:313-320`）的 `catch { return null; }` 吞掉，`waitShell`（`verify-m3.mjs:359-363`）不断拿到 null，直到 30s 超时。异常被吞导致日志没有 TypeError 栈，因此这里标注为“高置信根因”而非直接捕获到的异常。
- 这不是偶发：`verify-m6h.mjs:405-411` 已经明确用 `hasNot` 断言 `id="launcherLabel"`、`id="dockLauncher"` 等被移除，`verify-m6h.mjs:402-404` 还断言了当前 `dock` 结构；M3 脚本却仍按旧版“案台折叠把手”UI 编写（例如 `verify-m3.mjs:499` 仍期待 `launcherLabel === '案台'`）。这证明是后续里程碑演进后旧验证脚本未同步，不是产品当前 DOM 缺失功能。
- 该脚本不在默认门禁：`packages/dsh-workbench/package.json:34` 的 `verify` 链没有 `verify-m3.mjs`；根 `package.json:14-15` 单独暴露 `verify:m4a` / `verify:m4b`。`verify:m4a`（包内 `package.json:39`）就是 `node verify-m3.mjs`；本次未单独重跑它，但同一脚本同一位点必然失败。
- 根 README 的“验证”段落（`README.md:86-90`）也没有把 M3/M4a/M4b 列入默认 `npm test` 构成；实际文档只把 M4 验收报告列为历史证据，没有说明当前 `verify:m4b` 已不可用。

**影响：**

- 一个已声明的 `npm run verify:m4b` 不能通过，M3 与 M4b 的浏览器级验证实际不可用；M4b 核心 237 项通过不能替代 UI 验证。
- 默认 `npm test` 仍是绿色，导致“只跑默认门禁”的开发者/发布者完全看不到这项失败；任何基于当前脚本的完整回归声明都不成立。
- 后续若基于 M3/M4b 验收证据宣称版本历史/版本线已回归，证据链是断裂的。

**修复建议：**

1. 按当前生产壳契约重写 M3 验证：从 `m2-assets/shell.html` 的当前 id（如 `artifactTrigger`、`dock`、`dockArtifactName`、`selectionBar` 等）出发，移除已不存在的 `launcherLabel` / `selectionPrimaryLabel` / `dockLauncher` 等旧断言；如果 M3 已经由 M6h 交互测试取代，则明确归档 M3 脚本，并新增至少一个真实 Chrome 的 M3/M4 回归套件，而不是让旧脚本保持“可运行”假象。
2. 快照表达式对可选 DOM 使用防御式取值（例如 `el ? el.textContent : null`）只能改善诊断，不能替代语义更新；同时不要让 `ifEval` 把所有异常静默吞成 null，至少在 `VERBOSE` 或超时信息中打印最后一次异常。
3. 修绿后将 M3/M4b 验证纳入默认门禁或单独的 `verify:full`，并在 README 中写明哪个命令覆盖哪些里程碑。
4. 为超时失败输出最后一次 `shellState`/backend 快照和具体缺失 id，缩短故障定位时间。

**复核方式：**

```bash
cd dsh-side-workbench
npm run verify:m4b        # 期望退出 0：M4b 核心 237 项 + M3 浏览器全流程
npm run verify:m4a        # 期望退出 0
npm test                  # 若已纳入默认门禁，M3/M4 断言也应出现在输出中
```

---

### REL-02 · P1 · 明确缺陷（打包）

**标题：** `@local/workbench-core` 的 `files` 白名单漏掉 `m2.js`，其 npm tarball 无法导入。

**证据：**

- `packages/workbench-core/index.js:9`：`export * from './m2.js';`；但 `packages/workbench-core/package.json:11-19` 的 `files` 只有 `index.js`、`errors.js`、`receipt.js`、`revision.js`、`citation.js`、`prompt.js`、`store.js`，没有 `m2.js`。
- `npm pack --dry-run --json` 结果：该包 8 个文件，列表为 `citation.js`, `errors.js`, `index.js`, `package.json`, `prompt.js`, `receipt.js`, `revision.js`, `store.js`；确实无 `m2.js`。
- 打包到 `/tmp`、解包后导入：
  ```text
  IMPORT_FAIL: ERR_MODULE_NOT_FOUND Cannot find module '/private/tmp/audit-pack-51a452a/core/x/package/m2.js'
    imported from /private/tmp/audit-pack-51a452a/core/x/package/index.js
  ```
- 在仓库源码中直接导入成功，是因为源码目录里 `m2.js` 存在；这正是“本地 link 能跑、tarball 安装坏”的差异来源。

**影响：**

- 任何从 npm pack / publish 产物安装的消费者（包括把 `@local/dsh-workbench` 作为 tarball 安装时的真实路径）执行 `import('@local/workbench-core')` 都会立即失败；`@local/dsh-workbench` 的 tarball 导入也在 `m2-manager.js` 处失败（REL-03），两处叠加使 workbench 分发完全不可用。
- 官方打包教程要求发布前构建/交付的代码在 tarball 内完整可运行；当前 `npm pack` 成功但导入失败，现有测试没有覆盖“安装产物导入”。
- 当前桌面 profile 以 `link:` 指向仓库，源码文件齐全，因此本地路径暂不受影响；这是问题未在日常使用暴露的原因。

**修复建议：**

- 把 `"m2.js"` 加入 `workbench-core` 的 `files`。
- 增加一个最小发布门禁：分别对每个包 `npm pack` 到临时目录、解包、`import()` 每个 `exports` 入口；workbench 侧还需要在临时目录按依赖安装后导入。
- 发布时按新版本重新打包并验证；如果继续维持 `private:true`，应在 README 明确“当前不支持 tarball 安装，故障仅影响发布路径”，而不是等到发布前才发现。

**复核方式：**

```bash
cd packages/workbench-core
npm pack --pack-destination /tmp/wc-pack
mkdir -p /tmp/wc-x && tar -xzf /tmp/wc-pack/*.tgz -C /tmp/wc-x
node --input-type=module -e "import('file:///tmp/wc-x/package/index.js').then(m=>console.log('OK', Object.keys(m).length))"
# 期望：OK，且 npm pack --dry-run 列表包含 m2.js
```

---

### REL-03 · P1 · 明确缺陷（打包 + 跨包依赖）

**标题：** `@local/dsh-workbench` 用相对路径导入 `workbench-core`，且没有声明依赖；tarball 导入失败。

**证据：**

- `packages/dsh-workbench/index.js:19`：`import { ERROR_CODES, WorkbenchError } from '../workbench-core/index.js';`
- `packages/dsh-workbench/lib/m2-manager.js:12`、`packages/dsh-workbench/lib/workbench-manager.js:10`：`from '../../workbench-core/index.js'`；
- `packages/dsh-workbench/index-m1.js:24`：`from '../workbench-core/index.js'`。
- `packages/dsh-workbench/package.json` 只有 `name/version/private/license/description/type/exports/files/dsh/scripts`，**没有** `dependencies` / `peerDependencies` / `devDependencies`；`files` 也不包含 `workbench-core`（它是独立 workspace）。
- `/tmp` 打包解包后导入：
  ```text
  IMPORT_FAIL: ERR_MODULE_NOT_FOUND
    Cannot find module '/private/tmp/audit-pack-51a452a/wb/x/workbench-core/index.js'
    imported from /private/tmp/audit-pack-51a452a/wb/x/package/lib/m2-manager.js
  ```
- 对照：`@local/dsh-review-workbench` 与 `@local/html-live-preview` 的 tarball 导入成功；失败只发生在依赖路径不成立的 workbench。
- 当前本地 `link:` 安装（desktop profile 指向仓库 `packages/dsh-workbench`）之所以能工作，是因为实际文件系统里 `packages/workbench-core` 与 `packages/dsh-workbench` 是兄弟目录；这是源码目录布局的偶然结果，不是 Node 包解析的依赖保证。pnpm 的严格布局或把 tarball 安装到临时目录时不会自动提供这个兄弟目录。

**影响：**

- `@local/dsh-workbench` 无法作为独立 npm 包安装；发布顺序上即便先发布 core，workbench 也没有声明依赖，包管理器不会拉取它，pnpm/离线安装尤其会缺包。
- 相对路径跨包还绕过 `exports` 与版本解析，未来 core 的入口/版本变更不会通过依赖图传递；`dsh plugin add` 支持的 tarball/git/npm 分发路径当前都不可用。
- `@local/dsh-review-workbench` 与 `@local/dsh-workbench` 之间虽然通过进程级服务边界通信（设计上可接受），workbench 与 core 之间却是硬编码文件路径，属于明确的打包缺陷。

**修复建议：**

1. 在构成“同进程 + 同源”关系的 review 包文档基础上，把 workbench 与 core 的关系改为标准包依赖：`dsh-workbench` 的 `dependencies` 声明 `@local/workbench-core`（本仓 workspace 内使用版本范围，发布时确保 core 先进入同一 registry/打包集合）；同时确保 core 的 `m2.js` 已进入 tarball（REL-02）。
2. 把 4 处相对路径改为 `@local/workbench-core`（或至少把 `m2.js` 作为 `workbench-core` 的公开导出并在 workbench 中走包名解析）；保留 `exports` 的公开 API 边界。
3. 增加 tarball 安装烟测：在临时目录 `npm install @local/workbench-core@file:... @local/dsh-workbench@file:...`，再执行 `import('@local/dsh-workbench')`；同时断言未安装 core 时包管理器会因依赖缺失给出明确错误，而不是运行时 `ERR_MODULE_NOT_FOUND`。
4. 如果产品定位只是本地 `link:` 使用，建议在 README 明确“不支持 tarball/npm 安装”，并把 `private:true` 与发布限制写清楚，避免把 `npm pack` 成功误当作可分发。

**复核方式：**

```bash
# 在临时目录，分别解包/安装两个 tarball 后：
node --input-type=module -e "import('@local/dsh-workbench').then(m=>console.log('OK', Object.keys(m)))"
# 期望：解析到 workbench-core 成功，不再出现 ../workbench-core 路径错误
```

---

### REL-04 · P1 · 明确缺陷（测试隔离 / 证据可信度）

**标题：** 默认 `npm test` 会覆盖 6 个已跟踪 PNG 证据文件，测试通过但污染工作树。

**证据：**

- `packages/dsh-workbench/verify-probe2.mjs:22`：`const EVIDENCE = join(REPO, 'docs', 'evidence');`
- `verify-probe2.mjs:343-346`：`screenshot(name)` 拼出 `join(EVIDENCE, name)` 并 `mkdir`；调用点包括 `:366`（`probe2-element-480.png`）、`:451`（`probe2-text-480.png`）、`:477`（`probe2-text-380.png`）。
- `verify-probe3.mjs:385`：`const evidenceDir = fileURLToPath(new URL('../../docs/evidence/', import.meta.url));`；`:557-559` 写入截图；调用点 `:632`（`probe3-before-1280.png`）、`:710`（`probe3-inserted-1280.png`）、`:870`（`probe3-text-inserted-1280.png`）。
- 实际运行 `npm test`（退出码 0，12s）后 `git status --short` 显示：
  ```text
   M docs/evidence/probe2-element-480.png
   M docs/evidence/probe2-text-380.png
   M docs/evidence/probe2-text-480.png
   M docs/evidence/probe3-before-1280.png
   M docs/evidence/probe3-inserted-1280.png
   M docs/evidence/probe3-text-inserted-1280.png
  ```
  `git diff --stat` 显示 6 个二进制文件均发生变化（例如 `probe2-element-480.png` 149764 → 149816 bytes，`probe3-text-inserted-1280.png` 322581 → 322283 bytes）；已用 `git checkout --` 恢复。
- 对照好实践：`verify-m3.mjs:810-815` 的截图写入受 `M4B_SHOTS_DIR` 环境变量控制，未设置时不写；说明仓库已有“显式开启才写证据”的模式，只是 probe2/3 没有采用。

**影响：**

- 每跑一次默认门禁，工作树都会变脏；“测试通过”与“工作树干净”不能同时成立，无法用作干净 CI/发布前检查。
- 被改写的恰好是已提交、被 README/验收报告引用的视觉证据文件；测试可能把真实回归导致的截图差异“顺手”写进证据，掩盖证据与旧交付的一致性，也会制造无意义的二进制 diff。
- 对只读审查/发布验收流程（如本次审查）会造成额外恢复操作；若不恢复，可能误提交证据变更。

**修复建议：**

- 默认把截图写到 `mkdtemp` 临时目录（或环境变量指定目录）；只有当 `WRITE_EVIDENCE=1` / `npm run evidence:refresh` 时才写入 `docs/evidence`。
- 在 CI 中增加“运行门禁前后 `git status --porcelain` 为空”的检查，或使用独立临时工作树运行。
- 如果截图内容本来用于回归对比，应在临时目录中与仓库基线比较并报告差异，而不是无条件覆盖基线。

**复核方式：**

```bash
cd dsh-side-workbench
git status --porcelain=v1   # 运行前应为空
npm test
git status --porcelain=v1   # 期望仍为空（不再出现 6 个 PNG 的 M）
```

---

### REL-05 · P2 · 明确缺陷（文档与实测计数不一致）

**标题：** M6h 门禁数量在 README / CHANGELOG / 包 README 多处写 448 项，实际脚本与仓库内证据为 579 项。

**证据：**

- `README.md:86`：“M6h 当前交互门禁（448 项）”。
- `README.md:88`：“当前共享案台门禁是 `npm run verify:m6h`（448 项）”。
- `README.md:90`：“离线门禁是 `npm run verify:m6h`（448 项）”。
- `CHANGELOG.md:9`：“`npm run verify:m6h` **448 项**通过”。
- `packages/dsh-review-workbench/README.md:72`：“`npm run verify:m6h` # 仓库根：运行当前共享案台门禁（448 项）”。
- 仓库自带日志 `docs/evidence/m6h-anchor-stack/npm-test.log:585` 写的是 `M6h 门禁：579 项断言全部通过。`；本次实际运行 `npm test` 的同位输出也是 579，`VERBOSE=1` 逐项计数为 579，脚本自身汇总为 579。
- 448 与 579 差异不是“统计口径”差异：`verify-m6h.mjs` 的 `passed` 在唯一 `ok()` 内自增（`verify-m6h.mjs:15-23`），本次 `npm test` 输出唯一汇总行即 579。

**影响：**

- 文档、变更日志、包 README 与仓库内证据互相矛盾；审阅者无法仅凭 README 判断当前门禁规模，也无法判断 448 → 579 是新增断言、历史别称还是误写。
- 对发布说明/验收报告的“精确计数”可信度造成伤害；若后续有人按 448 项判断覆盖是否退化，会得到错误结论。
- 属于可直接修复、应在合并前处理的文档缺陷。

**修复建议：**

- 统一更新为实测值 579（并注明对应 commit/日期，例如 `51a452a`），同时更新根 README 三处、CHANGELOG 顶部相关条目、review 包 README。
- 最好让文档只引用“当前门禁输出”或由脚本生成计数；至少在 CI 中加一条 `grep -n '448' README.md CHANGELOG.md packages/*/README.md` 的提醒/校验，避免后续再次漂移。
- 旧里程碑报告中的 448 是历史快照，可按需保留，但要明确标注“历史值”，避免与当前值混用。

**复核方式：**

```bash
npm test                 # 期望当前输出 579，文档同步为 579
grep -RInE "448 项|（448" README.md CHANGELOG.md packages/dsh-review-workbench/README.md
# 修复后应无当前口径的 448 引用；历史快照需带“历史”说明
```

---

### REL-06 · P2 · 风险（测试质量与文档表述）

**标题：** M6h 门禁绝大多数是对源码字符串/区间的内省，真实 M6h 行为验证只在非默认 live 脚本；文档将其表述为“共享案台集成验证”偏高。

**证据：**

- `verify-m6h.mjs` 文件头 `:1-3` 自述：“只做有边界的源码/产物内省；真实输入框替换、跨帧视觉与浅深主题仍需在 DSH 桌面复验。”
- 断言工具：`has()`（`:24-28`）对每个 needle 调 `ok(source.includes(needle))`；`hasNot()`（`:29-33`）同样只是取反；`between()`（`:34-39`）只定位两个字符串之间的区间（“可定位代码段”）。三者合计 568 项，占 579 项的 **98.1%**（538 项 `含/不得含` + 30 项定位）。
- 剩余 11 项包括：2 项提交产物与重建一致性、若干折行/协议纯函数检查、消息文本检查、模式组检查、`drawer-only` 检查；其中有些仍依赖源码/字符串（如“构建产物包含 M6h 的批注栏索引逻辑”），真正执行真实 DOM 的 M6h 行为断言很少或没有。`verify-m6h.mjs` 也并未启动 Chrome 或模块加载器（文件头自述、脚本无 Chrome 启动逻辑）。
- 包 README 第 76 行却把“共享案台集成（唯一画布、两态批注、常驻右栏、联动双窗/索引聚焦……）”归为由 `packages/dsh-workbench/verify-m6h.mjs` 验证。这超出了脚本的实际能力。
- 默认门禁中确实有真实 Chrome 的旧套件（M2a/M6d 等），因此不能推断“整个仓库没有真实浏览器测试”；但 M6h 新增交互的真实 DOM 行为验证在非默认的 `verify:m6h:live` / 锚点栈 live 中；这两个本次均未运行（见未覆盖边界）。
- 当前 M3 脚本本应补足 M3/M4 的真实 Chrome 路径，但它卡在第一步（REL-01），并无法验证 M4b UI。

**影响：**

- 仅看 `npm test` 的 579 项计数，会高估 M6h 交互的真实回归保障；字符串存在并不保证事件处理、布局、跨帧坐标、焦点/滚动行为仍正确。
- 文档的表述可能让后续维护者删除或绕过真实 live 验证，以为默认门禁已覆盖。
- 这是风险/表述问题，不是要求删除源码内省：源码内省对结构不变量、防止旧 DOM/旧文案回退有成本低的价值，问题在于把它当作行为级验证。

**修复建议：**

- 在默认门禁中增加 M6h 的真实 Chrome 集成套件（可复用 `verify-m2b-entry`/`verify-m3` 的 harness 和临时端口模式），至少覆盖：M6h 常驻右栏、索引聚焦切换、跨帧连线、锚点落位、窄宽堆叠、输入框更新/冻结；保留源码内省作为补充。
- 如果短期无法纳入默认门禁，请在 README 明确区分“结构门禁（verify:m6h）”与“行为门禁（verify:m6h:live）”，不要用“验证共享案台集成”描述前者；在最终审查/发布清单中强制跑一次 live。
- 做一次变异测试以验证门禁有效性：例如仅修改 `client-m2.js` 中某个事件处理逻辑但保留相关字符串，确认默认 M6h 门禁是否会漏检；修复后应能捕获。

**复核方式：**

```bash
# 在临时副本中故意改坏一个 M6h 行为但不动相关源码字符串，再跑：
npm test                 # 修复后期望失败；当前预计仍通过（漏检）
VERBOSE=1 node packages/dsh-workbench/verify-m6h.mjs | grep -c '✅'   # 参考 579
```

---

### REL-07 · P2 · 风险（宿主/Node 兼容性元数据缺失）

**标题：** 所有包都没有 `engines.dsh`（也没有 `engines.node` 或 DSH peer 依赖），官方安装/启动兼容性检查没有可用的元数据。

**证据：**

- 通过 Node 解析 5 个 `package.json`：`engines`、`dependencies`、`devDependencies`、`peerDependencies`、`optionalDependencies`、`packageManager` 均为 `null`（根与 4 个 workspace）。
- 官方发布规范（`/tmp/dsh-docs/develop__basic__publish.txt`）：组合包应“使用 engines.dsh SemVer 范围声明组合包支持的 DSH 版本”；安装和 profile 启动会拒绝当前 DSH 不满足该范围的组合包；没有 `engines.dsh` 时改为检查其 `@deepseek-ai/dsh*` peer 依赖范围。
- 本仓的 3 个插件包既没有 `engines.dsh`，也没有 `@deepseek-ai/dsh*` peer 依赖（它们不直接 import DSH 包，因此缺 peer 声明本身可接受），结果是**没有任何范围可检查**：任意 DSH 版本都会被接受。
- 仓库兼容性文档 `docs/compatibility.md:8-13` 只记录已验证环境（DSH `0.3.0-rc.4`、Node `v24.14.1` 等），并在 `:57` 明确“Windows / Linux、其他 DSH 版本、其他 Node 版本：未测”；`packages/dsh-review-workbench/README.md:7` 也只说“已验证环境为 macOS、DSH Desktop、Node.js 24”。
- 官方插件索引还会读取版本的 `engines.dsh` 做兼容性筛选（`/tmp/dsh-docs/guide__plugin-market.txt`）；当前没有该字段，插件索引侧只能视为“任意版本”。

**影响：**

- 不支持当前宿主版本的安装不会被安装器/启动器拒绝，问题可能延后到 `apply` 或运行时才暴露；用户与维护者缺少机器可读的兼容性边界。
- M6h 及之前实现依赖较新的宿主行为（例如 `extraShellAssets` 跨包服务、Web 客户端模块加载等）；如果宿主 API 演进，安装侧不会给出早期、清晰的失败信号。
- 没有 Node 版本约束时，`structuredClone`、`node:test`、现代 ESM 等特性在旧 Node 上会以运行时/测试错误出现，而非安装时提示。

**修复建议：**

- 根据实际支持策略为三个组合包（workbench、html-live-preview、review）添加 `engines.dsh`，至少覆盖已验证的 DSH `0.3.0-rc.4`；如果只支持特定区间，写出明确上下界。Node 版本也建议声明在根或各包的 `engines.node`（仅在验证过的版本上给范围，不要凭空保证未测版本）。
- 如未来直接导入 `@deepseek-ai/dsh*` 运行时值，按官方要求同时声明 `peerDependencies` 与 `devDependencies`；当前不导入则不需要为此添加无意义 peer。
- 增加“兼容性负向测试”：用不满足范围的假 DSH 版本验证安装/启动拒绝；更新 `docs/compatibility.md` 的受支持范围说明。

**复核方式：**

```bash
node -e 'for (const f of ["packages/dsh-workbench/package.json","packages/html-live-preview/package.json","packages/dsh-review-workbench/package.json"]) console.log(f, require("./"+f).engines)'
# 修复后应输出 engines.dsh（以及可选 engines.node）；再用官方安装/Launcher 对照范围检查
```

---

### REL-08 · P2 · 风险 / 待确认（发布定位、安装说明与 CI/发布流程）

**标题：** 当前是“全部 private + 本地 link”的形态；没有覆盖全部插件的一份安装说明，也没有发布/打包/CI 流程；按官方插件索引规则当前无法被收录。

**证据：**

- 4 个 workspace 均 `private:true`；`git tag` 无输出；无 `.github` / `.gitlab` / CI 配置；`core.hooksPath` 未设置；无 `packageManager` 字段；本次未使用网络发布。
- 根 README 的“作为 DSH desktop 插件链接”一节（`README.md:100-109`）只说明如何把 `@local/html-live-preview` 的 `link:` 改到本仓，并只给 desktop profile 的 pnpm 更新命令；没有同一节说明还需链接 `@local/dsh-workbench` 与 `@local/dsh-review-workbench`。
- `packages/dsh-review-workbench/README.md:22-49` 单独给出了 workbench + review 两个包的 `dependencies`/`bundles` 片段与 pnpm 命令；该 README 是唯一覆盖共享案台的安装说明。`workbench-core`、`dsh-workbench`、`html-live-preview` 都没有自己的 README。
- 没有 tarball 安装说明，也没有 `npm pack` / `dsh plugin add <tarball>` 的验收步骤；根 `package.json` 没有 `pack`/`publish` 脚本。
- 官方插件索引规则（`/tmp/dsh-docs/guide__plugin-market.txt`）：npm 版本只列出“未弃用、未设为私有且声明了 `dsh.bundle`”的包；Git 仓库则查找默认分支上未设置 `"private": true` 的组合包。本仓 4 个包全部私有，因此按该生成器规则无法进入插件索引（本地 link 安装另说）。
- 官方打包/安装教程（`/tmp/dsh-docs/develop__basic__publish.txt`）描述了 `dsh plugin add` 支持 npm、git、tarball，并建议发布/交付预构建代码；当前仓库没有对应的发布说明与门禁。

**影响：**

- 新维护者若只读根 README 的安装节，会只链接 `html-live-preview`，缺共享案台两个包；按 review README 操作虽能装，但说明分散、发现成本高。
- 没有 CI/发布检查，REL-01（失败门禁）、REL-02/03（tarball 导入失败）、REL-04（测试改工作树）都没有自动拦住；靠人工运行文档命令很容易漏。
- 当前 `private:true` 与“不能发布”的事实本身可能是有意为之（README 明确说本地 link）；若如此，应在发布质量口径中明确“非发布产品”，否则按官方插件索引/分发的标准就是不满足。此项属于需要产品/维护方确认的定位风险，而不是擅自要求解除 private。

**修复建议：**

- 先确认发布模型：
  - **本地使用**：在根 README 给一份完整、唯一的安装节，覆盖 `html-live-preview`、`dsh-workbench`、`dsh-review-workbench`（含依赖顺序、bundles 顺序、重启、回滚），并把“不支持 tarball/npm 发布”的现状与原因写明；同时修复 REL-02/03 或明确仅由 link 使用。
  - **对外发布**：再评估解除 `private`、补 `engines.dsh`（REL-07）、各包 README/LICENSE（REL-09）、补 tag/版本策略，并接入 CI 与发布门禁。
- 增加最小 CI（即使本地项目也建议 pre-push/定时任务）：`npm ci`、`npm test`、`npm run verify:m4b`（修绿后）、`npm pack` 烟测、工作树清洁检查；CI 至少跑在已记录的 macOS + Node 24 环境，其他平台另行标注未验证。
- 如果继续使用 pnpm 管理 profile，保持 profile 侧独立文档；仓库根使用 npm，减少工具混用。

**复核方式：**

- 从干净 clone 按一份 README 走通全部三个插件的 link 安装；再用临时 `DSH_HOME` 验证启动日志无缺包。
- 若对外发布：按官方 plugin-market 生成器的条件检查（非 private、dsh.bundle、engines.dsh）；本地 tarball 安装后再导入成功。

---

### REL-09 · P3 · 明确缺陷（包元数据 / 许可证分发）

**标题：** 发布 tarball 内均无 `LICENSE`，3 个包无 README，且无 repository/author 元数据；与 `license: "MIT"` 的声明不完整匹配。

**证据：**

- 4 个包的 `npm pack` 文件列表中均没有 `LICENSE`；只有 `@local/dsh-review-workbench` 的列表中包含 `README.md`（其余 3 个无 README）。
- 4 个包的 `package.json` 都声明 `"license": "MIT"`；根目录有 `LICENSE`（`README.md:118-120` 链接）。由于 `LICENSE` 不在各 workspace 目录内且 `files` 未包含，`npm pack` 不会带入包级 tarball。
- 5 个包的 `package.json` 均无 `repository`、`author`、`homepage` 字段。
- 官方发布教程显示组合包可以带 `files` 与 `main`；`npm pack` 会按包目录内容收集。MIT 文本要求随副本附带版权与许可声明，当前分发包没有附带。

**影响：**

- 即便修复 REL-02/03 后开始分发，使用者从 tarball 或 registry 安装时拿不到许可证文本，合规信息不完整；README 缺失降低可发现性与使用说明完整性。
- 缺少 repository/author/homepage 使插件索引/NPM 页面无法给出源码与作者出处（官方插件索引可从包元信息展示这些字段）。

**修复建议：**

- 在每个 workspace 包目录放入 `LICENSE`（或随 `files` 显式包含），并确保 `npm pack` 列表出现；为 3 个无 README 的包补最小 README（用途、安装、验证命令、支持范围、已知边界）。
- 视发布需要补 `repository`（含 directory）、`author`、`homepage`；如果仅本地使用可降低优先级，但 `LICENSE` 应补。

**复核方式：**

```bash
for p in workbench-core dsh-workbench html-live-preview dsh-review-workbench; do
  (cd packages/$p && npm pack --dry-run --json) | node -e '...检查 files 是否含 LICENSE/README...'
done
```

---

### REL-10 · P3 · 明确缺陷（维护性 / 过期文件）

**标题：** 若干历史 verify 文件已不被任何脚本引用，workbench 包描述仍停留在 M2a。

**证据：**

- `packages/dsh-workbench/verify-m6f.mjs`、`verify-m6g.mjs`、`verify-m2-live.mjs` 存在；在根/包 `package.json` 的 scripts 与根 README 中检索不到对它们的引用；当前 `verify:m6f`/`verify:m6g` 实际映射到 `verify-m6h.mjs`（`packages/dsh-workbench/package.json:37-44`），而不是这两个文件。文档中的旧里程碑报告可能仍提及它们，因此这里只断言“未接入当前脚本/入口”。
- `packages/dsh-workbench/package.json:6` 的 description 仍是“共享案台 M2a：持久多成果、恢复与过期、稳定 origin 的只读成果服务”，与当前 M6h 实际范围明显滞后。
- 根 README 的版本/状态说明（`README.md:5-7`）以历史里程碑叙述为主，虽大体标注了日期与后续交付，但目录树（`README.md:33-40`）未列出不再使用的 verify 文件，容易让维护者以为它们仍是活动门禁；这是低风险卫生问题。
- `pnpm` 在仓库根不能管理 workspace（警告 `workspaces` 字段不支持），没有 `pnpm-workspace.yaml`；README 使用 npm 运行本仓，因此这是使用约定未显式化的边界，而不是当前失败。

**影响：**

- 旧 verify 文件与旧描述增加维护者误判成本；有人可能运行历史脚本得到过时失败/通过，或误以为 `verify:m6f` 仍运行 `verify-m6f.mjs`。
- 对发布质量本身影响低，但会掩盖真实活动门禁集合（REL-01 的 M3 脚本就是“没有被默认门禁调用”的先例）。

**修复建议：**

- 删除未接入的历史 verify 文件，或移到 `docs/evidence/` 的明确归档目录并加一行 `ARCHIVED` 说明；README 与 `package.json` 只保留活动入口。
- 更新 workbench 包 description 为当前职责；在 README 根目录说明中标注“仓库使用 npm；profile 单独使用 pnpm”。
- 可加一个简单脚本检查 package scripts 与 verify 文件的一致性。

**复核方式：**

```bash
cd dsh-side-workbench
node -e 'const p=require("./packages/dsh-workbench/package.json"); console.log(p.description)'
# 列出 packages/dsh-workbench/verify-*.mjs 与 scripts 引用，期望无孤立文件
```

---

## 5. 设计取舍、已验证的正面项与未覆盖边界

### 5.1 合理的取舍（不列为缺陷）

- **`private:true` + 本地 `link:`**：当前 README 与 profile 以本地链接为主；因此 REL-02/03 的分发故障**不影响当前桌面 link 使用**。若明确不对外发布，这可以是明确的设计选择，但需要把“不支持发布/tarball”写清楚（REL-08）。
- **`dsh-review-workbench` 不发布客户端**：包 README 与 manifest 一致（无 `dsh.client`、无 `client.js`）；同源壳资源通过进程内 `extraShellAssets` 服务边界注入，客户端与状态归 workbench。这符合官方“功能插件不运行时导入另一个功能插件值、用注入的 Cordis service”的设计方向；本次未发现该边界的清单违例。
- **手写浏览器模块 + 提交生成资源**：`client-m2.js`、`m2-assets` 直接维护：`review-assets` 有明确构建源但 `m2-assets` 没有构建步骤。前者是可复现构建；后者是源码即产物。两者不是同一种“源/产物脱节”，但需要接受没有自动 bundle/lint 的维护成本。
- **离线门禁依赖本机 Chrome**：README 明确 `CHROME_PATH` 与依赖；默认 `npm test` 需要可启动 headless Chrome。不是隐藏依赖，风险在于 CI 环境需要预装 Chrome。
- **live 脚本使用固定端口**：`verify-m2-live.mjs:19` 要求 45831 空闲；在桌面 DSH 正在运行时需要退出应用或使用更新的临时端口 live 脚本。当前 45831 确实被 DeepSeek 进程占用；本次默认门禁不受影响，未运行任何 live（见下）。

### 5.2 已验证的正面项

- 默认 `npm test` 退出码 0，12s，无失败标记；覆盖的子套件数量见第 1 节。
- `@local/dsh-review-workbench` 的生成物可复现（3/3 SHA-256 MATCH），且评审包 26 项通过；`review-assets` 与源一致。
- `@local/html-live-preview` 与 `@local/dsh-review-workbench` 的 tarball 导入成功；两个客户端入口都通过 `exports["./client"]` 指向包内文件，`dsh.client` 声明存在。
- 零第三方运行时依赖；`package-lock.json`（lockfileVersion 3）只有 workspace link 与 4 个 workspace 条目；`npm ls --all` 无外部包。
- 默认门禁结束后未残留测试 Chrome 或 39417 监听；证据修改已恢复；审查结束时只有未跟踪的 `docs/audit-20261227/` 目录（包含本报告）。
- `verify-m6h` 的 579 项实际全部通过；M4b 核心 237 项通过；M2a/M2b/M6 Host/M6d/评审包等默认子套件全部通过。

### 5.3 未运行 / 未覆盖边界（诚实声明）

本次**没有运行**以下项目，因此不能据此宣称它们通过或失败：

- `npm run verify:m6h:live`（M6h 隔离 DSH + headless Chrome live，README 称 19 项）；
- `docs/evidence/m6h-anchor-stack/verify-live.mjs`（锚点栈 live，README 称 10 项）；
- `npm run verify:m2b-live`（真实启动隔离 DSH 的 live，历史 34/34）；
- `verify-m2-live.mjs`（固定端口 45831 的旧 live；当前 DeepSeek 已占用 45831）；
- `node packages/dsh-workbench/verify-m1-integration.mjs`（README 历史 398/398，未重跑）；
- `npm publish` / 真实 npm registry 安装 / 真实 `dsh plugin add` 的 tarball 或 git 安装；
- `npm ci` 干净环境重建（本次仅验证现有 `node_modules` 上 `npm test` 和 lockfile 内容；未删除现有安装）；
- Windows / Linux、其他 Node 版本、其他 DSH 版本、真实桌面 GUI 内的模型/回执闭环；
- 未做代码覆盖率统计（本审查未运行 coverage 工具，不能给出覆盖率百分比）。

本次没有逐行审查全部生产代码（重点在测试/构建/发布质量）：`client-m2.js`（2615 行）、`m2-assets/m3-shell.js`（2201 行）、`src/review-shell-core.js`（839 行）、`src/view.js`（1583 行）、`m2-manager.js` / `m2-server.js` / `review` 的完整实现等只读取了与包清单、构建、门禁、DOM 契约相关的片段；功能正确性、安全边界、性能请以 02/03/05 号审查报告为准。

---

## 6. 已读文件与查阅材料

### 6.1 仓库文件（主要读取/检索）

- 根：`package.json`、`package-lock.json`、`README.md`（重点 1–128 行）、`CHANGELOG.md`（1–14 行）、`.gitignore`、`LICENSE`（存在性、README 引用）、`docs/compatibility.md`（环境与 smoke 段）、`docs/evidence/m6h-anchor-stack/npm-test.log`（结论行）。
- 4 个 workspace 的 `package.json` 全文；`packages/workbench-core/index.js`（1–16 行）；`packages/dsh-review-workbench/README.md`；`packages/dsh-review-workbench/src/build.mjs`（`renderReviewOutputs` / `writeReviewOutputs` 相关部分）；`packages/dsh-review-workbench/test`（通过 `node --test` 运行并看结果，未逐行读全部测试）。
- `packages/dsh-workbench/index.js`、`index-m1.js`、`lib/m2-manager.js`、`lib/workbench-manager.js` 的导入与核心路径定位；`packages/dsh-workbench/m2-assets/shell.html` 的 id 集合与相关生产脚本 `m2-assets/m3-shell.js`、`client-m2.js` 中的 DOM 引用检索。
- 测试/验证脚本：`verify-m6h.mjs`（1–45、396–416 及断言分类统计）、`verify-m3.mjs`（60–172、276–364、474–500、810 附近的代码）、`verify-probe2.mjs`（22、25–40、343–366、451、477 附近）、`verify-probe3.mjs`（370–390、557–559、632、710、870 附近）、`verify-host.mjs`（23–25）、`verify-m2-live.mjs`（19）；`verify-m4b-core.mjs` 只运行看结果、未逐行读；根与包 scripts 均已核对。
- 生成日志（`/tmp`）：`audit-npm-test.log`、`audit-m6h-verbose.log`、`audit-verify-m4b.log`、`audit-verify-m3-run2.log`、四个 `audit-pack-*.json`、`audit-review-build.1DLhEU` 临时重建目录（仅证据，不是仓库交付）。

### 6.2 官方规范（`/tmp/dsh-docs`，按相关段落查阅）

- `develop__basic__publish.txt`：bundle manifest、`engines.dsh`、peer/dev 依赖、tarball/git/npm 安装方式与预构建交付。
- `develop__basic.txt`、`develop__framework.txt`：插件生命周期、`inject` 与资源释放语义（用于确认“功能包通过服务协作”的方向）。
- `guide__plugin-market.txt`：npm/Git 收录条件（非 private、dsh.bundle）、`engines.dsh` 对插件索引的作用。
- `reference__subsystems__client-modules.txt`：`dsh.client`（`platform`、`inject`、`immediately`）与 `exports["./client"]` 的包发现/加载要求。
- `reference__subsystems__web-client.txt`：客户端分层、功能插件包边界与通过 Cordis service 协作的要求。

### 6.3 本次未覆盖边界（再次汇总）

- 真实 DSH 宿主/GUI 的 live 组合测试（M6h live、M2b live、锚点栈 live、M1 integration）、其他操作系统与版本、真实模型回合；这些是发布前必须人工/CI 补跑的项目。
- tarball 真实安装进 profile/DSH 的端到端加载（本次仅做 Node 模块导入与 pack 检查；导入失败本身已足以阻断分发）。
- 本报告不替代功能/安全/性能审查，不声称已完成这些维度的逐行代码审计。
