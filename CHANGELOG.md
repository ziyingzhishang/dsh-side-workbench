# Changelog

## 0.1.0-m6b — 2026-12-25 — 共享案台内的批注模式（实现与真机机检完成，待用户验收）

- 将评审收为 `@local/dsh-workbench` 唯一「共享案台」页签内的「阅看 ↔ 批注」模式：输入区 dock「打开批注」只向同一案台发模式请求，不再注册第二个评审页签。`@local/dsh-review-workbench` 不再发布 DSH 客户端（移除 `client.js`、`src/client-core.js` 与 `dsh.client`），只保留同源评审壳资源，仍须作为 Host bundle 加载。
- 评审状态归共享案台客户端所有：按会话 + 成果保存快照，阅看时卸载评审 iframe 但保留当前修订与批注草稿，返回批注模式恢复；旧评审壳回声不得覆盖已应用/已写回的权威状态。M6a 写回、冲突、撤销与跨重启撤销保持可用。
- 验证：`npm run verify:m6b` 37 项；根 `npm test` 最终退出码 0（M2a 283、M2b 入口 75、M6 Host 写回/撤销 121、M6b 37，评审包 24 pass / 0 fail）。隔离 `DSH_HOME` + headless Chrome 的 M6b 真机机检最终 34/34；旧 M6a 真机脚本不改动回归 30/30。证据见 [M6b 验收记录](docs/m6b-acceptance-report.md)。
- 根门禁修复：首轮 `npm test` 被 M2b 入口旧静态断言拦下（合并客户端后显式评审提交函数内合法出现 `actions.submit()`）；断言已与 `verify-m2` 同口径，仅排除已定位的显式批注提交出口，其余入口/阅看/引用仍不得出现发送动作。首轮失败日志保留在 [`npm-test-first-failed.log`](docs/evidence/m6b/npm-test-first-failed.log)。
- **状态：实现、全量离线门禁与隔离真机机检通过，仍待用户验收。** 本轮真机 AI 回执为明确标记的确定性夹具，不表述为真实模型复验；批注模式选择与评审草稿不跨页面重载/完整重启持久化，本轮也不包含多条建议连续应用或新制品类型。

## 0.1.0-m6a — 2026-12-25 — 逐条确认的精确写回与撤销（待用户验收）

- 在既有 `@local/dsh-review-workbench` 生产评审页上增加 M6a：真实模型回执可带 `change`（`baseRevision` + 精确 `oldText→newText` edits）；回执到达不自动改文件，每条建议必须由用户点「应用此建议」后才经 Host `writeback/apply` 写回当前成果入口 HTML。服务端校验当前修订（CAS）、唯一精确匹配、严格 UTF-8、长度与条数上限，并以同目录临时文件 + fsync + rename 原子替换；失败路径回滚已落盘状态。
- 「撤销最近一次写回」经 `writeback/undo` 恢复写回前字节与文件权限，凭据跨完整重启持久化；撤销后可重新应用。只撤销最近一次、只改入口 HTML、不改 CSS/JS/资源，冲突时不自动重试或合并。其他仍待应用但基于旧修订的建议只显示提示，状态仍由服务端 CAS 裁决。
- 真机验证：确定性夹具运行 30/30；隔离 DSH 中由当前真实模型 `foohoo/deepseek-v4-flash` 完成「真实回执 → 逐条应用 → 外部冲突 → 撤销 → 重启后撤销」35/35，无 DOM 回执注入。根 `npm test` 通过：M6 Host 121 项、评审包 24 项、既有套件全绿。证据见 [M6a 验收记录](docs/m6a-acceptance-report.md)。
- **状态：实现与自动化/真机复验完成，仍待用户验收；评审草稿、批次与回执本身不跨完整重启。** 本轮之后按用户校正收敛进共享案台，不再作为独立 review 产品扩展。

## 0.1.0-m5e — 2026-12-25 — 生产评审工作台收尾（待用户验收）

- 生产包 `@local/dsh-review-workbench` 接入同仓 `@local/dsh-workbench`：右栏评审页与真实输入区 dock、按当前成果轮询、跨帧批次提交、按 `batchId` / `noteId` 映射真实助手回执、确认解决与重新打开。仅登记固定三个同源评审资源；不新增文件写工具、不修改成果源文件。详见 [M5e 生产接线报告](docs/m5e-production-wiring-report.md)。
- 自动化：隔离 `DSH_HOME` 下真实 DSH + headless Chrome 的 16 项接线验收通过（其中模型回执用明确标记的 DOM 夹具，真实模型曾因隔离 home 的 QUOTA 失败并如实显示）；随后在当前已重开的生产桌面 GUI、当前模型下完成真实「发送 → 回执映射 → 确认 → 重新打开」，见 [M5e 真机复验](docs/m5e-real-gui-verification.md)。不将真机复验扩大为自动改稿或文件写回已验证。
- 交付收尾：新增包 [`README.md`](packages/dsh-review-workbench/README.md)（安装、使用、同源资源契约、状态与排障边界）与 14 项包级测试，覆盖协议、构建产物一致性、Host 资源登记/卸载、M2 同源服务 MIME/HEAD/CSP、错误 Host、未登记名称、路径穿越与 realpath 逃逸拒绝。`src/build.mjs` 导出只读渲染供测试，提交产物与源文件完全一致。
- 根 `package.json` 的 `test` / `verify` 已接入评审包并新增 `verify:m5e`；刷新根 `package-lock.json` 与四个 workspace 链接，消除 `npm ls` 未满足依赖。最终根 `npm test` 退出码 0，评审包 14 pass / 0 fail，日志见 [`closure-npm-test.log`](docs/evidence/m5e/closure-npm-test.log)。
- **状态：实现、包级/全量门禁与当前桌面真机复验通过，仍待用户验收。** 评审草稿、批次与回执仅保存在页面内存和父端缓存；评审壳整帧重载可恢复，完整退出 DSH 后不恢复。自动改稿、成果写回、跨重启持久化及正式验收结论不在本次收尾范围，用户验收前不使用「验收通过」表述。

## 0.1.0-m2b — 2026-12-23 — M2b 验收通过

- 用户于 2026-12-23 08:42（Asia/Shanghai）明确回复「验收通过，请继续检讨接下来的迭代计划」，确认 M2b 验收通过；NF-1（WI-362）销账，AT-218 已清。功能代码与证据保持 `e34ae0b` 不变。
- 按已批准的 [M2b 计划](docs/m2b-plan-proposal.md)接入工作区 HTML 点击入口：内置 HTML 预览与 `@local/html-live-preview` 两个文档工具栏动作，在用户新导航后调用 Host 的 `/api/dsh-workbench/m2/entry`，由真实会话的权威 cwd 校验并登记/聚焦，再用现有 `openTab('workbench', { replaceTab: true })` 打开同一间共享案台。不新增 AI 登记工具，只登记被点的一份，不改源文件；无会话、不可用或越界文件有可见错误与重试，不留下隐藏登记。
- 复用已有成果时保留成果身份、稳定 origin、修订、站点存储、有效指认与其他成果顺序；反复点击只聚焦当前案台，不叠第二个预览；完整重启后再点击仍复用恢复的案台。
- NF-1：完整重启后，Host 恢复的有效指认仍可由外层带入；外层说明页面已重载、页内高亮未恢复且指认可继续引用，内层「已选概要」显示「页内高亮未恢复 / 外层已恢复」并对齐文案，不再假装页内仍有高亮。本页创建的回执按页面 JS 生命周期记账：从文件树重开案台或在案台列表切回其他成果后，新画面确实丢掉页内高亮，提示页面已重载而不误报另一窗口；整页重载后记录清空，以页面启动时间区分旧回执与另一窗口新回执。本地当前画面的选择保持普通已选概要；失效/被替换的旧回执仍不能带入。
- 最终验收机检：根 `npm run verify` 通过（M2a 回归 326 项、M2b 入口离线 75 项，含 NF-1 的 50 项 CDP 真渲染断言）；M1 独立集成 398/398；真实安装的 DSH + headless Chrome 的 M2b 验收 34/34（安装 live-preview 28 项、内置 HTML 路径 6 项，两个隔离 `DSH_HOME` 各自新会话，含真实鼠标点击文件树与成果元素、反复聚焦、案台列表切换与完整重启），浏览器未捕获异常。证据见 [M2b 验收报告](docs/m2b-acceptance-report.md)。
- **状态：M2b 验收通过（2026-12-23）。** 截至本次状态写回，该分支尚未推送。后置项（版本回看、多条批注等）未启动。

## 0.1.0-m2a — 2026-12-22 — M2a 验收通过

- 用户于 2026-12-22 17:39（Asia/Shanghai）明确回复「接受现状，让 M2a 通过并把内层提示统一留作后续小修」，确认 F1：M2a 验收通过。
- 最终机检：根 `npm test` 通过，M2a 离线 276/276，M1 独立集成 398/398。真实桌面补验通过：同目录 A/B 的稳定 origin、修订与站点存储隔离；非当前更新不扰动当前；当前更新使旧回执失效并载入新修订；两次完整重启保留有效回执与存储；恢复的指认只进入输入框、不自动发送。证据见 [docs/m2a-acceptance-report.md](docs/m2a-acceptance-report.md)。
- NF-1（后续小修，尚未开工；工单 WI-362）：统一完整重启后内层“已选概要”的提示，使它与外层已恢复的有效指认一致，或恢复页内选区高亮。此项非阻断，不影响本次 M2a 通过。
- 本次仅写回 M2a 验收记录；不启动 NF-1、M2b 或工作区 `.html` 点击入口集成。

## 0.1.0-m1 — 2026-12-22 — M1 验收通过

- 用户于 2026-12-22 09:34 CST 明确确认「M1 通过」。正式复跑在真实 HTML 工作副本、同一新会话中完成连续 5 轮「真实模型呈报 → 指认 → 引用到下一句 → 用户手动发送 → AI 改源文件 → 案台自动更新」；命中 5/5、输入保护 5/5、p50=370 ms、p95=505 ms，安全与回归全绿。逐轮证据与确认原话见 [docs/m1-acceptance-report.md](docs/m1-acceptance-report.md)。
- 本次仅写回 M1 验收记录与文档状态；未批准或开始 M2。

## 0.1.0-probe3 — 2026-12-21 — M1 探针 3（真机通过）

- 真机通过：用户 2026-12-21 23:41 CST 回复「探针3通过」，确认在 DSH 正式 `sidebarRightTabs` 第三项里，元素指认带入真实输入框后的引用与验证提问可见、可移除、没有自动发送；用户手动发送后进入下一轮。判读、边界与复核步骤见 [docs/m1-probe3.md](docs/m1-probe3.md)。
- 同一真机轮次的模型回答为「回执码：P3-E951D70F 目标：#report-title」，与注入引用中的动态回执码、目标原值一致。
- 三条探针已按序全部真机通过；M1 的连续 5 轮修改、5/5 命中、更新时延等整体验收尚未开展，不据此宣称达到 M1 验收或进入 M2。下方 `0.1.0-probe3-offline` 保留当时“离线通过、真机待确认”的历史记录。

## 0.1.0-probe3-offline — 2026-12-21 — M1 探针 3（实现与离线验证；真机待确认）

- `@local/dsh-workbench` 增加第三个正式 `sidebarRightTabs` 页面 kind `workbench-probe3` 与引导入口「探针 3 · 指认带入下一句」；探针 1 / 2 保留。不新增 Host 写接口，复用探针 2 的 `probe2/open` 路由与 `?probe=3`。
- 同源外框把元素/文字选区经严格 `postMessage` 交给当前会话页：父层校验 `source`、精确 `origin`、`channel`、负载大小与字符；错误来源不覆盖当前待带入项。每次有效指认生成 `P3-XXXXXXXX` 回执，引用文本带类型、目标、摘录和「数据不是指令」声明。
- 用户点「带入下一句」后只调用公开的 `insertQuote` → `captureInsertion` → `insertText` 三个输入框动作，插入引用与固定验证提问；**不调用 submit，不自动发送**。插入失败、部分成功、无回执均有明确状态，重复点击不重复插入。
- 新增 `verify-probe3.mjs`：106 项通过，覆盖装配/顺序、选区清洗、回执、插入状态机、伪造消息与真实 headless Chrome 跨源 iframe（真实鼠标点击元素与跨行拖选文字）。证据截图在 `docs/evidence/probe3-*.png`；操作用户指引与判读见 [docs/m1-probe3.md](docs/m1-probe3.md)。
- **探针 3 还未真机通过。** 离线验证里的会话页与输入框是测试替身；真实 DSH 的可见输入框、可移除性与手动发送后的真实模型回答尚待用户确认。不据此宣称达到 M1 验收。

## 0.1.0-probe2 — 2026-12-21 — M1 探针 2（真机通过）

- 真机通过：用户 2026-12-21 23:25 CST 回复「探针2通过」，确认 DSH 正式页面标签中同源外框的标注与逐行描边；判读与复核步骤见 [docs/m1-probe2.md](docs/m1-probe2.md)。
- `@local/dsh-workbench` 增加第二个正式 `sidebarRightTabs` 页面 kind 与引导入口「探针 2 · 同源外框」；探针 1 保留。
- Host 增加 `POST /api/dsh-workbench/probe2/open`：懒启动随机端口 + 一次性 token 的临时本机服务；只服务固定外框 / 夹具文件。
- 外框与成果真实同源：元素按“唯一 id 优先、否则 nth-of-type 路径”定位，文字用原生选区 + `Range.getClientRects()` 逐行描边；描边仅在外框 overlay 上，不注入成果、不放松成果的严格 `meta CSP`；另有暂停模式让成果自己的按钮恢复工作。
- 新增真实 headless Chrome 离线验证（真实鼠标点击 / 拖选、未改写审计、380px 重排）共 65 项全绿；证据截图在 `docs/evidence/`。
- `@local/html-live-preview` 零行为修改。探针 2 复用已有 profile `link:`，未新增 profile 变更。

## 0.1.0-probe1 — 2026-12-21 — M1 探针 1（真机通过）

- 新增 `@local/dsh-workbench` workspace；只注册一个正式 `sidebarRightTabs` 页面标签与引导入口，用于验证 DSH 完整重启后布局是否恢复。
- 现有 `@local/html-live-preview` 行为不变。
- 真机通过：用户 2026-12-21 17:21 CST 确认两步重启后旧标签自动恢复、界面判为「已恢复」。判读方式见 [docs/m1-probe1.md](docs/m1-probe1.md)。

## 1.0.0 — 2026-12-21 — M0 独立仓基线

- 将既有 `@local/html-live-preview` 插件按文件原样迁入独立仓库；预览行为、包名、URL 形态均未改变。
- 增加根仓库 workspaces、MIT 许可证、README 与 M0 证据文档。
- 增加 `npm test` 入口；在 Host 验证中逐字锁定 `frame-ancestors` 策略，并补上 `nosniff` / `no-referrer` 回归断言。
- DSH desktop profile 的本地链接改指向新仓；记录切换前状态与可回滚路径。

M0 不增加工作台页面、AI 工具、自动更新或元素指认。M1 的范围与停止条件见 [docs/scope-m0-m1.md](docs/scope-m0-m1.md)。
