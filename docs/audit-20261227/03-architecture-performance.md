# 03 · 架构、性能与扩展性审查

> 审查对象：`dsh-side-workbench`，commit `51a452a`（2026-12-27）  
> 审查范围：架构分层、DSH 官方接缝符合性、隔离与信任边界、性能与容量、扩展性、可维护性  
> 交付物：仅本报告；未修改任何源码、配置或测试  
> 说明：浏览器侧 XSS、CSP 与跨帧协议细节以 02 号报告为准，官方规范逐条对应以 05 号报告为准；本文只记录其架构根因与影响。

## 0. 结论摘要

**总体判断：** 工程实现有明确的"宿主接缝复用"意识，M2 在路径约束、写回 CAS、快照与存储修复等可靠性细节上做得扎实；但当前有 **2 个 P1 问题**：预览产物与受信任评审壳/宿主控制通道处于同源，同源边界被击穿；修订测量在 Node 主线程同步全量读取且无字节上限，存在明显的宿主卡顿/OOM 风险。此外，插件 disposer 没有返回异步清理的 Promise，HMR/卸载时旧端口和存储句柄可能尚未收尾新实例就启动（4.11）。存储的"单文档整域重写"和"仅进程内串行"在数据量增长与多实例场景下会成为结构性瓶颈和一致性缺口。

| 维度 | 评分（1–5） | 判断 |
| --- | :---: | --- |
| 宿主接缝对齐（Connection / Storage / Session / Lifecycle） | 3.5 | 主路径使用官方接缝，但 disposer 未等待异步清理（4.11），且自带两套 loopback 文件服务绕过统一入口 |
| 隔离与信任边界 | 2 | 产物脚本与评审态、宿主动作同源；遗留预览服务边界更弱 |
| 性能与容量 | 2 | 同步全量哈希、无字节上限、整域 JSON 重写、监听器放大 |
| 并发与数据一致性 | 3 | 单进程内串行和写回补偿较好；跨进程无协调，非写回路径缺事务边界 |
| 扩展性 | 3 | 有插件补资产位，但契约是 `globalThis` 符号 + 固定白名单，不是可发现服务 |
| 可维护性 | 2.5 | 双实现共存、客户端与协议常量重复、关键状态机集中在大文件 |

优先级建议：

1. **立即处理 P1-1**：把"产物内容"和"受信任评审 UI/宿主动作"拆到不同 trust domain；这是架构问题，CSP 收紧只能缓解不能根治。
2. **立即处理 P1-2**：给修订测量加总字节/单文件预算，并把摘要计算移出主线程；这是低成本、高收益的稳定性修复。
3. **迭代处理 P2**：异步清理 disposer 与启动取消（4.11）、存储布局与 `beforeBytes` 分离、跨进程单写者、监听器去重、元数据/快照一致性与孤儿回收、遗留预览服务收敛。

---

## 1. 范围、方法与证据口径

### 1.1 审查对象

- 主包：`packages/dsh-workbench`（Host 入口、M1/M2 manager、loopback 文件服务、客户端、评审壳资源）
- 协作包：`packages/dsh-review-workbench`（同源评审壳及批注视图资源）
- 基础模块：`packages/workbench-core`（协议常量、版本、校验）
- 兼容路径：`packages/html-live-preview`（独立 HTML 实时预览服务）
- 生命周期与存储接缝在 `packages/dsh-workbench/index.js` 中接入

### 1.2 对照的 DSH 官方材料

以 DSH 官方插件开发与子系统参考为基准，重点使用以下约定：

- **Connection 共享通道**：插件对外 HTTP 能力应走 `ctx.connection.fetch.register`，由 Connection 负责 Host/Origin 准入、鉴权与请求体约束；不应假设调用方可信。
- **Storage Domain**：`open` 获得域对象；domain 不负责串行化并发写入；`single` 布局把整个 unit 存成一条文档（JSON 后端重写整个 unit 文件，SQLite 后端也是整条文档重写），`per-record` 才是逐记录；高频更新/大数据优先考虑逐行或非内联方案；变更通知是进程内的。
- **FileSystem / 可信边界**：信任边界判断需用 `lstat`/`realpath` 并做包含性校验，避免符号链接逃出根；单文件发布应原子。
- **插件生命周期与扩展**：官方文档明确 `fiber.dispose()` 会等所有异步清理完成才结束；多个异步 disposer 并发，有顺序依赖的拆除步骤必须放在同一个 disposer 中串行 `await`。自定义资源（连接、watcher、timer、服务）应通过 `ctx.effect` 返回 disposer 收口；跨插件能力优先通过 Cordis 服务/注入声明，而不是约定俗成的全局变量。
- **客户端资源发布**：通过包 `exports` + `dsh.client` 声明注入客户端，不在宿主里硬编码。

### 1.3 方法与局限

- 静态审查：逐项阅读入口、M2 manager、M2 server、写回/历史/版本模块、评审壳协议与客户端消息处理。
- 微基准：Node.js v24.14.1 / Darwin 27.3.0，本机热缓存下用最小复现测量耗时与体积；仅用于确认数量级，不是生产压测。
- 未做：真实 DSH GUI 端到端利用验证、多进程并发复现、大规模（>1000 文件/多 GB）压力测试、浏览器跨源实测。相关结论均以代码路径推断并已标注。
- 行号均基于 commit `51a452a`。

---

## 2. 架构快照

### 2.1 包与职责

| 包 / 文件 | 职责 | 观察 |
| --- | --- | --- |
| `dsh-workbench/index.js` | 插件入口；注册工具、提示词、Connection 路由；按 `storageDomain` 可用性选择 M2 或回退 M1 | 生产路径走 M2；无 storage 的假上下文走 M1（[index.js:97](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L97>)）；M2 启动是后台 IIFE，清理以 `void` 调用异步 dispose（4.11） |
| `lib/m2-manager.js` | 成果生命周期、测量/版本、历史快照、写回、监听、串行队列 | 核心状态机，约 1550 行；单进程串行 `_run` |
| `lib/m2-server.js` | 固定 127.0.0.1:45831 的只读成果文件服务 | 独立于 Connection；自做 Host 校验和路径包含 |
| `lib/m1-server.js` / `index-m1.js` / `client.js` | 旧版单成果路径 | 仅离线集成/测试回退；仍随包发布 |
| `client-m2.js` | DSH GUI 内的案台面板；轮询状态、消息桥接、输入框插入、写回应用 | 约 2600 行，承担 UI、协议、状态同步 |
| `m2-assets/shell.html`、`m3-shell.js` | 同源外框壳：承载产物 iframe、评审 iframe、顶栏；选择/捕获/消息转发 | 暴露 `window.__dshM3`，见 [m3-shell.js:2196](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/m3-shell.js#L2196>) |
| `dsh-review-workbench/review-assets/*`、`src/review-shell-core.js` | 同源评审壳：批注、写回草稿、与产物同域的 DOM 操作 | 暴露 `window.__dshReviewShell`，见 [review-shell-core.js:735](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/review-shell-core.js#L735>) |
| `workbench-core/m2.js` | 协议常量与纯函数 | M2 上限：`M2_MAX_WATCHERS=8` |
| `html-live-preview` | 遗留实时预览服务；独立回环端口、token 路径 | 仍被其他入口/测试使用 |

### 2.2 关键数据流

```text
DSH GUI (origin D)
  └─ React 面板 client-m2.js
       ├─ Connection fetch 路由 /api/... ──────────────► index.js（鉴权/Host 由 Host 承担）
       │                                                     └─ M2Manager
       │                                                          ├─ storageDomain（JSON 记录）
       │                                                          ├─ HistoryStore（历史快照目录）
       │                                                          └─ fs.watch(root) → 重新测量
       ├─ iframe → shell.html + m3-shell.js (origin W=http://wb-<id>.localhost:45831)
       │        ├─ artifact iframe (origin W，任意产物脚本)
       │        └─ review iframe (origin W，评审壳/批注态)
       └─ postMessage 桥接（校验 source / origin）──► 供壳消息转化为宿主动作
```

数据归属：

- **权威业务状态**（成果列表/版本/目标/写回草稿）在 `storageDomain`；历史快照在 `DSH_HOME/side-workbench/history` 目录。
- **同一进程外**的其它 DSH 实例只能看到存储域中已落盘的内容，收不到内存事件；`M2Manager` 只在本实例内串行。
- **信任等级**：产物 HTML/JS 视为"可变、可能含第三方脚本"的内容；评审壳、批注与写回控制属于受信任 UI。二者在当前架构中共用 origin W，这是第 4.1 节问题的根因。

### 2.3 信任边界

| 边界 | 当前控制 | 评价 |
| --- | --- | --- |
| DSH GUI ↔ Host HTTP | `ctx.connection.fetch.register` | 符合官方接缝；Host/Origin/鉴权由 Host 承担 |
| 浏览器 ↔ M2 文件服务 45831 | Host 白名单 + 当前成果 capability URL | 基本有效；origin W 同时承载产物与评审壳 |
| 浏览器 ↔ 遗留预览服务 | 路径段随机 token | 无 Host 校验、ACAO `*`、目录级挂载、`stat` 而非 `lstat`（见 4.7） |
| 管理路由 ↔ 任意绝对路径 | M2: realpath + 根包含；遗留: 仅目录挂载 | 两套模型不一致；CSP 也不一致 |

---

## 3. 对照官方接缝的符合性

| 检查项 | 官方约定 | 现状 | 结论 |
| --- | --- | --- | --- |
| 对外 HTTP 路由 | 走 `ctx.connection.fetch.register`，不自行处理准入 | 管理路由已走；但另起 45831、39417–39428 两个 loopback 服务 | 部分偏离（只读文件服务可接受，但应统一策略） |
| 存储接入 | `storageDomain.open` 拿域；处理损坏/迁移 | 已使用；有修复与备份策略；单 `json` 布局 | 基本符合 |
| 并发 | domain 不串行化写入；调用方负责 | `M2Manager._run` 只串行本进程 | 单进程符合，跨进程缺口（4.4） |
| 通知 | `domain/changed` 是进程内事件 | 未依赖它做跨实例同步 | 无违背，但多实例不会感知 |
| 文件包含校验 | `lstat`/`realpath` + 根包含 | M2 做得好；遗留预览仅 `resolve`+`stat` | M2 符合，遗留不符合 |
| 生命周期 | `fiber.dispose()` 等待异步 disposer；有顺序依赖的清理在同一 disposer 内串行 `await` | 路由先摘，但 `server.dispose()`/`manager.dispose()` 以 `void` 调用、disposer 返回 `undefined`；启动 IIFE 不可取消 | 不符合（4.11） |
| 跨插件扩展 | 优先 Cordis 服务/注入 | 使用 `Symbol.for('dsh-workbench.extraShellAssets.v1')` 全局注册表 | 偏离（4.8） |
| 客户端发布 | `exports` + `dsh.client` | `./client` → `client-m2.js`，manifest 正确 | 符合 |

**做得好、应保留的部分：**

- M2 对入口、引用资源、服务路径均做 realpath 包含；对不允许的扩展名直接拒绝；CSP 对壳/历史/评审/产物分别收紧，历史快照只读且禁脚本。
- 写回采用 `baseRevision` 精确比对，文件替换走临时文件 + 原子改；失败有内存补偿；存储修复不覆盖坏记录，而是备份后跳过。
- 测量、历史、版本、监听器有明确上限（20 版本、20 修订、8 监听、1000 文件、8 层深度），避免无界增长。
- capability 按会话当前成果随机生成、切换成果时撤销，服务绑定 `127.0.0.1`；Host 校验不依赖 DNS rebinding 防护的假设。

---

## 4. 发现

> 严重度定义：**P1** 高（可被常规内容/正常使用触发，影响宿主隔离、可用性或数据）；**P2** 中（在规模增长、多实例或特定失败路径下出现）；**P3** 低（可维护性、运行性债务）。本次未发现 P0。

### 4.1 [P1-1][架构/安全] 产物、评审壳与宿主动作同源，信任边界被击穿

**证据：**

- 外框壳中的产物 iframe 没有任何 `sandbox`：[shell.html:14](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/shell.html#L14>)；DSH GUI 渲染的评审 iframe 同样没有 `sandbox`：[client-m2.js:1372-1377](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L1372-L1377>)。产物、评审 iframe 与外框壳同属 `http://wb-<id>.localhost:45831`。（`shell.html` 中唯一带 `sandbox` 的是历史快照 iframe，它不执行脚本。）
- 评审包要求同源才能读写产物 DOM（README 的已知边界），因此产物、评审壳、外框壳必然共享 origin W。
- 产物响应的 CSP 只有 `frame-ancestors`（无 `script-src`/`connect-src`/`base-uri` 限制）：[m2-server.js:41-45](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js#L41-L45>)，任何引用脚本/内联脚本及跨域请求都被允许。
- 外框壳把向宿主发消息的能力挂在全局：`window.__dshM3 = { getState, getLocal, post }`：[m3-shell.js:2196-2200](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/m3-shell.js#L2196-L2200>)；评审壳同样暴露 `window.__dshReviewShell`（含 `getState`、`getVersion`、`hasPendingRequest` 等）：[review-shell-core.js:735-742](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/review-shell-core.js#L735-L742>)。
- DSH GUI 对来自壳的消息只校验"源窗口 + origin"（[client-m2.js:2241-2246](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L2241-L2246>)），然后直接执行 `shellAction`（[client-m2.js:2074-2110](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L2074-L2110>)、[client-m2.js:2268](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L2268>)），包括 `remove`、`activate`、`insert`、`annotation-create`、`host-repair` 等。

**可利用路径（代码推断，未做浏览器实测）：**

1. 恶意/被投毒的产物脚本在自身 iframe 内运行，直接访问 `window.parent.__dshM3.post(...)`。因为与父壳同源，这等价于壳自己发消息，宿主侧 `event.source === shell.contentWindow` 校验会通过。
2. 脚本可伪造 `selection`，让宿主调用 `/m2/select` 生成一个"选中项"；随后调用 `{action:'insert'}` 把内容插入用户输入框，或调用 `{action:'annotation-create'}` 写入批注，或 `{action:'remove'}` 移除当前成果。
3. 通过 `window.top.frames` 可取得同源评审 iframe 的 WindowProxy（`frames` 列表本身跨源可枚举；一旦目标 origin 与产物相同即可继续取属性），进而读取 `window.__dshReviewShell.getState()` 中的批注/会话/产物信息，或用 DOM `.click()` 触发评审壳中"应用写回"等按钮。
4. 产物 CSP 允许 `connect-src` 默认全部，读取到的批注、会话 ID、产物元数据可直接外发。

**影响：** 产物脚本的权限从"执行自己的代码"扩大到"读取受信任评审状态、伪造用户选中、驱动宿主 UI 动作、修改用户输入框内容、在批注上下文注入文本"。对于会加载远程脚本/统计代码、或来源不完全可控的 HTML 产物，这构成同源提权。现有 source/origin 校验对此无效，因为同源窗口本来就是合法发送者。

**建议：**

- **根治（推荐，需小改信任模型）**：artifact 运行在独立 origin（不等于壳与评审壳）。同源 DOM 读取是产物与评审壳耦合的根源；把评审"读产物/高亮选区"的职责缩到最小，做成注入产物 origin 的**牺牲层**（agent），只上报选区/几何/文本；批注列表、写回控制、宿主动作全部迁到 DSH GUI origin（或另一个受信任 origin）。宿主对所有消息按内容校验，永不执行 agent 上报的"命令"。若评审 UI 必须紧贴产物，使用受控 postMessage/MessageChannel，并声明消息 schema 与权限。
- **中期缓解**：取消 `window.__dshM3` / `window.__dshReviewShell` 全局句柄，动作使用启动时捕获的私有 `MessagePort`（不在 window 上暴露）；但同源脚本仍能点击 DOM、触发已注册监听，故仅为纵深防御。
- **短期止血**：产物 CSP 增加 `connect-src 'self'`（阻断外发），将产物视为不可信输入做大小/脚本策略；对 `shellAction` 的高风险动作（remove/host-repair/annotation-create/writeback）收窄来源并增加显式用户手势/确认。不要把这些当作根治。

### 4.2 [P1-2][性能/可用性] 修订测量无总字节上限，主线程同步全量读取

**证据：**

- `_measureRevision` 对入口和所有引用文件调用 `readFileSync` 并整体 `sha256`，受 `MAX_WALK_FILES=1000` 与深度限制，但**没有任何单文件/总字节预算**：[m2-manager.js:25](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L25>)、[m2-manager.js:495-524](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L495-L524>)。
- 引用扩展名包含 `.mp4/.webm/.mp3` 等大文件；文件服务限 8 MiB 响应，但测量不设限（服务端先读全文件再截断，见 02/05 报告）。
- 调用点在 `present`、`activate`、恢复、写回前后重检、watcher 刷新、`_digest` 等正常路径上；`_run` 串行化使同一进程的其它 M2 请求排队等待。
- 本机微基准：28 MB 引用资源（3 个文件）单次 `_measureRevision` 约 **24 ms**，历史快照 capture 约 **9 ms**；数据来自热缓存、Node v24.14.1。

**影响：** 一个包含常见大视频/大图/字体的产物即可让每次保存、激活或文件变动都同步读取数百 MB；`fs.watch` 的无关文件变动也会触发。最坏情况是事件循环长时间阻塞或 Node 堆 OOM，导致 DSH 整个 Host 卡死（不只案台）。这是可用性问题，且无需恶意构造，普通项目素材即可触发。

**建议：**

- 先 `stat` 进入预算：设置单文件（建议与文件服务一致，如 8 MiB）与总引用（如 32–64 MiB）上限；超限走"仅元数据/跳过内容哈希"路径并给出可见提示；不要默认拒绝预览，但必须让测量成本有界。
- 增量缓存：以 `(realpath, dev, ino, mtimeMs, size)` 作为缓存键缓存文件哈希；未变文件不重读。注意 TOCTOU：缓存只用于展示版本号，写回仍需重新读取并以 `baseRevision` CAS 兜底。
- 把内容哈希/快照构建移到 worker 线程，或至少改为 `fs.promises` + `setImmediate` 让出事件循环；测量期间按成果去重并发。
- 把"版本摘要"和"历史快照"拆开：文件名列表/尺寸可先出摘要（UI 快速反馈），内容哈希异步补齐；写回路径再做一次完整校验。

### 4.3 [P2-1][性能/存储] 单 JSON 布局整域重写，`beforeBytes` 内联造成写放大

**证据：**

- 存储域未声明 `per-record`，使用官方默认的 `single` 布局（[m2-manager.js:185-193](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L185-L193>)）；每次 `_put` 都经 `domain.table(...).put(...)` 提交（[m2-manager.js:392-398](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L392-L398>)），由存储后端重发布整个 unit；接入见 [index.js:97-101](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L97-L101>)。
- 写回记录把改前内容以 base64 内联存进 `workbench.writeback.last.beforeBytes`（[m2-manager.js:1414](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L1414>)，设计用于撤销）；微基准下 4 MiB 文件会产生约 **5.33 MiB** 的 base64/字符串，每次保存单个成果都会把这部分写进整个 domain 的序列化结果。
- 官方 `storage`（site 与 SQLite 两种后端）的 `json` 文档说明：unit 不串行化并发，且一次操作会重新发布整份文档；高频写/大数据应使用逐行存储或外置。

**影响：** 当会话/成果数量增长，或写回大文件后每次保存 UI 状态，都会出现与文件大小、记录数成正比的主线程序列化/落盘开销；该写放大与 4.2 的同步测量叠加。长期还会造成单个 domain 文档过大、启动加载变慢。注意：本文的序列化量级按 JSON 后端估算；若部署为 SQLite，落盘写放大较小，但 `single` 布局下仍要按整条 unit 文档读写，只有切到 `per-record` 才能逐记录更新。

**建议：**

- 切换 `per-record` 布局（或把 session 与 workbench 分域）；对每个成果仅更新自己一条记录。
- 将 `beforeBytes` 从工作台主记录剥离，存入写回/历史专用存储（快照目录或独立 blob），记录只保留引用 + 哈希 + 字节数；为撤销数据设置与历史一致的保留策略（如最近 N 条、总字节上限）。
- 迁移需保留旧域读取兼容；迁移前备份并验证计数/摘要；在切换前用现有的离线门禁（M6h 实跑 579 项）加迁移专项断言。

### 4.4 [P2-2][可靠性/并发] 单实例假设未声明，多进程写入无协调

**证据：**

- `M2Manager._run` 只在本实例内串行；`storageDomain` 官方明确不做并发写入串行化。
- 固定端口冲突时，M2 仅禁用文件服务，但仍执行 `manager.init()` 并继续读写共享 domain；第二个实例（如 Desktop 与 `dsh web` 共用 `DSH_HOME`）可同时打开同一域。
- 历史快照目录 `DSH_HOME/side-workbench/history` 是普通文件系统目录，写入/清理无跨进程锁；`domain/changed` 是进程内通知。
- 相关入口：[index.js:97-106](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L97-L106>)；端口错误处理见 4.10。

**影响：** 两个实例可能各自恢复/更新不同版本，后写覆盖先写；历史目录可能被对方 prune/覆盖；同一 artifact 的监听各自触发测量。对单窗口用户无影响，但产品并未在 UI/README 中把"仅支持单实例"作为硬约束。

**建议：**

- 明确并测试支持的并发模型：若只支持单实例，在 `index.js` 启动时获取单写者锁（跨进程文件锁或共享锁文件），拿不到锁时只读或明确提示；不要仅靠端口绑定。
- 若需多实例：存储层使用 SQLite 事务/乐观版本，历史快照采用写一次 + 原子 rename 且清理前校验归属；`domain/changed` 仅作本进程提示，另设文件/端口变更通知。
- 至少在 README 与启动日志写明限制，并在端口占用/锁失败时让 UI 可见。

### 4.5 [P2-3][性能] 监听器按成果挂在目录根，重复且放大测量

**证据：**

- `_syncWatchers` 以"每个 session+artifact"为一个 watcher，watch 目标是 `dirname(root)` 的递归目录；全局最多 8 个，当前成果优先：[m2-manager.js:1556-1625](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L1556-L1625>)。
- 同一目录下的多个成果各自挂 watcher、各自计时、各自调用 `refreshArtifact`；watch 回调不判断变化的文件是否与当前成果相关。
- 超 8 个时淘汰低优先级 watcher，但当前成果的无关文件变动仍会触发完整测量。

**影响：** 一个典型项目目录下同时保留 8 个成果，就会有 8 个递归 FSEvents 监听；任意一个文件保存触发 8 次完整测量（串行执行，受 4.2 影响）。监听数量与目录规模相乘，规模大时延迟上升且耗电。

**建议：**

- 按 `realpath(dirname(root))` 去重共享 watcher，事件扇出到依赖该目录的成果；按相对路径匹配过滤（至少排除明显的无关目录/扩展名）。
- 与 4.2 的哈希缓存配合；对刷新做去抖 + 合并（已有 debounce，但需合并同根多个成果）。
- 在 UI/状态里呈现"当前仅监视 X 个目录"，超限行为可解释。

### 4.6 [P2-4][数据一致性] 元数据与历史快照写入非原子，失败/修复后的孤儿无回收

**证据：**

- 非写回路径（`present`/`activate`/`refresh`/恢复）先调用 `HistoryStore.capture` 写快照并修改 workbench 对象，再 `_put` 元数据；若 `_put` 失败，快照已落盘但版本历史未持久化。快照写入见 [m2-manager.js:584-596](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L584-L596>)，`present` 中的顺序见 [m2-manager.js:980-1000](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L980-L1000>)。
- `_pruneHistory` 只删除历史数组里列出的旧 revision；没有任何代码扫描并删除未被引用的 revision 目录（`listRevisionDirs` 只有定义，无调用），[m4-history.js:163-181](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m4-history.js#L163-L181>)。
- 存储修复会备份并跳过坏记录；被跳过的成果/历史在内存中消失，其快照目录不会被清理。
- 写回路径有 `baseBytes` 补偿、undo 后再测量的回滚；非写回路径没有等价补偿。

**影响：** 失败重试/进程崩溃后可能留下无主快照，长期占用磁盘；元数据与内存/快照短时不一致，用户看到版本后重启可能丢失该版本。概率不高（`_put` 失败或修复场景），但随历史体积增长，磁盘泄漏会累积。

**建议：**

- 在任何变更前 clone 记录，所有写入成功后再替换内存对象；失败时用磁盘记录重建会话状态。
- 在恢复/启动时做一次孤儿 GC：列出 `history/<artifactId>/<revision>`，保留元数据引用的集合；仅删除同时满足"目录名匹配 revision 格式 + 无引用 + 超过宽限期"的目录，避免与并发写入竞争。
- 写回补偿逻辑抽成通用事务助手，复用于 present/activate/refresh。

### 4.7 [P2-5 → 05 CMP-01 上调为 P1][架构/安全] 两套 loopback 文件服务安全模型不一致

> 跨章口径：05 号报告在服务端复现了同目录 `.env` 可被页面脚本读取、符号链接可读取 `/etc/hosts`，并将 `html-live-preview` 的目录级暴露定级为 P1（CMP-01）。本报告不重复计入 P1 总数；修法与验证以 05 §CMP-01 为准，这里保留架构根因与新旧实现差异。

**证据：**

- 遗留 `html-live-preview`：
  - 监听 `127.0.0.1`，但请求处理不校验 Host；仅全局 16 字节随机 token 作为路径段（旧 query 形式仍兼容）：[server.js:81-92](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L81-L92>)、[server.js:214-238](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L214-L238>)。
  - `register` 接受任意绝对文件路径并挂载其 `dirname`；没有工作区约束：[server.js:169-183](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L169-L183>)。
  - 响应带 `Access-Control-Allow-Origin: *`，CSP 的 `frame-ancestors` 允许任意 loopback origin；文件包含仅用 `resolve` + `stat`，符号链接可指向挂载目录之外：[server.js:242-290](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L242-L290>)。
- M2 文件服务则做了 Host 校验、每成果 capability、`realpath` 包含约束（[m2-server.js:124-135](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js#L124-L135>)、[m2-server.js:256-281](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js#L256-L281>)），但不覆盖遗留路径。
- 遗留预览在 README 中已声明为兼容行为，并说明了边界；但调用入口仍可通过受信任路由为任意路径建立挂载。

**影响：** 只要用户/调用方通过遗留预览打开一个包含指向敏感文件符号链接的目录（或调用方恶意/被利用），`/m/<id>/<token>/<link>` 即可读取目录外文件；没有 Host 校验与通配 CORS 还放大了本地网页的滥用面。这是"新旧两套策略并存"的架构问题：安全属性取决于入口而非统一网关，未来第三个入口还会复制一个实现。

**建议：**

- 把本地文件网关收敛为一个共享模块/服务，统一实现 Host、来源、根约束、`lstat/realpath`、字节上限和 CSP；旧入口如无外部消费者则标记弃用并移除。
- 遗留预览若必须保留：强制限制到 DSH 会话工作区；对每段路径 `lstat` 并做 realpath 包含；校验 Host；移除 ACAO `*`；将 token 设为可撤销、按挂载范围使用。
- 在 README 的兼容声明旁补一条"安全属性以本报告 4.1–4.7 为准"并附迁移计划。

### 4.8 [P3-1][扩展性] 资产扩展契约是 `globalThis` 符号 + 固定白名单

**证据：**

- 评审包通过 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 注册资源；M2 server 在请求时从全局表读取并只接受固定名称（[m2-server.js:20-27](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js#L20-L27>)）。
- 评审包 `inject: []`，不声明对 `dsh-workbench` 的依赖；跨插件约定只靠符号名与 README。
- 扩展新文件类型/新面板需修改 server 白名单、协议和客户端，属"改核心"而非"加扩展"。

**影响：** 该边界在单仓库内可控，但违反了官方推荐的 Cordis 服务/注入式协作：加载顺序、热重载、可选依赖与版本兼容全靠隐式约定；第三方插件难以安全扩展，类型检查也覆盖不到。

**建议：**

- 提供 `ctx.workbench.assets`（或等价）服务，使用 `inject` 声明可选依赖，注册时校验 asset 名称/路径/归属并纳入生命周期；`Symbol.for` 仅保留为 v1 内部实现。
- 如短期不提供：在 README 明确"仅限仓库内插件、无兼容保证"，并在审查清单中标注为已接受的架构债务。

### 4.9 [P3-2][可维护性] 双实现、协议常量与校验规则重复、关键逻辑集中

**证据：**

- M1 回退路径仍随包发布，与 M2 是两套 server/manager/UI；M1 server 无 Host 校验（[m1-server.js:157-186](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m1-server.js#L157-L186>)），M2 有。M1 仅供无 storage 的离线集成/测试上下文，但读者难以一眼区分。
- `CHANGE_LIMITS`（评审协议，[protocol.mjs:9](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/protocol.mjs#L9>)）与 `WRITEBACK_LIMITS`（服务端写回，[m6-writeback.js:10](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m6-writeback.js#L10>)）重复定义同类上限；revision 校验在两处规则不同（协议层要求 64 位 hex，[protocol.mjs:11-14](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/protocol.mjs#L11-L14>)；服务端 `isValidRevisionId` 接受 8–64 位，[revision.js](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/workbench-core/revision.js>)、[m2-manager.js:1338](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L1338>)）。
- 客户端单文件 2600+ 行，壳与评审壳各自维护一套跨窗口消息类型；状态机与 UI 混合，新增一个动作需同时改 4–5 处。

**影响：** 规则漂移会产生"客户端允许、服务端拒绝"或相反的边界 bug；双实现让测试覆盖分散，旧路径更易出现安全与行为回归；大文件提升理解与改动成本。

**建议：**

- 将 M1 明确标注为 test-only（改名/目录分离）或删除；若保留，至少同步 Host 校验等最小安全行为。
- 把上限、revision 格式、消息 schema 收敛到 `workbench-core` 单一来源，两端共同校验；加协议一致性断言。
- 分阶段把客户端消息桥、动作分发、轮询状态抽为独立模块；先加类型化的消息常量与单元测试，再拆文件。

### 4.10 [P3-3][运行性] 固定端口、全量轮询与错误透传

**证据：**

- M2 固定端口 45831，端口占用时文件服务不可用（无回退）；遗留预览用 39417–39428 回退，但回退会改变 origin，导致 `localStorage` 等 origin 绑定状态丢失（日志自述）。
- 客户端在面板存活期间每 700 ms 轮询状态（[client-m2.js:1056](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js#L1056>)），状态包含成果、版本、历史与目标；空闲时也持续请求。
- `errJson` 将 `err.message` 原样返回客户端（[index.js:108-110](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L108-L110>)）；文件错误有 `httpSafeMessage` 截断，但存储/内部错误没有统一脱敏。
- 没有测量耗时、快照体积、写回耗时、watcher 覆盖率等运行指标；监听失败只把成果标为不可用。

**影响：** 固定端口冲突是明确的可用性失败模式；700 ms 轮询在空闲时浪费请求/CPU，并在成果多时放大序列化；错误信息可能暴露本机路径；问题定位依赖日志。

**建议：**

- 端口冲突时提供明确 UI 错误与重试（目前已有重试按钮则保留），并在 README 说明；如需无冲突运行，考虑稳定 origin 的端口映射方案而不是静默换端口。
- 面板不可见时暂停轮询，或改为 SSE/长轮询；状态接口支持增量/版本号条件请求；`present` 后触发即时刷新。
- 错误对外统一为 `{code, 用户可读 message}`，内部细节仅日志；暴露轻量诊断端点（仅本机/需鉴权）。

### 4.11 [P2-6][生命周期/可靠性] disposer 吞掉异步清理，HMR/卸载与重新挂载存在端口和存储竞态

**证据：**

- M2 入口的整个生命周期放在一个 `ctx.effect` 中：后台 IIFE 先 `await server.listen()`，再 `await manager.init()`（[index.js:287-295](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L287-L295>)）；disposer 只同步摘除 Connection 路由，随后执行 `void server.dispose(); void manager.dispose();`，函数返回 `undefined`（[index.js:297-301](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js#L297-L301>)）。
- 两个 dispose 本身都是异步的：`M2Server.dispose()` 需要 `await` `server.close()` 的回调并调用 `closeAllConnections()`（[m2-server.js:108-113](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js#L108-L113>)）；`M2Manager.dispose()` 需要等待进行中的 `_queue`，再 `await domain.close()`（[m2-manager.js:1861-1876](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L1861-L1876>)）。虽然 watcher 和 timer 在 `dispose()` 同步段即被清理，但队列排空与域关闭不在 disposer 的等待范围内。
- 遗留预览同样如此：先摘路由，再 `void server.dispose()`（[html-live-preview/index.js:112-118](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/index.js#L112-L118>)）；`LivePreviewServer.dispose()` 是 async 并等待 `server.close()`（[server.js:296-307](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L296-L307>)）。
- 官方约定：`fiber.dispose()` 会等该插件的所有清理工作（含异步 disposer）完成才结束，并递归卸载子插件；多个异步 disposer 并发，有顺序依赖的拆除步骤必须放进同一个 disposer 中串行 `await`（DSH 官方 `develop/framework` 与 `develop/cordis-tutorial/02-lifecycle-and-effects`）。`void` 调用丢弃 Promise 后，disposer 返回 `undefined`，Cordis 无法等待其完成。
- 启动与卸载还存在时序竞态：`M2Server.listen()` 在 listening 回调中才给 `this.server` 赋值（[m2-server.js:86-104](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js#L86-L104>)），而 `dispose()` 在 `this.server` 为空时直接返回（[m2-server.js:108-109](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js#L108-L109>)）。若插件在 listen 完成前被卸载，旧 disposer 不会关闭随后才监听的 server，启动 IIFE 还会继续调用 `manager.init()`；`init()` 没有 `_disposed` 守卫（[m2-manager.js:245-256](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js#L245-L256>)），可能重新打开域。遗留预览是懒启动，`ensureStarted()` 同样在 listening 回调中才赋 `this.server`（[server.js:144-158](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L144-L158>)），在途 `register` 也有相同窗口。

**影响：** Cordis 按约定认为卸载已完成，随即加载新代码并执行新实例的 `apply`。此时旧 `M2Server` 的监听句柄可能尚未关闭，新实例在固定端口 45831 上 `listen` 可能得到 `EADDRINUSE`，或出现新旧实例短暂同时监听、旧实例仍以旧代码响应请求；旧 `M2Manager` 尚未排空队列/关闭 domain 时，新实例 `init()` 就打开同一域。同进程的 `ctx.storageDomain` 由 Host 持有，官方 DomainFacility 对同一域名执行 single-open，旧域关闭未完成时新初始化也可能冲突失败。若卸载发生在 listen 完成前，旧 server 甚至不会被 `dispose()` 捕获，可能持续占用端口到进程退出，之后每次 HMR 都失败。表现是热更新后案台偶发不可用、端口占用或存储初始化报错，需手工重启 Host 才能恢复。

**建议：**

1. **让 disposer 成为异步函数**：`ctx.effect(() => { ...; return async () => { ... } })`，并把有顺序依赖的步骤放在同一 disposer 内串行 `await`：先摘除 Connection 路由（当前同步 disposer 逐个调用；若未来返回 Promise 也需 await）→ `await server.dispose()`（等待 `close` 完成，并用 `closeAllConnections()` 结束挂起连接；遗留服务的 500 ms 定时器只作兜底）→ `await manager.dispose()`（等待 `_queue`、关闭 domain）。不要用 `void`。清理后置空启动 Promise/定时器引用，保证重复 dispose 幂等。
2. **取消在途启动**：在 effect 内保存启动 Promise 与 `stopped` 标志；disposer 先置 `stopped = true`，再 await 启动任务。启动任务在 `listen()` 返回后检查 `stopped`，若已停止则立即关闭 server，不再 `manager.init()`；`M2Manager.init()` 在 `open`/`_afterDomainOpen` 前后检查 `_disposed`，命中则关闭已打开的 domain 并返回。disposer 必须 `await` 该启动任务，确保"卸载后不会再出现新监听"。
3. **遗留预览保持同样约束**：`html-live-preview` 的 disposer 改为 `async` 并 `await server.dispose()`；`dispose()` 同时使 `starting` 失效并拒绝/丢弃随后的 mount，避免已摘路由的在途请求把服务重新拉起（当前懒启动在 [server.js:115-160](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js#L115-L160>)）。
4. **补生命周期回归断言**：覆盖"listen 完成前 dispose""manager.init 进行中 dispose""register 进行中 dispose""连续 HMR 重载"四种时序；断言旧端口已释放、旧 domain 已关闭后才允许新实例启动、dispose 可重复调用、无残留 server/watcher/timer。建议用包装过的 `http.Server` 与 fake storage facility 记录 close/open 的完成顺序，而不只断言最终状态。

---

## 5. 性能微基准与推演

| 场景 | 观测 | 说明 |
| --- | --- | --- |
| 28 MB 引用资源（3 文件）`_measureRevision` | ≈24 ms | 全量 `readFileSync` + SHA-256，热缓存；含哈希与内容缓存 |
| 同一资源 capture 快照 | ≈9 ms | 仅用于确认同量级；非完整端到端 |
| 4 MiB 写回原文 → `beforeBytes` base64 | ≈5,592,408 字节（约 5.33 MiB） | 单字段内联进 JSON domain |
| 单 domain 一次 `_put` | 重序列化全量记录 | 复杂度随记录数 ×（含 beforeBytes）线性增长 |
| 8 个成果同目录监听 | 8 × watcher + 8 次测量 | 每次相关/无关文件写入都会扇出 |
| 状态轮询 | 700 ms/次 | 每次构建完整状态响应 |
| 文件服务 8 MiB 响应截断 | 服务端仍读全文件到内存 | 与测量叠加，见 02/05 报告 |

**推演（非实测）：** 若单个成果引用 200 MB 视频，一次测量至少同步读取 200 MB；若目录有 8 个此类成果且连续写入，事件循环将被多次串行扫描占满。该推演只用于说明无界成本，不代表典型项目一定如此。

**建议的基准补齐：** 在 CI 增加 micro-benchmark（1/100 文件、1 MB/100 MB 引用、8 成果同目录）与内存峰值断言；用真实 DSH GUI 做一次 30 分钟编辑/轮询/写回的长稳采样；多实例同时写同一 `DSH_HOME` 的冲突测试。

---

## 6. 架构判断

**与官方设计一致的部分：**

- 将"成果管理"放在 Host 插件、将"展示"放在客户端与只读文件服务，职责方向正确；写回通过 Host 路由而非客户端直写，利于审计与 CAS。
- 对不可信路径输入做了系统性的 `realpath` 包含（M2），把"读取内容"与"写回修改"分开，写回有 revision 校验与原子替换，安全基线好于多数同类预览插件。
- 资源上限意识强，M6h 报告实测 579 项离线断言覆盖了协议和失败分支；存储修复采用"备份+跳过"而非覆盖，符合可恢复原则。但生命周期清理未等待异步收尾（4.11），这部分需要补测。

**结构性风险（需架构动作）：**

1. **同源耦合**：为了读取产物 DOM 而让评审壳与产物同源，连带把宿主动作/状态一起暴露。这不是单点 bug，而是信任模型缺一层"沙箱内容 origin"。
2. **成本无界 + 同步**：测量对象是用户文件，大小不可控；当前却在主线程全量读取。默认路径不应有不受限的宿主级成本。
3. **单机单实例假设**：Storage 自身不串行、文件服务固定端口、历史目录无锁，说明系统尚未定义"谁可以同时写"。
4. **契约散落**：协议上限、消息类型、资产注册、两套文件服务各自演化，后续每加一个能力都增加漂移面。

**建议的目标形态（最小改动）：**

- origin 分层：`artifact origin`（可执行、可被攻破）/ `review+shell origin`（受信任 UI，只接收验证过的选区数据）/ `DSH GUI origin`（权威动作与状态）。UI 通过类型化消息与 Host 路由连接；文件服务统一由 Host 提供或共享一套网关实现。
- 成本护栏：测量默认预算 + 增量缓存 + worker；存储逐记录 + blob 外置；监听按目录共享。
- 单写者：启动时以锁声明唯一写者；若需要多实例，改用事务存储与跨进程通知。

---

## 7. 分阶段改进建议

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| 0（立即） | P1-1 止血：产物 CSP `connect-src 'self'`，移除全局桥接句柄，对高风险 `shellAction` 加用户手势/确认；P1-2 加字节预算 + 缓存 | 构造 200 MB 引用不阻塞 >1 个 tick；产物无法读取 `__dshReviewShell`/`__dshM3`（中期需拆 origin） |
| 1（短期） | P1-1 根治（分离 artifact origin）；测量移 worker；存储 `per-record` + `beforeBytes` 外置；单写者锁；4.11 异步 disposer + 启动取消 | 评审/批注/写回不暴露给产物；4 MiB 写回后其它保存不再重写 5.6 MB base64；第二实例不写；连续 HMR 不出现 EADDRINUSE/单域冲突 |
| 2（中期） | watcher 共享/过滤；快照孤儿 GC 与变更事务化；遗留预览并入统一网关或弃用；协议常量单一来源 | 8 个成果同目录只 1 个 watcher；crash 后无孤儿；遗留预览移除或通过同一安全断言 |
| 3（持续） | 资产注册改为 Cordis 服务；客户端拆分与类型化；可观测性与真实负载基准 | 新面板只注册不改 server 白名单；CI 有性能/并发基准 |

**本报告与其它审计的关系：** 4.1 的 XSS/同源细节、4.2/4.7 的文件服务与 CSP 逐条核对，以 02/05 号报告为准；本报告从"为什么会出现这些点、应由哪层架构修复"的角度归并，避免重复计数。安全修复项请以各报告的优先级合并排期。

---

## 附录 A：关键文件索引

- [`packages/dsh-workbench/index.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/index.js>) — Host 入口、接缝注入、M1/M2 选择
- [`packages/dsh-workbench/lib/m2-manager.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-manager.js>) — 生命周期、测量、历史、写回、监听
- [`packages/dsh-workbench/lib/m2-server.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m2-server.js>) — 只读文件服务
- [`packages/dsh-workbench/lib/m4-history.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m4-history.js>) / [`m4-versions.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/lib/m4-versions.js>) — 历史与版本
- [`packages/dsh-workbench/m2-assets/m3-shell.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/m3-shell.js>) / [`shell.html`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/m2-assets/shell.html>) — 同源外框壳
- [`packages/dsh-review-workbench/src/review-shell-core.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/review-shell-core.js>) — 评审壳与批注
- [`packages/dsh-workbench/client-m2.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-workbench/client-m2.js>) — 面板与消息桥
- [`packages/html-live-preview/lib/server.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview/lib/server.js>) — 遗留文件服务
- [`packages/workbench-core/m2.js`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/workbench-core/m2.js>) / [`packages/dsh-review-workbench/src/protocol.mjs`](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/dsh-review-workbench/src/protocol.mjs>) — 上限与协议

## 附录 B：评审记录

- 静态审查与微基准于 2026-12-27 完成，未改源码。
- 证据行号基于 `51a452a`；如后续重构，请以语义定位为准。
- 本文中"官方约定"为对 DSH 文档的转述；具体接口签名与行为以 DSH 版本自带文档为准。
