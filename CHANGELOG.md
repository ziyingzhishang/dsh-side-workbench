# Changelog

## 0.1.0-reply-channel-step1-review-fixes — 2026-12-30 — 评审修复（4 项阻塞/重要问题）

### 交付

- **更新批次后宿主同步新 `noteIds`**：`client-m2.js` 新增 `syncReviewHostBatchAfterReplace`（导出为 `review.hostBatch.syncAfterReplace`），以本次替换后的 `data.noteIds` 为准（过滤空值、去重）；空选择按 `batchId` 条件清除，否则同步新批次；仅替换成功路径调用，失败不发请求。
- **离开评审窗不再清宿主活跃批次**：`activeFrames` effect cleanup 删除 `clearReviewHostBatch`，只保留退订/删帧；活跃批次保留到“全部回应回填后按 `batchId` 条件清除 / 新批次替换 / 更新时清空选择 / 宿主卸载”，修复带入输入框后切走评审窗无法再走 `workbench_reply` 的问题。
- **活跃批次提示保留评审质量约束**：`buildM2Prompt` 活跃分支补回“围绕真正问题、只给必要具体建议、不顺手全篇审查/重写、意图不明确先问、不直接改文件、只给可应用改稿、改稿仅限入口 HTML 文字、不支持 CSS/JS/资源”；未恢复 JSON 模板或“输出一个 JSON 对象”。
- **同步失败不再让签名去重永久化**：`postReviewHostBatch` 仅在 `response.ok !== false` 时回调成功（网络拒绝/异常/非 2xx 均静默视为失败）；`sendReviewHostBatch` 以会话单调序号防止迟到结果覆盖，新意图发出即作废旧签名，**成功后才记录签名**，后续同签名调用（如提交检测）可重试；`clear` 失败同样可重试；重复的在途请求可接受（接口幂等），不新增宿主 TTL/会话白名单。
- **TDD 与测试**：先补 RED（前 3 项 4 个失败；第 4 项临时恢复旧同步语义后 3 个重试测试失败）再最小修复；批注壳 70 → **79**（client 19、host 9，共新增 9 项），`verify-m6h` 660、`verify-m2b-entry` 76 通过。证据见 [评审修复证据](docs/evidence/reply-channel-step1-review-fixes/README.md)。
- **文档**：更正第 1 步证据/本文件中“离开批注窗时也清除”的旧表述。

### 验证与边界

- 定向 client+host **28/28**、批注壳全套 **79/79**、M6h 660、M2b 入口 76；根 `npm test` **exit 0** 全链通过。
- 仍未做真实模型/真实 DSH 往返；评审 Minor #5（TTL/会话白名单）按 lead 决定暂不做，保留为限制。全部改动已提交并推送到 origin/main；UI 第 3 批与第 1 步其他改动保持原样，待负责人验收。

## 0.1.0-reply-channel-step1 — 2026-12-30 — 批注回应走 workbench_reply 工具卡通道（第 1 步）

### 交付

- **协议与宿主**：`protocol.js` 新增 `REPLY_TOOL_NAME = 'workbench_reply'` 并同步生成副本；新增 `lib/reply-channel.js` 提供会话级内存批次仓库、`POST /api/dsh-workbench/m2/review/batch` 路由与 `workbench_reply` 工具；`index.js` 注册第 3 个工具与该路由。`buildM2Prompt(artifact, activeBatch)` 在活跃批次时给出 `batchId` 与条数 N，要求逐条覆盖 `1..N`，无活跃批次时保留旧 JSON 回执说明作兼容回落。
- **客户端**：从事件流投影 `workbench_reply` 的 `tool/call` 与 `tool/result`；`arguments` 为对象或字符串都规范成字符串再解析；只认本批成功配对（失败、无结果、错 `batchId` 不填），用户插话不打断配对；工具成功优先于旧版正文 JSON 且不混用；批次入框、原地更新与首次检测到提交时同步宿主，全批回填后按 `batchId` 条件清除。**（评审修复更正：离开批注窗时不清除；原地更新以本次替换后的 `noteIds` 为准，空选择按 `batchId` 清除。）**
- **测试与门禁**：新增 `reply-channel-client` 11 项、`reply-channel-host` 8 项；批注壳 70/70。`verify-m6h` 只把隐藏提示内省锚点改为新 `buildM2Prompt(artifact, activeBatch)` 签名（660 项）；`verify-m2b-entry` 把宿主工具总数断言由 2 改为 3，并注明第三个工具是批注回应、入口仍不新增 AI 工具（76 项）。
- **文档与证据**：新增 [批注回应工具卡通道（第 1 步）证据](docs/evidence/reply-channel-step1/README.md)；包 README、review README、根 README 与兼容性说明同步当前批注壳计数与工具清单。

### 验证与边界

- 根 `npm test` 退出码 **0**：M2a 293、M2b 入口 76、M6 Host 写回 121、M6d 58、M6h **660**、M6g 239、R3-2 语言快照 162、R1-4 资源回收 109、批注壳 **70**、M4b 核心 237 + 真实 Chrome 132、R1 安全 20/20、R2a 1467、R2b 572、R3-M1 134+56。日志与结果见 [证据](docs/evidence/reply-channel-step1/README.md)。
- **未做真实模型/真实 DSH 往返**：本批未在桌面 profile 让模型实际产出 `workbench_reply` 工具卡并回填，需负责人完整退出并重新打开 DSH 后核验。
- 批次活跃状态只保存在插件 `apply` 内存与当前页面内存，页面刷新、完整重启或插件卸载后不恢复；不做自动重试；批注回应通道本身不改消息格式、不写用户成果文件；UI 第 3 批的自然文本头/目标行改动已另行保留（待验收）；本批与 UI 第 3 批改动已一并提交并推送到 origin/main，待负责人验收。

## 0.1.0-ui-batch3-natural-text — 2026-12-30 — 写给 AI 的自然文本：消息头与目标行去噪

### 交付

- **消息头与目标行**：按负责人批准的第 3 批原型，批次消息头部由 `关于《…》，我想调整这一处/这几处：` 改为 `《…》要调整这 N 处：`；目标行移除“标题 / 按钮 / 段落 / 元素”等类型标签，只留编号与目标原文；无可见文字仍写 `（无可见文字）`。单条也写 `这 1 处`，严格沿用原型。
- **隐藏提示**：主插件 `buildM2Prompt` 改为识别新开头，并说明“每个编号后是目标原文，紧随其后的缩进文字是他的批注”；序号 `ref` 回执、改稿 JSON 与写回边界不变。
- **协议源与生成副本**：修改唯一来源 `packages/workbench-core/protocol.js` 后运行 `npm run sync:protocol`，同步 `review/src/protocol.mjs`、`client-m2.js` 内嵌协议块、`vendor/workbench-core/protocol.js` 与 `review-assets/review-shell.js`；删除不再使用的 `targetKindLabel`。
- **门禁**：批注壳协议单测新增单条 `这 1 处` 与空目标断言，49 → **50**；M6h 654 → **660**；M3 真实 Chrome 入框断言改为新头部/目标原文，并确认旧类型标签不再出现；`verify-m6d.mjs` 不改。历史 standalone `verify-m6f.mjs` 仍保留旧格式断言，未纳入默认门禁，本批未改。
- **文档与证据**：新增 [UI 第 3 批生产证据](docs/evidence/ui-batch3-production/README.md)、更新 [批注交互基线](docs/ui-interaction-baseline.md)、根/包 README、兼容性、M6h 验收与设计记录、原型/原型证据状态。选区就地输入、不自动发送、待更新原位替换、手动编辑后冻结、逐条确认写回均保持不变。

### 验证与边界

- 根 `npm test` 退出码 **0**：M6h **660**、批注壳 **50**、M3/M4a/M4b 真实 Chrome **132**、M6d 58、M6g 239、R3-2 语言快照 162、R1-4 资源回收 109、R3-M1 134+56、R1 安全 20/20、R2a/R2b 全链通过。日志与结果见 [生产证据](docs/evidence/ui-batch3-production/README.md)。
- 源码已落盘，但本批验证时运行中的 DSH 仍持有旧系统提示；需**完整退出并重新打开 DSH** 后新提示、客户端与批注壳一起生效。本轮验证未重启用户当前桌面，未在真实 profile 重跑完整往返，未调用真实模型，未重跑 `verify:m2b-live`。
- 当前改动已提交并推送到 origin/main，待负责人验收。

## 0.1.0-ui-batch2-correction — 2026-12-30 — 撤回右栏新批注主流程，恢复选区就地输入

### 交付

- **交互恢复**：按负责人裁定撤回 UI 第 2 批以常驻右栏替代新批注输入的主流程；恢复成果壳 `#annotationComposer` 选区就地输入、定位、`⌘/Ctrl+Enter`/空错/取消/Escape 与选区/草稿清理，恢复评审壳非 `wb-drawer` 模式的内联输入分支。撤回“选区确认 → 右栏输入”接线，移除 `new-comment` 临时锚点/虚线与仅为该流程新增的 `set-composer-hidden`/`composerHidden`；`wb-drawer` 右栏兼容路径保持原样。
- **保留独立改进**：批注卡次级菜单 Tab/Shift+Tab 首尾环绕、不逃逸成果 iframe、重绘/重排保焦与 Escape 还焦点；主插件 `apply(ctx)` 的 `ctx.effect` 登记失败回滚测试。
- **测试与证据**：M6d 58、M6h 654、M3/M4a/M4b 真实 Chrome 132、批注壳 49、R1 安全 20/20；根 `npm test` 退出码 0。新增 [UI 第 2 批撤回证据](docs/evidence/ui-batch2-correction/README.md)，更新 [批注交互基线](docs/ui-interaction-baseline.md)、[20 号检讨](docs/audit-20261227/20-ui-batch2-composer-regression-review.md)、根/包 README 与 M6h 验收记录；旧 [UI 第 2 批尝试存档](docs/evidence/ui-polish-batch2/README.md) 标注为已撤回。
- **防再发**：仓库 `AGENTS.md` 与交互基线固定“已确认交互变更先停下、单列决策、禁止把正向验收断言反向改写、收口核对测试变更”的规则；第 2 批尝试的右栏输入不作为当前交互。

### 验证与边界

- 本次只回退批注输入主流程并保留菜单键盘与回滚测试；未改动写回协议、权限、R2a/R2b 存储。
- `verify:m2b-live` 未重跑；真实 DSH 隔离 live 与明/暗多视口、读屏器、触屏、IME、Safari/Firefox 矩阵仍按原边界未覆盖。
- 当前改动已提交并推送到 origin/main，待负责人验收。

## 0.1.0-single-workbench — 2026-12-30 — 批注壳并入主包，收敛为单插件

### 交付

- **单插件收敛**：按负责人裁定删除 `@local/dsh-review-workbench`；批注壳构建源、48 项测试与三份产物迁入 `@local/dsh-workbench` 的 `review/` 与 `review-assets/`；根 `verify:core`、`verify:m5e` 与 lockfile 同步为单插件口径。实现见 [ADR-006](docs/adr/ADR-006-single-workbench-plugin.md)。
- **主插件自登记**：主包 `apply` 调用 `registerReviewAssets` 经资产注册服务登记 `review.html` / `review.css` / `review-shell.js`，卸载按 owner 撤销；注册或 `ctx.effect` 注册失败均回滚本次条目。默认门禁直接调用 `apply(ctx)` 覆盖登记/卸载，客户端缺件提示与 i18n 快照改为检查唯一的 `@local/dsh-workbench`。
- **门禁与检查**：`check:profile` 只要求主包、拒绝旧评审包残留并核对主包自带三份资源；R1 安全、R2/R3 门禁、各隔离 live 脚本与探针的 profile 形态改为单插件；真实 live 默认输出与历史 `out/` 隔离。
- **文档**：根 README、主包/批注壳 README、ADR-005/006、兼容性、事故记录与 M6h/R4-5a 探针注记同步；历史验收报告保留当时两包事实。

### 验证与边界

- 根 `npm test` 退出码 **0**；批注壳测试 **48/48**（含 `apply(ctx)` 级登记/卸载断言）；单插件隔离真实 DSH + Chrome 的 `npm run verify:m2b-live` **7/7**，B0 实测 `/health.reviewAssets.available=true`。证据见 [单插件回归证据](docs/evidence/single-workbench/README.md)。
- 用户完整重启后，真实桌面 profile 的 `check:profile` 退出码 **0**（仅 1 项警告：`node_modules` 仍残留旧评审包链接），运行中 Host 已登记三份批注资源；清理该残留链接仍需按根 README 重新安装依赖，本轮未代用户修改 profile。
- `docs/evidence/m6h/verify-live.mjs` 历史探针在修正 iframe 目标后仍因去顶栏后已移除的 `#dockLauncher` 失败，不作为本次门禁；失败记录已归档。R4-5a 的 57 PASS / 0 FAIL 是单插件前的历史 live 结果，本轮未重跑。

## 0.1.0-ui-polish-batch1-scroll — 2026-12-30 — 批注选区随成果滚动跟随

### 交付

- **选区几何重算**：`wb-bridge.js` 记录当前活动选区，在滚动/尺寸变化后重测选区并经 `bridge-selection-geometry` 只回传几何；`m3-shell.js` 校验选区身份后原地更新 `L.selection.bridgeRect` / `bridgeRects` 并重绘。处理器不重开气泡、不清输入草稿。
- **真实浏览器回归**：`verify-live.mjs` 新增元素与文字两条滚动断言（`R45-B1b` / `R45-B1c`）：滚动 100px 后选区框、气泡与锚点几何同步移动，草稿保留。修复前元素选区红测 61 PASS / 1 FAIL，失败明细归档为 `scroll-red-baseline.json`；修复后最终 72 条记录 = 63 PASS / 0 FAIL。
- **静态门禁与文档**：`verify-m6h.mjs` 增加桥/壳协议、选区身份校验与“只更新几何、不重开/不清稿”断言（+12，M6h 639）；同步 [UI 第 1 批证据](docs/evidence/ui-polish-batch1/README.md)、[R4-5a 报告](docs/evidence/r4-5a/README.md) 与根/包 README 的当前口径。

### 验证与边界

- 滚动跟随只覆盖文档级滚动的元素与文字选区；红测只覆盖元素选区；嵌套滚动容器、真实 OS 缩放与读屏器仍未实测，不改变 R4-5a 的边界结论。
- 本补充与 UI 第 1 批按路线 A 一起本地固化（不推送）；Not found 修复随后单独提交，其 627 项 M6h 日志与 ADR 记录为该事故收口时的历史快照，当前门禁口径为 639。

## 0.1.0-notfound-diagnostics — 2026-12-30 — 批注分栏 Not found：profile 恢复与就绪态诊断

### 交付

- **事故修复**：DSH 插件管理对 `@local/dsh-review-workbench` 的 remove 以 `failed + changed=true` 结束，profile 的 `dsh.profile.bundles` 丢失评审包，重启后批注分栏加载 `review.html` 得到 404。已备份 profile、补回 bundle，并在 profile 的 `pnpm-workspace.yaml` 固定与 `node_modules/.modules.yaml` 一致的 `storeDir`；未改依赖链接与 `.modules.yaml`。
- **资源就绪诊断**：`M2Server` 新增 `reviewAssetsReady()`（三份评审壳资源齐全才为 true）；`/health` 与每个 `state` 响应返回 `reviewAssets.available`。批注栏在 Host 明确报告缺件时显示中英文恢复提示，不再加载 iframe 显示裸 `Not found`；旧 Host 缺字段时保持原行为。
- **只读 profile 检查**：新增 `scripts/check-workbench-profile.mjs` 与 `npm run check:profile`，核对 dependencies、bundles、node_modules 链接、三份评审资源、pnpm store 一致性、最近插件操作与 `/health`；不写 profile、不启动服务，硬性失败退出码 1。
- **规则与文档**：新增 [ADR-005](docs/adr/ADR-005-profile-manifest-store-and-readiness.md) 与 [事故记录](docs/evidence/notfound-incident/README.md)；根 README、兼容性 smoke、评审包 README 补安装前 store 固定、`check:profile` 与 Not found 排障路径。

### 验证与边界

- 离线回归：`npm test` 全链退出码 0；其中 `verify-r3m1-assets` 56 项、`verify-r3m2-i18n` 162 项、`verify-m6h` 627 项、`verify-m6g` 239 项、评审包 47 项、M4b/M3 真实 Chrome 124 项、R1 安全 20 项通过（完整日志见 [证据](docs/evidence/notfound-incident/root-npm-test.log)）。
- 真实 profile：`check:profile` 四层一致、三份资源存在、store 一致；保留历史警告（最近一次评审操作 `failed + changed`）。**完整重启 DSH 前的运行态尚未验证**，重启后以 `/health.reviewAssets.available=true` 与批注分栏实际显示为准。

## 0.1.0-ui-polish-batch1 — 2026-12-29 — UI 打磨第 1 批：写回确认窄栏布局与首次使用引导

### 交付

- **写回确认卡窄栏布局**：标题/摘要上下分层；摘要允许换行并在 72px 内滚动；「确认应用/取消」同排均分、最小高度 36px、不折行。560/768 视口与 200% 等效缩放下，213px 批注栏内的 212px 卡宽无横向溢出，亮/暗对比度保持 AA。写回协议、权限与确认流程未改。
- **首次使用引导**：成果无批注且处于浏览模式时，底栏提示先切到「批注」再点选文字或元素；批注模式保留既有左右/上下布局提示。新增中英文 `footerHintBrowse` 文案并同步 i18n 快照。
- **回归对齐**：M6h 静态门禁补确认卡布局与浏览空态提示断言（612 → **627**）；M3 最小档版本身份按 R4-5a 设计改经「更多」菜单核对与打开；R1 安全测试夹具修复节点复用时内联样式残留，KEY-01 按用户锁定约束改为「Tab 在菜单内环绕不逃逸，Escape 关闭并还焦点」。`verify-nf1-harness.js` 仅过滤 Chrome 良性 `ResizeObserver` 告警，不吞业务/React 错误。

### 验证与边界

- 隔离 live：`out/result.json` 70 条记录 = **61 PASS / 0 FAIL**（硬断言）+ 5 exploratory + 2 limitation + 2 info；R4-5a 原有回归与新增写回确认卡布局断言全部通过。证据见 [UI 打磨第 1 批](docs/evidence/ui-polish-batch1/README.md)。
- 根级 `npm test` 退出码 **0**：M6h 627、M6g 239、评审包 47、R1-4/R3-2 资源 109、R3-2 语言快照 153、R3-M1 协议 134 + 资产 50、M3+M4b 124、R1 安全 20，以及 R2a/R2b 全链通过；最新日志归档在 [batch1 证据目录](docs/evidence/ui-polish-batch1/README.md)。
- **状态：实现与自动化回归完成，待负责人验收。** 本批不改变 R4-5a 的边界结论：读屏器、触屏、IME、Safari/Firefox、真实 OS 缩放及 K18/K19 真人键盘复核仍未完成，不等于 R4-5 全量完成。

## 0.1.0-r4-5a — 2026-12-29 — R4-5a：桌面可访问性与兼容基线修复批次

### 交付

- **写回确认栏**：补 `role=dialog`、`aria-modal`、标题/摘要关联与 `aria-live`；打开时焦点进入确认栏，Tab/Shift+Tab 在确认/取消间循环，Escape 取消并归还焦点，取消或失败后回焦评审区触发点。
- **顶栏「更多」菜单**：打开聚焦首项，方向键/Home/End 移动；Tab/Shift+Tab 在菜单内首尾环绕并 `preventDefault`，菜单保持打开、焦点不进入成果 iframe；Escape 关闭并回到「更多」触发按钮。宽栏单项与窄栏多项均覆盖。
- **对比度**：修复宿主、评审壳与成果壳亮/暗主题下按钮、小字、提示、placeholder、徽标等 AA 对比度；写回确认、评审输入、顶栏计数等纳入实测。
- **窄栏顶栏**：按顶栏容器实际宽度分为 full / compact / minimal，不再使用窗口宽度媒体查询；minimal 将版本/浏览/批注等入口收进「更多」菜单。
- **探针**：修订 R4-5a 既有断言并新增 R45-N1–N6；修复后隔离 live 为 57 PASS / 0 FAIL / 2 limitation / 5 探索 / 2 信息，2 项 limitation 为 K18/K19 成果区内真实 `Cmd+A` 的合成键盘限制。

### 验证与边界

- 评审壳单测 47 项、M6h 612 项、M6g 239 项与 `@local/dsh-workbench` 全量 verify 通过；档案与截图见 [R4-5a 证据](docs/evidence/r4-5a/README.md)。
- **R4-5a 不等于 R4-5 全量完成**：读屏器、触屏、IME、Safari/Firefox 与真实 OS 缩放未实测；K18/K19 仍需真人键盘复核。R3-1、R3-6、R4-2/R4-3/R4-7 与 CI 仍未完成。

## 0.1.0-r3m2 — 2026-12-29 — R3-2：去除宿主 DOM 业务依赖（实现与验证完成，待负责人验收）

### 交付

- **主题/输入/语言改走公开契约**：`client-m2.js` 以 `props.useTheme`、`props.useInput`、`ctx.locale` 与 `props.t` 替换宿主 DOM 读取；删除主题/聊天流/输入区的 `MutationObserver` 与宿主输入框列宽测量；固定按 D3-2 使用协议层 34 列预折行。插件注入声明补 `theme` / `locale` / `sessions`。
- **事件归属改用会话事件窗口**：通过 `ctx.sessions.binding(sessionId).eventSource` 投影 durable `event`，过滤 `source.kind='user'` 与 transient；批次归属覆盖 ref 倒序、失败 `turn/end` 与同文歧义（`insertedAt` 下界）。
- **评审壳同步补齐**：`review-shell-core.js` / `view.js` 白名单与状态同步新增 `replyCount` / `repliedAt`；生成资产同步重建。
- **P1 收口（2026-12-29，用户批准方案 A）**：写回确认栏与摘要、连接/更新异常、空态/加载、entry 提示、选区/插入/重试通知等用户可见文案全部走 `tr()` / `contextLocaleText()`；`ReviewWorkbenchView` 根节点 `lang` 随宿主 locale；中英词典各 **126** 个键且键集合一致。`verify-m6g.mjs` 接入包 `verify` 与根级 `npm test`，`verify:m6g` 指回真实脚本；新增 `verify-r3m2-i18n.mjs` 英文快照门禁 **153** 项（Node fake React 渲染真实组件）。

### 验证与边界

- 真实 DSH 隔离回归（隔离 HOME/workspace + 本地 fake 模型端点 + 真实 Chrome/CDP）**22/22** 通过，覆盖主题、语言、输入态、拖选批注、人工提交、回复归属、失败回合与同文歧义；证据见 [R3-2 证据](docs/evidence/r3-m2/README.md)。
- 根级 `npm test` 退出码 **0**：M6h **600**、M6g **239**、R3-2 语言快照 **153**、R1-4/R3-2 资源 **109**、评审包 **47**，以及 M4b/M3、R1 安全、R2a/R2b、R3-M1 全链；日志见 [R3-2 全量日志](docs/evidence/r3-m2/full-root-test.log)。
- **状态：实现、P1 收口与自动化验证完成，待负责人验收；不是 R3 关闭。** R3-1（CMP-02）与 R3-6（CMP-05）、R4 主体与 CI 仍未完成；R2b 默认仍为 v1，真实 profile 未迁移。
- **保留边界**：写入主窗的批次/引用文本与 AI 隐藏协议提示仍为既有中文协议，不属于界面文案；A3 宿主 DOM 篡改用例在当前 DSH 构建下无目标节点，不能单独作为去 DOM 证明；P2（旧 M6g 断言删除）已按“旧评审壳选区实现被 R3-2 取代”记录，P3（A3 恒真、C2 弱断言）留待后续测试修正。

## 0.1.0-r3m1 — 2026-12-28 — R3-M1：协议/上限单一来源与资产注册 Cordis 服务

### 交付

- **R3-5 协议/上限单一来源**：新增权威源 `packages/workbench-core/protocol.js`，集中协议常量、`CHANGE_LIMITS`、由 `CHANGE_LIMITS` 派生的 `WRITEBACK_LIMITS`、严格 64 位 `isValidBaseRevision`、历史 8–64 位 `isValidRevisionId` 与回执/改稿解析；`scripts/sync-protocol.mjs` 统一生成 `@local/dsh-review-workbench` 协议副本、`client-m2.js` 内联块、`vendor/workbench-core` 副本与 Host 重导出，并重建评审壳资源，重复执行幂等。评审壳、客户端与写回/应用建议入口统一使用严格的 `isValidBaseRevision`；历史 revision 兼容校验保持 8–64 位。
- **R3-4 资产注册服务**：新增 `packages/dsh-workbench/lib/asset-registry.js`，以 `^[a-z0-9][a-z0-9._-]{0,63}$` 校验名称、仅允许 `.html` / `.css` / `.js`，按 owner 登记/撤销并在登记失败时回滚。`@local/dsh-workbench` 在 `apply` 中通过 `ctx.provide('workbench', { assets })` 提供服务；`@local/dsh-review-workbench` 以 `inject = ['workbench']` 依赖该服务并登记三份固定同源批注壳资源；`M2Server` 优先读取服务注册表。旧版评审包写入 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 的路径仅作为限期兼容回退，删除任务见 [R3-M1 证据](docs/evidence/r3-m1/README.md)。
- **测试装配同步**：`verify-m3.mjs` 在装配评审壳时注入真实 `WorkbenchAssetRegistry` 并传回 `M2Server`，避免依赖已退役的进程级全局符号。

### 验证与边界

- `npm run verify:r3m1`（R3-5 协议 134 项 + R3-4 资产注册 50 项）、评审包 46 项、`verify:m4b` 的 M4b 237 项 + 真实 Chrome 124 项均通过；R1 真实浏览器安全回归 20/20 通过（含键盘无障碍 KEY-01）；根级 `npm test` 退出码 0（含 R2a/R2b 全量）。证据见 [R3-M1 证据](docs/evidence/r3-m1/README.md)。
- **状态：实现与自动化验证完成，待负责人验收；R3-M1 不等于整个 R3 关闭。** CMP-02（手写 Fetch 控制面）、CMP-03（宿主 DOM 业务依赖）、CMP-05（用户文件绕过 `ctx.fs`）、R4 主体与 CI 仍未完成，不能宣称完全符合 DSH 规范或可发布。新旧评审包/宿主须同版本升级：新评审包配旧宿主会因 `inject` 缺服务而不登记，旧评审包配新宿主仅靠限期旧符号回退。

## 0.1.0-r4prep — 2026-12-28 — R2a/R2b 关闭记录与 R4-Prep 准备包（方案 A；不改变版本与默认行为）

### R2a / R2b 关闭

- **R2a 关闭（2026-12-28）**：负责人验收 G2a，接受 R2a 关闭、关闭 PERF-01。交付包括异步生命周期、测量/流式文件服务预算、共享 watcher 与客户端轮询收敛、错误与受控诊断；最终门禁 R2a **1467 项**通过。详见 [R2a 执行报告](docs/audit-20261227/10-r2a-execution-report.md)。
- **R2b 关闭（2026-12-28）**：负责人原话“接受 R2b 关闭”，G2b 验收通过、R2b 正式关闭。交付逐记录 v2 存储/CAS、WriterLease、历史 manifest v2/GC、迁移与写回 intent 恢复、诊断脱敏；R2b 套件 **572 pass / 0 fail**、打包烟测 **20/0**、隔离真实 DSH live 通过。详见 [R2b 执行报告](docs/audit-20261227/14-r2b-execution-report.md) 与 [证据](docs/evidence/remediation-r2b/final/npm-test.log)。
- **边界未变**：真实默认 profile 仍走 v1，未迁移、未切换；只有 `DSH_WORKBENCH_R2B=1` 才启用 v2/CAS/租约/迁移。R2a/R2b 关闭不等于可发布，G3/G4 仍未关闭。

### R4-Prep（方案 A 授权范围）

- **R4-1 死代码清单 v1**：新增 [docs/dead-code-inventory.md](docs/dead-code-inventory.md)。基线 `@local/dsh-workbench` pack 为 **42 文件**；用入口引用、pack 清单、测试/文档引用与负责人定性，未发现可立即删除的纯死代码。`index-m1.js`（`index.js:21,105` 回退）与 probe2 链仍是**兼容**路径；复核更正：`index.js:24` 的 `inject` 已声明 `storageDomain`，真实 profile 不进入缺服回退，该分支由直接 `apply` 的离线测试/旧假 ctx 到达；`client.js` 是**测试夹具/历史遗留**（不是 `exports["./client"]`）；`probe3-harness/` 仅为测试夹具且不在 pack；`verify-m6f.mjs`/`verify-m6g.mjs`/`verify-m2-live.mjs`/`verify-m1-integration.mjs` 未接入当前脚本，归为历史证据，不删除。**本轮不删除 M1/探针、不改 R3 热文件、不改默认 v1/R2b gate。**
- **R4-4 元数据与本地 link 定位**：三个 workspace 包补本地 MIT `LICENSE`（root LICENSE 原文副本）；`@local/workbench-core`、`@local/dsh-workbench` 新增包级 README，`@local/dsh-review-workbench` README 更新；三者 `files` 均包含 `LICENSE`/`README.md`；`dsh-workbench` description 不再写“M2a”。根 README 明确**当前仅本地 link、不发布 npm、不支持 npm/tarball 对外分发（pack 仅内部烟测）**，并写明 R2b 默认 v1 与 `DSH_WORKBENCH_R2B=1` 开关现状。根 README/兼容性说明修正过时事实：不再写“无第三方运行时依赖”（`dsh-workbench` 有 `zod@4.6.6` 运行时依赖与 storage-domain peer）、M6h 当前 **589** 项 / 评审包 **44** 项、DSH **0.4.0-rc.1**、`html-live-preview` 与 39417 静态服务已于 R1-2 下线；当前只在 macOS 实测。R4-Prep 后 pack：workbench **44**、workbench-core **11**、review **13** 文件。
- **R4-6 证据与卫生（准备部分）**：新增 [docs/evidence/r4-prep/README.md](docs/evidence/r4-prep/README.md) 索引与 pack 前后 JSON 快照；更新本 CHANGELOG；检查新改文档链接与 `git diff --check`。未修改 `docs/audit-20261227/**` 与 `docs/evidence/**` 旧文件；未删除历史证据；未改 `package-lock.json`；未创建 tag/CI/发布流程；未提交/推送。

### 当前已知限制

- R3（CMP-02 手写 Fetch 控制面、CMP-03 宿主 DOM 业务依赖、CMP-05 用户文件绕过 `ctx.fs`）与 R4 主体（R4-2/R4-3/R4-5/R4-7、CI）未完成；不能宣称完全符合 DSH 规范或可发布。
- M1 回退/探针文件仍在包内（见死代码清单），本轮不删除，避免破坏 `storageDomain` 缺失时的回退路径与多个默认离线门禁。
- Package 声明 `engines.node = "^24.22.3 || >=26.13.1"`，而 R2a/R2b 实测环境为 Node `v24.14.1`；不一致保留为 R4-4 后续复核项（负责人 lead），本轮不改语义。
- 仓库无 CI；默认门禁需手动运行。R4-Prep 为文档/元数据改动，**未重跑 `npm test`**；文中 589/44/1467/572 等计数引用 R2b 关闭时的归档日志（[npm-test.log](docs/evidence/remediation-r2b/final/npm-test.log)）。
- 历史条目中的 M6h `448` 项、评审包 `26` 项是当时记录的快照，保留不改；当前门禁口径以本次实测 **589** / **44** 为准（见根 README 与 R2b 日志）。

## 0.1.0-r1 — 2026-12-27 — 安全边界与发布止血（R1：下线 html-live-preview、包闭包、engines 与门禁修正）

- **下线 html-live-preview**：删除 `@local/html-live-preview` 包（`/api/html-live` 路由、39417–39428 静态服务与 documentPreviews 注册一并移除）；根 `npm test` / `npm run verify` 不再运行该 workspace。普通 `.html` / `.htm` 点击统一走共享案台入口；未安装共享案台时回退内置 HTML 预览。**迁移说明：旧 origin 的 localStorage、相对资源与任意路径预览不做迁移，旧页面数据不保留、不回填到新入口。**
- **包闭包**：`@local/workbench-core` 的 `files` 补齐缺失的 `m2.js`（其自身 tarball 可独立导入）；`@local/dsh-workbench` 采用 **vendor 内嵌** 方案——把 `workbench-core` 的 8 个模块副本内嵌进 `vendor/workbench-core/`，跨包相对导入（`../workbench-core/index.js`、`../../workbench-core/index.js`）改为 `./vendor/workbench-core/index.js`，**不声明跨包 `dependencies`**，使打包产物脱离仓库可独立导入；`verify-m1-core.mjs` 增加 vendor 与权威源码逐文件一致性守卫（8 文件），防 vendoring 漂移。
- **engines**：`workbench-core` / `dsh-workbench` / `dsh-review-workbench` 三个包声明 `engines.node = "^24.22.3 || >=26.13.1"` 与 `engines.dsh = ">=0.4.0-rc.1 <0.5.0"`；运行时未直接 import 官方 `@deepseek-ai/*` 包，故不声明官方运行时包 peer。
- **门禁修正**：verify-m2b-entry / verify-m2b-live 移除对 html-live-preview 的安装/断言/场景，改为「无该包，普通 HTML 点击走共享案台；无共享案台回退内置预览」；探针 2/3 截图默认写入临时目录（可用 `WB_SHOTS_DIR` 覆盖），避免默认测试污染已跟踪的 `docs/evidence`；verify-m3 等待点改用 M6c/M6h 当前壳标记。

## 0.1.0-m6h.1 — 2026-12-27 — 4 条以内锚点落位、避让与滚动补偿（WI-401；实现与隔离真机完成，待用户验收）

- 4 条以内完整批注卡片按可见锚点纵向落位：批注栏抽屉、非上下堆叠、非索引聚焦、批注数不超过 4 且有锚点坐标时，卡片头中心对齐对应锚点；按锚点顺序下排，只向下避让，相邻间距精确 8px。
- 修复头部中心偏移漏算卡片内边距导致的约 10px 整体偏低；重排时使用实际整数外边距推进下一条 flowTop。
- 卡片重建前解除旧 ResizeObserver、重建后重新观察；窗口/右栏尺寸变化、卡片编辑拉高与字体就绪都会重新测量。重排前保存并恢复右栏 `scrollTop`，按 `data-focus-key` 恢复焦点；正文滚动只更新锚点坐标，不改变右栏 `scrollTop`。
- 超过 4 条恢复联动双窗：取消锚点重排与索引隐藏，默认联动双窗下点卡片或索引把正文滚到对应锚点，点正文锚点旗标把右栏目标卡片滚入可视区并选中；点索引同时定位两端。
- 隔离 DSH + headless Chrome 真机验收 **10/10**，同一套件连续两次通过；`npm run verify:m6h` **448 项**通过；`npm test` 退出码 0（评审包 26 pass / 0 fail）。证据与边界见 [锚点栈真机验收](docs/evidence/m6h-anchor-stack/README.md)。
- **状态：实现、离线门禁与隔离真机验收完成，仍待用户验收。** 真机为隔离 `DSH_HOME` + 夹具成果 + 1440×1000 视口；未重启用户当前桌面、未调用真实模型、未在真实会话新建批注；未推送/发布。

## 0.1.0-m6h — 2026-12-26 — 联动双窗、索引聚焦、选中态与窄栏堆叠（WI-398 范围；实现与隔离真机完成，待用户验收）

- 超过 4 条批注默认进入联动双窗：右栏编号索引常驻、全部完整卡片保留、右栏独立滚动；可切换「索引聚焦」只展开当前卡片。点索引、卡片或成果内锚点时，卡片、连线选中态与锚点高亮同步定位；5 条与 10 条压力路径均保留索引、卡片与可见连线。
- 选中态与连线层级：当前卡片使用整卡浅蓝底、2px 外环、外发光与左侧内条；当前连线 2.6px 实色，其余可见线 1px 低对比，冻结线弱化；任一端口滚出视窗时该线隐藏、滚回后重算重现。
- 1024 桌面可用性按用户选择的方案一实现：舞台宽度小于 520px 时改为成果在上、批注栏在下（栏高取舞台高度 42%，180–380px，成果取剩余高度）；连线沿批注栏左侧 4px 留白总线进入卡片行，不穿过栏内标题、索引与正文。900/768 同为堆叠；560 按宿主全屏右栏边界验收。
- 隔离 DSH + 真实 headless Chrome 真机验收 **19/19**：5/10 条联动双窗、索引聚焦与选中态、连线层级、深浅主题、1024/900/768/560 视口与既有入框/手动冻结/无写回路径全部通过。`npm test` 退出码 0：M2a 284、M2b 76、M6 Host 121、M6d 56、M6h 309、评审包 26 pass / 0 fail。证据与边界见 [M6h 验收记录](docs/m6h-acceptance-report.md)。
- 原型与生产证据分目录保存：M6h 原型验证脚本改写 `docs/evidence/m6h/prototype-out/`（70/70 重跑通过），避免生产 live 清理 `out` 时误删原型截图。
- **状态：WI-398 批准范围内的实现、离线门禁与隔离真机验收完成，仍待用户验收。** 右栏新批注输入与气泡内次级菜单、写给 AI 的自然文本与折行协议尚未开工，不计入本轮；4 条以内锚点落位/避让/滚动补偿后由 WI-401 补齐（见上）。未在用户当前桌面重启、未调用真实模型、未创建提交或推送。

## 0.1.0-m6g — 2026-12-25 — 宿主主题、紧凑批注栏、底部工具条与未发送持续编辑（实现与隔离真机完成，待用户验收）

- 批注界面跟随宿主明暗主题：客户端读取 `body[data-ds-dark-theme]` 并同步到 m3 共享案台与评审壳，补齐浅色 CSS 变量；修复 app 首次挂载前应用主题导致 `.m5d-shell[data-theme]` 初始缺失的问题。
- 批注条目收进右侧预留栏，以 30px 高、单行、最多 26 字摘要的紧凑 callout 呈现；共存批注时成果 iframe 实际缩窄 194px 并自然重排，不再由浮层压住正文；≤520px 容器预留 150px。移除抽屉批次条里与底部主按钮重复的「添加到对话」。
- 新增底部批注工具条：无批注隐藏；显示总数/列表开关、待添加/已入框/已冻结摘要与唯一主按钮「添加到对话 / 更新到对话 / 已冻结」。点击列表开关打开同一右栏抽屉。
- 未发送批注持续编辑：草稿与已入框都可改/删/调整纳入；修改已入框批次后底部主按钮显式变为「更新到对话」，只经宿主精确替换原批次范围，保留已有草稿、批次外文字且不追加重复批次、不自动发送；输入框内批次被用户手动改动后整批与批注冻结只读，不再覆盖用户文字。
- 真机发现并修复：评审壳缺少 `add-batch` 消息接收分支，导致底部按钮到壳即被忽略；初始主题属性在 app 挂载后未回写；Rail 只定位浮层未给正文让位；抽屉重复主按钮。均已加回归断言。
- 验证：`npm run verify:m6g` **406 项**通过；隔离 DSH + headless Chrome 的 `npm run verify:m6g:live` **13/13**（初始主题、浅/深切换、右侧预留几何、唯一工具条、首次追加保留草稿、编辑后原地更新、手动改动冻结、无写回/无异常）。`npm test` 退出码 0：M2a 284、M2b 入口 76、M6 Host 121、M6d 56、M6g 406；评审包 25 pass / 0 fail。证据与说明见 [M6g 验收报告](docs/m6g-acceptance-report.md)。
- **状态：实现、离线门禁与隔离真机验收完成，仍待用户验收。** 真机在隔离 `DSH_HOME` 中进行，使用夹具 HTML 与确定性回执；未重启用户当前桌面、未调用真实模型、未提交/推送/发布。批注与批次草稿仍不跨完整退出持久化。

## 0.1.0-m6f — 2026-12-25 — 单一批注模式与对话消息去噪（实现与隔离真机完成，待用户验收）

- 模式收敛为「浏览 / 批注」两态，不再并列暴露「选元素 / 选文字」；同一批注态内可连续拖选文字、点选元素、再次拖选文字并共用同一张就地批注卡。正常选区不再显示底部指认条或第二套写批注入口，`selectionBar` 只在旧指认失效时出现。
- 修复两项连续批注的竞态：点「批注」收起 dock 后用 `dockHoverSuppressed` 阻止原地 hover 重开；保存文字批注后清理临时原生选区，并在 `pointerdown` 记录手势前选区，只有本次手势产生新选区或双击选词才走文字路径，避免旧选区劫持下一次元素点选。
- 「添加到对话」的可见消息只保留成果标题、编号目标、用户批注与改动意图，不再出现批次标记、`noteId`、选择器、修订号、JSON 或改稿字段；这些回执规约只在 Host 隐藏系统提示中。隐藏回执改用可见序号 `ref` 映射回本批批注。三条批注（用户原文 118 字）的可见消息为 267 字 / 10 行，旧协议格式同内容约 1053 字 / 19 行。消息仍只追加到输入框，不自动发送。
- 验证：`npm run verify:m6f` **350 项**全部通过；`npm run verify:m6f:live` 与直接 `node docs/evidence/m6f/verify-live.mjs` 连续两次 **15/15**（隔离 DSH + 真实 headless Chrome，文字→元素→文字三条混合批注、自然消息、手动发送、隐藏回执按 ref 归位）。最终 `npm run verify` 退出码 0：M2a 284、M2b 入口 76、M6 Host 121、M6d 56、M6f 350，评审包 25 pass / 0 fail。证据与说明见 [M6f 验收报告](docs/m6f-acceptance-report.md)。
- **状态：实现、离线门禁与隔离真机验收完成，仍待用户验收。** 本轮未重启当前桌面 DSH、未在真实会话中新建批注、未调用真实模型；真机回执为确定性夹具。累计 M6d–M6f 改动仍在工作区（基线 `b81a460`），本轮未创建提交。

## 0.1.0-m6c — 2026-12-25 — 单画布共享选区与默认收起批注抽屉（实现与真机机检完成，待用户验收）

- 取消 M6b 的底部批注 dock、独立评审入口与「阅看 ↔ 批注」模式切换：右栏只剩唯一「共享案台」画布；`@local/dsh-review-workbench` 只提供 `wb-drawer=1` 的抽屉内批注列表壳，旧工具栏与第二份文档不再显示。
- 选区条在「带入下一句」旁新增「批注」；批注编辑器贴着画布打开，草稿进入父端唯一评审状态；顶部「批注 N」为右栏抽屉开关，默认收起但后台挂载批注壳；保存后自动展开，编号标记在画布与卡片间一致，点标记可重新展开并定位。
- 验证：M6c 离线套件 **47 项**通过（`npm run verify:m6b` 兼容入口）；根 `npm test` 退出码 0（188 个通过标记、0 失败；M2a 283、M2b 75、M6 Host 121、M6c 47，评审包 24 pass / 0 fail）。隔离 `DSH_HOME` + 真实 DSH + headless Chrome 的 M6c 真机流程 **12/12**。
- 当前桌面完整重启后实测：新进程 PID 92553 已加载新客户端；AX 可见「批注 0」「批注」「带入下一句」，不存在旧「打开评审工作台」按钮或底部旧入口；顶部按钮可展开空批注抽屉并再次收起。证据见 [M6c 验收记录](docs/m6c-acceptance-report.md)。
- **状态：实现、离线门禁、隔离真机与当前桌面重启观察完成，仍待用户验收。** 本轮未调用真实模型，未在桌面当前会话新建批注；隔离真机不重走写回（由 M6 Host 121 项与历史 M6a 真机记录覆盖）。批注草稿仍不跨完整重启持久化，完整重启后为空是预期。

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
- 交付收尾：新增包 README（安装、使用、同源资源契约、状态与排障边界；2026-12-30 单插件收敛后已并入 [`review/README.md`](packages/dsh-workbench/review/README.md)）与 14 项包级测试，覆盖协议、构建产物一致性、Host 资源登记/卸载、M2 同源服务 MIME/HEAD/CSP、错误 Host、未登记名称、路径穿越与 realpath 逃逸拒绝。`src/build.mjs` 导出只读渲染供测试，提交产物与源文件完全一致。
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
