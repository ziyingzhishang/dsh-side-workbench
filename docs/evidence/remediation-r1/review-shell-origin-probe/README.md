# R1-1 / R1-3 评审壳：产物 URL 来源与 postMessage 精确父源验证

证据目录：`docs/evidence/remediation-r1/review-shell-origin-probe/`
复跑：`node docs/evidence/remediation-r1/review-shell-origin-probe/run.mjs`（headless Chrome + 本地回环 HTTP；输出见 `result.log`）

## 1. 评审壳视角：产物 URL/来源来自哪里

- Host 侧 `ReviewWorkbenchView.sendReviewInit()`（`packages/dsh-workbench/client-m2.js:1242-1248`）把 `artifactContentUrlFor(aurl, art, curl)` 的结果作为 `init.artifactUrl`；`contentUrl` 来自 M2 状态，缺失时按 artifact URL 推导内容 URL。
- 评审壳 `boot(message)` 将 `message.artifactUrl` 交给 `createReviewApp`；`view.js:43-44` 只从 `bridge.artifactUrl` 取 origin 作为 `artifactOrigin`（解析失败为空串）。
- 产物 iframe 的 `src` 只由 `bridge.artifactUrl` 赋值（`view.js:1519`、重试 `1412`），没有第二个来源。
- 握手只认「来源产物 iframe（`event.source === frame.contentWindow`）且 `event.origin === artifactOrigin`」的 `bridge-ready`（`view.js:1474-1478`，处理函数 `1417-1419`）；超时显示可重试，不因外部消息解除 loading。`wb-bridge.js:374` 在桥初始化末尾发出 `bridge-ready`。

## 2. 评审壳 ↔ Host 的精确父源（R1-3）

`packages/dsh-review-workbench/src/review-shell-core.js`：

- `resolveParentOrigin()`（107 行）：优先 `location.ancestorOrigins[0]`，否则回退 `new URL(document.referrer).origin`；取不到、为 `"null"` 或解析失败返回空串。
- `PARENT_ORIGIN = resolveParentOrigin()`（122 行）。
- 出站 `postToParent`（159-160 行）：`if (!PARENT_ORIGIN) return;` 后用 `PARENT_ORIGIN` 作为 targetOrigin；全构建产物无 `postMessage(..., '*')`。
- 入站（789-791 行）：先 `if (!PARENT_ORIGIN) return;`，再 `event.origin !== PARENT_ORIGIN`，再 `event.source !== window.parent`，之后才读 `event.data`。

契约测试（`packages/dsh-review-workbench/test/view-bridge-contract.test.mjs`）锁死上述字符串与先后顺序，并断言整个构建产物无通配符 postMessage。

## 3. 实测结果

- 包测试：`npm test --workspace @local/dsh-review-workbench` → 31 tests，31 pass，0 fail（含新增 R1-3 契约测试）。
- 浏览器探针（本目录）：**30/30 PASS**，`failed: 0`（`result.log`）：
  - 同源 Harness 25 项：评审壳↔Host hello/state 以评审壳 origin 送达父窗；Review↔产物桥 echo/flow 全链路（composer、保存、anchors、pin/hover geometry、滚动、重试画面、非产物 iframe 来源被忽略）。
  - 跨源 Host 3 项：Host=`http://127.0.0.1`，评审壳=`http://localhost`；收到 hello、接受 init 并收到带会话/成果标识的 state、`open-composer` 生效。
  - fail-closed 2 项：用 `data:`（不透明 origin、无 referrer）中间帧嵌入评审壳并发送合法 init；评审壳不发送 hello/state、也不响应（`got=[]`），同时证明未影响正常宿主嵌入。

## 4. 未覆盖 / 已知阻塞

- 未做真实 DSH 桌面/安装态 live 验收；浏览器仅 headless Chrome（macOS）。
- `npm test`（根）当前被 `verify-probe3.mjs` 的 `ENOENT /var/folders/.../T/dsh-probe3-shots/probe3-before-1280.png` 阻塞（脚本未创建截图目录，属既有环境问题）。
- `verify-m6h.mjs` 有一条静态断言仍要求旧串 `if (!L.ready || L.versionView || !S.annotations.length)`，而当前 `m3-shell.js` 已加入 `!L.childDoc` 守卫；该脚本未随 R1-1 隔离改动更新（不在本次评审壳改动范围内）。
