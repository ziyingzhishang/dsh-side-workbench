# R0-1 基线冻结（HEAD 51a452a）

> 状态：**已完成**（仅在隔离副本中复跑；主工作区未修改任何已跟踪文件）  
> 执行时间：2026-12-27 21:17:34 – 21:21:18（Asia/Shanghai，UTC+08:00）  
> 主工作区：`/Users/xudong/Documents/deepseek-harness/dsh-side-workbench`  
> 隔离副本：`/tmp/dsh-side-workbench-r0-1-51a452a`（真实路径 `/private/tmp/dsh-side-workbench-r0-1-51a452a`）  
> 说明：本轮只记录观察，**不修复、不改生产代码、不运行 live/真机测试、不接触 DSH desktop profile**。

## 结论摘要

1. **默认 `npm test` 通过**：exit 0，耗时 12411 ms。但测试运行本身改写了 **6 个已提交证据 PNG**（隔离副本 `git status --short` 出现 6 个 `M`），复现了已知的证据污染。
2. **`npm run verify:m4b` 的已知失败已复现**：exit 1，耗时 42919 ms。`verify-m4b-core.mjs` 的 237 项断言通过后，`verify-m3.mjs` 在等待“M3：初始壳加载到 r1”时等待超时（`waitShell` 默认 30 s）并抛错退出。**不是外部 180 s 上限触发**（未打印 124 退出码）。
3. **`npm pack --dry-run --json` 5 次均 exit 0**（根 + 4 个 workspace 包），但静默通过并不代表 tarball 可导入：`@local/workbench-core` 缺 `m2.js`（被 `index.js` 导出），`@local/dsh-workbench` 以相对路径跨包导入 `../workbench-core/index.js`。补充的实际 tarball 独立导入探针中，两者均报 `ERR_MODULE_NOT_FOUND`；`@local/dsh-review-workbench` 与 `@local/html-live-preview` 独立导入成功。
4. **主工作区未被污染**：主工作区 644 个已跟踪文件的 SHA-256 与隔离副本测试前的基线清单完全一致（`logs/main-workspace-sha256-check.txt`，diff exit 0）；主工作区仅新增未跟踪目录 `docs/audit-20261227/`（执行前已存在）与本轮产出 `docs/evidence/remediation-r0/`。6 个 PNG 的改写只发生在隔离副本。
5. **日志脱敏**：仅在日志中发现 2 个由本地测试临时生成的 capability token（无其它凭据/密钥模式），已替换为 `<REDACTED_TEST_CAPABILITY_TOKEN>`，详见“日志脱敏说明”。

## 一、方法与隔离

### 1.1 隔离方法

使用 git worktree 从 HEAD 创建分离工作树；不使用主工作区运行测试，不联网、不执行 `npm install`：

```bash
cd /Users/xudong/Documents/deepseek-harness/dsh-side-workbench
ISO=/tmp/dsh-side-workbench-r0-1-51a452a
git worktree add --detach "$ISO" HEAD
```

- worktree HEAD：`51a452a0b6fc7aaa1b035e88ad1051e76c2cb22d`（`test(m6h): refresh host fusion and anchor evidence`，detached HEAD）。
- 隔离副本从 HEAD 检出，**不包含**主工作区未跟踪的 `docs/audit-20261227/`。
- 隔离副本 `git status --short` 在测试前为空（见 `logs/git-status-before-test.txt`）。
- 隔离副本保留在 `/tmp/dsh-side-workbench-r0-1-51a452a` 供复核（当前仍带测试产生的 6 个 `M`）；清理方法见 §9。

### 1.2 node_modules 处理

仓库无第三方运行时依赖，`package-lock.json` 只含 4 个 workspace 的 `link: true` 条目（见 §2）。为复刻主工作区的 workspace 解析，在隔离副本中**手动重建 4 个工作区软链**，未复制其它 `node_modules` 内容，未执行 npm/pnpm 安装：

```bash
mkdir -p "$ISO/node_modules/@local"
for p in dsh-review-workbench dsh-workbench html-live-preview workbench-core; do
  ln -s "../../packages/$p" "$ISO/node_modules/@local/$p"
done
```

- 主工作区 `node_modules` 总共仅 4.0 KB（4 个软链）；`node_modules/` 被 `.gitignore` 忽略，因此不出现在测试前后的 `git status --short` 中。
- 软链目标均指向隔离副本自身 `packages/`，不指向主工作区，不会向主工作区写入。

### 1.3 状态与哈希记录方法

- 测试前、`npm test` 后、`verify:m4b` 后分别记录 `git status --short` 与 `git status --short --untracked-files=all`。
- 用 `git ls-files -z | xargs -0 shasum -a 256 | sort -k2` 对全部已跟踪文件（644 个）生成清单并 `diff`。
- 完整清单：`logs/sha256-before-test.txt`、`logs/sha256-after-test.txt`、`logs/sha256-after-m4b.txt`；差异：`logs/sha256-diff-after-test.txt`、`logs/sha256-diff-after-m4b.txt`。
- 命令耗时用 `python3 time.time()` 取毫秒差值；完整输出用 `> log 2>&1` 保存，退出码取包装后的真实值。

## 二、环境

| 项目 | 记录值 | 采集方式 / 备注 |
| --- | --- | --- |
| 采集时间 | 2026-12-27T21:17:34+08:00 | `date +%Y-%m-%dT%H:%M:%S%z` |
| macOS | ProductVersion 27.3.1，BuildVersion 26C91 | `sw_vers` |
| CPU / 架构 | Apple M4 Max / arm64 | `sysctl -n machdep.cpu.brand_string`、`uname -m` |
| 本机 shell Node | v24.14.1，`/Users/xudong/.nvm/versions/node/v24.14.1/bin/node` | `node --version`（本轮测试实际使用的 Node） |
| 本机 npm | 11.14.1 | `npm --version` |
| 本机 pnpm | 10.33.0（可用） | `pnpm --version`；读取仓库 manifest 时打印 `WARN The "workspaces" field in package.json is not supported by pnpm...`，本轮未用 pnpm 执行任何任务 |
| Git | 2.54.0 (Apple Git-157)；HEAD `51a452a0b6fc7aaa1b035e88ad1051e76c2cb22d`，分支 `main` | `git --version`、`git rev-parse HEAD` |
| package-lock.json SHA-256 | `76d86be0577a4273acbf75f6fbaccdab46965c285149ec0483698983e4e1da61` | `shasum -a 256 package-lock.json`；测试前后一致 |
| DSH 桌面版本 | 0.4.0-rc.1 | `/Applications/DeepSeek Harness.app/Contents/Info.plist` 的 `CFBundleShortVersionString`（PlistBuddy） |
| 嵌入 Node | v24.22.3 | `DSH_NODE_EXECUTABLE=/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness`；运行 `"$DSH_NODE_EXECUTABLE" --version` |
| Chrome | 159.0.8154.113 | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --version` |
| package-lock 内容 | 仅根包与 4 个 workspace 的 link 条目，无第三方依赖 | 直接读取文件 |

补充：`package-lock.json` 的所有依赖项 `resolved` 均指向 `packages/*` 且 `link: true`；本轮无需联网。

## 三、命令结果

所有命令的 cwd 都在隔离副本内。`外部上限` 指 `timeout -k 15 <N>` 设置；`超时` 指是否由外部上限终止（退出码 124）。

| 命令 | cwd（隔离副本内） | 外部上限 | exitCode | 耗时 (ms) | 结果 | 日志 |
| --- | --- | --- | --- | --- | --- | --- |
| `npm test` | 根 | 480 s | 0 | 12411 | 全部通过；运行后 6 个证据 PNG 被改写 | `logs/npm-test.txt` |
| `npm run verify:m4b` | 根 | 180 s | 1 | 42919 | 已知失败复现（脚本自身超时退出，非外部上限） | `logs/verify-m4b.txt` |
| `npm pack --dry-run --json` | 根 | 无 | 0 | 1921 | 608 files，70,106,760 B | `logs/pack-dry-run-root.json` |
| `npm pack --dry-run --json` | `packages/dsh-workbench` | 无 | 0 | 189 | 26 files，169,954 B | `logs/pack-dry-run-dsh-workbench.json` |
| `npm pack --dry-run --json` | `packages/dsh-review-workbench` | 无 | 0 | 170 | 12 files，99,634 B | `logs/pack-dry-run-dsh-review-workbench.json` |
| `npm pack --dry-run --json` | `packages/html-live-preview` | 无 | 0 | 162 | 5 files，11,183 B | `logs/pack-dry-run-html-live-preview.json` |
| `npm pack --dry-run --json` | `packages/workbench-core` | 无 | 0 | 158 | 8 files，5,410 B | `logs/pack-dry-run-workbench-core.json` |

### 3.1 `npm test` 观察

- exit 0，12411 ms，无外部超时。
- 依次执行：`@local/html-live-preview` verify（route + client + host，真实 headless Chrome）、`@local/dsh-workbench` verify（probe1/2/3、m1-core/host/ui、m2、m2b-entry、m6-writeback、m6d、m6h）、`@local/dsh-review-workbench` test（26 项，全部 pass）。
- 日志中的主要通过标记：`共享案台 M2a 离线验证通过（284 项）`、`M2b 入口离线验证通过（76 项）`、`M6 Host 写回/撤销验收通过（121 项断言）`、`M6d ... 离线验证通过（56 项）`、`M6h 门禁：579 项断言全部通过`、`tests 26 / pass 26 / fail 0`。
- 测试日志自身亦标注探针 2/3 为“离线装配、真实 Chrome 交互”，并注明“DSH 真机仍待确认”。

### 3.2 `npm run verify:m4b` 失败详情（已复现）

- 外部 `timeout -k 15 180` 未触发；脚本在 42919 ms 时自行以 exit 1 退出。
- 失败前：`✅ M4b 核心验收通过（237 项断言）`。
- 失败信息：

  ```text
  Error: 等待超时：M3：初始壳加载到 r1
      at waitFor (file:///private/tmp/dsh-side-workbench-r0-1-51a452a/packages/dsh-workbench/verify-m3.mjs:27:39)
      at async file:///private/tmp/dsh-side-workbench-r0-1-51a452a/packages/dsh-workbench/verify-m3.mjs:488:11
  ```

- 调用点为 `verify-m3.mjs:488` 的 `waitShell(firstRevision, '第一修订标题', 'M3：初始壳加载到 r1')`；`waitShell` 内部 `waitFor` 默认等待上限为 30000 ms（`verify-m3.mjs:359-364`）。
- 失败后 `finally` 清理了临时目录与 Chrome 进程；执行后检查无残留 headless Chrome 进程、无 `/tmp/wb-m3-*` / `/tmp/wb-m4-history-*` 临时目录。
- 按任务要求**未修复**，仅记录观察。

## 四、测试污染清单

隔离副本在测试前 `git status --short` 为 0 行；`npm test` 后为 6 行 `M`；`verify:m4b` 后仍为同样 6 行，无新增文件（无 `??`）。被改写的已跟踪文件数：**6**。

| # | 被改写文件（相对仓库根） | 字节数 前 → 后 | SHA-256 前 12 位 → 后 12 位 | 写入脚本 |
| --- | --- | --- | --- | --- |
| 1 | `docs/evidence/probe2-element-480.png` | 149764 → 149723 | `d59805e3f42a` → `84b3a29e6f26` | `verify-probe2.mjs` |
| 2 | `docs/evidence/probe2-text-380.png` | 128095 → 128011 | `da87d79ff3b9` → `9fab9095e087` | `verify-probe2.mjs` |
| 3 | `docs/evidence/probe2-text-480.png` | 155732 → 155683 | `6ccc9f368a07` → `fc9aa42aacb4` | `verify-probe2.mjs` |
| 4 | `docs/evidence/probe3-before-1280.png` | 247206 → 247049 | `489b8f4b4bc1` → `e07064e4ddb3` | `verify-probe3.mjs` |
| 5 | `docs/evidence/probe3-inserted-1280.png` | 297300 → 297321 | `b57f9cedbc1a` → `a9b057294039` | `verify-probe3.mjs` |
| 6 | `docs/evidence/probe3-text-inserted-1280.png` | 322581 → 322008 | `8dfa796b1ee5` → `50bee70e43a0` | `verify-probe3.mjs` |

- 完整 64 位 SHA-256 前后值与未截断差异见 `baseline.json` 的 `changedTrackedFiles`、`logs/sha256-before-test.txt`、`logs/sha256-after-test.txt`、`logs/sha256-diff-after-test.txt`、`logs/sha256-diff-after-m4b.txt`。
- 6 个文件均为二进制 PNG，测试中重新截图写入；无文本文件、无源码、无其它证据被改写。
- 隔离副本测试前后状态：`logs/git-status-before-test.txt`、`logs/git-status-after-test.txt`、`logs/git-status-after-m4b.txt`。
- 主工作区状态（全部运行结束后）：`logs/git-status-main-after.txt` 仅显示 `?? docs/audit-20261227/` 与 `?? docs/evidence/remediation-r0/`；644 个已跟踪文件哈希与测试前清单完全相同（`logs/main-workspace-sha256-check.txt`，diff exit 0）。

## 五、`npm pack --dry-run` 观察

### 5.1 清单汇总

所有 `npm pack --dry-run --json` 均 exit 0；下表 files 数为 JSON 中 `files` 数组长度（含 `package.json`），size 为打包后大小（B），unpackedSize 为解包后大小（B）。

| 包 | version | files | size | unpackedSize | tarball 独立导入探针 | 观察 |
| --- | --- | --- | --- | --- | --- | --- |
| 根 `dsh-side-workbench`（private） | 0.1.0 | 608 | 70,106,760 | 78,376,485 | 不适用 | 4 个根文件 + 519 `docs/`（其中 393 个 `docs/evidence/`）+ 83 个 `packages/` + 2 个 `examples/`；无 `node_modules/`；stderr 有 `gitignore-fallback` 警告（无 `.npmignore`，回退 `.gitignore`） |
| `@local/dsh-workbench` | 0.2.0 | 26 | 169,954 | 684,293 | **失败**（exit 1，`ERR_MODULE_NOT_FOUND`） | 4 处相对路径跨包导入 `../workbench-core/index.js`；打入 `probe2/*` 测试夹具（6 个文件）；保留 `index-m1.js`、`client.js` 等旧入口 |
| `@local/dsh-review-workbench` | 0.1.0 | 12 | 99,634 | 406,860 | 成功（exit 0） | 含 `review-assets/`、`src/`、`README.md`；`test/` 未打入 |
| `@local/html-live-preview` | 1.0.0 | 5 | 11,183 | 29,785 | 成功（exit 0） | 包内本无 README；含 `client.js`、`index.js`、`lib/server.js`、`cordis.patch.yml`、`package.json`；`test/` 与 `verify-*.mjs` 未打入 |
| `@local/workbench-core` | 0.1.0 | 8 | 5,410 | 13,328 | **失败**（exit 1，`ERR_MODULE_NOT_FOUND`） | **缺 `m2.js`**（15442 B）；`index.js:9` 有 `export * from './m2.js'`，但 `package.json` 的 `files` 未列出它 |

### 5.2 缺文件 / 缺依赖的具体表现

`workbench-core`：

- dry-run 清单只含 `citation.js`、`errors.js`、`index.js`、`package.json`、`prompt.js`、`receipt.js`、`revision.js`、`store.js`，不含 `m2.js`。
- 实际 tarball 独立解包导入（`node --input-type=module -e "import('./package/index.js')"`）退出码 1：

  ```text
  Error [ERR_MODULE_NOT_FOUND]: Cannot find module
  '/private/tmp/dsh-side-workbench-r0-1-tarballs/x/workbench-core/package/m2.js'
  imported from /private/tmp/dsh-side-workbench-r0-1-tarballs/x/workbench-core/package/index.js
  ```

`dsh-workbench`：

- 相对跨包导入共 4 处（均为 HEAD 行号）：
  - `packages/dsh-workbench/index.js:19`：`../workbench-core/index.js`
  - `packages/dsh-workbench/lib/workbench-manager.js:10`：`../../workbench-core/index.js`
  - `packages/dsh-workbench/lib/m2-manager.js:12`：`../../workbench-core/index.js`
  - `packages/dsh-workbench/index-m1.js:24`：`../workbench-core/index.js`
- 独立解包导入退出码 1：

  ```text
  Error [ERR_MODULE_NOT_FOUND]: Cannot find module
  '/private/tmp/dsh-side-workbench-r0-1-tarballs/x/dsh-workbench/workbench-core/index.js'
  imported from .../dsh-workbench/package/lib/m2-manager.js
  ```

- 进一步模拟“`dsh-workbench` 与 `workbench-core` 并列装入 `node_modules/@local`”的布局后，导入仍退出码 1，此时报错为缺少 `node_modules/@local/workbench-core/m2.js`——即即便相对依赖可解析，`workbench-core` 缺文件仍会阻断。
- 以上两点是无认证/无网络、仅 Node.js 解析入口的静态导入探针；未在 DSH 中安装或加载插件，未验证 `apply()` 运行时行为。

### 5.3 补充探针说明

- 为获得“独立导入”的真实报错，额外在 `/tmp/dsh-side-workbench-r0-1-tarballs` 做了实际 `npm pack --pack-destination`（未联网、未安装），随后逐个解包并 `import`。此操作未写入主工作区或隔离副本的已跟踪文件。
- 4 个 workspace 包探针结果：`dsh-workbench` exit 1、`dsh-review-workbench` exit 0、`html-live-preview` exit 0、`workbench-core` exit 1。
- 完整记录：`logs/tarball-import-probe.txt`。根包因 private 且仅作信息统计，未做导入探针。

## 六、日志脱敏说明

- 对 `logs/` 下全部文本/JSON 做了凭据/密钥模式扫描（`secret`、`password`、`api key`、`authorization`、`bearer`、`credential`、`cookie`、`session id`、`ghp_`、`sk-`、`AKIA`、`xox[baprs]-`、JWT 形态、私钥头、`npm_` token 等）。
- 命中项仅为 **2 个**本地回环测试服务器临时生成的 capability token（测试进程已退出，token 仅短暂存在于本次测试 URL 中），已按“脱敏并在 README 说明”处理：
  - `logs/npm-test.txt`：1 处（第 51 行，`verify-host.mjs` 注册的本地测试 URL 路径段 token）→ 替换路径段为 `<REDACTED_TEST_CAPABILITY_TOKEN>`。
  - `logs/verify-m4b.txt`：2 处（第 11–12 行 `DEBUG top` / `DEBUG backend` 的 `artifactUrl`、`iframeSrc` 中同一个本地测试 token 路径段）→ 替换为 `<REDACTED_TEST_CAPABILITY_TOKEN>`。
- 复核后两个原始 token 字符串在日志中的残留计数均为 0；未检出其它密钥、Authorization、JWT、私钥或 npm token 形态。
- 除上述替换外，日志保持命令原始输出；替换不改变行数，`rv-…` 修订号等非凭据标识保留。原始 token 值未另存于任何产出文件。
- `sha256-*.txt` 中的哈希是仓库文件内容哈希，不是凭据。

## 七、关键结论

1. **默认门禁绿灯不等于工作树干净**：`npm test` exit 0，但会改写 6 个已提交证据 PNG，导致“运行测试后工作区应干净”的验收条件不成立（对应 REL-04）。
2. **`verify:m4b` 失效可稳定复现**：M4b 核心 237 项通过，M3 浏览器阶段在初始壳加载等待 30 s 后失败（对应 REL-01）；外部 180 s 上限未触发。
3. **`workbench-core` tarball 缺 `m2.js`**：dry-run 清单可直接看出，且实际独立导入确认 `ERR_MODULE_NOT_FOUND`（对应 REL-02）。
4. **`dsh-workbench` tarball 依赖相对跨包路径**：4 处 `../workbench-core/index.js` 导入仅在同级 `@local/workbench-core` 布局下可能解析，独立 tarball 必然失败；即便并列安装，`workbench-core` 缺 `m2.js` 仍导致导入失败（对应 REL-03 / CMP-04）。
5. `dsh-review-workbench` 与 `html-live-preview` 的 tarball 独立导入可成功；`npm pack --dry-run` 对全部包都返回 exit 0，因此它不能替代导入验证。
6. 根包打包体积约 70 MB，主要来自 `docs/evidence/`（393 个文件）；根包为 `private: true`，本轮未评估是否修改其发布配置。
7. 本次全部运行只发生在隔离副本；主工作区 644 个已跟踪文件哈希完全一致，未发生对已提交证据或生产代码的写入。

## 八、未验证项与限制

- **M3/M4b 浏览器交互断言未执行**：`verify:m4b` 在 M3 初始壳加载阶段失败，`verify-m3.mjs` 后续的 M3 及 M4b 真实 Chrome 交互断言未运行到；仅确认 M4b 核心 237 项通过。
- **未运行任何 live / 真机测试**：如 `verify:m2b-live`、`verify:m6g:live`、`verify:m6f:live`、`verify:m6h:live` 等；未启动或连接 DSH 桌面应用，未接触 desktop profile，未调用模型/网络。
- **未做安装态验证**：未运行 `npm install`/`pnpm install`；未将 tarball 安装进真实 DSH，也未验证插件 `apply()`、Host 路由或 Client 挂载在安装态下的行为。tarball 结论仅来自独立 Node 入口导入探针。
- **Node 版本差异**：测试运行在本机 shell Node **v24.14.1**，不是 DSH 嵌入 Node **v24.22.3**；未在 v24.22.3 或其它 Node 版本复跑。
- **pnpm 未用于执行**：仅记录其可用与版本号；`pnpm --version` 读取 manifest 时打印的 `workspaces` 字段不受支持警告，未进一步评估其影响。
- **根包仅做清单统计**：未逐文件审阅根包 608 个文件，也未验证根包（private）能否被安装/使用。
- **隔离副本保留**：`/tmp/dsh-side-workbench-r0-1-51a452a` 当前仍是带 6 个 `M` 的测试后状态；`/tmp/dsh-side-workbench-r0-1-tarballs` 保留 tarball 与解包结果。清理前如需复核可直接使用。
- 未验证 Windows/Linux、其它 Chrome 版本或不同 macOS 版本；本基线的数字应视为本次环境（macOS 27.3.1 / arm64 / Chrome 159）下的观测值。

## 九、复现与清理

### 复现（在隔离副本中，主工作区不改动）

```bash
cd /Users/xudong/Documents/deepseek-harness/dsh-side-workbench
ISO=/tmp/dsh-side-workbench-r0-1-51a452a
git worktree add --detach "$ISO" HEAD
mkdir -p "$ISO/node_modules/@local"
for p in dsh-review-workbench dsh-workbench html-live-preview workbench-core; do
  ln -s "../../packages/$p" "$ISO/node_modules/@local/$p"
done
cd "$ISO"

# 1) 测试前状态
git status --short
git ls-files -z | xargs -0 shasum -a 256 | sort -k2 > /tmp/baseline-sha-before.txt

# 2) 默认测试（约 12 s）
npm test

# 3) 预期失败项（脚本自身约 43 s 超时退出；外部 180 s 上限未触发）
timeout -k 15 180 npm run verify:m4b

# 4) pack 清单（根 + 4 包）
npm pack --dry-run --json
for p in dsh-workbench dsh-review-workbench html-live-preview workbench-core; do
  (cd "packages/$p" && npm pack --dry-run --json)
done
```

### 清理隔离副本

```bash
cd /Users/xudong/Documents/deepseek-harness/dsh-side-workbench
git worktree remove --force /tmp/dsh-side-workbench-r0-1-51a452a
rm -rf /tmp/dsh-side-workbench-r0-1-tarballs
```

> 注意：清理会删除隔离副本中已改写的 6 个 PNG 与 tarball 探针文件；主工作区与本目录下的日志/JSON 不受影响。

## 十、产物清单

本目录（`docs/evidence/remediation-r0/baseline/`）：

- `README.md`（本文件）
- `baseline.json`（机器可读的环境、命令、前后状态、变化文件、pack 与脱敏记录）
- `logs/npm-test.txt`
- `logs/verify-m4b.txt`
- `logs/pack-dry-run-root.json`、`logs/pack-dry-run-root.stderr.txt`
- `logs/pack-dry-run-dsh-workbench.json`、`logs/pack-dry-run-dsh-workbench.stderr.txt`
- `logs/pack-dry-run-dsh-review-workbench.json`、`logs/pack-dry-run-dsh-review-workbench.stderr.txt`
- `logs/pack-dry-run-html-live-preview.json`、`logs/pack-dry-run-html-live-preview.stderr.txt`
- `logs/pack-dry-run-workbench-core.json`、`logs/pack-dry-run-workbench-core.stderr.txt`
- `logs/tarball-import-probe.txt`（补充探针：实际 tarball 独立导入）
- `logs/git-status-before-test.txt`
- `logs/git-status-after-test.txt`
- `logs/git-status-after-m4b.txt`
- `logs/git-status-main-after.txt`
- `logs/sha256-before-test.txt`
- `logs/sha256-after-test.txt`
- `logs/sha256-after-m4b.txt`
- `logs/sha256-diff-after-test.txt`
- `logs/sha256-diff-after-m4b.txt`
- `logs/main-workspace-sha256-check.txt`
