# 共享案台 M5d · 单窗右栏评审工作台（隔离原型验收）

- 日期：2026-12-24
- 状态：**隔离原型完成，机检 28/28 通过；待用户审阅验收。** 未做生产接线，未修改 `packages/`。
- 基线：DSH Desktop `0.4.0-alpha.1`、本机 Chrome（headless）、仓库提交 `411cdb0`。
- 范围依据：[M5c 报告 §7](m5c-feasibility-report.md#7-建议的下一步与需要用户决定的事) 已批准的五项：右栏工作台、输入区批次条、真实 composer 提交与回执映射、多尺寸/全屏/焦点/异常态验收、不做生产接线。

## 0. 结论（先看这里）

1. **批准范围内的隔离原型已经跑通，机检 28/28。** 单窗内同时存在左侧会话、输入区批次条（`conversation.input.dock`）与右侧评审工作台；只有 1 个页面目标，没有另造 OS 窗。真实鼠标/键盘操作完成了空批注拦截、同锚两条批注、编辑、删除、排除、提交、逐条确认与重新打开。
2. **“提交本批”是真的通过 DSH 输入区发出的。** 插件调用真实 `inputActions.setDraft(message)` 与 `submit()`；聊天记录里出现了带 `[[M5D_BATCH b-1]]` 的用户消息，只包含被勾选的 2 条批注，不含被排除的草稿和已删项。真实提交后的 `sent` / 待发送草稿状态也没有互相污染。
3. **真实模型回执没有拿到，回执映射由隔离夹具验收。** 本轮使用一次性 `DSH_HOME`，该环境没有模型凭据；真实提交后的 AI 回合以 `error-ai` 结束（`llm-deepseek: no API key for provider route "deepseek-official"` / `MISSING_CREDENTIAL`）。因此：
   - 已验证：真实提交 → 用户消息回显 → 真实 AI 失败时的错误态；
   - **仅由夹具验证**：AI 文本回执的 JSON 解析、按 `batchId`/`noteId` 回到对应批注、逐条确认、重开、无关 `noteId` 被忽略。
   - 不能把本轮表述为“真实 AI 回传闭环”。若验收要求真实模型往返，需在可用凭据下复验这一小段；若接受夹具替代，可按本报告验收隔离原型。
4. **本轮没有做生产接线。** `@local/m5d-workbench` 只存在于 `docs/evidence/m5d/plugin`，由临时 `DSH_HOME` 加载；生产插件、根测试、桌面 profile 均未改动。确认/重开也只是内存状态，不修改成果源文件。

## 1. 交付物

| 交付物 | 位置 | 说明 |
| --- | --- | --- |
| 验收报告 | 本文件 | 范围、实现、28 项机检、尺寸证据、已知限制 |
| 隔离插件源码 | [`evidence/m5d/src/`](evidence/m5d/src/) | `core.js`（会话状态、真实提交、DOM 观察）、`workbench.js`（成果与批注 UI）、`workbench.css`、`protocol.mjs`（批次与回执协议） |
| 构建产物 | [`evidence/m5d/build.mjs`](evidence/m5d/build.mjs)、[`evidence/m5d/plugin/`](evidence/m5d/plugin/) | `@local/m5d-workbench`，打包后的 `client.js` 99,386 字节 |
| 自动化验收 | [`evidence/m5d/run.mjs`](evidence/m5d/run.mjs)、[`evidence/m5d/protocol.test.mjs`](evidence/m5d/protocol.test.mjs) | 真实 DSH + headless Chrome + CDP 输入；协议单测 11 断言 |
| 机检结果 | [`evidence/m5d/out/result.json`](evidence/m5d/out/result.json)、[`evidence/m5d/run.log`](evidence/m5d/run.log) | 28 项逐项通过/失败、DOM 几何、状态快照、AI 错误原文（脱敏副本） |
| 截图 | [`evidence/m5d/out/`](evidence/m5d/out/) | 1440 / 1024 / 640、全屏、空态、错误态、回执、确认、重开，共 15 张 PNG |

## 2. 实现与交互

### 2.1 宿主接入面

- **主窗输入区批次条**：注册 `conversation.input.dock`，id `m5d-workbench-dock`，order 100。显示当前会话待发送、已提交/待回应/已回复数量与「打开评审工作台」按钮。点击后调用右栏页签打开，不创建新页面目标。
- **右栏自定义页签**：通过 `sidebarRightTabs.register({ id:'@local/m5d-workbench/review', kind:'m5d-workbench-review', … })` 声明，通过 `sidebar.right.pane.tab` 注册正文。正文挂在开放 Shadow DOM 中，样式不泄漏到宿主。
- **会话级同源状态**：`sessions` 按 `sessionId` 存 `notes`、`batches`、当前完整批注文字、选中项、提交中状态；右栏与输入区 dock 订阅同一份状态。两处看到的是同一个 session 的批注与批次，而不是各自拷贝。
- **成果与批注同页**：工作台左（宽）/上（窄）是固定的「青禾社区花园 · 秋季开放日」隔离夹具成果，右（宽）/下（窄）是批注栏。成果上的编号与批注卡可双向定位；同锚多条编号按 `stackIndex` 错开。所有编号、卡片与表单 id 都在 Shadow DOM 内唯一。

### 2.2 批注与批次

- 在成果中点击可标注元素，打开原位气泡；空文字保存被内联错误拦截；专家短语可填入并继续编辑；`Ctrl+Enter` 与「保存」按钮均可新增；支持栏内编辑、删除草稿。
- 每条草稿可勾选/取消「纳入本批」。**只有勾选的草稿**会进入批次；取消勾选或删除的草稿保留为草稿/被移除，不会被写成已提交。
- 批次消息为纯文本标记块 `[[M5D_BATCH b-<n>]] … [[/M5D_BATCH]]`，逐条带 `noteId`、`anchor` 与批注原文，末尾附固定 JSON 回执格式要求。消息由真实 `inputActions.setDraft` + `submit()` 发出；提交中、已提交、AI 失败、已回复四种批次态显示在批注栏批次条和 dock。
- 真实发送后，DOM 观察器只处理当前批次对应的用户消息；回执解析只接受与本批 `batchId`/`noteId` 对得上的条目。夹具中的无关 `noteId=n-1-999` 被忽略，未纳入的第 3 条保持草稿且没有回执。
- 批注生命周期（本原型实测路径）：`draft` → 提交后 `sent` → 匹配到回执后 `waiting`（待确认）→ 点「确认解决」`resolved` → 点「重新打开」`waiting`，回执文本保留。

### 2.3 回执夹具的边界

本轮真实提交后，AI 回合因为隔离环境**没有模型凭据**而失败；失败态已被实际观察到：批次条显示「第 1 批未收到 AI 回应」，dock 显示「AI 本轮未回复」，两条待回应批注仍保留、第 3 条草稿不受影响（截图 `04b-ai-error-1440.png`）。

随后验收脚本在聊天 DOM 中真实用户消息之后插入一个隐藏的 `div[data-chat-flow-kind="assistant-step"]`，文本标注为「隔离助手回执夹具（不是真实模型回复）」，再让插件按正常 DOM 观察链路解析。它不是模型回答，也没有替代“模型确实按约定格式输出”的验证；它证明的是**给定符合聊天流契约的助手回执 DOM，插件能解析、匹配并更新同页状态**。夹具全文在 `result.json` 的 `replyFixture.fixtureText`。

## 3. 机检 28 项（逐项通过）

执行环境：macOS，`node v24.14.1`，真实 DSH Web（`DSH_HOME` 为临时目录，`DSH_PROFILE` 为临时 profile，独立空闲端口），headless Chrome，视口 1440×1000。交互使用 CDP 真实鼠标坐标事件与真实键盘输入；不是页面内 `.click()` 或直接改状态。运行命令与结果见 §7。

| 组 | 项数 | 覆盖内容 |
| --- | ---: | --- |
| A 接入与初始态 | 5 | A1 dock 出现（806×44）并显示 0 条批注；A2 dock 绑定当前 `sessionId` 且拿到真实 `inputActions`；A3 点击打开右栏，页面目标仍为 1，空态可见；A4 1440 常规右栏宽 647，成果/两区可用且无横向溢出；A5 Shadow DOM 13 个 id 无重复 |
| B 批注与真实提交 | 15 | B1 点主标题打开原位气泡并聚焦；B2 空批注被拦截；B3 快捷短语填入并保持焦点；B4 `Ctrl+Enter` 保存第 1 条并把焦点交回编号；B5 栏内编辑只改文字；B6 按钮保存第 2 条；B7 键盘提交第 3 条；B7a 同一目标再添第 4 条，两个编号 `stackIndex=0/1` 并在成果上错开；B8 删除第 4 条后列表/编号无幽灵；B9 排除第 3 条后批次只计 2 条；B10 点编号选中卡片并聚焦；B11 点「定位」回到并高亮对应元素；B12 真实提交后聊天记录出现带 `[[M5D_BATCH b-1]]` 的用户消息且只含 1、2 条；B13 第 1、2 条 `sent`、第 3 条仍 `draft`；B14 真实 AI 失败显示错误态且不破坏待回应/草稿 |
| C 回执与批注生命周期 | 4 | C1 回执按 `batchId`/`noteId` 映射到 1、2 条，未纳入草稿无回执，无关 `n-1-999` 被忽略；C2 回执原地渲染，批次条进入「已收到 AI 回执」；C3 真实点击「确认解决」后第 1 条为 `resolved` 且保留回执、第 2 条仍待确认；C4 真实点击「重新打开」后回到 `waiting`，回执仍在且可再次确认 |
| D 全屏与响应式 | 3 | D1 真实点击 DSH 原生右栏「全屏」，工作台铺满 1440 视口、双栏并排；D2 1024 视口双栏并排、无横向溢出；D3 640 视口改为上成果/下批注、不重叠、无横向溢出且只让批注清单内部纵向滚动 |
| E 运行时健康 | 1 | E1 全程无未捕获页面异常 |
| **合计** | **28** | `result.json` 中 `checks.length=28`、`pass=28`、`ok=true` |

协议单测（`protocol.test.mjs`）：**11 断言通过**，覆盖批次标记、回执夹具解析、未知 `noteId` 过滤、错误/无回执安全返回。`node --check` 通过。

## 4. 尺寸与布局证据

| 形态 | 视口 | 右栏工作台尺寸/位置 | 内部布局与溢出 | 截图 |
| --- | --- | --- | --- | --- |
| 常规 1440 | 1440×1000 | 工作台 `x=793, y=38, w=647, h=962` | 单列：成果区 647×392.16，批注栏 647×519.84，上下相接；`scrollW=clientW=647` | [00-overview-1440.png](evidence/m5d/out/00-overview-1440.png)、[00b 局部](evidence/m5d/out/00b-workbench-1440-closeup.png) |
| 原生右栏全屏 | 1440×1000 | `x=0, y=38, w=1440, h=962` | 双列：成果 1050×912 / 批注 390×912；无横向溢出 | [08-fullscreen-1440.png](evidence/m5d/out/08-fullscreen-1440.png) |
| 全屏后 1024 | 1024×1000 | `x=0, y=38, w=1024, h=962` | 双列：成果 634 / 批注 390；无横向溢出 | [09-fullscreen-1024.png](evidence/m5d/out/09-fullscreen-1024.png) |
| 全屏后 640 | 640×1000 | `x=0, y=38, w=640, h=962` | 单列纵排：成果 640×378.66，批注栏 640×501.95，`doc.bottom=rail.y=498.05`；外层 `scrollW=clientW=640`，批注清单 `scrollHeight=427 > clientHeight=344`（仅内部滚动） | [10-fullscreen-640.png](evidence/m5d/out/10-fullscreen-640.png)、[10b 局部](evidence/m5d/out/10b-workbench-640-closeup.png) |
| 退出全屏后 | 1440×1000 | 回到 `x=793, y=38, w=647, h=962` | 原生模式切回 push 后重新停靠 | — |

交互过程截图：

| 状态 | 截图 |
| --- | --- |
| 空态与空批注校验 | [01-empty-validation-1440.png](evidence/m5d/out/01-empty-validation-1440.png) |
| 第一条批注已加入 | [02-first-note-added-1440.png](evidence/m5d/out/02-first-note-added-1440.png) |
| 3 条草稿、纳入 2 条 | [03-draft-batch-ready-1440.png](evidence/m5d/out/03-draft-batch-ready-1440.png) |
| 真实提交已发出、等待 AI | [04-batch-submitted-1440.png](evidence/m5d/out/04-batch-submitted-1440.png) |
| 真实 AI 失败（无凭据）错误态 | [04b-ai-error-1440.png](evidence/m5d/out/04b-ai-error-1440.png) |
| 夹具回执落到 1、2 条（非真实模型回答） | [05-fixture-replies-1440.png](evidence/m5d/out/05-fixture-replies-1440.png)、[05b 局部](evidence/m5d/out/05b-workbench-replies-closeup.png) |
| 第 1 条确认解决 | [06-resolved-1440.png](evidence/m5d/out/06-resolved-1440.png) |
| 第 1 条重新打开 | [07-reopened-1440.png](evidence/m5d/out/07-reopened-1440.png) |

## 5. 已知限制与未覆盖

1. **真实模型回传未闭环。** 见 §2.3；真实回合在隔离环境因无凭据失败。夹具只验证解析与状态机，不验证模型遵从格式、真实模型输出质量或真实修改文件。
2. **不持久化。** 批注、批次、回执、确认/重开状态都在页面内存中；刷新/重启恢复、持久化事实源、跨版本聚合不在本轮范围，也未测试。
3. **仅隔离夹具成果。** 成果内容是固定 HTML 夹具，不读取/写入真实用户文件，不接入生产 `workbench-core`，不证明生产接线后文件/版本行为。
4. **错误态覆盖有限。** 已验证空批注内联错误与真实 AI 回合失败；`setDraft` / `submit` 自身抛错、网络中断、超时后的自动重试/幂等、恶意/异常格式回执只做了协议层的容错断言，未做完整 UI 故障注入。
5. **尺寸范围。** 只测 1440×1000、1024×1000、640×1000 与右栏全屏/退出；未测更短视口、真实 OS 多窗（当前 DSH 不提供）、手机 390、系统字体/高对比度模式、键盘全流程 Tab 顺序与屏幕阅读器。
6. **“AI 回执”是测试注入。** 夹具节点由验收脚本插入聊天 DOM，插件代码不感知 `data-m5d-fixture`，仍走生产同款的 `[data-chat-flow-kind]` 观察与回执解析。截图 05/06/07 中显示的回复是夹具台词，不是模型回答。

## 6. 需要用户决定的事

- **是否按隔离原型验收 M5d**（28/28 机检、真实 composer 提交、多尺寸验收均已提供，但真实模型回传未闭环）；如要求真实模型往返，请提供该隔离环境可用的模型访问方式后，只复验“真实发送 → 真实回执 → 确认/重开”一段。
- **生产接线是否另开任务**（M5c/M5d 均未授权生产接线）：将隔离插件中的对象与状态机迁到生产右栏与 `workbench-core`，并决定持久化、版本/回执归属与真实文件的写入边界。

## 7. 复现

```bash
cd /Users/xudong/Documents/deepseek-harness/dsh-side-workbench
node --check docs/evidence/m5d/run.mjs
node docs/evidence/m5d/protocol.test.mjs      # 11 assertions passed
node docs/evidence/m5d/run.mjs                # M5D RESULT OK — 28/28 checks pass
```

- `run.mjs` 会新建临时 `DSH_HOME` / Chrome/DSH 日志目录与临时插件安装，结束后清理；不会写桌面 profile，不需要模型凭据。若本机 Chrome/DSH 路径不同，用脚本顶部的 `CHROME_BIN` / `DSH_APP_BIN` / `DSH_BIN` 覆盖；`--keep` 可保留临时目录。
- 最近一次运行日志：[`run.log`](evidence/m5d/run.log)；机检 JSON（含每项 evidence 与回执夹具全文）：[`out/result.json`](evidence/m5d/out/result.json)。
- 本轮未改 `packages/`、根 `npm test` 或生产依赖；证据目录是唯一新增内容。
