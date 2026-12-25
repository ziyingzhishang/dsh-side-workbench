# 共享案台 M5e · 评审工作台生产接线与跨帧验收

> **M6b 后记（2026-12-25）：** 本文保留 M5e 当时的生产接线与已完成的历史真机复验作为背景。M6b 起评审包不再导出独立客户端，`client.js` / `src/client-core.js` 已移除；生产入口、dock 与评审状态归属已统一到 `@local/dsh-workbench`，当前实现与验收证据见 [M6b 验收记录](m6b-acceptance-report.md)。下文关于“生产 Client 插件”的表格与旧文件描述不再代表当前入口。

- 日期：2026-12-25
- 状态：**生产插件已挂载桌面 profile；历史隔离真机机检 16/16；随后在真实桌面 GUI 完成真实模型「发送 → 回执 → 确认 → 重开」闭环，见 [`M5e 真机复验报告`](m5e-real-gui-verification.md)。**
- 范围：把 M5d 隔离原型迁入生产 `@local/dsh-review-workbench`，复用生产 `dsh-workbench` 的成果状态与同源 shell 资源，验证「真实成果 → 批注 → 跨帧提交 → DOM 回执 → 缓存恢复」。仍不做真实文件写回。

## 1. 结论

1. **生产插件能直接挂载到真实 DSH 与真实成果上。** 一次性 `DSH_HOME` 加载 `@local/dsh-review-workbench`，通过 `dsh-workbench/m2/present` 呈报真实 HTML 夹具，右栏打开同源评审壳；全程只有一个浏览器页面目标。
2. **「提交本批」通过真实 DSH 输入区发出。** 跨帧请求调用真实 `inputActions.setDraft(message)` 与 `submit()`；聊天记录中出现带 `[[M5D_BATCH b-1]]` 的真实用户消息，只包含勾选的两条批注，不含被排除的第三条。生产插件通过 DOM 观察确认 `sent`，再同步回同源评审壳。
3. **模型真实回执未取得。** 本轮沿用用户本机已配置的模型访问，在一次性 home 中真实调用。请求真实到达主窗并显示用户消息后，AI 回合返回 `error-ai`：`当前请求的额度已用尽 QUOTA`；没有真实助手回复。界面如实显示失败态，不伪造回执。回执映射、确认、重开、重载恢复均由明确标记的隐藏 DOM 夹具验证，**不能把本轮表述为真实模型回传闭环**。该长期边界仍由 `WI-384` 跟踪。
4. **生产客户端修复了三处契约缺陷。** 见 §2；它们只有在真实跨帧提交时才会暴露，隔离 M5d 单页原型无法覆盖。
5. **真实桌面 GUI 复验通过（后记，2026-12-25 08:32 CST）。** 用户重开 DSH 后，生产插件已在当前桌面 profile 加载；在当前模型真实回合中完成回执映射、确认与重开，未改用户成果。隔离环境此前的 `QUOTA` 是历史阻塞，不表示当前真机状态。详见 [`M5e 真机复验报告`](m5e-real-gui-verification.md) 与 [`机检证据`](evidence/m5e-real-gui/evidence.json)。

## 2. 本轮定位并修复的问题

| 问题 | 根因 | 修复 | 证据 |
| --- | --- | --- | --- |
| 点击提交后宿主无回应，10 秒后报“批次已过期”或“未观察到用户消息” | 跨帧回复把 `frame`（DOM iframe 元素）当作 `source`，`source.postMessage` 不存在 | 用经过 `event.source === frame.contentWindow` 校验的 `event.source` 回复 | 浏览器控制台由 `source.postMessage is not a function` 变为无错误 |
| 宿主先收到 `submit`、后收到 `sending` 快照，误判批次过期 | shell 先 `setTimeout(0)` 延迟发状态，再立即发提交 | 提交前同步发出当前状态快照，再按序发 `submit`；同一来源消息按顺序到达 | `F1` 真实提交成功，子窗/父窗批次一致 |
| 客户端报 `containsBatchMarker is not defined` | `build.mjs` 生成的 DSH 客户端只拼了 `client-core.js`，漏掉 `protocol.mjs` 纯函数 | 在客户端 factory 内一并拼入去掉 `export` 的协议函数，与评审壳共享同一协议源 | 真实用户 DOM 被识别，F/G/H 全通过 |
| 验收脚本仍查旧标记、只接受 `submitted` | M5d 原型标记为 `DSH_REVIEW_BATCH`，生产协议为 `M5D_BATCH`；本轮模型明确失败 | 统一为生产标记；失败态要求 `error-ai + 错误条 + QUOTA 原文`，成功后继续夹具映射路径 | `F1–F3` 16/16 全通过 |

## 3. 交付物

| 交付物 | 位置 | 说明 |
| --- | --- | --- |
| 生产 Host 插件 | [`packages/dsh-review-workbench/index.js`](../packages/dsh-review-workbench/index.js) | 仅登记同源评审壳的 `review.html/css/js` 到进程级资源表，不改写 DSH；`ctx.effect` 卸载清理 |
| 同源资源服务扩展 | [`packages/dsh-workbench/lib/m2-server.js`](../packages/dsh-workbench/lib/m2-server.js) | `__wb_shell__` 除内置白名单外，读取进程级 `extraShellAssets` 登记；仍限制安全文件名/扩展名并每次 realpath 边界校验，不开放任意文件 |
| 生产 Client 插件 | [`packages/dsh-review-workbench/src/client-core.js`](../packages/dsh-review-workbench/src/client-core.js)、[`client.js`](../packages/dsh-review-workbench/client.js) | 右栏自定义页签、`conversation.input.dock`、当前成果轮询、跨帧快照/提交/回执桥、DOM 观察 |
| 同源评审壳 | [`packages/dsh-review-workbench/review-assets/`](../packages/dsh-review-workbench/review-assets/) | 复用 `dsh-workbench` 的同源 shell 资源路径，动态批注、批次条、确认/重开 |
| 协议与构建 | [`src/protocol.mjs`](../packages/dsh-review-workbench/src/protocol.mjs)、[`src/build.mjs`](../packages/dsh-review-workbench/src/build.mjs) | 批次消息与回执解析；客户端与评审壳共用协议，生成产物 `client.js`/`review-assets` |
| 包文档与包级回归 | [`README.md`](../packages/dsh-review-workbench/README.md)、[`test/`](../packages/dsh-review-workbench/test)、[根 `package.json`](../package.json) | 安装/使用/边界说明；协议、构建一致性与 Host 资源边界共 14 项；根 `test`/`verify` 接入 `verify:m5e` |
| 接线描述 | [`cordis.patch.yml`](../packages/dsh-review-workbench/cordis.patch.yml)、[`package.json`](../packages/dsh-review-workbench/package.json) | `@local/dsh-review-workbench` bundle；未写入桌面 profile |
| 自动化验收 | [`docs/evidence/m5e/verify-live.mjs`](evidence/m5e/verify-live.mjs)、[`run.log`](evidence/m5e/run.log) | 一次性 DSH_HOME + profile 安装 + headless Chrome CDP 真实鼠标/键盘 |
| 机检 JSON | [`docs/evidence/m5e/out/evidence.json`](evidence/m5e/out/evidence.json) | 16 项逐项结果、DOM/状态证据；`ok=true` |
| 截图 | [`docs/evidence/m5e/out/`](evidence/m5e/out/) | 1440 视口：空态、3 草稿、提交失败态、夹具回执、重载恢复；另含隔离 home 的模型选择探针截图 |
| 真机复验 | [`docs/m5e-real-gui-verification.md`](m5e-real-gui-verification.md)、[`docs/evidence/m5e-real-gui/`](evidence/m5e-real-gui/) | 当前桌面 GUI 的真实回执映射、确认、重开截图与 JSON 证据 |

## 4. 验收结果（16/16）

执行环境：macOS，真实 DSH Desktop `0.4.0-alpha.1` Web 进程，独立空闲端口与临时 `DSH_HOME`/profile/工作区，headless Chrome，CDP 真实鼠标与键盘输入。运行命令：`node docs/evidence/m5e/verify-live.mjs`。运行证据中的真实模型失败原文为 `本轮运行失败当前请求的额度已用尽 QUOTA`。

| 组 | 项 | 覆盖内容与结果 |
| --- | ---: | --- |
| A 接入 | 1 | 真实 DSH 输入区 dock 挂载并绑定当前 `sessionId`；`inputActions` 可用 |
| B 真实成果 | 3 | `present` 后右栏同源评审壳绑定真实 HTML；标题/空态正确；只有 1 个页面目标 |
| C–E 批注 | 4 | CDP 真实点击主标题生成锚点并聚焦原位编辑器；保存生成第 1 条；真实点击按钮 + Ctrl+Enter 生成第 2 条并定位；第 3 条取消纳入后不进入待发送集合 |
| F 真实提交与失败 | 3 | 真实主窗出现含本批两条 `noteId` 的用户消息、不含排除项；只把纳入的两条标为 `sent`；模型 `error-ai` 与 QUOTA 原文如实回传评审壳错误条 |
| G 回执映射（夹具） | 2 | 解析本批 JSON，按 `batchId`/`noteId` 映射到 1、2 条并忽略未知 `n-1-999`；跨帧更新两张批注卡、批次条进入「已收到 AI 回执」 |
| H 确认、重开、重载 | 3 | 真实点击「确认解决」→ `resolved` 并同步父端；「重新打开」→ `waiting` 且回执保留；强制整帧重载评审壳后由父端缓存恢复 3 条批注与状态 |
| **合计** | **16** | `evidence.json`：`ok=true`，`checks.length=16`，全部 `ok=true` |

其他回归：`node --check` 生产客户端、评审壳与验收脚本均通过；最终一次生产客户端构建后重新跑验收 16/16。浏览器控制台无错误。

**收尾门禁（2026-12-25 08:59 CST）：** 根目录 `npm test` 退出码 0。`@local/html-live-preview` 既有 route/client/host 验证通过，`@local/dsh-workbench` 的 M1/M2a/M2b 离线验证通过（末尾汇总：M2a 280 项、M2b 入口 75 项），随后 `@local/dsh-review-workbench` 的 14 项包级测试全部通过（14 pass / 0 fail）。本次同时刷新根 `package-lock.json` 并补齐四个 workspace 链接；完整日志见 [`evidence/m5e/closure-npm-test.log`](evidence/m5e/closure-npm-test.log)。

## 5. 关键证据截图

- [00 初始总览](evidence/m5e/out/00-overview-1440.png)
- [01 第一条批注](evidence/m5e/out/01-first-note-1440.png)
- [02 三条草稿、纳入两条](evidence/m5e/out/02-three-drafts-1440.png)
- [03 真实提交后的失败态](evidence/m5e/out/03-submitted-1440.png)（实际为模型 QUOTA 失败，不表示收到真实回执）
- [04 夹具回执已落到批注卡](evidence/m5e/out/04-replies-1440.png)（隐藏 DOM 夹具，非模型回答）
- [05 整帧重载后的恢复](evidence/m5e/out/05-reopened-after-reload-1440.png)

## 6. 已知边界与待办

1. **隔离回执的历史边界已由真机复验解除。** 本节 §4 的 G/H 回复文本仍是当时验收脚本插入的隐藏夹具；随后真实桌面 GUI 已取得当前模型的真实回执并映射、确认、重开，详见 [`M5e 真机复验报告`](m5e-real-gui-verification.md)。自动改稿与成果文件写回仍不在本轮验证范围。
2. **生产插件已挂载桌面 profile 并随 DSH 重开生效。** 安装、重启与真机加载证据见真机复验报告。
3. **隔离 16 项仍只覆盖生产接线的核心闭环。** 视口证据为 1440×1000；M5d 隔离原型的原生全屏、1024/640 响应式不属于这 16 项，后续未重做布局验收。
4. **状态仍是页面会话内存 + 父端缓存。** 已验证评审壳整帧重载可从父端缓存恢复；未验证 DSH 进程重启、跨版本/跨会话长期持久化或成果文件写回。
5. **凭据处理。** 验收脚本运行时把用户已有的模型凭据复制到一次性 home（权限 600），不打印、不写入证据；临时目录在成功后清理。由于额度拒绝，未取得模型回复。
6. **交付收尾已完成。** 生产包已补 README 与 14 项无浏览器回归，`build.mjs` 导出只读渲染供产物一致性测试，根 `test`/`verify` 已接入评审包，工作区链接与 `package-lock.json` 已刷新；上述代码、文档与 M5e 证据随本次收尾提交入库。自动改稿、成果文件写回与完整退出 DSH 后的评审状态持久化仍后置。本次交付尚无用户验收记录，不把自动化或真机复验写成用户验收通过。
