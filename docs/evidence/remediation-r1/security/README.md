# R1-6 安全回归证据（2026-12-27）

- 套件与用法说明：[tests/r1-security/README.md](../../../../tests/r1-security/README.md)
- 代码基线：当前工作树基于 `HEAD 51a452a`（R1 修复未提交，工作树改动即 R1 实现）
- 运行环境：macOS（CST）、Node v24.14.1、本机 Google Chrome（headless=new）
- 刷新证据命令与结果（显式 `--out`）：

```bash
node tests/r1-security/run.mjs --out docs/evidence/remediation-r1/security --shots /tmp/r1-security-final-shots
# exit 0 — SUMMARY total=20 passed=20 failed=0 blocked=0
```

- 默认门禁（不脏树）：`node tests/r1-security/run.mjs`（不传 `--out`）把 `result.json` / `run.log` / 截图全部写入系统临时目录（`r1-security-evidence-*` / `r1-security-shots-*`），不写仓库；根 `package.json` 建议接线 `"verify:r1-security": "node tests/r1-security/run.mjs"` 并纳入 `npm test`（由 Lead 收口）。

`result.json`：`ok: true`，20 条用例全部 `pass`（含 `NORMAL-01` 正常真实写回/撤销全链路、`KEY-01` 基本键鼠/焦点流程）。截图仅写入 `/tmp/r1-security-final-shots`（不入库）。

## 用例清单（20/20 pass）

| # | 用例 | 结果 |
| --- | --- | --- |
| 1 | INFRA-01 真实 Host + 真实壳 + 真实评审壳在 Chrome 中运行 | pass |
| 2 | ISO-01 产物（画布壳内）读不到壳 DOM、全局与评审壳全局 | pass |
| 3 | ISO-02 产物（画布壳内）读不到 Host DOM 与宿主写回确认函数 | pass |
| 4 | ISO-03 产物（评审壳内）读不到评审壳 DOM、全局与 Host DOM | pass |
| 5 | ATK-01 产物向 Host 伪造 action/annotation-create 被忽略 | pass |
| 6 | ATK-02 产物向 Host 直接发 writeback-apply 被忽略 | pass |
| 7 | ATK-03 同源评审壳向画布壳伪造 bridge-selection 被 source 校验拒绝 | pass |
| 8 | WB-01 评审壳提交写回意图：Host 只显示确认条，确认前不写文件、不调 API | pass |
| 9 | XSS-01 写回确认条不解析恶意批注 HTML（无注入/无脚本） | pass |
| 10 | WB-02 产物直接调用写回 API（无 Cookie/无用户手势）被 403 拒绝 | pass |
| 11 | ATK-04 产物合成点击 Host 确认按钮/调用确认函数：跨源不可达 | pass |
| 12 | WB-03 真实鼠标点击「确认应用」：写回成功，仅改入口 HTML | pass |
| 13 | WB-04 写回后的旧 baseRevision 建议被真实路由拒绝 | pass |
| 14 | WB-05 撤销需 Host 确认：真实点击后恢复原始字节 | pass |
| 15 | WB-06 取消写回：真实点击「取消」后文件保持、确认条关闭 | pass |
| 16 | XSS-02 评审壳渲染恶意批注字段不执行脚本、不注入元素 | pass |
| 17 | HDR-01 壳/评审壳 CSP 与产物 CSP/sandbox 生效 | pass |
| 18 | POLICY-01 出站 postMessage 无 `"*"`；入口校验 origin（+ source） | pass |
| 19 | NORMAL-01 真实拖选 → 批注 → 应用 → Host 确认 → Host 顶栏撤销 → 确认撤销 | pass |
| 20 | KEY-01 Tab 可达顶栏按钮且有焦点样式；Enter/Space 切换批注；Escape 关闭「更多」；无焦点陷阱 | pass |

## G1 旧实现对照（F-01 根因）

```bash
# 当前工作树：隔离生效
node tests/r1-security/baseline-origin.mjs
# exit 0, sameOrigin=false, err=SecurityError, shellOrigin=http://wb-*.localhost:<p> != artifactOrigin=http://a-wb-*.localhost:<p>
# BASELINE_EXPECTATION_MET

# 旧实现（HEAD 51a452a，修复前，工作树 /private/tmp/dsh-side-workbench-r0-1-51a452a）
node tests/r1-security/baseline-origin.mjs /private/tmp/dsh-side-workbench-r0-1-51a452a
# exit 0, sameOrigin=true, err=null, hasShellGlobal=true, canReadShellDom=true, shellWorkbenchText="MAIN"
# verdict: VULNERABLE(same-origin read succeeds) → BASELINE_EXPECTATION_MET（旧实现按预期复现漏洞）
```

原始输出见 [baseline-origin-current.log](baseline-origin-current.log) 与 [baseline-origin-r0.log](baseline-origin-r0.log)。

## 本目录文件

| 文件 | 说明 |
| --- | --- |
| `result.json` | 套件完整结果（`ok`、summary、20 条用例状态与断言细节、API 日志、时间戳、`screenshotsDir` 临时路径） |
| `run.log` | 运行步骤摘要 |
| `baseline-origin-current.log` | 当前工作树隔离探针输出（`BASELINE_EXPECTATION_MET`） |
| `baseline-origin-r0.log` | 旧实现 51a452a 漏洞复现输出（`BASELINE_EXPECTATION_MET`） |
| `README.md` | 本快照说明 |

默认门禁不写仓库；本目录证据只在显式 `--out docs/evidence/remediation-r1/security` 时刷新。截图/临时 fixture 不入库：截图默认系统临时目录（本次 `/tmp/r1-security-final-shots`，11 张），可用 `--shots <dir>` 重定向。

## 残余限制

1. headless Chrome + 最小 Host 夹具（真实 `client-m2.js` + 真实 `M2Manager` 路由，非真实 DSH Web GUI 端到端）。
2. 仅 AI 改稿建议同步一步由测试注入 `sync` 消息；拖选、批注、应用、确认、写回/撤销、Host 顶栏撤销均为真实 UI / 真实路由。
3. `KEY-01` 是基本键鼠流程，不是全站无障碍认证（未覆盖读屏器与对比度）。
4. 旧实现对照是 F-01 定向探针，未在旧树全量运行 20 项套件（旧树缺少 R1-1/R1-3 引入的跨源评审壳与消息/origin 校验，部分新夹具无法原样运行）。
5. 依赖本机 Chrome 与 Node 22+；套件无静默跳过。
