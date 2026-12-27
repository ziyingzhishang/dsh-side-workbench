# R0-4 盘点：D2 遗留预览策略（`@local/html-live-preview`）

- **任务**：R0-4 / WI-409，D2 legacy preview policy 只读调查。
- **仓库**：`/Users/xudong/Documents/deepseek-harness/dsh-side-workbench`，HEAD `51a452a0`（工作树另有审计文档与本目录未跟踪，见文末“只读边界”）。
- **盘点时间**：2026-12-27 21:17–21:24（+08:00）；运行态探测时间 `2026-12-27T21:20:05+08:00`。
- **交付范围**：本文件是 R0-4 唯一写入物；未改生产代码、未改 desktop profile、未运行会监听固定端口或会把 HTML 路由到本机服务端的测试、未读取用户 HTML 内容或浏览器站点存储。
- **读数约定**：未带目录前缀的路径相对本仓库根；仓库外路径写绝对路径。为简洁，`client.js`、`index.js`、`lib/server.js`、`verify-*.mjs`、`test/fixture/*`、`cordis.patch.yml` 指 `packages/html-live-preview/` 下的对应文件；`m2-server.js`、`m2-manager.js`、`verify-m2b-live.mjs` 指 `packages/dsh-workbench/` 下的对应文件。`文件:行` 指该文件第 N 行（区间为闭区间）。事实分为“本轮命令/源码核实”“仓库历史记录”“未验证/证据缺口”三类，正文分别注明。

---

## 0. 结论摘要（供 D2 判断，本盘点不代替 D2 作决定）

1. **当前没有启用**。desktop 与 web 两个 profile 的依赖/bundles 均不含 `@local/html-live-preview`；当前 desktop profile 的 `node_modules/@local` 只有 `agent-bridge`、`dsh-workbench`、`dsh-review-workbench`。当前 DSH Host 进程（PID 78409）启动于 2026-12-27 20:39:08，晚于 12-23 的移除记录；`2026-12-27T21:20:05+08:00` 探测 39417–39428 无监听、`curl /health` 全部 `exit 7`。结合 profile、插件加载记录与进程启动时间，**遗留预览在当前运行进程中没有加载**。
2. **真实点击入口已被共享案台接管**。点击 `.html`/`.htm` 产生新文档导航时，`dsh-workbench` 自己注册在 `sidebar.right.tab.document.action` 的动作（同时覆盖内置 HTML 定义与 `@local/html-live-preview/html`）会调用 `/api/dsh-workbench/m2/entry` 并 `openTab('workbench', { replaceTab: true })`。因此即使临时装回遗留插件，正常文件树点击也会被替换为共享案台；遗留预览只在共享案台未安装/加载失败、无有效会话，或已保存的 HTML 标签以 `navigation.revision === 0` 恢复等边界下停留。M2b 验收的隔离真机场景 A（安装遗留插件）与场景 B（不安装）都通过。
3. **无法证明使用频次**。遗留插件代码没有访问日志、计数器或遥测（唯一的运行日志是端口回退时的 `console.warn`），仓库记录只有 2026-12-21 的一次用户 smoke 和 2026-12-22 的隔离自动化场景 A。**“当前未启用”不等于“从未使用/无人使用”**；浏览器里是否还留有该 origin 的旧站点存储也未被读取。
4. **安全结论**：独立 origin 本身是已批准路径（WI-254），不把“有独立 origin”定为违规；P1 是**整目录暴露 + 符号链接逃逸**（审计 05 CMP-01；03 §4.7），只补 `realpath` 不足以关闭。另有 token 全局/不进撤销流程、所有响应（含 `/health`）带 `X-HtmlLive-Token`、`ACAO: *`、无 Host 校验、双 loopback 服务绕过统一网关、异步 disposer 丢弃 Promise 等 P2/P3 项。
5. **明确推荐：C（弃用并下线遗留服务）**，前提是 D2 确认下面 §5 的必答问题。当前 desktop 已停用、真实点击已被共享案台覆盖、原生 localStorage/ESM 需求已有 M2 的每成果独立 origin 承接（M2a 已真机验证跨重启），继续保留这条独立高风险服务没有已证实的必要需求。**备选**：若 D2 坚持保留“轻量独立 HTML 预览（不经共享案台）”，则最低安全要求是 A 的授权模型（默认关闭、逐文件/逐目录显式信任、allowlist、realpath 包含、可撤销 capability、可见退出），并优先把文件服务收敛到共享实现/网关（B）；**不得**仅做 `realpath` 或仅去掉 `ACAO *` 后继续默认开启。

---

## 1. 真实入口、注册与当前启用状态

### 1.1 包与宿主接线

| 方面 | 现状 | 证据 |
| --- | --- | --- |
| 包身份 | `@local/html-live-preview`，ESM，Node ≥22；客户端/宿主入口由 `exports` 固定 | `packages/html-live-preview/package.json:2,8-12,28-31` |
| DSH 接入声明 | `dsh.bundle.patch: cordis.patch.yml`；`dsh.client` 只注册 web 客户端、priority 1000、`immediately: true` | `packages/html-live-preview/package.json:19-26`；`cordis.patch.yml:1-3` |
| Host 注入 | `inject: ['connection']`，在 `ctx.connection.fetch.register` 下挂 `/api/html-live` 管理路由；同进程只建一个 `LivePreviewServer` | `packages/html-live-preview/index.js:18-30,96-110` |
| Client 注入 | `inject: ['slots','locale','documentPreviews']`；文档预览注册和 slot 注册都在 `ctx.effect` 中 | `packages/html-live-preview/client.js:209,219-241` |
| 为什么需要显式注入 | 跨插件使用 `documentPreviews` 必须声明 `inject:['documentPreviews']`；缺失时 `ctx.documentPreviews` 为 `undefined`、`register()` 抛 `TypeError`，正文 slot 只剩孤儿 key，最终静默回落内置渲染器。本插件声明完整 | `client.js:203-209`；M6g 日志确认声明与注册次数 `docs/evidence/m6g/npm-test.log:31-33` |
| 是否可自动加载 | 历史 profile 显示它同时出现在 `dependencies` 与 `dsh.profile.bundles`；desktop 通过本地 `link:` 依赖加载，更新后需重启 DSH 才会重新加载模块。当前两个 profile 均无该包；未发现仅凭“打开某个 HTML”即自动加载本插件的机制 | `README.md:102-109`；`docs/m0-migration.md:40-58`；当前与历史 profile 见 §1.2 |

### 1.2 当前是否启用

**当前证据（2026-12-27 21:17–21:20，命令核实）：**

- `/Users/xudong/.dsh/profiles/desktop/package.json`：`dependencies`（4–18 行）有 `@local/dsh-workbench`（8 行）、`@local/dsh-review-workbench`（17 行），**无** `@local/html-live-preview`；`dsh.profile.bundles`（21–43 行）含 `@local/dsh-workbench`（26 行）、`@local/dsh-review-workbench`（27 行），**无** `@local/html-live-preview`。
- `/Users/xudong/.dsh/profiles/desktop/node_modules/@local/` 实际只有三个链接：`agent-bridge`、`dsh-workbench`、`dsh-review-workbench`；无 `html-live-preview`。
- `/Users/xudong/.dsh/profiles/desktop/cordis.patch.yml` 与 `cordis.yml` 均无 `html-live-preview` 引用（grep 无匹配）。
- `/Users/xudong/.dsh/profiles/web/package.json` 与 `cordis.patch.yml` 同样无 `html-live-preview`（grep 无匹配）。
- **运行态探测**（`ps`/`lsof`/`curl`，只读，不改配置）：
  - 探测时间 `2026-12-27T21:20:05+08:00`；当前 Host 进程 `PID 78409` 启动于 `Sun Dec 27 20:39:08 2026`。它提供 GUI 端口 53129。
  - `lsof -nP -iTCP:39417-39428 -sTCP:LISTEN`：无输出。
  - 对 `http://127.0.0.1:39417..39428/health` 逐端口 `curl -sS -m 1`：全部 `curl: (7) Failed to connect`（HTTP 000、exit 7）。
  - 说明：该服务的 server 是**懒启动**（首次注册预览挂载时才 `ensureStarted()`），所以“无监听”单独不能证明插件未加载；但当前组合证据——profile 无依赖/bundles、Host 进程启动时间晚于移除、当前进程加载配置不含插件——足以判定当前进程未加载该预览插件。

**历史时间线（仓库外备份/日志，只读核实）：**

| 时间（+08:00，来自文件时间/日志） | 事件 | 证据 |
| --- | --- | --- |
| 2026-12-21 | M0 用户真机 smoke 确认：从 `hlp-selfcheck/index.html` 打开的是独立 origin 预览，六行自检通过，并可“在浏览器打开” | `docs/m0-migration.md:109`；`docs/compatibility.md:30-39` |
| 2026-12-21 | 同轮记录 DSH 的 Preview 服务实际占用了 39418 而非 39417，`stableOrigin=false`（说明回退确实发生过） | `docs/m0-migration.md:30` |
| 2026-12-22 | M2b 隔离真机场景 A：在独立临时 `DSH_HOME` 中临时装入 `@local/html-live-preview` 并点击真实文件树，由共享案台动作接管；场景 B 不安装也通过 | `docs/m2b-acceptance-report.md:32`；`packages/dsh-workbench/verify-m2b-live.mjs:208-215,536,723-737` |
| 2026-12-23 08:42 | 用户确认 M2b 验收通过 | `docs/m2b-acceptance-report.md:3`；`README.md:5` |
| 2026-12-23 10:13 | 插件管理操作日志显示从 desktop profile 移除该依赖（`- @local/html-live-preview link:...`）；随后（12-24 15:46 的 profile 备份起）已不含该插件。**操作者意图日志未明示，本盘点不推断动机** | `/Users/xudong/.dsh/profiles/desktop/.plugin-manager/logs/operation-O8oSIn/pnpm.log:7`；`operation-O8oSIn.json`（时间戳）；当前 `package.json` |
| 2026-12-23 16:42 / 12-24 15:46 | desktop profile 均有备份；12-14 的备份“保留启用”（依赖 8 行、bundles 27 行），12-24 备份起已不含该插件 | `/Users/xudong/.dsh/profiles/desktop/package.json.bak-wi288-20261214-164208:8,27`；同目录 `package.json.bak-wi288-20261224-154613`（grep 无匹配） |
| 2026-12-27 20:39 | 当前 DSH Host 启动；`ps lstart` 显示晚于移除 | `/Users/xudong/.dsh/profiles/desktop` 运行态；本轮 `ps -o pid,lstart -p 78409` |

> 注：`docs/m0-migration.md:3-6` 说“运行态引用已不再指向旧目录”，指的是 M0 后新仓为主；旧目录 `/Users/xudong/Documents/deepseek-harness/default-workspace/packages/html-live-preview` **目前仍存在**（12-09 的时间戳），是潜在回滚/旧入口来源，不等同于当前 profile 已启用。

### 1.3 真实接管关系（扩展、定义、Slot 与动作槽）

- **文档扩展**：`EXTENSIONS = ["html","htm"]`（`client.js:26-27`）。定义 ID 为 `@local/html-live-preview/html`（28 行）。`documentPreviews.register` 的定义：`priority: "extension"`（高于内置的 `"builtin"`，注释与测试都说明会接管内置预览）、`title` 函数、`loading: "bytes-complete"`、`wrap: false`（`client.js:217-227`；`verify-client.mjs:76-88`）。
- **Slot 注册**：本插件只在 `sidebar.right.tab.document` 注册 key 为上述定义 ID 的预览体（`SLOT` 29 行；`register` 230–241 行），**自身不注册动作槽**。
- **共享案台的动作槽接管**：`dsh-workbench` 在 `sidebar.right.tab.document.action` 以两个 key 注册 `DocumentEntryAction`：`@deepseek-ai/dsh-client-ui-sidebar-documentpreview/html` 与 `@local/html-live-preview/html`（`packages/dsh-workbench/client-m2.js:32-35,2574-2579`）。它只在“用户点击打开 HTML 产生新导航”时触发（`navigation.revision > 0` 且路径为 `.html/.htm`；`client-m2.js:1418-1421,1440-1453`），调用共享案台 entry 并 `openTab('workbench', { replaceTab: true })`，随后关闭旧预览标签（`client-m2.js:1433-1456`）。
- **net effect**：当前 desktop 已启用 `dsh-workbench`（见 §1.2 的 `package.json:8,26`），文件树点击 HTML → 先出现 HTML 预览标签 → 动作自动切到共享案台并替换标签。遗留预览的 **documentPreviews 注册在当前环境并不存在**；即使未来重新启用，正常点击也会被共享案台动作取代。只有在共享案台未安装/加载失败、Host 登记失败（错误气泡+重试）、无有效会话，或恢复出来的旧标签不构成“新点击”时，遗留预览才有机会作为最终停留界面。M2b 场景 A/B 的通过记录见 `docs/m2b-acceptance-report.md:11,32,41,47` 与 `verify-m2b-live.mjs:536-620,723-760`。

### 1.4 使用频次的证据边界

- **代码**：`packages/html-live-preview` 无请求计数、无访问日志、无遥测；唯一日志是端口回退时打印的 `console.warn`（`lib/server.js:152`）。`/health` 只在内存态返回端口与 mount 数，不落盘（`index.js:74-79`；`lib/server.js:208-212`）。
- **文档**：仅有 2026-12-21 的一次用户 smoke 记录（`docs/m0-migration.md:109`）和 2026-12-22 M2b 隔离场景 A 的测试安装（`verify-m2b-live.mjs:208-215`，临时 `DSH_HOME`，非真实用户使用）。没有“打开次数/活跃用户/最近一次使用”的统计数据。
- **未读取**：浏览器站点存储（localStorage/IndexedDB）、用户 session 日志中的 HTML 内容、历史打开的 HTML 清单。故**无法证明实际使用频次，也不能仅凭当前禁用推断“无人使用”**；同理，浏览器中可能仍残留旧 `127.0.0.1:394xx` origin 的站点数据，未检查。

---

## 2. 功能依赖（为什么内置预览不能直接替代）

代码自身对内置预览的描述（`client.js:4-10`、`lib/server.js:5-9`）：内置 HTML 预览把文档放进 `sandbox="allow-scripts"` 的 iframe，得到 opaque origin（`null`）；因此 `localStorage` 抛 `SecurityError`，ES module 无法解析相对 specifier，相对资源没有 base；关闭开发者工具时甚至走 DOMPurify + CSP `script-src 'none'`。审计 05 也把“官方内置 HTML 预览采用沙箱作为不可信内容边界”作为基线（`docs/audit-20261227/05-dsh-conformance-matrix.md:125`）。**上述内置行为本轮没有再用安装态 DSH 重新验证，属于源码注释+历史审计的引用。**

| 能力 | 内置预览（据注释/审计） | 遗留预览的行为 | 验证程度与边界 |
| --- | --- | --- | --- |
| 真实 origin、localStorage / IndexedDB | 无（opaque origin，`localStorage` 失败） | 独立 origin `http://127.0.0.1:<port>`，普通 `localStorage` 可用 | 代码注释 + M0 真机 smoke 记录六行自检通过（`docs/m0-migration.md:109`）；仓库自动化未覆盖 localStorage；本轮未在浏览器复验 |
| ES module 与相对 import | 相对 specifier 不可解析 | 通过路径中 token 目录提供正确 MIME，使 `import './x.js'` 成立 | fixture 使用 `<script type="module">` 并 `import('./esm.js')`（`test/fixture/index.html`）；`verify-host` 只断言 `.js/.mjs` 的 MIME；M0 smoke 记录实际通过；本轮未在浏览器复验 |
| 相对资源（fetch/css/js/img） | 注释称相对资源没有 base | 同目录相对路径在同一 `/m/<mountId>/<token>/` 前缀下可用；注释称 service worker 等也沿用该路径 | `verify-host` 真实 HTTP 取 `data.json` 等；M0 smoke；本轮未在浏览器复验 |
| 跨重启稳定 origin | 不适用 | **尽力而为**：仅当仍绑定 39417 时 `stableOrigin=true`；端口被占则顺延 39418–39428 或临时端口，origin 随端口变化，旧 localStorage/IndexedDB 对页面不再可见；`console.warn` 是唯一提示 | `lib/server.js:40-41,132-158`；`docs/m0-migration.md:30` 记录一次实际回退到 39418；`docs/compatibility.md:52-56` |
| 多文件同时预览 | 内置视图 | 每个目录一个 mount，多种目录可并存；`byDir` 在进程内复用 mount | `lib/server.js:168-193` |
| iframe 附加能力 | 内置沙箱 | 无 `sandbox` 属性，`allow="clipboard-read; clipboard-write; fullscreen"` | `client.js:187-196`；本轮未复验实际权限行为 |
| 多预览之间的存储隔离 | opaque origin 每页隔离 | **不作隔离**：同一端口的所有 mount 共享一个 origin，也共享 localStorage/IndexedDB；只有跨端口才换 origin | 见 §3；审计 02 F-04（`docs/audit-20261227/02-frontend.md:282-309`） |

**小结（功能）**：真实 origin 下的 localStorage/IndexedDB、相对 ESM 与相对资源是该插件被保留的主要理由（WI-254 路径 B 已批准）；代价是跨重启稳定性依赖固定端口，且不具备每文件/每成果隔离。当前共享案台已为“点击 HTML”提供了另一条真实 origin 路径（M2a 已真机验证每成果稳定子域、localStorage/IndexedDB 跨完整重启可读、A/B 互不可见；`docs/m2a-acceptance-report.md:34,122-130`）。

---

## 3. 安全边界与 P1 判定

### 3.1 Host 与授权模型

| 项 | 现状 | 证据 |
| --- | --- | --- |
| 监听 | 仅 `127.0.0.1`；首选 39417，占用则 39418–39428，再不行临时端口 | `lib/server.js:32,40-41,152-158` |
| 挂载对象 | 任一文件：`/api/html-live/resolve` 只要求 `path.isAbsolute`，无 cwd/工作区/会话绑定；`register` 以 `dirname(resolve(filePath))` 作为目录 | `index.js:40-57`；`lib/server.js:168-193` |
| capability | 16 字节随机 token，**全进程共用一个**；8 字节随机 mount id（实现未用 `dir` 做稳定种子，仅内存 `byDir` 复用）；URL 路径 `/m/<mountId>/<token>/<file>`；兼容旧 query `?token=` | `lib/server.js:93-112,189-191,219-221` |
| 撤销 | `release(mountId)` 存在，但仓库中无任何调用者；HTTP 路由也不提供 release；mount 生命周期 = Host 进程生命周期（`dispose` 才清空） | `lib/server.js:195-202,296-307`；对 `packages/html-live-preview` 的 `release(` 检索仅命中定义 |
| 生命周期 | `ctx.effect` disposer 用 `void server.dispose()` 丢弃 Promise；`ensureStarted()` 存在启动竞态 | `index.js:112-118`；`lib/server.js:114-166`；审计 05 P-07（`docs/audit-20261227/05-dsh-conformance-matrix.md:85`） |
| Host 头 | 不校验 `Host` | `lib/server.js:204-239`；审计 03 §4.7（`docs/audit-20261227/03-architecture-performance.md:242-261`） |
| `/health` | 不校验 token 即返回端口与 mount 数；响应头仍带 token | `lib/server.js:208-212,77-91` |
| token 暴露 | 所有响应（含 `/health` 与错误页）都写 `X-HtmlLive-Token`；另设 `ACAO: *`；未设 `Access-Control-Expose-Headers`，因此跨源 JS 不能直接读该自定义响应头，但同源预览页可读自己响应头 | `lib/server.js:77-91`；审计 02 F-04（`docs/audit-20261227/02-frontend.md:282-309,383`） |

### 3.2 文件服务：整目录 + 无 realpath

- 路径处理：`resolve(mount.dir, rel)` 后只做“是否以 `mount.dir` 开头”的**词法**包含检查；随后 `stat` + `readFile` 直接跟随符号链接（`lib/server.js:259-289`）。没有 `realpath`/`lstat`，没有 dotfile 拒绝，没有扩展名白名单，未知类型以 `application/octet-stream` 返回（290 行）。`?token=` 与路径 token 二选一（219–221 行）；token 不存在或不匹配才 403（224–238 行）。
- **后果（审计 05 CMP-01 已复现）**：打开一个 HTML 即把其所在目录的所有可读文件（含 `.env`）暴露给页面脚本（`.env` 实测 HTTP 200）；同目录符号链接可指向挂载根之外，读取 `/etc/hosts` 也被服务端复现（`docs/audit-20261227/05-dsh-conformance-matrix.md:123-133,330-349`；`docs/audit-20261227/README.md:29,39`）。审计 05 CMP-01 将其定为 P1；审计 03 §4.7 记录架构根因并指回 05（`docs/audit-20261227/03-architecture-performance.md:242-261`）。审计 05 明确“只补 `realpath` 不够，必须同时收紧授权模型”（`docs/audit-20261227/05-dsh-conformance-matrix.md:157-165`）。
- 本轮没有在浏览器/真实目录上重跑恶意 HTML PoC（避免读取用户 HTML、也避免任何写入/服务启动）；P1 判定基于审计 05/03 的已复现记录与本轮源码核对。

### 3.3 响应头与 iframe

`lib/server.js:77-91` 设置：

| 头 | 值/现状 | 评价 |
| --- | --- | --- |
| `Content-Security-Policy`（HTML） | 仅 `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell` | 无 `default-src`/`script-src`/`connect-src`/`form-action`/`base-uri` 限制；页面脚本可自由发网络请求，对本地读取的数据没有外发边界 |
| `Access-Control-Allow-Origin` | `*` | 任意站点持 URL 可跨源读取（若已知 token）；与全局 token、头暴露一起构成 F-04 |
| `X-HtmlLive-Token` | 16 字节 hex 写入所有响应，含 `/health` 与错误 | 秘密在响应头里重复；`/health` 不需 token |
| `X-Content-Type-Options` / `Referrer-Policy` / `Cache-Control` | `nosniff` / `no-referrer` / `no-store` | 正确做法，保留 |
| iframe 属性 | `sandbox` 缺席；`allow="clipboard-read; clipboard-write; fullscreen"` | 页面拥有与普通顶层网页相同的脚本能力（可弹窗、表单提交、顶层导航受用户手势限制等），不是沙箱页 |

### 3.4 独立 origin：优点与缺陷分开看

- **优点（已批准路径 B）**：`documentPreviews` 返回独立 URL，而不是把页面内联进 DSH GUI；因此 localStorage/IndexedDB、相对 ESM、相对资源在普通 origin 下可用。独立 origin 本身不是违规（`docs/audit-20261227/05-dsh-conformance-matrix.md:95,125,304-306`；WI-254）。
- **P1（关闭前必须处理）**：整目录可读 + 符号链接逃逸（CMP-01）。攻击链不需要破解沙箱：恶意/被投毒的 HTML 在自己的脚本里用自己的路径 token `fetch('.env')`，再把结果发往外部（无 `connect-src` 限制）；不需要用户额外点击。
- **其他非 P1（不是单靠“不修”就能忽略）**：
  - 架构偏离：两套自建 loopback 服务绕过统一 Web 服务治理（03 §4.7；05 S-03/S-04；该项在 05 未单列 P2，不与 CMP-02 混同）。
  - P2：异步 disposer 丢弃 Promise、启动/卸载竞态（05 P-07）。
  - P3：token 全局共享且无 HTTP 撤销；所有响应带 `X-HtmlLive-Token`、`ACAO: *`、`/health` 不鉴权；所有 mount 同 origin 共享站点存储（02 F-04；03 §4.7）。
  - 无 Host 校验（03 §4.7）。
  - 旧 `?token=` query 兼容保留（`lib/server.js:219-221`）。

### 3.5 仓库自动化验证覆盖（静态阅读，未运行测试）

| 脚本 | 覆盖 | 未覆盖/注意 |
| --- | --- | --- |
| `verify-route.mjs`（80 行） | 假 Cordis `ctx`；两个 path 各注册一次；POST/GET/HEAD 分派；`requestBody=buffered`；缺 path 400 | 不经过真实 `ctx.connection` 鉴权，不验证路由实际可达、Host 或文件授权 |
| `verify-client.mjs`（111 行） | 假模块加载器与假 ctx；`inject` 含 `documentPreviews`；只注册一次；`priority === 'extension'`；extensions `html/htm`；id；`loading`；`title`；slot name/key；文案无 `undefined`（`verify-client.mjs:76-108`） | 不用真实 DSH slot/文档预览宿主；不验证 iframe `allow`/`sandbox`；不验证动作槽接管 |
| `verify-host.mjs`（76 行） | 真实监听（固定端口，占用时顺延并断言 `stableOrigin=false`）；URL 正则；主文档；`frame-ancestors` 金断言；`nosniff`/`no-referrer`；相对 `data.json`；`.js/.mjs` 的 ESM MIME；缺/错 token 403；字面目录逃逸拒绝（403/404） | **不测** `.env`/dotfile、符号链接/realpath、Host 头、`ACAO:*`、`X-HtmlLive-Token`、`/health` 不鉴权、release/撤销、mount 隔离、跨重启稳定 origin、真实浏览器 localStorage/ESM。且目录逃逸用例经 `fetch` URL 规范化后未必命中 `serveFile` 的 `..` 分支，只能说明“未返回文件” |

---

## 4. 三条路线对比

> 评分是**相对排序**（高/中/低），不是量化打分；前提是“按要求正确实现”，不是现状。

| 维度 | A：显式可信模式（逐文件/逐目录确认 + allowlist + realpath + 可撤销 capability） | B：收敛到共享网关（复用 M2 服务/统一文件网关） | C：弃用并下线遗留服务（当前推荐） |
| --- | --- | --- | --- |
| 安全上限 | **最高**：默认拒绝不可信 HTML 进入真实 origin；只服务用户确认的文件/目录与 allowlist 资源；逐请求 realpath 包含；capability 可撤销、可关闭；失败降级内置沙箱 | **高**：继承 M2 的 Host 绑定、每成果独立子域、capability、realpath、dotfile 拒绝、扩展名白名单、8MB、CSP/CORP。但**当前 M2 仍按 `dirname` 提供整个目录树内的非点文件允许类型**（`.json/.js` 等可读），不等于逐文件 allowlist；不叠加 A 的授权模型仍留有目录读取面 | **最高（直接消除面）**：不再有第二套 loopback 服务，P1/SEC-02 整条消失；风险只剩内置沙箱与共享案台的既有边界 |
| 功能保真 | 高但可能碎：ESM/localStorage/相对资源可保留；需要动态加载或未列入清单的资源会 403，用户需补 allowlist；跨重启 origin 稳定性仍受端口影响，除非一并改成每预览子域/固定 origin | 较高：M2a 已验证每成果真实稳定 origin、localStorage/IndexedDB 跨重启、相对资源；M2 支持 `.js/.mjs` 的 ESM（M2 测试有 ESM 依赖回归）。但 M2 允许扩展名更窄（缺 `.txt/.md/.csv/.pdf/.wasm/.map` 等），固定 45831 无端口回退；且当前 M2 capability 只对“当前成果”有效、切换即撤销，不等价于可同时挂多个独立预览 | 低到中：退化为内置 `sandbox` 预览（无 localStorage/ESM/相对资源）；真实 origin 需求改走共享案台（对 HTML 成果可满足），但共享案台 UX 更重、要求有效会话与 cwd，且无“轻量独立预览” |
| 实现复杂度 | **高**：新信任 UI/状态、allowlist 资源发现或复制隔离、授权缓存/撤销、Host 校验、token 改造、测试矩阵；仍是第二套服务 | **中高**：要把遗留预览语义迁到 M2 模型（需要 session/artifact 登记、或新增 preview-only 模式）；否则只能让点击直接进共享案台（实质接近 C）；还需扩 MIME/扩展名、解决多预览能力模型、固定端口策略 | **最低**：主要是停用/删除注册、Host、服务与测试/文档；但需做用户可见迁移说明与 profile 清理 |
| UX/用户成本 | 每次首次打开要显式信任；动态资源可能缺；需要撤销/退出入口；对“随手看个 HTML”是摩擦 | 若走共享案台：一键进入、带批注画布（比纯预览重）；若保留轻量预览：需新增 preview-only 模式，成本高 | 点击后先显示内置预览，再被共享案台自动替换（当前 M2b 行为）；无共享案台时停留在受限内置预览。**可预测、无额外确认** |
| 对当前 desktop 用户 | 影响小（插件本就未启用）；但会把一项高风险服务重新带回 | 影响小到中：点击路径已由共享案台承接；若为旧独立预览入口保留，需重新开放入口 | **最小**：现状已停用；需接受旧 origin 的站点数据不可访问、任意绝对路径预览消失 |
| 剩余风险 | 用户可能对恶意本地 HTML 点“信任”；用户同意后仍可把读取到的数据外发；allowlist 若包含敏感文件则仍有暴露 | 若不加 allowlist，同目录允许类型文件仍可被页面脚本读取；用户可能对共享案台里的不可信 HTML 点进；固定端口被占时服务直接失败 | 旧用户若依赖“轻量真实 origin 预览”会失去该功能（但当前产品已有共享案台替代）；旧 origin 存储不迁移；若其他机器/配置仍手动启用旧包，需另行清理 |
| 关闭 SEC-02 的条件 | 默认关闭 + 显式确认 + allowlist + realpath + 可撤销 capability + 可见退出（五者齐全） | **必须叠加**逐文件/逐目录 allowlist（或隔离副本）+ 显式信任，或把真实 origin 预览收敛到已确认的“可信本地开发”模式；仅“迁移到 M2”不足以完全关闭整目录读取面 | 停止注册扩展、停止启动服务并移除包/引用；为旧入口提供内置预览回退，真实 origin 需求指向共享案台 |

### 4.1 路线 A（若 D2 坚持保留）

**最低设计（R1-2 若判“保留”必做）：**

1. **默认关闭（default deny）**：不自动启动真实 origin 预览；下载/外部来源 HTML 默认走内置沙箱；只有用户对具体 HTML 或具体目录作显式确认后才启用。首次提示必须写明“页面脚本将获得真实 origin，可读取你确认范围内的文件并发起网络请求”。
2. **逐文件/逐目录 allowlist**：至少只提供 HTML 入口 + 用户确认的目录/文件集合，显式拒绝 dotfile、私钥类文件与越界符号链接；更稳妥的变体是只把页面声明需要的资源复制/镜像到隔离根（避免源目录任意文件被读）。动态请求不在清单内时给出用户可见的拒绝与“添加资源”路径，不能静默暴露整目录。
3. **realpath 包含**：对根、入口、每个资源分别 `realpath`；拒绝目标逃出真实根；处理符号链接（拒绝或重新校验真实目标）；同时校验 Host、仅 loopback、限制方法和字节数。
4. **可撤销 capability**：每预览独立 capability（不是全进程共享）；撤销入口在 UI 可用（关闭/停止信任/超时）；撤销后旧 URL 立即 403；token 不出现在响应头、日志或旧 query 兼容路径中；避免 `ACAO:*`。生命周期 disposer 必须 `await` 关闭；Tab 关闭/插件卸载触发清理。
5. **可见退出/降级**：预览条明确显示“真实 origin（已信任）”及“停止信任并退回内置只读沙箱”按钮；不把“只关开发者工具就自动净化”当作安全边界。
6. **Residual risk 必须登记**：一旦页面被信任，它仍可把读取的内容外发到网络；若要求更强，需评估限制 `connect-src` 对本地开发页的兼容性，不能假装 allowlist 阻断外发。

**A 不推荐的原因**：它保留第二套服务与完整的新授权 UI，工程量大，且仍要面对固定端口/跨重启 origin 的固有问题；在没有已证实保留需求时，投入产出比最差。若一定要做，也建议把文件服务核心抽成与 M2 共享的模块（即 A+B 结合），避免长期维护两套安全逻辑。

### 4.2 路线 B（共享网关）的可行性与剩余缺口

**可复用的已有安全机制（本轮源码核实）：**

- M2 服务：每个成果是独立子域 `http://<workbench-id>.localhost:<port>`，capability 只在路径；只允许 GET/HEAD；Host 头绑定（正常路由需 `wb-*.localhost:<port>`，`/health` 仅 `127.0.0.1/localhost:<port>`）（`packages/dsh-workbench/lib/m2-server.js:1-5,124-135,180-215`）。
- 路径与文件：分段解码拒绝 `..`/`.`/空段、编码斜杠、反斜杠、控制字符与 dotfile（`m2-server.js:137-149`）；每个目标 `realpath` 后必须位于真实根内；拒绝 dotfile、扩展名白名单（`ARTIFACT_EXTS`）、8MB 上限（`m2-server.js:28,46,151-176`）；HTML 只加 `frame-ancestors` CSP 与 `CORP: same-origin`，脚本可用（`m2-server.js:37-45,170-176`）。
- 成果根：真实根为入口文件 `dirname`，且必须在权威会话 cwd 内；capability 为 24 字节随机（48 hex），只对会话当前成果有效；切换/移除即撤销旧 cap；`resolveCap` 还检查 `available`（`m2-manager.js:416-429,994,1027,1710-1742,1797`）。
- 已验证：M2a 真机验证了每成果稳定子域、localStorage/IndexedDB 跨完整重启保留、A/B 站点存储互不可见（`docs/m2a-acceptance-report.md:34,122-130`）；离线 D1 覆盖错/旧/撤销 capability、错误 Host、穿越、符号链接逃逸、跨会话等（同报告 37 行）。M2b 新点击入口走 `manager.present` 同一套路径/扩展名/越界校验（`docs/m2b-acceptance-report.md:11`）。

**但不能直接等同于“遗留预览的替代”的缺口：**

1. **目录读取面仍在**：M2 提供入口所在目录树内所有允许扩展名的非点文件（`.json/.js/.css` 等，含子目录），不止页面声明的资源。因此只把遗留服务换成 M2 而不加 allowlist，P1 的“整目录”问题只是从“任意文件+dotfile+符号链接逃逸”缩成“目录树内允许类型且真实路径内”；仍未满足审计 05 “不能只补 realpath、必须收紧目录/资源授权”。如果 D2 认为共享案台用户已接受该边界，需要显式记录残余风险；但这不能被表述为“SEC-02 已关闭”。
2. **能力模型不同**：M2 每会话只有当前成果有 cap，切换成果即撤销前一个；遗留预览可同时挂多个独立页面。要提供“轻量独立预览”的等价能力，需要新增 preview-only 模式/多活动 cap 设计，不能直接套用现有 manager。
3. **依赖会话与工作区 cwd**：M2 要求权威会话与 cwd 内路径；遗留 `/resolve` 接受任意绝对路径。收敛后会失去“预览工作区外任意 HTML”的能力（这可能正是安全收益，但属于 UX/范围变更，须 D2 明确）。
4. **资源类型/端口**：M2 的 `ARTIFACT_EXTS` 不含 `.txt/.md/.csv/.pdf/.wasm/.map` 等（`m2-server.js:28`），固定 45831 且冲突即失败（`docs/audit-20261227/03-architecture-performance.md:298`；M2a 报告端口冲突测试）。若目标页面用到这些类型或依赖端口可用性，需要扩展并回归。
5. **UX**：走 M2 当前唯一画布就是共享案台（M6h 交互更重），不是“轻量预览”。若产品要保留轻量预览，必须在 M2 上加新 UI 模式，复杂度接近 A。

**结论**：B 是架构上正确的收敛方向，但仅当与“显式信任 + 逐文件/逐目录 allowlist”组合时才能完全关闭 SEC-02；对当前 desktop，最省事且可验证的 B 形态其实就是让点击路径全走共享案台——这已经存在（M2b），因此进一步推理会收敛到 C（删除遗留服务），除非 D2 明确要恢复独立轻量预览。

### 4.3 路线 C（弃用/下线）的迁移、降级与回退

**R1-2 若判“弃用”，建议动作（均为后续实现项，不在 R0 执行）：**

1. **默认关闭与停服**：移除 `documentPreviews` 注册和 `ctx.connection` 路由注册，停止任何 `LivePreviewServer` 启动；不再把 legacy 包列为 profile 依赖/bundle。删除旧 query token 兼容与 `release` 死代码。
2. **用户可见迁移**：
   - 对当前 desktop 这类已装 `dsh-workbench` 的配置：点击 HTML 仍由共享案台自动接管（M2b 已验收，场景 A/B 通过）；提示文案中明确“真实 origin 预览请使用共享案台”。
   - 对未装 `dsh-workbench` 的配置：回退到内置 `sandbox` HTML 预览；在 README/CHANGELOG/发布说明中写明其限制（无 localStorage/ESM/相对资源），并给出安装共享案台作为真实 origin 替代的路径。功能入口若需要“关闭后仍然可见的说明”，可在删除前的一个版本由旧插件或共享案台显示一次迁移提示（属 R1 代码改动，需 D2 批准）。
   - 不建议在 39417 上继续对一个“只显示提示页”的服务保活；那样仍保留一套 loopback 生命周期。
3. **旧数据**：旧 `http://127.0.0.1:39417..39428` origin 的 localStorage/IndexedDB **不会自动迁移**到共享案台的 `*.localhost` 每成果 origin。浏览器中是否仍有数据本轮未读取；若 D2 认为有保留价值，需先确认是否存在真实数据再决定是否做导出工具。**没有先确认需求前，不建议承诺迁移工具。**
4. **回退**：保留 Git 历史/旧包与旧目录 `/Users/xudong/Documents/deepseek-harness/default-workspace/packages/html-live-preview`；紧急情况下可通过 pin 旧版本 + 恢复 profile 依赖/bundles 并重启回到旧行为，但回退会重新引入 CMP-01 P1，必须带明确风险提示、仅用于临时排障且不得用于不可信 HTML。正常回退到“内置预览/共享案台”则不需要恢复服务。
5. **清理清单**：删除 `packages/html-live-preview`（或归档标记）；从根 `package.json` 测试/脚本中去掉其 `verify` 引用（`package.json:11-12` 仍含 `html-live-preview`）；删除/归档 `docs/m0-migration.md`、`docs/compatibility.md`、README、CHANGELOG 中把它当当前能力的表述；把 `docs/audit-20261227/06-remediation-iteration-plan.md` 的 SEC-02 修复路径与实际决定对齐（D2/D3 后）。
6. **验收**：profile 无该依赖/bundles；DSH 重启后 39417–39428 无监听；点击 HTML 在有无 `html-live-preview` 两种情况下都不再请求 `/api/html-live/*`、最终进入共享案台或内置预览；旧测试不再要求该包存在。

**用户影响评估（当前证据）**：desktop/web profile 均未启用；当前 Host 未加载；M2b 已证明不装该插件时点击路径仍可达共享案台；因此当前 desktop 的正常点击体验预计无变化（M2b 场景 B）。**不能验证**的是：其他机器/未检查 profile 是否手动启用、用户是否在别的配置下仍依赖该插件；以及旧 origin 站点存储/旧 HTML 书签的影响。

---

## 5. D2 待决问题与证据缺口

### 5.1 D2 必须回答的问题（本盘点不代答）

| 编号 | 问题 | 建议/默认 |
| --- | --- | --- |
| D2-Q1 | 是否还需要“不进入共享案台、直接打开轻量 HTML 预览”的独立入口？ | 若否：选 C。若是：不要把默认开启；进入 Q2 |
| D2-Q2 | 若保留，选 A 还是 B？是否接受把“显式逐文件/逐目录确认 + allowlist + 可撤销能力”作为最低门槛？ | 推荐 A+B 结合（共享网关 + 显式信任/allowlist）；**不接受**仅加 realpath/去 ACAO 后保留默认开启 |
| D2-Q3 | 是否接受失去旧 `127.0.0.1:394xx` origin 的 localStorage/IndexedDB 与“任意绝对路径 HTML 预览”？ | 当前无证据表明需要保留；接受则按 C 迁移；不接受需另立项评估导出/路径范围 |
| D2-Q4 | 共享案台可接受作为“真实 origin”HTML 的唯一替代吗？其固定 45831、单当前成果 capability、允许扩展名范围是否算功能缺口？ | 建议明确记录：M2b 已覆盖点击路径；M2 的目录读取残余面与扩展名/多预览差异需 D2/D3 知悉 |
| D2-Q5 | 若选 C，是否需要“删除前一个版本的可见弃用提示/过渡期”？由谁发布说明？ | 至少 README/CHANGELOG/发布说明；一次性 UI 提示需排入 R1 范围 |

### 5.2 证据缺口（不得在后续报告中补签为“已验证”）

1. **使用频次**：无遥测、无访问日志；未读取用户 HTML/session 内容与浏览器站点存储 → 不能证明使用/不使用频率，不能证明浏览器是否留有旧 origin 数据。
2. **本轮未做浏览器 PoC**：P1 依赖审计 05 已有的服务端复现（`.env` 200、`/etc/hosts` 符号链接）与本轮源码核对；未在本轮重新执行攻击 payload/浏览器外发链。
3. **内置预览行为**：opaque origin、`localStorage` SecurityError、ESM/相对资源失败、关闭 devtools 时的 DOMPurify+CSP 行为，均来自源码注释与历史审计（`client.js:4-10`、`lib/server.js:5-9`、05 CMP-01），非本轮对安装态 DSH 重新实测。
4. **遗留预览的自动化覆盖**：仓库 verify 不覆盖 localStorage、实际浏览器 ESM 执行、符号链接、`.env`/dotfile、Host、`ACAO`/`X-HtmlLive-Token`、`/health` 不鉴权、撤销、跨重启稳定 origin；M0 真机 smoke 是唯一用户侧功能记录（`docs/compatibility.md:52-56` 亦承认未测范围）。
5. **M2 替代能力的覆盖边界**：M2a 真机验证的是每成果 localStorage/IndexedDB、跨重启、A/B 隔离；M2 的浏览器实际 ESM 模块执行与 `.mjs` 路径本轮未重新跑真机验证（只核实了它的 ESM 引用解析回归与 MIME 类型支持）。M2 允许扩展名/多预览/固定端口的差异见 §4.2。
6. **其他 profile/机器**：只检查了本机 `desktop` 与 `web` 两个 profile；未枚举或断言其他机器、其他 DSH_HOME、或手工改动过的安装。旧包仍存在于 `default-workspace` 目录（只读核实），不能当成“已删除”。
7. **路由鉴权**：`/api/html-live/*` 经 `ctx.connection.fetch.register`，Connection 层鉴权是否与 GUI 一样强制、是否可被非本页调用，本轮仅依据审计的“Host/Origin 准入与鉴权由 Connection 承担”记录（`docs/audit-20261227/README.md:58`），未做未授权请求实测。

### 5.3 引用约定（本轮因审计文件名较长，以下为完整路径）

- 审计 03：`docs/audit-20261227/03-architecture-performance.md`
- 审计 02：`docs/audit-20261227/02-frontend.md`
- 审计 05：`docs/audit-20261227/05-dsh-conformance-matrix.md`
- 审计 06：`docs/audit-20261227/06-remediation-iteration-plan.md`
- M2b 验收：`docs/m2b-acceptance-report.md`
- M2a 验收：`docs/m2a-acceptance-report.md`
- M0：`docs/m0-migration.md`
- 兼容性：`docs/compatibility.md`

---

## 6. 只读边界与本轮未做事项

- **只读文件**：`packages/html-live-preview/**`、`packages/dsh-workbench/{client-m2.js,lib/m2-server.js,lib/m2-manager.js,verify-m2b-live.mjs,...}`、`README.md`、`docs/**`、`package.json`、`/Users/xudong/.dsh/profiles/{desktop,web}/package.json`、desktop 的历史备份/插件管理日志、`ps/lsof`/本地 `/health` 探测。
- **未做**：未修改任何源码、profile、cordis 配置；未启动/重启 DSH、未运行任何 test/verify 脚本（固定端口/可能写临时或提交的 PNG）；未向浏览器注入脚本、未打开或读取用户 HTML 文件；未读取 localStorage/IndexedDB/session 用户内容。
- **写入**：仅本文件 `docs/evidence/remediation-r0/research/preview-inventory.md`（及为容纳它新建的 `research/` 目录）。工作树此前已有未跟踪的 `docs/audit-20261227/` 与 `docs/evidence/remediation-r0/`（由其他任务产生），非本轮改动。
- **证据等级提醒**：本文件不构成 D2 决策记录，不关闭任何审计项；`SEC-02` 仍为 P1，直到按 D2 选路实现并验收。推荐 C 不等于已批准弃用。
