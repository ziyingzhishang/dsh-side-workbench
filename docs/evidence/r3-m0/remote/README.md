# R3-M0 · Remote 生成链（typert）与真实浏览器 Client 面调用 PoC

- 日期：2026-12-28
- 环境：macOS (darwin arm64)，DSH **0.4.0-rc.1**（`/Applications/DeepSeek Harness.app`），runner Node `v24.14.1`，Google Chrome headless（本机 `/Applications/Google Chrome.app`）
- 结论：**PASS** — `out/result.json` 中 `verdict: "PASS"`，**12/12** 断言通过；一元调用与流式调用均经真实 DSH Web Gateway 返回
- 性质：临时、仅测试用的第三方单包 PoC；不是生产代码；不修改仓库生产源码、真实 `~/.dsh` 或桌面 profile
- 关键前提：生成器要求 `@deepseek-ai/dsh-typert-protocol` 以**工作区包**形式参与分析（见 §4 发现 1）；因此生成工作区里包含一份未修改的协议源码副本，详见 §2

## 1. 方法与隔离边界

1. `run-poc.mjs` 把 `poc-workspace/` 复制到 `$TMPDIR/r3m0-remote-poc-*`；在临时副本里按锁定文件 `npm ci`，再编译 Host 面、运行 Typert 生成器、用 esbuild 打包 Client 面并包裹 `window.__ModuleLoader__`。
2. 设置 `DSH_HOME=<临时目录>/home`，用真实 DSH CLI 初始化隔离 web profile，把 `@local/typert-poc` 以 `link:` 安装进该 profile；profile bundles 仅为 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@local/typert-poc`，不加载 workbench / review 包。
3. 以临时空目录为 cwd 启动 `dsh web --no-open --port 0`，等待 stdout 给出带一次性 token 的真实地址；启动全新 headless Chrome（独立 `--user-data-dir`），用 CDP 导航到该地址。
4. 真实浏览器加载 PoC 的 `client.js`，后者调用生成的 remote 贡献：一元 `poc/state` 与流式 `poc/watch`；探针把结果写入 `window.__TYPERT_POC__`，runner 通过 CDP 读取并断言。
5. runner 同时监听 CDP 的 Network 事件，记录真实 HTTP 请求/响应与 WebSocket 帧；最后关闭 Chrome/DSH、清理临时 run root（成功路径 `runRootRemoved: true`）。`out/result.json` 是机器可读证据，`out/run.log` 是最终一次运行的 stdout。

未使用 `/tmp` 里此前的手工实验目录；runner 只依赖本目录内的 `poc-workspace/`、锁文件和本机 DSH/Chrome/Node。只写入本证据目录的 `out/` 与临时目录。

复现（在 `dsh-side-workbench` 仓库根）：

```bash
node docs/evidence/r3-m0/remote/run-poc.mjs
```

可覆盖 `DSH_APP_BIN`、`DSH_BIN`、`CHROME_BIN`；`KEEP=1` 保留本次临时 run root 供排查。首次运行会从 npm registry 安装锁定的生成依赖；成功退出码 0，失败保留 run root 并退出 1。

## 2. 被测对象与构建产物

### 2.1 第三方单包 `@local/typert-poc`

[poc-workspace/packages/typert-poc/package.json](poc-workspace/packages/typert-poc/package.json) 是唯一的被测 Host/Client 包：

| 出口 / 字段 | 指向 | 作用 |
| --- | --- | --- |
| `.` | `lib/index.js`、`lib/index.d.ts` | Host 插件入口，默认导出 `PocService` |
| `./client` | `lib/client.js` | 浏览器 Client 面（`dsh.client.platform = "web"`、`immediately: true`、`inject: ["@deepseek-ai/dsh-api-remotes"]`） |
| `./typert` | `lib/typert.host.js`、`lib/typert.host.d.ts` | 生成器产出的 Host face 元数据 |
| `./remote` | `lib/typert.remote-client.js`、`lib/typert.remote-client.d.ts` | 生成器产出的 Client remote 贡献（默认导出 `TYPERT_REMOTE`） |
| `./types` | `lib/types.js`、`lib/types.d.ts` | `PocState` / `PocWatchRequest` / `PocWatchFrame` 边界类型；源码在 `src/types.ts`，`src/index.ts` 重导出 |
| `dsh.bundle.patch` | `cordis.patch.yml` | 仅 `insert` 一条 `@local/typert-poc`，不手工声明任何路由/remote 方法 |

Host 源码 `src/index.ts`：`PocService extends TypertRemoteService`，`static inject = ['typert']`，构造器 `super(ctx, 'pocService', { namespace: 'poc' })`；仅用 `@Remote('state')` 与 `@Remote({ mode: 'stream' })` 标注 `state()` 和 `watch()`。Client 源码 `src/client.js`：`inject = ['remote']`，`ctx.remote.$mount(TYPERT_REMOTE)` 后通过 `ctx.inject(['remote:poc'])` 取得 `inner.remote.poc`，再调用 `state()` 与 `watch({ since: 7 })`。

### 2.2 生成工作区

- 生成依赖（`poc-workspace/package-lock.json` 锁定）：`@deepseek-ai/dsh-typert-generator@0.4.0-rc.1`、`@deepseek-ai/dsh-typert-protocol@0.4.0-rc.1`、`typescript@6.0.3`、`esbuild@0.28.2`、`zod@4.6.6`、`@deepseek-ai/cordis@4.3.0`。
- [generate.mjs](poc-workspace/generate.mjs) 用 `WorkspaceTypertGenerator(root).discover()` 发现 `@local/typert-poc` 的 Host face，调用 `generate(['@local/typert-poc'], ['host'])` 并把 Artifact 写回包内。
- [build-client.mjs](poc-workspace/build-client.mjs) 只做 `window.__ModuleLoader__.load({ id, factory(require) })` 包装；esbuild 保持 `zod` 为外部 `require`，生成 remote 的代码被内联进 `client.js`。
- [poc-workspace/packages/typert-protocol](poc-workspace/packages/typert-protocol) 是 `@deepseek-ai/dsh-typert-protocol@0.4.0-rc.1` 发布包 `src/`、`package.json` 与 `LICENSE` 的**原样副本**（前两者逐文件 `diff` 无差异），仅用于满足生成器的工作区符号归属；运行时依赖仍从 npm 安装的 `node_modules` 解析。根 `tsconfig.host.json` 把协议映射到该源码并引用两个工作区项目。

### 2.3 本次产物

`out/generated/` 保留本次生成的 Host/remote/类型产物与包装后的 `client.js`；`out/result.json` 的 `artifacts` 记录字节数与 SHA-256：

| 产物 | 字节数 | 说明 |
| --- | ---: | --- |
| `typert.host.js` | 6,003 | Host face descriptor（`poc/state`、`poc/watch`） |
| `typert.remote-client.js` | 4,057 | Client remote contribution，默认导出 `TYPERT_REMOTE` |
| `typert.remote-client.d.ts` | 1,162 | `TypertRemoteMap` / `TypertRemoteNamespaceMap` 声明与流式返回 `RemoteStreamHandle` |
| `client.js` | 11,411 | ModuleLoader 包装后的 Client 面 |

## 3. 运行时结果（12/12）

| 组 | 编号 | 断言 | 结果 |
| --- | --- | --- | --- |
| 生成 | G1 | Host 生成物含 `createTypertRemoteInfo`、`poc/state`、`poc/watch` | PASS |
| 生成 | G2 | remote 生成物默认导出 `TYPERT_REMOTE` | PASS |
| 生成 | G3 | `.d.ts` 声明 `poc/state → Promise<RemoteResult<PocState>>`、`poc/watch → RemoteStreamHandle<PocWatchFrame, never>` | PASS |
| 生成 | G4 | `client.js` 为 `window.__ModuleLoader__.load` 工厂；`zod` 保持 `require("zod")` 外部；生成的 `typert.remote-client.js` 代码被内联 | PASS |
| 隔离 | I1 | `DSH_HOME`、profile 路径都在临时 run root，不在真实 `~/.dsh` | PASS |
| 隔离 | I2 | profile 仅有 base、web-app、`@local/typert-poc` 三个 bundle，PoC 以 `link:` 安装，无 workbench 包 | PASS |
| 浏览器 | B1 | DSH boot manifest 含 `@local/typert-poc`，URL 为 `plugins/??@local/typert-poc/client.js&rev=…`，`inject: ["@deepseek-ai/dsh-api-remotes"]` | PASS |
| 浏览器 | B2 | 一元调用真实发出 `POST http://127.0.0.1:<port>/api/poc/state`，HTTP **200**，请求体 `method: "poc/state"` | PASS |
| 浏览器 | B3 | `window.__TYPERT_POC__` 的一元结果为 `{ok:true,value:{rev:7,note:"hello-from-typert-poc"}}`，步骤含 `unary resolved` | PASS |
| 浏览器 | B4 | 流式打开真实 WebSocket `ws://127.0.0.1:<port>/api/remote.mux`，open 帧 `endpoint: "poc/watch"`、`payload.args.request.since = 7` | PASS |
| 浏览器 | B5 | 收到 item 帧 `tick-7`、`tick-8`，与 `__TYPERT_POC__.frames` 完全一致；随后收到 `end` 帧 | PASS |
| 浏览器 | B6 | 页面 console error / `Runtime.exceptionThrown` 为 **0**，探针步骤含 `stream finished` | PASS |

最终一次运行的 12 项断言明细、HTTP 请求/响应、WebSocket 连接与原始流式帧均保存在 [out/result.json](out/result.json)。核心原始流量：

```text
# 一元：HTTP POST /api/poc/state
{"type":"client-request","rpcId":"…","method":"poc/state","payload":{"args":{}}}
→ HTTP 200
→ __TYPERT_POC__.state = {"ok":true,"value":{"rev":7,"note":"hello-from-typert-poc"}}

# 流式：WS /api/remote.mux
sent     {"type":"open","streamId":"…","endpoint":"poc/watch","payload":{"args":{"request":{"since":7}}}}
received {"type":"item","streamId":"…","value":{"rev":7,"text":"tick-7"}}
received {"type":"item","streamId":"…","value":{"rev":8,"text":"tick-8"}}
received {"type":"end","streamId":"…"}
```

[out/screenshot.png](out/screenshot.png) 是最终页面截图；其中的黑底诊断面板由 **runner 在断言完成后注入**（明确标注 `runner-injected diagnostic overlay (not product UI)`），仅用于人眼复核 `window.__TYPERT_POC__`，不是 PoC 插件渲染的 UI。`out/dsh-log-redacted.txt`、`out/chrome-log-redacted.txt` 中一次性 `token=` 已脱敏。

本次运行最终实例证据：临时 web URL、run root 与 HTTP/WS 原始地址均在 `out/result.json` 的 `isolation` / `gatewayEvidence` 中（URL 的 token 已脱敏）；DSH web 日志无 stderr 输出，Chrome 页面无异常，临时 run root 已删除（`runRootRemoved: true`）。结果 JSON 只保留 PoC 端点 `/api/poc/state` 与 `/api/remote.mux` 的网络证据，不记录其他宿主 API 请求；证据目录之外的 `/tmp` 手工实验目录未被 runner 使用。

## 4. 对 R3 的设计输入与发现

### 发现 1（重要）：发布包不能独自让生成器发现 Remote 方法，必须登记协议工作区源码

实测 `WorkspaceTypertGenerator` 的两条硬前提：

1. `findWorkspaceRoot()` 要求起点及以上存在同时含 `tsconfig.host.json` 与 `packages/` 的目录；仅在包目录运行会报 `cannot find workspace root above …`。本 PoC 因此在复制后的工作区根放置 `tsconfig.host.json`（`references` 指向 `packages/typert-poc`），并在 `packages/` 下放置被测包。
2. 只在 `node_modules` 里有已发布的 `@deepseek-ai/dsh-typert-protocol` 时，`discover()` 能发现 `@local/typert-poc`，但 `generate()` 报 `typert(host): @local/typert-poc publishes Remote artifacts but has no Remote methods`。对照生成器源码，`isTypeMetaSymbol` 通过 `registrationForFile` 把声明文件归属到工作区包；协议装饰器/基类声明只在 npm 依赖里时不满足归属判断。把 `@deepseek-ai/dsh-typert-protocol` 的只读源码副本登记为工作区包并加入根 `tsconfig.host.json` 的 `references`/`paths` 后，同一源码即可生成 `poc/state` 与 `poc/watch`。

**R3 含义**：Remote 载体本身可行，但「任意第三方单包零配置接入生成器」这一命题**没有被本次 PoC 证实**。R3 必须先决定并验证其一：官方支持外部协议归属（或提供单包生成入口/配置）；或把 vendoring 协议源码纳入第三方接入规范（增加仓库体积、版本同步与升级成本）。在这条路径确定前，不要把 Typert 生成器当作现成的第三方开发体验；本 PoC 的 PASS 是「带协议工作区源码前提的 PASS」。

### 发现 2：Client 面的标准挂载顺序

1. 包清单的 `dsh.client.inject` 必须声明 `@deepseek-ai/dsh-api-remotes`；实际 boot manifest 的 `inject` 字段确实包含它，`immediately: true` 才会在前台尽早加载本插件。
2. Client 插件自身的 `inject` 需要 `remote`（本 PoC 使用 `inject = ['remote']`），通过 `ctx.remote.$mount(TYPERT_REMOTE)` 挂载生成贡献；挂载 resolve 后，`ctx.inject(['remote:poc'])` 才拿到命名空间服务 `inner.remote.poc`。
3. 生成的 remote 是**默认导出** `TYPERT_REMOTE`（不是命名导出）；`.d.ts` 通过模块 augmentation 扩展 `TypertRemoteMap` / `TypertRemoteNamespaceMap`，所以 `inner.remote.poc.state()` 与 `inner.remote.poc.watch()` 有类型。
4. 命名空间 `poc` 来自 Host 构造器的 `{namespace: 'poc'}`，方法名来自 `@Remote('state')` / `@Remote({mode:'stream'}) watch`；Client 无需手写 endpoint 字符串或注入 Gateway 客户端。R3 的自有插件应让生成层负责映射，不要复制本 PoC 的探针代码进生产代码。

### 发现 3：两类 Gateway 载体与帧形状（本次实测）

- **一元**走 HTTP：`POST /api/<namespace>/<method>`（本 PoC 为 `/api/poc/state`）。请求体 `{type:"client-request", rpcId, method:"poc/state", payload:{args:{}}}`；成功响应由探针看到 `{ok:true,value:{…}}`。R3 若在 Gateway/路由层做审计，路由键应按 `namespace/method` 设计；不要把一元调用设计成 WebSocket 消息。
- **流式**走 WebSocket `/api/remote.mux`：Client 先发 `{type:"open",streamId,endpoint:"poc/watch",payload:{args:{request:{since:7}}}}`；Host 发 `{type:"item",streamId,value}` 若干次，最后发 `{type:"end",streamId}`。`AbortSignal` 由生成载体注入到 Host 异步生成器；Client 拿到的是 `RemoteStreamHandle`，可 `for await` 消费。
- 该方法同时证明 **downlink 流**（Host → Client）成立；本次没有测试 uplink 流、错误帧、取消/提前 dispose 的线协议、背压/重连、多流并发与鉴权失败路径。R3 若使用流式通道，应把这些列为独立验收项。

### 发现 4：构建顺序与产物约束

- 必须先编 Host、再跑生成器、最后打包 Client；Client 源码 `import TYPERT_REMOTE from '../lib/typert.remote-client.js'`，生成物缺失时无法构建。
- `client.js` 的 `require("zod")` 必须由宿主 ModuleLoader 解析，不能打进 bundle（本 PoC 的 esbuild 参数为 `--external:zod`）；否则会与宿主依赖重复或版本失配。
- `package.json` 的 `files` 需覆盖生成的所有 Client/类型产物；R3 的生产包应沿用生成器对 `./typert`、`./remote`、边界类型出口的校验，不要只声明入口而漏发 `types.d.ts`。本次 `./types` 由 `src/types.ts` 编译为 `lib/types.{js,d.ts}`，`index.ts` 重导出它。

### 发现 5：范围边界

- 仅验证 macOS arm64、DSH 0.4.0-rc.1、全新隔离 web profile 的本地回环地址；未验证真实桌面 profile 升级/卸载、插件市场安装、跨版本兼容、正式发布打包与签名。
- 未修改任何生产源码、未删除 M1/探针、未切换默认 v1/R2b gate、未迁移真实 profile、未提交/推送；本目录是 R3-M0 的 PoC 证据，不是 R3 实现。

## 5. 调试与校准记录（非产品缺陷）

- runner 最初缺少工作区根 `tsconfig.host.json`，触发 `cannot find workspace root`；补齐工作区结构后继续。
- 随后因协议源码未登记工作区而得到 `has no Remote methods`；按发现 1 登记协议副本后生成成功。
- 首次端到端运行的功能断言均通过，但 runner 的 G2/G4/B4 文本匹配写错位置/导出形式（生成物实际为 `export default TYPERT_REMOTE`；流式 `since` 在 `payload.args.request.since`；生成 remote 是内联进 Client bundle 而非缺席）。修正断言后 12/12 通过；未改动被测源码来迁就断言。

## 6. 产物清单

- [run-poc.mjs](run-poc.mjs)：可复现 runner（构建、隔离安装、真实 DSH + Chrome/CDP、断言、证据、清理）
- [poc-workspace/package.json](poc-workspace/package.json)、[package-lock.json](poc-workspace/package-lock.json)、[generate.mjs](poc-workspace/generate.mjs)、[build-client.mjs](poc-workspace/build-client.mjs)、[tsconfig.host.json](poc-workspace/tsconfig.host.json)：生成工作区
- [poc-workspace/packages/typert-poc/src/index.ts](poc-workspace/packages/typert-poc/src/index.ts)、[types.ts](poc-workspace/packages/typert-poc/src/types.ts)、[client.js](poc-workspace/packages/typert-poc/src/client.js)、[package.json](poc-workspace/packages/typert-poc/package.json)、[cordis.patch.yml](poc-workspace/packages/typert-poc/cordis.patch.yml)、[tsconfig.host.json](poc-workspace/packages/typert-poc/tsconfig.host.json)：被测 Host/Client 单包与清单
- [poc-workspace/packages/typert-protocol/](poc-workspace/packages/typert-protocol/)：未修改的协议工作区源码副本（生成器归属前置条件，见发现 1）
- [out/result.json](out/result.json)：最终机器可读结果（12/12 断言、环境、隔离信息、HTTP/WS 原始证据）
- [out/run.log](out/run.log)、[out/dsh-log-redacted.txt](out/dsh-log-redacted.txt)、[out/chrome-log-redacted.txt](out/chrome-log-redacted.txt)：最终运行日志（token 已脱敏）
- [out/generated/](out/generated/)：本次生成的 Host/remote/类型产物与包装后的 Client
- [out/screenshot.png](out/screenshot.png)：最终页面截图（含明确标注的 runner 注入诊断面板）
