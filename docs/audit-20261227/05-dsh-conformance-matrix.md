# 05 · DSH 官方规范符合性矩阵

> 审查对象：`dsh-side-workbench`，commit `51a452a`（2026-12-27）  
> 审查范围：包与 Cordis 接缝、Web Client、Connection/Remote、存储、文件系统、生命周期、扩展方式  
> 官方基线：[DSH 官方文档](https://deepseek-harness.github.io/deepseek-harness/)（2026-12-27 抓取并逐页核对）  
> 交付物：本报告与 `05-dsh-conformance-evidence.json`；未修改任何生产源码、配置或测试  
> 关系：本文补齐 `03-architecture-performance.md` 未展开的“规范条文—实现证据”对应关系；同源信任边界、性能、并发问题以 03 为主，不重复计数。与并发产出的 `04-release-quality.md` 存在 REL-02/03/07 重叠，同一根因采用 04 的定级并交叉引用，不另计新项。

## 0. 结论摘要

**结论：不能判定为“完全符合 DSH 官方规范”。** 仓库当前能够在本地 monorepo 中运行，迁移相关断言也已有覆盖，但“功能工作”不等于“接口与架构符合官方契约”。本线共列 7 项：**新发现或重新定级 6 项（P1 × 1、P2 × 4、P3 × 1）**，另有 1 项与 04 号报告同根因，采用其 P1 定级并补充合规视角。

| 编号 | 级别 | 类别 | 结论 | 状态 |
| --- | :---: | --- | --- | --- |
| CMP-01 | **P1** | 安全 / Web 服务 | `html-live-preview` 把“打开一个 HTML”扩大为“向页面脚本开放整个目录”：可读同目录 `.env` 等任意文件；符号链接可逃出挂载根 | **已在服务端复现**；03 §4.7 原列 P2-5，证据支持上调为 P1 |
| CMP-02 | P2 | 架构 / 客户端-宿主契约 | 13 条管理路由以手写 Fetch JSON 协议实现 Controller 操作；前端硬编码路由并轮询，未走 Remote/stream | 静态确认；官方表述为“应”的架构基线 |
| CMP-03 | P2 | 前端 / 可维护性 / 隐私 | 客户端直接读取宿主内部 DOM 属性、输入框和会话文本，依赖整页 `MutationObserver` | 静态确认 |
| CMP-04 | **P1** | 发布 / 包边界 | `dsh-workbench` 经相对路径导入包外 `workbench-core`，npm 包内不含它；三个插件均缺 `engines.dsh` 与 peer 依赖 | `npm pack --dry-run` 确认；与 04 号报告 REL-03 同一根因，采用其 P1；版本声明缺失对应 REL-07（P2） |
| CMP-05 | P2 | 架构 / 文件系统接缝 | 用户文件读取、写回、历史快照、监听均直接使用 `node:fs`，未使用 `ctx.fs`，不继承 FS 后端与策略机制 | 静态确认 |
| CMP-06 | P2 | 生命周期 | 客户端在模块级安装 `MutationObserver` 与调试全局，卸载/重载时无清理；观察范围是整页 `body` | 静态确认 |
| CMP-07 | P3 | 数据 / 契约 | Storage domain spec 用自写 `.parse` 鸭子类型，未使用 zod 与 `defineDomain` | 静态确认 |

**做对了、应当保留的部分：**

- Host 与 Client 都声明了 Cordis 服务注入；Host 路由和 `html-live-preview` 路由在 `ctx.effect` 中注册（CMP-06 是客户端例外）。
- 两个 Web 入口使用 `exports["./client"]` + `dsh.client` 声明；`html-live-preview` 客户端正确声明了 `slots`、`locale`、`documentPreviews` 三项。
- `html-live-preview` 是“extension”优先级的 `documentPreviews` 扩展，不是修改宿主内置渲染器；M6g 的缺注入问题在当前提交已修复。
- 主路径使用 `ctx.storageDomain.open`、`ctx.sessions`、`ctx.tools`、`ctx.systemPrompt`、Slots 与 `sidebarRight` 服务，而不是接管宿主入口。
- M2 成果服务的入口与资源路径做 `realpath` 包含检查；写回使用 `baseRevision`、原子替换和补偿。这些是高价值的安全/一致性实现，应与 CMP-01 的遗留预览修法区分。

**最优先的一件事：** 先处理 CMP-01。它不是“加一个 `realpath` 就结束”的问题：即使堵住符号链接，页面脚本仍能按相对 URL 读取同目录 `.env`、`config.json`、私钥等文件。必须同时解决“整目录对不可信脚本可读”的授权模型。

---

## 1. 官方规范基线

下表只列与本仓库实际接缝相关的条文。规则强度分为：

- **契约**：违反会导致加载失败、接口不成立，或明确突破官方生命周期/包格式；
- **架构基线**：官方文档给出的分层方式，绕过仍能运行，但失去生成类型、策略或可替换性；
- **发布要求**：面向标准 DSH 插件交付时必需，当前私有本地模式可暂缓但不能宣称发布合规。

| 主题 | 官方材料 | 本文采用的规范点 |
| --- | --- | --- |
| Web Client 分层 | [Web Client](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client) | “Controller 操作应进入生成的 Remote method 或显式 Remote stream；功能自有的下载则注册精确 Fetch 路由”“功能包依赖生成的 service face，而不依赖 Gateway 实现或 Host 包的运行时 entry” |
| Client 模块 | [Client 模块](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/client-modules) | 包声明 `dsh.client`（`platform: 'web'`）并从 `exports["./client"]` 导出构建好的 bundle；客户端资源由 Client Modules 负责生命周期与清理 |
| 扩展点 | [Slots](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/slots) | UI 扩展通过 Slots 与注入服务装配；主题变量、locale 是插件可复用的公开界面接口 |
| 插件发布与版本 | [打包与发布插件](https://deepseek-harness.github.io/deepseek-harness/develop/basic/publish) | 用 `engines.dsh` 声明支持的 DSH SemVer；未声明时按 `@deepseek-ai/dsh*` peer 依赖范围检查兼容性 |
| Cordis 生命周期 | [生命周期与副作用](https://deepseek-harness.github.io/deepseek-harness/develop/cordis-tutorial/02-lifecycle-and-effects) | 服务注入由 `inject` 声明；`fiber.dispose()` 等待异步 disposer；自建资源通过 `ctx.effect` 返回清理函数 |
| 存储 | [存储](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/storage) | 领域由拥有包以 spec 声明一次；schema 用 zod，`defineDomain(spec)` 在加载时校验领域身份/版本/布局并保留推断类型 |
| 文件系统 | [文件系统](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/filesystem) | `ctx.fs` 是可选的文件能力接缝；消费方通过 provider 解析目标并分发 `fs/*` 策略；直接使用宿主本地 `node:fs` 会绕开该层 |
| Web 承载 | [HTTP 服务器](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server) | 路由由 Web 服务与 Connection 承载；自建 HTTP 服务不自动获得 Host/Origin 准入、鉴权、请求体约束与统一生命周期 |

> 说明：官方页面用“应”“建议”的地方，本文标为架构基线而非运行时硬错误；但用户问的是“是否完全符合”，这些偏离仍应如实列账。

---

## 2. 方法与证据口径

| 方法 | 覆盖 | 局限 |
| --- | --- | --- |
| 逐文件静态阅读 | 三个插件清单、Host 入口、M2 manager、客户端、遗留预览服务、评审资源包 | 不是全仓每行的形式化证明；未重跑全部离线测试 |
| 官方文档对照 | 上表 8 个页面及其条款 | 文档站为抓取日内容，未固定具体 DSH 版本；条文判定不依赖猜测的未公开接口 |
| 隔离目录 HTTP 复现 | `LivePreviewServer` 导出类；临时目录、哑值、`/etc/hosts` 符号链接 | **服务端**读取已实测；未在真实用户会话或真实秘密文件上测试，未执行浏览器内自动外传 |
| 打包清单检查 | 在 `packages/dsh-workbench` 执行 `npm pack --dry-run --json` | 未把单包安装进干净 DSH profile；缺失依赖与路径越界是静态可判定事实 |

环境：macOS / Node `v24.14.1`。证据 JSON 位于 [`05-dsh-conformance-evidence.json`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/audit-20261227/05-dsh-conformance-evidence.json>)。

---

## 3. 合规矩阵

状态口径：**符合** / **部分符合** / **偏离** / **不适用**。行号均以 `51a452a` 为准。

### 3.1 包、Cordis 与发布

| 编号 | 官方要求 | 强度 | 现状与证据 | 结论 |
| --- | --- | --- | --- | --- |
| P-01 | Web 插件经 `dsh.client` + `exports["./client"]` 提供浏览器入口 | 契约 | `dsh-workbench` 的 `exports["./client"]`、`dsh.client.platform=web` 与 `immediately` 齐全（[package.json:8-31](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/package.json#L8-L31>)）；预览包同样声明 | **符合** |
| P-02 | 插件声明支持的 DSH 版本与 peer 兼容范围 | 发布要求 | 三个插件包都没有 `engines.dsh`、`peerDependencies` 或 `dependencies`；见 [dsh-workbench/package.json:1-32](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/package.json#L1-L32>) | **偏离**，REL-07（P2）/ CMP-04 |
| P-03 | 包只在自身边界内解析运行时依赖 | 契约 | `dsh-workbench` 的入口与库用 `../workbench-core/index.js`、`../../workbench-core/index.js` 导入未声明的包外模块（[index.js:19](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L19>)、[m2-manager.js:12](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L12>)） | **偏离**，REL-03（P1）/ CMP-04 |
| P-04 | Host 只声明实际依赖的 Cordis 服务 | 契约 | `dsh-workbench` 注入 `tools, connection, systemPrompt, storageDomain, sessions`（[index.js:24](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L24>)）；预览 Host 注入 `connection`（[html-live-preview/index.js:18](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/index.js#L18>)） | **符合** |
| P-05 | 客户端服务依赖通过 `inject` 声明 | 契约 | 工作台客户端注入 `slots, sidebarRightTabs, sidebarRight`（[client-m2.js:2544](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L2544>)）；预览客户端注入 `slots, locale, documentPreviews`（[html-live-preview/client.js:209](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/client.js#L209>)） | **符合** |
| P-06 | 自建路由在 `ctx.effect` 内注册并在卸载时释放 | 契约 | Host 工作台路由集中在 effect 内（[index.js:267-300](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L267-L300>)）；预览 resolve/status 亦然（[index.js:96-112](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/index.js#L96-L112>)） | **符合**（仅指路由注册） |
| P-07 | 所有异步资源归入 Cordis disposer，`dispose` 等待其结束 | 契约 | Host 路由无问题，但预览 `server.dispose()`、manager 释放仍以 `void` 调用；详见 03 §4.11 | **偏离**（跨章引用 P2-6） |
| P-08 | 客户端自建资源随插件卸载回收 | 契约 | 模块级 `MutationObserver`、重试 timer、调试全局没有交给 `ctx.effect`；见 CMP-06 | **偏离**，CMP-06 |

### 3.2 服务接缝与传输

| 编号 | 官方要求 | 强度 | 现状与证据 | 结论 |
| --- | --- | --- | --- | --- |
| S-01 | 宿主 HTTP 能力经 Connection 注册并接受其准入 | 契约 | `dsh-workbench` 的 13 条 `/api/dsh-workbench/m2/*` 路由与预览 resolve/status 都经 `ctx.connection.fetch.register`（[index.js:268-289](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L268-L289>)） | **符合**（注册方式本身） |
| S-02 | Controller 操作用生成 Remote method / Remote stream；Fetch 仅用于下载 | 架构基线 | 13 条路由承载状态、打开/选择、写回应用与撤销等动作，全部为手写 JSON；客户端硬编码 `WB_ROUTES` 并用 `fetch` 调用（[client-m2.js:19-31](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L19-L31>)） | **偏离**，CMP-02 |
| S-03 | 功能包依赖生成的 service face，而非 HTTP/Gateway 形态 | 架构基线 | 浏览器端直接拼 `/api/dsh-workbench/m2/...` 与 `/api/html-live/...`，Host 与 Client 之间没有生成类型或共享服务接口 | **偏离**，CMP-02 |
| S-04 | 不为插件能力另起不受 Web 服务统一治理的 HTTP 服务 | 架构基线 | M2 只读成果服务与 `html-live-preview` 各自监听 loopback；预览的独立 origin 是已获用户批准的路径 B，但 M2 独立服务仍是架构例外（03 §4.7、§4.8） | **偏离（已批准的路径 B + 未完全收敛）**；其中安全缺陷见 CMP-01 |
| S-05 | 文件读写走可替换、可施加策略的 FS 接缝 | 架构基线 | Host 未注入 `fs`；`m2-manager.js`、`m4-history.js`、`m6-writeback.js` 直接导入 `node:fs`（[m2-manager.js:5](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L5>)、[m4-history.js:6](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m4-history.js#L6>)、[m6-writeback.js:8](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m6-writeback.js#L8>)） | **偏离**，CMP-05 |

### 3.3 前端与服务扩展

| 编号 | 官方要求 | 强度 | 现状与证据 | 结论 |
| --- | --- | --- | --- | --- |
| U-01 | UI 通过官方 Slots / 服务扩展，不接管宿主布局 | 契约 | 工作台注册 `sidebarRight`、文档入口 action Slots；预览通过 `documentPreviews` 的 extension 优先级接管 HTML 正文（`client.js:209-238`、`client-m2.js:2544-2576`） | **符合** |
| U-02 | 主题/语言优先使用公开服务或 token | 架构基线 | 预览客户端使用 `--dsw-alias-*` 变量并提供中英字典（[client.js:44-70](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/client.js#L44-L70>)）；工作台客户端直接读 `body[data-ds-dark-theme]`、硬编码 `lang:"zh-CN"` 与大量中文（[client-m2.js:510-522](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L510-L522>)） | **部分符合**，并入 CMP-03 |
| U-03 | 客户端不依赖宿主未公开的 DOM 结构获取业务状态 | 架构基线 | 读取 `[data-chat-flow-kind]` 的 `innerText`、猜 `textarea/[contenteditable]`、调用 `document.querySelectorAll` 找会话流，依赖宿主会话渲染实现 | **偏离**，CMP-03 |
| U-04 | 客户端连接宿主服务，而不是把状态同步建立在整页 DOM 监听上 | 架构基线 | `MutationObserver` 监听 `document.body` 的 `subtree/childList/characterData`，并在每次对话 DOM 变动后做文本解析与批次状态同步（[client-m2.js:916-923](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L916-L923>)、[client-m2.js:1018-1026](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L1018-L1026>)） | **偏离**，CMP-03 + CMP-06 |
| U-05 | 动态资源、样式和监听器由模块生命周期统一释放 | 契约 | 观察器与调试句柄在 apply 时创建、无卸载路径；详见 CMP-06 | **偏离**，CMP-06 |

### 3.4 数据与安全

| 编号 | 官方要求 | 强度 | 现状与证据 | 结论 |
| --- | --- | --- | --- | --- |
| D-01 | 持久化通过 Storage Domain 的 schema/版本机制 | 契约 | `index.js` 注入 `storageDomain` 并调用 `open`；`M2_DOMAIN_SPEC` 声明 `sessions`、`workbenches` 两表；已有损坏记录修复策略 | **基本符合** |
| D-02 | 领域 schema 用 zod 声明，经 `defineDomain` 在加载时校验 | 契约 | `SESSION_SCHEMA`、`WORKBENCH_SCHEMA` 是自写 `{parse}` 对象，未使用 zod/`defineDomain`（[m2-manager.js:181-190](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L181-L190>)） | **部分符合**，CMP-07 |
| D-03 | 多进程/多实例不依赖进程内串行假设 | 可靠性基线 | `_run` 只串行单进程，跨进程无锁；历史目录也直接写文件系统 | **偏离**（03 §4.4，不重复计） |
| D-04 | 用户内容路径必须在授权根内，符号链接需要真实路径包含校验 | 安全契约 | M2 已做 `realpath`/包含校验；预览只做 `resolve` + `stat`，未做 `realpath`（[server.js:259-269](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L259-L269>)） | **预览不符合**，CMP-01 |
| D-05 | 可执行内容不得自动得到宿主或同目录敏感数据的权限 | 安全基线 | `html-live-preview` 允许内联脚本并挂载整目录；M2 评审壳与产物同源的问题见 03 §4.1 | **偏离**；CMP-01 已在服务端复现，03 §4.1 继续有效 |
| D-06 | 将历史/大对象放入统一存储与迁移模型，或明确声明独立存储契约 | 架构基线 | 历史快照由 `m4-history.js` 直接 `mkdir/writeFile/rename` 写入 `DSH_HOME` 侧目录，不在 Storage domain 中；目录路径由 `index.js` 计算（[m2-manager.js:236-238](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L236-L238>)） | **偏离（可由 ADR 明确接受）**；与 CMP-05 同根 |

---

## 4. 新增/重新定级发现

### CMP-01 [P1][安全/预览服务] 打开一个 HTML，即可读整个目录；符号链接还能逃出目录

**违反的基线：** 官方内置 HTML 预览采用沙箱不是为了额外功能，而是不可信内容边界；`dsh-workbench` 自己在 03 §4.1 也把产物脚本视为可能被攻破的一方。路径 B 让用户 HTML 获得真实 origin 与 ESM/`localStorage` 能力，这个决定本身已获批准（WI-254）；本发现不要求否定路径 B 的目的，但指出**实现把“服务页面及其声明的静态资源”扩大成了“服务目录内任意可读文件”**，超出了取得真实 origin 所需的最小范围。

**代码证据：**

1. `register(filePath)` 以 `dirname(filePath)` 为根建立 mount（[server.js:169-183](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L169-L183>)），同一目录内所有文件都映射在同一个 URL 前缀下。
2. `serveFile` 只做 `resolve(mount.dir, relative)` 的前缀判断，再 `stat`、`readFile`（[server.js:259-283](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L259-L283>)）。没有 `realpath` 包含；没有 dotfile 或敏感文件名拒绝；没有资源白名单。
3. 安全响应头只包含 `frame-ancestors`，没有 `default-src`/`connect-src`/`img-src` 等内容策略；并明确写“允许内联脚本”，还带 `Access-Control-Allow-Origin: *`（[server.js:77-89](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L77-L89>)）。
4. 嵌入的 HTML 在浏览器中可以读取自己的 `location` 取得 token 与 mount 前缀，再以同源 `fetch('.env')` 读任意兄弟文件。服务端没有对 `.env` 做任何拦截；浏览器响应头也没有 CSP `connect-src` 来阻止随后外传。

**实测 1：同目录 `.env` 直接可读（不依赖符号链接）**

在隔离临时目录创建 `page.html` 与 `.env`，用导出的 `LivePreviewServer` 注册页面、请求页面 origin 下的 `.env`：

```json
{"request":"GET sibling .env from page origin","status":200,"contentType":"application/octet-stream","body":"API_KEY=audit-sentinel-7f3a"}
```

响应 `200` 且正文就是哑测标记。**即使修复 `realpath`，这条仍然成立**，因为 `.env` 本来就在挂载根内。

**实测 2：符号链接逃出挂载根**

同一隔离目录创建 `leak.txt -> /etc/hosts`，请求 `leak.txt`：

```json
{"status":200,"contentType":"text/plain; charset=utf-8","leakedFirstLine":"##","target":"/etc/hosts"}
```

即 `stat` 会跟随链接，最终读到根外文件。这一条才可由 `lstat`/`realpath` 修复。

**影响：** 用户只要打开一个带脚本的 HTML（例如下载的页面、AI 生成的页面、第三方示例），而该目录或其子目录含 `.env`、CI 配置、私钥、个人数据文件，页面脚本即可读取这些兄弟文件；若目录存在指向根外的符号链接，则扩展到进程可读的任意文件。页面还可以把结果发往外部。这不是“必须本机已被控制”才会发生的问题，也不依赖知道其他 mount id。

**风险触发条件：** 已打开预览的恶意/失控 HTML + 挂载目录内存在敏感文件或符号链接。不需要用户点击额外按钮，只需页面脚本在加载时请求。日常使用中确实会有“项目根目录放 `.env`、旁边放演示页”的配置。

**建议修复顺序：**

1. **立刻（可独立上线）：** 对 `stat` 前先 `lstat`/`realpath` 并做包含性校验；拒绝 dotfile（至少 `.env*`、`.git*`、私钥/凭据类文件名）；移除 `Access-Control-Allow-Origin: *`（它不是本攻击的主因，但会扩大可读取面）。
2. **必须同时做（否则 P1 不消失）：** 不再把“任意目录”等同于“可公开静态根”。选项包括：只复制/allowlist 页面声明需要的资源到隔离根；或把真实-origin 预览明确限制为经用户确认的“可信本地开发”模式，默认下载/来自不可信来源的 HTML 仍走官方沙箱。是否保留路径 B 的默认开启，需要产品层面的显式决策，不应由 `dirname` 隐式决定。
3. **浏览器防线：** 为预览页设置可配置的 CSP（至少限制外连，或按“可信开发”模式明确豁免），并在 UI 显示该预览已获得真实 origin、脚本可读本地资源。
4. **回归：** 增加至少四条：兄弟 `.env` 拒绝/不可达；符号链接目标拒绝；dotfile 404/403；CSP/外传行为验证。同步把 03 §4.7 的 P2-5 升为 P1，并与 03 §4.1 的评审壳同源问题分开修、合并风险表。

**责任边界：** 根因在 `packages/html-live-preview`，不是 M2 的 `realpath` 检查；不要把 M2 的安全成绩外推到这个遗留预览服务。

---

### CMP-02 [P2][架构/传输] Controller 操作以手写 Fetch JSON 协议实现

**官方基线：** Web Client 文档规定“Controller 操作应进入生成的 Remote method 或显式 Remote stream；功能自有的下载则注册精确 Fetch 路由”，且“功能包依赖生成的 service face，而不依赖 Gateway 实现或 Host 包的运行时 entry”。

**证据：**

- Host 用 `ctx.connection.fetch.register` 注册 `state`、`select`、`target/inserted`、`target/clear`、`open/ack`、`applied`、`activate`、`entry`、`remove`、`retry`、`repair`、`writeback/apply`、`writeback/undo` 共 13 条（[index.js:268-289](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L268-L289>)）；其中 12 条是 POST，承担打开、选择、写入、撤销等控制动作。
- 浏览器端没有调用 Remote 服务，而是硬编码 `WB_ROUTES` 与写回路径（[client-m2.js:19-31](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L19-L31>)），直接 `fetch('/api/...')`。
- 状态同步采用轮询：`useReviewM2State` 每 700ms 请求 `state`（[client-m2.js:1041-1056](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L1041-L1056>)），自动打开监听的定时器为 1000ms（[client-m2.js:2582-2598](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L2582-L2598>)）。没有 Remote 的显式 `baseRevision`/取消/背压语义；写回的 `baseRevision` CAS 是另写在 JSON 里的业务字段。

**影响：** 当前功能可运行；偏离的代价是协议契约不是单一真源，Host 与 Client 的载荷、错误码、超时和轮询节奏需要人工同步（03 §4.9 已指出常量重复）。新增动作、类型变更或迁移到带生成类型的 Gateway 时没有编译期保障。轮询和对每会话状态的全量抓取也放大性能问题。

**建议：**

- 将控制面迁到 Remote method / 显式 Remote stream；下载与预览静态文件保留 Fetch。若当前纯 JS 包暂时无法接入生成器，至少抽出 Host 与 Client 共用的单一 schema/协议模块，并通过一个“客户端适配器”隔离 HTTP 细节，另立 ADR 记录临时豁免。
- 不要把 13 条 `fetch.register` 视为“完全符合”；注册方式符合 Connection 契约，与使用 Remote 的架构基线是两回事。

---

### CMP-03 [P2][前端/隐私/可维护性] 客户端把宿主 DOM 当业务 API

**证据：**

| 宿主内部细节 | 当前依赖 | 位置 |
| --- | --- | --- |
| 主题标记 | 直接 `document.body.hasAttribute('data-ds-dark-theme')`，并监听 `body` 属性/类变化 | [client-m2.js:510-522](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L510-L522>) |
| 输入框布局 | 猜测 `textarea, [contenteditable="true"], [role="textbox"]`，用几何位置、字号计算中文字符列宽 | [client-m2.js:532-557](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L532-L557>) |
| 对话流 | 选择 `[data-chat-flow-kind]`，直接读 `node.innerText` | [client-m2.js:860-875](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L860-L875>) |
| 批注回包同步 | 根据用户消息文本、批次标记及 AI 回复文本解析回包，再把状态/文本写入共享评审状态 | [client-m2.js:880-975](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L880-L975>) |
| 全页监听 | `MutationObserver` 监听 `document.body` 的 `subtree/childList/characterData`，每次变动调度同步 | [client-m2.js:1024](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L1024>) |

**为什么是官方规范问题：** 这些 DOM 属性、类名和布局不是 Web Client 的公开插件接口；官方扩展点是 Session 插槽、Slots、注入的服务与生成的服务面。工作台客户端把主题/对话/输入框/回包状态全部绑定到宿主渲染细节，升级 DSH 时即使官方 API 未破坏，也可能因 class、属性或 DOM 层级改变而静默失效。这不是“UI 风格不同”，而是分层边界被绕过。

**影响：**

1. **功能脆弱：** 回复状态同步、自动打开、输入框插入和主题跟随都依赖未承诺结构；宿主一改，功能可能不生错但“卡住/不更新”，比直接报错更难发现。
2. **数据面扩大：** 客户端读取整个对话流的 `innerText` 做匹配；这些文本进入评审壳的同源状态，而产物与评审壳同源（03 §4.1）。即使匹配逻辑本身没有把无关消息主动发给产物，攻击面仍扩大，且把敏感文本当作 DOM 字符串长期搬运。
3. **性能：** `MutationObserver` + 整页文本解析与 700ms/1000ms 轮询叠加，会话越长，无关 DOM 变动越多，越容易产生无效同步。

**建议：**

- 向 DSH 官方扩展点确认可用的会话消息/回复/输入框服务。优先用结构化 Session 事件或插槽 props 取代 DOM 文本解析；若官方暂时没有读取“当前回复是否已发出”的 API，应把需求作为 Host 侧扩展点提出，不在插件内长期依赖 DOM 选择器。
- 主题改用 `ctx.theme` 或 CSS token；语言用 `locale` 服务。把选择器、几何启发式集中到一个小而可替换的适配层，至少只监听会话容器并做 feature-detect 降级。
- 回归门禁不能只验证“宿主某版本下选择器能命中”，还应对未知 DOM 结构断言“兼容/安全降级”，避免错把宿主私有结构当稳定契约。

---

### CMP-04 [P1][发布/包边界] `dsh-workbench` 依赖闭包不自洽，版本兼容声明缺失

> **跨章口径：** `04-release-quality.md` 的 REL-01 侧重点是测试门禁，REL-02 是 `workbench-core` 自身漏文件，REL-03 已将 `dsh-workbench` tarball 无法导入定为 **P1**，REL-07 将 `engines.dsh` 缺失定为 **P2**。本项与 REL-03 是同一根因，不另计新发现；仅补充官方包边界/版本声明条款、合规矩阵映射与本线的 `npm pack` 清单证据，严重级别采用 P1。

**证据：**

- 三个插件包的 `package.json` 都没有 `engines`、`peerDependencies`、`dependencies`；例如 [dsh-workbench/package.json:1-32](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/package.json#L1-L32>)（版本为 0.2.0，但未声明支持的 DSH 范围）。官方发布页把 `engines.dsh` 作为 SemVer 兼容声明，未声明时回退检查 `@deepseek-ai/dsh*` peer 范围；当前两者都为缺失。
- `dsh-workbench/index.js` 从 `../workbench-core/index.js` 导入 `ERROR_CODES` 等；`lib/m2-manager.js`、`lib/workbench-manager.js`、`index-m1.js` 也从包外相对导入 workbench-core。`workbench-core` 是独立的私有 workspace 包（`@local/workbench-core`），而 `dsh-workbench` 的 `package.json` 没有把它列为依赖，`files` 只列本包目录。
- 在该包执行 `npm pack --dry-run --json`：共 26 个文件，`hasWorkbenchCore: false`。也就是说 tarball 里没有 `index.js` 运行时需要的 `../workbench-core/index.js`。当前 monorepo 能运行是因为 Node 解析到了仓库兄弟目录并存在 workspace 关系，不是因为包自身自洽。
- 评审包 `@local/dsh-review-workbench` 的资源依赖通过 `Symbol.for('dsh-workbench.extraShellAssets.v1')` 注册表接入（见 03 §4.8），也没有声明与 `@local/dsh-workbench` 的配套兼容范围。

**影响：**

- **发布阻断：** 把 `@local/dsh-workbench` 按官方 `npm pack`/安装方式交给另一台 DSH 时，导入 `../workbench-core/index.js` 会解析失败，整个插件无法加载。`html-live-preview` 与 `dsh-review-workbench` 单包可打包，但三个包之间没有版本配套约束。
- **升级风险：** 没有 `engines.dsh` 意味着安装器/宿主无法在启动前按声明范围拒绝不兼容组合；本次审查能做的只是对当前提交逐行核对，不能替代发布元数据。
- **私有本地模式：** 如果唯一交付目标是当前 monorepo 里本机运行，`@local` 命名和 `private:true` 是刻意选择，不应当作代码缺陷；但在此前提下也不能宣称满足标准插件发布规范。

**建议：**

1. 将 `workbench-core` 作为 `dsh-workbench` 的私有内嵌模块，或声明正式依赖并确保 `npm pack`/安装闭包包含它；为三个插件增加实际测试过的 `engines.dsh` 与必要的 `peerDependencies` 范围（不要凭空填版本，按目标 DSH 版本验证后确定）。
2. 增加“干净目录安装 tarball + DSH 装载”的发布门禁，而不只在源码 monorepo 里跑测试；把 `npm pack --dry-run` 的包含项和导入闭包检查纳入 CI。
3. 03 §4.8 的进程级资源注册表若要保留，应在包 README 与 ADR 中明确“两个包必须同版本配套”；更长期改为 Cordis 服务注入。

---

### CMP-05 [P2][架构/文件系统] 用户文件与历史快照绕过 `ctx.fs`

**证据：**

- `dsh-workbench` 的 Host `inject` 没有 `fs`；`m2-manager.js` 直接导入 `node:fs` 的 `readFileSync/statSync/lstatSync/realpathSync/watch`（[m2-manager.js:5](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L5>)），在测量、入口读取等路径直接读用户文件；`m6-writeback.js` 直接用 `openSync/writeSync/fsyncSync/renameSync` 写回用户文件（[m6-writeback.js:8](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m6-writeback.js#L8>)、[m6-writeback.js:113](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m6-writeback.js#L113>)）。
- 历史快照也由 `m4-history.js` 直接创建目录、写临时文件、`renameSync` 到 `DSH_HOME` 侧目录（[m4-history.js:90-109](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m4-history.js#L90-L109>)），不在 Storage domain 中，也不通过 FS provider 的能力面。
- 这不表示 manager 已经越过会话 cwd：M2 对入口/资源有 `realpath` 包含检查，03 §4.7 也认可这一部分。**问题在于绕过官方接缝后的行为不可替换：** `ctx.fs` provider 负责的目标解析、后端抽象、FS policy waterfall、版本/策略钩子都不会覆盖这些直接文件操作。若部署使用非本地 FS 后端或启用了 FS 策略，插件不会遵守，且无法通过官方机制观察/治理。

**影响：**

- DSH 扩展的可替换性与权限策略一致性下降；非本地/受限文件系统部署下功能直接失效。
- 历史目录成为“自有存储实现”，缺少官方 Storage 的版本/修复/迁移语义。03 §4.6 已把其原子性和孤儿回收列为 P2-4；本条只补充接缝偏离，不重复计算数据风险。

**建议：**

- 用户成果的读取、写回、监听优先改走注入的 `ctx.fs`（or 提供 `fs` 服务）；保留 M2 的自有路径安全检查作为第二道防线，不要因为改用 `ctx.fs` 就删除。
- 历史快照若需保留内容寻址大文件，使用 `ctx.fs` 的 blob 能力或明确声明“独立持久化适配器 + schema/version/GC”，并将适配器放入包边界；不要在 `index.js` 与 `m4-history.js` 之间散落路径推导。
- 为受策略限制的 fs provider 写一条集成断言：禁止写入时 manager 不会绕过策略直接落盘。

---

### CMP-06 [P2][生命周期] 客户端观察器、重试 timer 与调试全局不随插件卸载清理

**证据：**

- 模块级变量 `chatObserver`、`domSyncTimer`、`observerRetry`、review 缓存/帧表均在 `client-m2.js` 顶部定义（[client-m2.js:480-492](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L480-L492>)）。
- `ensureReviewChatObserver()` 在 `!document.body` 时用 250ms 重试最多 40 次；有 body 时创建 `MutationObserver` 并 `observe(document.body, {subtree:true, childList:true, characterData:true})`，**没有返回清理函数，也没有任何 `disconnect()` 路径**（[client-m2.js:1018-1026](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L1018-L1026>)）。
- `apply(ctx)` 一进入就调用 `ensureReviewChatObserver()`（[client-m2.js:2544-2547](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L2544-L2547>)），不经 `ctx.effect`；`apply` 还直接写 `window.__dshWorkbenchReview` 与兼容别名 `window.__dshReviewWorkbench`（[client-m2.js:2554-2563](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L2554-L2563>)），没有删除/恢复路径。
- 其它服务注册（Slots、sidebarRight 等）有 `ctx.effect`，但上述客户端全局资源没有。Cordis dispose 只回收插件通过 Cordis 注册的资源，不会自动撤销模块级 DOM 监听和 window 属性。

**影响：**

- 开发 HMR、禁用后重载、安装升级后重载等路径会叠加观察器与旧模块闭包；旧观察器仍读旧缓存并调用旧同步函数，造成内存/CPU 泄漏，也可能对已卸载插件的状态发通知。
- 观察范围是整页 `body` 的 characterData/childList；即便没有活跃 frame，回调仍会持续调度，整个会话运行期间成本无界增长。与 03 §4.11 的 Host 异步 disposer 问题性质相同但位置不同，合起来会让“卸载”看似完成、实际未完成。

**建议：**

- 把观察器创建/重试/断开全部放在 `ctx.effect` 中，返回的 disposer 清空 timer、`disconnect()` 并把 `chatObserver/domSyncTimer/observerRetry` 复位；或者在 `apply` 中创建每 apply 资源句柄，不依赖模块级单例。
- 调试句柄只在测试/显式开发开关下挂载，并在 disposer 中删除且仅删除“仍是本次挂载对象”的引用，避免抢占新挂载的实例。优先移除生产全局诊断；测试改用官方可注入的服务或测试入口。

---

### CMP-07 [P3][数据契约] Storage domain spec 未按 zod + `defineDomain` 声明

**证据：** `SESSION_SCHEMA` 与 `WORKBENCH_SCHEMA` 只是 `{ parse(value) { ... } }` 的鸭子类型对象，`M2_DOMAIN_SPEC` 是普通 `Object.freeze`（[m2-manager.js:181-190](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L181-L190>)）。官方 Storage 约定领域由拥有包用 zod 声明一次，`defineDomain(spec)` 在模块加载时校验领域名、表名、版本等并固定类型。当前的自写 validator 维持了运行时可用性，但绕过了加载期校验与 schema 类型推断，领域 spec 与校验逻辑由两份手工代码组成。

**影响：** 不是当前的运行故障，但未来若有人在 spec 中写错版本/表名、扩展新旧字段或迁移字段语义，错误可能到打开 Storage 时或运行时才暴露；与官方工具链、生成类型和领域升级检查脱节。与 03 §4.6 的原子性/GC 问题不同层。

**建议：** 用 zod schema 包裹或替换现有 validator，使用 `defineDomain`；为 schema 版本、旧数据兼容和坏记录保留用例。此项可排在 P1/P2 之后，但迁移时不要与 CMP-05 的大改绑定成一次性高风险变更。

---

## 5. 与 03 号报告的合并口径

| 03 项 | 本文关系 | 合并建议 |
| --- | --- | --- |
| 03 P1-1 同源信任边界 | 本文不重新计；CMP-01 是另一个独立入口的目录暴露 | 两个都必须修；CMP-01 的修复不能替代拆 origin/收紧评审壳；反之亦然 |
| 03 P1-2 测量无上限 | 本文不重新计 | 保持 P1 |
| 03 P2-5 / §4.7 遗留预览服务边界 | 本文已实测出 `.env` 同目录读取与符号链接逃逸 | 将其中“整目录可读 + 无真实路径校验”上调为 **P1**；保留“独立服务绕过统一网关”的架构偏离；修法与 CMP-01 合并 |
| 03 §4.8 全局资产注册 | 本文 P-08/CMP-04 引用其发布/兼容影响 | 不重复计数；如改为服务注入则与 CMP-02 的 service face 一并处理 |
| 03 §4.11 Host disposer | CMP-06 是 Client 侧独立问题 | 两条均保留；验收时同时测 Host 卸载与 Client 重载 |
| 03 P3-2 双实现/协议重复 | CMP-02、CMP-04 的根因/表现之一 | 迁移 Remote/schema 时顺带收敛；不要用“已经能运行”作为不修的依据 |

**与已批准决定的关系：**

- WI-254 的路径 B 使 HTML 获得真实 origin，满足 `localStorage`/ESM 需求。本文不把“使用独立 origin”本身列为违规；CMP-01 的问题是**把目录级可读能力无条件给了不可信页面**，且缺少最小权限边界。若决定继续保留默认路径 B，应显式登记剩余风险、控制目录与文件类型，并给出关闭/降级为官方沙箱的配置。
- M6g 的 `documentPreviews` 注入缺陷在当前提交已修复且已有负向断言，不再列为问题。

---

## 6. 建议排期（按“符合官方规范”的验收目标）

| 阶段 | 事项 | 验收 |
| --- | --- | --- |
| 0：立即 | CMP-01 止血与边界决策；CMP-04/REL-03 包闭包修复（若不立即发布，至少阻断“可用 tarball”的宣称） | 服务端/浏览器测试证明页面脚本不能读同目录 `.env`、不能跟随符号链接、外传受控；若保留可信预览，需有显式 UI 同意与审计记录；干净目录安装 tarball 能启动，或 README 明确当前不支持 tarball/npm 交付 |
| 1：短期 | CMP-02 的临时协议单源 + ADR；CMP-06 客户端资源收口；补齐 `engines.dsh` 与 peer 范围（REL-07） | 生产控制面不再靠无类型手写 JSON 散落；重载后旧 observer 已断开；干净目录安装 tarball 能启动；`engines.dsh`/peer 范围可由安装器检查 |
| 2：中期 | CMP-03 移除宿主 DOM 业务依赖；CMP-05 接入 `ctx.fs` 或有 ADR 的适配器；03 §4.11 Host 异步清理 | 用官方 Session/服务事件或兼容降级替代 DOM 解析；FS 策略禁用写时 manager 不落盘；卸载后端口/存储/观察器均已释放 |
| 3：持续 | CMP-07 Storage zod/`defineDomain`；Remote/stream 全量迁移；发布门禁与官方升级对照测试 | Storage spec 用单源 schema；Host→Remote→Client 类型贯通；每个 DSH 版本升级前有官方兼容矩阵 |

---

## 附录 A：复现记录

以下命令在审查时执行，均使用临时目录、无真实秘密、完成后关闭服务并删除临时目录。`LivePreviewServer` 是包导出的类，未启动用户会话中的插件实例。

**同目录 `.env`**

```text
临时目录: page.html + .env(API_KEY=audit-sentinel-7f3a)
register(page.html) 后请求: GET <page 所在 origin>/<mount>/<token>/.env
结果: status=200, contentType=application/octet-stream, body=API_KEY=audit-sentinel-7f3a
```

**符号链接**

```text
临时目录: index.html + leak.txt -> /etc/hosts
register(index.html) 后请求: GET <origin>/m/<mount>/<token>/leak.txt
结果: status=200, contentType=text/plain; charset=utf-8, 首行 "##"（/etc/hosts）
```

**tarball 清单**

```text
在 packages/dsh-workbench 执行 npm pack --dry-run --json
26 files; hasWorkbenchCore=false; hasDshReview=false
```

**未执行：** 真实 GUI 中的恶意页面自动外传、干净 DSH profile 的单包安装、真实用户文件泄漏验证、全仓回归重跑。上述为静态或服务端证据，浏览器外传路径依据同源 fetch 与 CSP 头推断，已在 CMP-01 明示。

## 附录 B：官方材料索引

- [Web Client 架构](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client)
- [Client 模块](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/client-modules)
- [Slots](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/slots)
- [存储](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/storage)
- [文件系统](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/filesystem)
- [HTTP 服务器](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server)
- [打包与发布插件](https://deepseek-harness.github.io/deepseek-harness/develop/basic/publish)
- [Cordis 教程：生命周期与副作用](https://deepseek-harness.github.io/deepseek-harness/develop/cordis-tutorial/02-lifecycle-and-effects)

> 本报告中的“官方要求”为对上述页面的摘述，具体接口签名与行为以实际 DSH 版本自带文档/类型为准。审查日期：2026-12-27；证据行号：`51a452a`。
