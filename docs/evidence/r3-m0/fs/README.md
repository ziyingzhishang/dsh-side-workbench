# R3-M0 · FS 围栏隔离探针 PoC（ctx.fs / sandboxPolicy）

- 日期：2026-12-28
- 环境：macOS (darwin)，DeepSeek Harness **0.4.0-rc.1**（`app.asar/package.json` 与 `@deepseek-ai/dsh/package.json` 一致），Electron 内 Node `v24.22.3`，runner Node `v24.14.1`
- 结论：**PASS** — 探针 **42/42** 断言通过，runner 侧独立 oracle **4/4** 通过；`out/result.json` 中 `ok: true`
- 性质：临时、仅测试用的 PoC 探针；不是生产代码，不修改生产源码

## 方法与隔离边界

1. runner（`run-poc.mjs`）在 `os.tmpdir()/r3m0-fs-poc/` 下创建隔离的 `home`、`workspace`、`chrome` 目录；设置 `DSH_HOME=<temp home>`、以 `<temp workspace>` 为 cwd，启动真实 DSH web profile。
2. 该 profile 只加载 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 与临时探针 `@local/r3m0-fs-poc`；不加载 workbench / review 包，不读写真实 `~/.dsh`，不占用真实工作区。
3. 独立随机端口启动 DSH 与无头 Chrome；通过 CDP 在真实页面点击创建会话，用已认证的页内 `fetch` 调用探针路由 `/api/r3m0-fs-poc/run?session=<活跃 session id>`。
4. 探针 `index.js` 只向宿主注入 `connection`、`sessions`、`fs`、`sandboxPolicy`；`node:fs` / `node:crypto` 仅用于造夹具和磁盘 oracle 核对，**不是失败时的写回退路径**。
5. 越界哨兵 `outside-sentinel/sentinel.txt` 位于证据目录（工作区外，真实磁盘持久保存）；runner 与探针各自独立核对写入被拒后的 hash / mtime / version / 目录项。
6. 运行结束 kill DSH/Chrome；成功时清理临时 run root；日志中的 `token=` 已脱敏。最终一次运行的会话为 `session-3a88d1be-f757-4fc1-a2ed-8287c15f51ed`，DSH 日志见 `out/dsh-log-redacted.txt`。

复现（在 `dsh-side-workbench` 仓库根）：

```bash
node docs/evidence/r3-m0/fs/run-poc.mjs
```

可覆盖环境变量：`DSH_APP_BIN`、`DSH_BIN`、`CHROME_BIN`。成功退出码 0；断言失败时保留临时 run root 供排查。

## 断言清单与结果（42/42）

| 组 | 编号 | 内容 | 结果 |
|---|---|---|---|
| 服务形状/注入 | I1–I6 | 注入存在；`sandboxPolicy.resolve`、`sessions.get/list` 可用；活跃 session 命中、未知 id 返回 `undefined`；**无二进制流 API**（`streamBytes/readStream/createReadStream/streamBinary` 均不存在），但具备有界 `readBytes`、`readByteRange`、文本 `streamText`、`watch` | 6/6 PASS |
| 策略与夹具 | P1、F0 | `resolve({session})` = `workspace-write`，canonical `workspaceRoot` == 会话 cwd == 预期临时工作区；越界哨兵存在且在工作区外 | 2/2 PASS |
| 读 | R1–R4 | `resolve/stat`、有界 `readBytes`、`readByteRange(offset=6,length=5)="entry"`；超 `maxBytes` 以 `FS_TOO_LARGE` 失败而非截断 | 4/4 PASS |
| 条件写 | W1–W7 | 正确 version 条件写成功且读回/磁盘一致；过期 version → `FS_STALE_VERSION` 不覆盖；`createIfAbsent` 可新建；已存在文件再次 `createIfAbsent` → **`FS_NOT_OBSERVED`** 且内容不变；`writeBytes` 精确保留 NUL/CRLF/0xFF 字节 | 8/8 PASS |
| 模式切换 | S1–S2 | `session.append([['sandbox/mode',{mode:'read-only'}]])` 后 `resolve({session})` 立即返回 `read-only`；恢复 `workspace-write` 同理 | 2/2 PASS |
| 写围栏 | D1–D12 | 见下 | 12/12 PASS |
| watch | A1–A8 | 目录 watch 只报告直接子项（新建直接文件、直接子目录），**不报告孙级/嵌套内容变化**；单文件 watch 只报告目标文件、不报告同目录兄弟文件；返回异步 close，`await close` 后无残留回调；无回调错误 | 8/8 PASS |
| runner oracle | H1–H4 | 独立侧哨兵 hash、mtime 不变；越界目录无 `never-created.txt` 且目录项一致；隔离 home/workspace 不是真实 `~/.dsh`/当前 cwd | 4/4 PASS |

### 写围栏 / 策略细节（D 组）

- **D1–D3**：`read-only` 下工作区内 `replaceIfVersion` 与 `createIfAbsent` 均以 `FS_SANDBOX_DENIED` 被拒；拒绝后目标内容、version、目录项均未变化（零落盘）。
- **D4**：恢复 `workspace-write` 后工作区内写入可用。
- **D5–D7**：`workspace-write` 下越界写既有哨兵文件、越界新建文件均以 `FS_SANDBOX_DENIED` 被拒；哨兵 hash、mtime、version、目录项零变化，无新文件。
- **D8–D9**：工作区内 `symlink` 指向工作区外哨兵时，经 `resolve` 解析出的目标写入仍被 `FS_SANDBOX_DENIED` 拒绝，哨兵零变化；但**读**经该 symlink 成功（见发现 6）。
- **D10–D11**：不存在的 session id 使 `sessions.get` 返回 `undefined`；按目标调用链 `guardedWrite` 在调用 `ctx.fs` 前抛 `POLICY_UNAVAILABLE`，`guarded.txt` 零落盘（说明守卫是插件侧适配器的行为，不是 `ctx.fs` 自动提供的，见发现 2）。
- **D12（新增设计事实）**：在 `read-only` 会话中调用 `ctx.fs.writeBytes` 时**省略第 5 参数 `sandboxPolicy`**，写入仍成功（新建文件，`operation: "create"`）。即省略策略不会自动采用当前会话的 `read-only` 覆盖，而是回退到部署默认解析（源码：`const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()`，无 session 的 resolve 使用部署默认 mode + fallback root）。

## 对 R3-6 的设计输入（关键发现）

1. **每次写/改/删都必须显式解析并传入会话级策略**。`resolve({session})` 得到 `{mode, workspaceRoot, sessionId}`；D12 证明 `ctx.fs` 不会在省略 policy 时自动套用会话策略。R3-6 路由必须：`sessions.get(sessionId)` → 无活跃会话则 fail-closed（不调用 fs）→ `sandboxPolicy.resolve({session})` → 所有 mutation 显式传该 policy。不可依赖部署回退，也不可把无会话调用当作安全默认。
2. **macOS 路径按 canonical 形式比较**。`workspaceRoot` 与 `session.header.cwd` 为 `/private/var/...`（`/var` 的 realpath）；R3-6 的路径包含判断、UI 展示与版本比较应先 canonicalize，否则 `startsWith`/字符串相等会误判。
3. **`createIfAbsent` 命中已存在文件返回 `FS_NOT_OBSERVED`，不是 `FS_ALREADY_EXISTS`**（`dsh-util-file-operations` 第 301–302 行明确如此，且提示 "cannot overwrite existing … without reading it first"）。R3-6 错误映射与 UI 文案需覆盖 `FS_NOT_OBSERVED`、`FS_STALE_VERSION`、`FS_SANDBOX_DENIED`、`FS_TOO_LARGE`；`FS_ALREADY_EXISTS` 在本包当前实现中不会由 `createIfAbsent` 产生。拒绝后内容不变已实测。
4. **读路径不在写围栏内，必须由 R3-6 自己保证读包含性**。`dsh-fs-sandbox` 文件头明确 "Reads pass through in every mode."；D9 实测：工作区内 symlink 指向工作区外文件时，写入被拒但 `readBytes` 读取成功。因此文件浏览、diff、patch 前置读取、下载等所有读端点都要自行 canonicalize 并校验目标位于允许根内（或显式拒绝 symlink/越界 realpath）；不要把 `ctx.fs` 当作读沙箱。
5. **`ctx.fs` 无二进制流 API**。只有有界 `readBytes`、`readByteRange` 与文本 `streamText`；`writeBytes` 保留精确字节。R3-6 若需要预览/下载二进制大文件，不能假设 `ctx.fs` 有 `streamBytes`/readStream；需用分块 `readByteRange` 或在需求中单列能力缺口，避免设计出不存在的接口。
6. **watch 无递归且不保证 1:1 事件**。目录 watch 只覆盖直接子项；单文件 watch 只覆盖该文件。一次文件系统操作可能触发多个回调（测试中通过 700ms settle 稳定基线）；R3-6 收到通知后应重新 `stat/read` 取最新 version，不应按事件次数做增量或去重计数。关闭函数必须 `await`，否则残留监听。
7. **缺活跃 session 的 fail-closed 需在 R3-6 路由实现**。`sessions.get(未知id)` 返回 `undefined`；探针的 `guardedWrite` 是先检查 session 再 resolve 再写，D10/D11 只证明这条目标调用链可 fail-closed。`ctx.fs` 自身在省略 policy 时会走部署回退（发现 1），所以路由层的 session 存在性检查是必需品，不是可选项。
8. **条件写语义可直接复用**：`replaceIfVersion` 正确 version 成功并返回新的不透明 version；过期 version 返回 `FS_STALE_VERSION` 且不覆盖，可用于 R3-6 的乐观并发控制。`createIfAbsent` 用于新建。

## 调试/校准记录（非产品缺陷）

首轮 3 项失败与一次 watch 波动均为测试代码假设问题，已修正后重跑：

- P1：环境给出 `/var/folders/...`，策略侧返回 canonical `/private/var/folders/...`；改为 realpath 后比较。
- R3：`readByteRange` offset 写成 7，实际 "entry" 起始为 6。
- W6：原预期 `FS_ALREADY_EXISTS`，实测/源码均为 `FS_NOT_OBSERVED`；改为断言真实语义并补充“拒绝后内容不变”。
- A4：目录 watcher 在一次 mkdir 后延迟产生第二个回调，恰落在孙级文件写入窗口；改为每步 700ms settle 后取基线。不是递归监听。

## 边界与未覆盖项

- 仅验证 macOS；未验证 Linux/Windows 的平台临时目录与围栏差异。
- 仅验证默认部署模式为 `workspace-write` 的隔离 web profile；未验证生产 workbench 路由、真实 Host 鉴权/并发、多会话并发切换或 Host 移动 cwd 的场景。
- 仅直接验证 `ctx.fs` 的 `resolve/stat/readBytes/readByteRange/writeBytes/watch`；未逐项实测 `readText/streamText/editText/patchText/deleteFile/moveFile/listDir/lstat` 的围栏行为（源码显示它们共用 `checkedTarget`，但本 PoC 未逐一断言）。
- 探针路由本身是仅测试用插件，未做生产级鉴权、大小限制或错误 UI 映射；其 `guardedWrite` 只演示目标调用链。
- `out/git-status.txt` 是运行末尾的仓库状态快照；其中 README、compatibility、review-workbench 等改动为既有工作区状态，不是本次 PoC 产生的修改。本次新增仅 `docs/evidence/r3-m0/` 下证据与探针文件。

## 产物清单

- `run-poc.mjs`：隔离 DSH + Chrome/CDP runner（含独立 oracle）
- `probe-plugin/{package.json,cordis.patch.yml,index.js}`：临时探针插件与 42 项断言
- `outside-sentinel/sentinel.txt`：越界写哨兵（hash `fd73ee84…`）
- `out/result.json`：完整断言结果、facts、环境、runner checks
- `out/run.log`：最终一次运行 stdout
- `out/dsh-log-redacted.txt`、`out/chrome-log-redacted.txt`：脱敏日志
- `out/git-status.txt`：运行末尾仓库状态快照
