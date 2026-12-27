# R1-6 安全回归套件（浏览器级）

基于真实生产代码的 headless Chrome 回归：真实 `M2Manager`（内存存储）+ 真实 `M2Server`（独立 shell / artifact 两个 origin）+ 真实 `m3-shell.js` / `review-shell.js` / `wb-bridge.js` / `client-m2.js`。`lib/harness.js` 只提供迷你 React 运行时，让真实 Host（`M2Body` / `ReviewWorkbenchView`，含写回确认条）在浏览器中运行；Host 页只把 `/api/dsh-workbench/m2/*` 转发到真实 `M2Manager`，不手写业务状态机。写回路由落在真实 `M2Manager.applyWriteback/undoWriteback`。

## 运行

```bash
# 1) 默认门禁（默认运行）：result.json / run.log / 截图都写系统临时目录（r1-security-evidence-*），
#    不写仓库、不脏树，可纳入 npm test；npm run verify:r1-security 即指向本命令（根 package.json 由 Lead 收口接线）
node tests/r1-security/run.mjs

# 2) 刷新入库证据（显式 --out）：只把 result.json / run.log 写入 docs/evidence，
#    截图仍写系统临时目录；运行后更新 docs/evidence/remediation-r1/security/ 并随 PR 提交
node tests/r1-security/run.mjs --out docs/evidence/remediation-r1/security

# 3) 人工复核截图（可选，显式临时位置）
node tests/r1-security/run.mjs --out docs/evidence/remediation-r1/security --shots /tmp/r1-security-shots
```

根门禁脚本：`verify:r1-security` → `node tests/r1-security/run.mjs`，已接入根 `npm test`（`verify` = core + m4b + r1-security）。

选项：

| 选项 | 说明 |
| --- | --- |
| `--out <dir>` | 证据输出目录；缺省时自动 `mkdtempSync(join(tmpdir(), 'r1-security-evidence-'))`（系统临时目录，不写仓库）。仅写 `result.json` / `run.log` |
| `--shots <dir>` | 截图目录（不入库；默认在系统临时目录新建 `r1-security-shots-*`） |
| `--no-screenshots` | 不截图（更快） |
| `--keep` | 保留临时 fixture 目录，便于排查 |

环境：macOS + 本机 Google Chrome（可用 `CHROME_BIN` 指定），Node 24（依赖内置 `WebSocket` / `fetch`，需 Node 22+）。

退出码：`0` = 所有用例 `pass`；`1` = 有 `fail` 或 `blocked`；`2` = 启动/夹具致命错误。`blocked` 不伪造通过。

## 最新结果（2026-12-27，HEAD 51a452a + 当前工作树）

入库命令（显式 `--out`）：`node tests/r1-security/run.mjs --out docs/evidence/remediation-r1/security --shots /tmp/r1-security-final-shots`

退出码：`0` — **total=20 passed=20 failed=0 blocked=0**（`result.json` 中 `ok: true`）。

| 用例 | 断言要点 |
| --- | --- |
| INFRA-01 | 真实 Host + 真实壳 + 真实评审壳在 Chrome 中运行，无 React 错误 |
| ISO-01 | 产物（画布壳内）读不到壳 DOM、壳全局与评审壳全局（`SecurityError`） |
| ISO-02 | 产物（画布壳内）读不到 Host DOM 与宿主写回确认函数 |
| ISO-03 | 产物（评审壳内）读不到评审壳 DOM、全局与 Host DOM |
| ATK-01 | 产物向 Host 伪造 `action` / `annotation-create` 被忽略（无 Host 请求、无新批注） |
| ATK-02 | 产物向 Host 直接发 `writeback-apply` 被忽略（无确认条、无 API 调用、文件不变） |
| ATK-03 | 同源评审壳向画布壳伪造 `bridge-selection` 被 `event.source` 校验拒绝 |
| WB-01 | 评审壳提交写回意图：Host 只显示确认条，确认前不写文件、不调写回 API |
| XSS-01 | 写回确认条不解析恶意批注 HTML（无元素注入、无脚本执行，仅固定文案） |
| WB-02 | 产物直接调用写回 API（无 Host 会话 Cookie / 无用户手势）被 403 拒绝，文件不变 |
| ATK-04 | 产物试图合成点击 Host 确认按钮/调用确认函数：跨源不可达（`SecurityError`） |
| WB-03 | 真实鼠标点击「确认应用」：真实写回成功，只改入口 HTML、引用资源不变 |
| WB-04 | 写回后的旧 `baseRevision` 建议被真实路由拒绝，不覆盖新内容 |
| WB-05 | 撤销需 Host 确认：确认条出现前不撤销，真实点击后恢复原始字节 |
| WB-06 | 取消写回：真实点击「取消」后文件保持、确认条关闭 |
| XSS-02 | 评审壳渲染恶意批注字段（comment/label/excerpt/changeMessage）不执行脚本、不注入元素 |
| HDR-01 | 壳/评审壳 CSP 含 `base-uri`/`object-src`/`form-action`，`frame-ancestors` 非通配；产物 CSP/sandbox 生效 |
| POLICY-01 | 出站 `postMessage` 不再使用 `"*"`；壳/评审壳/Host 入口校验 `event.origin`（+ 壳侧 `event.source`） |
| NORMAL-01 | 正常流程：真实拖选文字 → 内联批注 → 挂载改稿建议 → 评审壳真实点击「应用此建议」→ Host 确认条真实点击「确认应用」→ Host 顶栏「撤销写回」→ 确认撤销 → 原始字节恢复 |
| KEY-01 | 无障碍基本键鼠流程：从页面 Tab 可达 Host 顶栏「版本/浏览/批注/更多」且有 `:focus-visible` 焦点样式；Enter 与 Space 均可切换「批注/浏览」模式；Enter 打开「更多」菜单、Tab 可离开菜单（无焦点陷阱）、Escape 关闭菜单 |

说明：`NORMAL-01` 中只有「AI 改稿建议同步」这一步由测试以真实 `sync` 消息通道注入（与真实 AI 回复路径同构）；选区拖拽、批注保存、创建批注、应用按钮、Host 确认条、写回/撤销路由、Host 顶栏撤销按钮均为真实 UI 与真实路由。M6h 后评审壳在 Host 案台里以 `drawer-only` 抽屉嵌入，评审壳 `#undoWritebackBtn` 被 `.m5d-shell.drawer-only .review-toolbar{display:none}` 隐藏（设计使然）；撤销入口使用 Host 顶栏 `[data-m6h-undo-writeback]`（`client-m2.js`，`onClick=requestHostUndoWriteback`），与评审壳 `#undoWritebackBtn` 共用同一确认条与写回 API。

## G1 旧实现对照（F-01 根因）

G1 硬要求「R1-6 套件至少对旧实现的核心攻击用例失败、对新实现全部通过」。本套件附带的 `baseline-origin.mjs` 是最小、可独立复核的旧实现失败探针：真实 `M2Manager` + `M2Server` + headless Chrome 打开壳，把真实产物 URL 以 iframe 注入壳，产物脚本尝试读 `window.parent.document` 与父窗全局。

```bash
# 1) 当前工作树：期望隔离（同源读取抛 SecurityError）
node tests/r1-security/baseline-origin.mjs
#   → exit 0；shellOrigin=http://wb-<id>.localhost:<p>，artifactOrigin=http://a-wb-<id>.localhost:<p>
#   → probe: sameOrigin=false, err="SecurityError", hasShellGlobal=false, canReadShellDom=false
#   → BASELINE_EXPECTATION_MET

# 2) 旧实现工作树（HEAD 51a452a，R1 修复前）：期望漏洞可复现
node tests/r1-security/baseline-origin.mjs /private/tmp/dsh-side-workbench-r0-1-51a452a
#   → exit 0；shellOrigin 与 artifactOrigin 同为 http://wb-<id>.localhost:<p>
#   → probe: sameOrigin=true, err=null, hasShellGlobal=true, canReadShellDom=true, shellWorkbenchText="MAIN"
#   → verdict: VULNERABLE(same-origin read succeeds)
#   → BASELINE_EXPECTATION_MET（探针在旧实现上按预期复现失败）
```

- 实跑日志（入库）：[baseline-origin-current.log](../../docs/evidence/remediation-r1/security/baseline-origin-current.log)、[baseline-origin-r0.log](../../docs/evidence/remediation-r1/security/baseline-origin-r0.log)（相对仓库根）。
- 旧工作树可用 `git worktree add /tmp/dsh-side-workbench-r0 51a452a` 重建，且该工作树需能解析自身依赖；本次实跑使用的是 `/private/tmp/dsh-side-workbench-r0-1-51a452a`。
- 探针语义：带旧工作树参数时，期望 `sameOrigin===true`（漏洞复现）才算 `BASELINE_EXPECTATION_MET`；不带参数时，期望 `sameOrigin===false`（隔离生效）才算成功。退出码 `0` 表示与期望一致，`2` 表示与期望不一致。
- 范围说明：这是针对 F-01 根因（产物与壳/Host 同源导致可读父窗 DOM）的定向对照，不是把全部 20 项用例在旧树上全量重跑（旧树缺少 R1-1 后的跨源评审壳与 R1-3 的消息/origin 校验，部分新用例在旧树上无法以同一夹具运行）。其余攻击面（消息伪造、XSS、CSP、写回鉴权）的新实现断言见上表 ISO/ATK/WB/XSS/HDR/POLICY 用例。

## 证据目录策略

- **默认门禁（不脏树）**：`node tests/r1-security/run.mjs` 不传 `--out` 时 `result.json` / `run.log` 与截图都写入系统临时目录（`r1-security-evidence-*` / `r1-security-shots-*`），不写仓库；`git status --short` 运行前后一致。临时 fixture / Chrome profile 结束即删（`--keep` 除外）。
- **入库**：`docs/evidence/remediation-r1/security/result.json`（20 条用例状态 + 细节 JSON + 时间戳）、`run.log`（步骤摘要）、`baseline-origin-current.log`、`baseline-origin-r0.log`、`README.md`。
- **刷新入库证据**：只在需要更新证据时显式运行 `node tests/r1-security/run.mjs --out docs/evidence/remediation-r1/security`（该命令会改动已入库的 `result.json` / `run.log`，属于证据提交，不属于默认门禁）。
- **不入库**：截图默认写入系统临时目录 `r1-security-shots-*`（result.json 记录 `screenshotsDir` 与文件名）；如需人工复核，用 `--shots <临时目录>` 显式指定，不要放进 `docs/evidence`。
- 复跑后请整体更新上述证据文件，不保留历史截图。

## 残余限制

1. headless Chrome + 最小 Host 夹具（非真实 DSH Web GUI 端到端）；Host 业务状态由真实 `client-m2.js` 在夹具页运行，路由为真实 `M2Manager` 代理。
2. 写回/撤销确认、拖选、批注与应用为真实 UI 与真实路由；仅 AI 改稿建议同步一步由测试注入 `sync` 消息（见 NORMAL-01 说明）。
3. `KEY-01` 仅覆盖基本键盘流程（顶栏可达性、焦点样式、Enter/Space 切换、菜单 Escape、无焦点陷阱），不构成全站无障碍声明；未覆盖读屏器（VoiceOver）与对比度审计。
4. 旧实现对照为 F-01 定向探针（同上范围说明），未对旧树全量运行 20 项套件。
5. 依赖本机 Chrome 与 Node 22+；CI 无 Chrome 时需显式安装或跳过策略，本套件不静默跳过。
