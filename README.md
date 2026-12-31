# dsh-side-workbench · 共享案台

在 DSH 里，和 AI 对同一个看得见的成果持续协作：AI 带来成果并修改，改完自动可见，我能指出位置让下一句生效。源文件仍是唯一事实来源；工作台不是另一个编辑器、聊天框或通用浏览器。

> **单插件收敛（2026-12-30）：** 项目负责人裁定将批注壳并入主包：原独立 `@local/dsh-review-workbench` 已退役，其构建源、测试与 `review-assets/` 并入 `@local/dsh-workbench`，由主插件在 `apply` 中自登记三份同源资源。profile 只需启用 `@local/dsh-workbench`；`npm run check:profile` 会拒绝仍残留旧评审包的 profile。实现与迁移记录见 [ADR-006](docs/adr/ADR-006-single-workbench-plugin.md)。下文历史里程碑和证据中出现的“评审包/两个包”均为当时状态。

> **交互基线纠正（2026-12-30）：** UI 第 2 批曾把新批注输入从选区就地输入改为常驻右栏；负责人评审后明确撤回该主流程，恢复 M6d 选区就地批注，仅保留批注卡次级菜单的键盘/保焦改进与主插件 `ctx.effect` 登记失败回滚测试。事故、根因与防再发规则见 [20 号检讨](docs/audit-20261227/20-ui-batch2-composer-regression-review.md) 与 [批注交互基线](docs/ui-interaction-baseline.md)，整改验证见 [UI 第 2 批撤回证据](docs/evidence/ui-batch2-correction/README.md)。当前改动已提交并推送到 origin/main，待负责人验收。

> **当前状态（2026-12-29）：R0、R1、R2a、R2b 已关闭**（G0/G1/G2a/G2b 已验收；整改记录与索引见 [R4-Prep 证据索引](docs/evidence/r4-prep/README.md)）；方案 A 的 R4-Prep（R4-1 死代码引用图 v1、R4-4 包级元数据/安装定位、R4-6 证据索引准备部分）已交付，**R3-M1（R3-5 协议/上限单一来源 + R3-4 资产注册 Cordis 服务）已实现并通过离线/浏览器/服务注入门禁**（见 [R3-M1 证据](docs/evidence/r3-m1/README.md)）。**R3-2（去宿主 DOM 业务依赖）实现、P1 收口与自动化验证完成，已提交 `8ce23e3`**：真实 DSH 隔离回归 22/22、根级 `npm test` 退出码 0；两项复核 P1（界面语言迁移、`verify-m6g` 接入门禁）已关闭，**待负责人验收**（见 [R3-2 证据](docs/evidence/r3-m2/README.md)）。**R4-5a 桌面可访问性与兼容基线修复批次已完成**：修复后隔离 live 57 PASS / 0 FAIL / 2 limitation（K18/K19 成果区内真实 `Cmd+A` 需真人键盘复核），证据见 [R4-5a 证据](docs/evidence/r4-5a/README.md)；读屏器、触屏、IME、真实 OS 缩放与 R4-5 全量矩阵仍未完成。**R3-1（CMP-02）、R3-6（CMP-05）与 R4 主体尚未完成、未关闭，不能宣称完全符合 DSH 规范或可发布。** 历史里程碑 M0、M1、M2a、M2b 已验收：M1 在真实 HTML 工作副本上完成连续 5 轮协作往返，用户于 2026-12-22 09:34 CST 确认通过（[M1 验收报告](docs/m1-acceptance-report.md)）；M2a 的稳定 origin、跨重启恢复与只读隔离经用户确认通过（[M2a 验收报告](docs/m2a-acceptance-report.md)）；用户于 2026-12-23 08:42 CST 明确确认 M2b 验收通过，入口、恢复提示与证据见 [M2b 验收报告](docs/m2b-acceptance-report.md)。

> **后续交付（2026-12-26）：** 在已验收基线上继续实现了只读修订历史、语义版本线与评审工作台。自动化与当前桌面 GUI 的真实模型「发送 → 回执 → 确认 → 重开」闭环均已通过；这些后续里程碑尚无用户验收记录，不改变上方 M0–M2b 的验收结论。M6a 新增逐条确认的入口 HTML 精确写回与可撤销，并在隔离 DSH 中用当前真实模型 `foohoo/deepseek-v4-flash` 通过「真实回执 → 写回 → 冲突 → 撤销 → 重启」35/35 项复验（见 [M6a 验收记录](docs/m6a-acceptance-report.md)）。**M6c（历史交互）** 取消底部批注入口与 M6b 的「阅看 ↔ 批注」模式：共享案台始终是一张画布，选区条同时提供「带入下一句」与「批注」，批注在画布内编辑，列表以默认收起的右栏抽屉呈现并与画布编号联动；客户端与唯一评审状态仍归 `@local/dsh-workbench`，`@local/dsh-review-workbench` 只提供同源抽屉壳资源。见 [M6c 验收记录](docs/m6c-acceptance-report.md)；[M6b 验收记录](docs/m6b-acceptance-report.md) 保留为历史。**M6g（主题与批注生命周期基线）** 批注界面跟随宿主明暗主题，条目收进右侧预留栏，底部工具条统一总数/列表与「添加到对话」，入框未发送仍可编辑并显式「更新到对话」，手动改动后冻结。见 [M6g 验收报告](docs/m6g-acceptance-report.md)。**M6h（当前生产实现，WI-398 范围）** 常驻右栏升级为超过 4 条的联动双窗与索引聚焦，当前卡片/锚点/连线具有选中态与层级，1024/900/768 在右栏内上下堆叠，560 按宿主全屏边界处理；4 条以内锚点落位/避让/滚动补偿已由 WI-401 补齐（隔离真机 10/10），右栏新批注输入未交付（UI 第 2 批尝试后已按交互基线撤回），写给 AI 的自然文本已按 UI 第 3 批实施（[生产证据](docs/evidence/ui-batch3-production/README.md)，待负责人验收）。见 [M6h 验收记录](docs/m6h-acceptance-report.md) 与 [锚点栈真机验收](docs/evidence/m6h-anchor-stack/README.md)。M5e 生产接线与真机复验见 [M5e 生产接线报告](docs/m5e-production-wiring-report.md)、[M5e 真机复验](docs/m5e-real-gui-verification.md)，修订历史见 [M4a](docs/m4a-acceptance-report.md)、[M4b](docs/m4b-acceptance-report.md)。

## 交付定位与 R2b 开关（2026-12-28）

- **当前仅本地 `link:` 交付**：DSH desktop profile 通过本地 `link:` 加载 `@local/dsh-workbench` 一个组合包；workspace 包均为 `private: true`。**不发布 npm，不支持 npm/tarball 对外分发**（已签 D3-1 即此定位）；`npm pack` / `npm run verify:r2b:pack` 仅作为内部打包烟测，不代表可对外安装或分发。
- **R2b 默认关闭**：`packages/dsh-workbench/index.js:110` 只有设置 `DSH_WORKBENCH_R2B=1` 才启用 v2/CAS/租约/迁移；未启用时真实默认 profile 继续走 v1，不自动迁移。R2b 的隔离验收证明实现能力，不等于生产默认已切换；若要默认启用或迁移真实 profile，需另行批准备份、回滚与演练。
- **R3-M1 与 R3-2 的实现状态**：主插件在 `apply` 中把三份固定批注壳资源登记到 `ctx.workbench.assets`，不再依赖第二个插件，也不再写进程级 `globalThis`；`M2Server` 优先读服务注册表，旧符号仅作限期兼容（删除任务见 [R3-M1 证据](docs/evidence/r3-m1/README.md)）。协议/上限/revision 校验已收口到 `packages/workbench-core/protocol.js`。R3-2 已改用 `useTheme` / `useInput` / `ctx.locale` 与 `sessions.binding(...).eventSource`，删除宿主 DOM 业务依赖与逐列宽测量；写回确认栏、异常与选区/插入提示等界面文案随 `props.t`/locale 切换。R3-2 的独立复核两项 P1 已收口，真实 DSH 隔离回归 22/22 通过，已提交 `8ce23e3`，**待负责人验收**。R4-5a 修复批次已完成并归档（隔离 live 57 PASS / 0 FAIL，2 项 limitation），但读屏器、触屏、IME、真实 OS 缩放与 R4-5 全量矩阵仍未关闭。CMP-02（手写 Fetch 控制面）与 CMP-05（用户文件绕过 `ctx.fs`）、R4-2/R4-3/R4-7 与 CI 仍未完成，当前不能写成“全部整改完成/可发布”。

## 里程碑范围（M0–M5e，历史背景）

> 以下为历史里程碑范围；当前生产实现为 M6h。M0 的 `@local/html-live-preview` 与 39417 静态服务已于 R1-2 下线，不再按旧包/旧端口操作（见下文下线说明）。

- 在独立 Git 仓里保留现有插件，后续每次改动都有版本与回滚点。
- 包名仍是 `@local/html-live-preview`，仍接管 `.html` / `.htm` 预览，仍用独立 `127.0.0.1` 端口恢复 localStorage、ES module 与相对资源。
- 补齐 README、MIT `LICENSE`、`CHANGELOG.md`、根 `npm test`、`frame-ancestors` 金断言、真机 smoke 清单和 profile 链接回滚记录；`@local/html-live-preview` 保持 M0 行为不变。
- M1：`@local/dsh-workbench` 在会话右侧栏提供共享案台。`workbench_present` 呈报当前工作目录内的 `.html`，`workbench_context` 核对回执与 target；源文件变化后自动检测修订，已有草稿/焦点/选区时暂缓并提示「有新修订」，由用户决定何时应用；元素/文字指认经引用进入下一句，由用户手动发送。状态机与安全契约在 `workbench-core`。
- M2a：一个真实会话里有可切换的多份成果；Host 持久化成果、修订、指认与回执，完整重启后恢复；每份成果保留稳定 origin 与自己的站点存储；只读服务用 capability 路径隔离，源文件仍是唯一事实来源。动态提示只描述当前成果；失效/被替换的旧回执不能带入下一句。
- M2b（**已验收**）：工作区点击 `.html` / `.htm` 时，从内置 HTML 预览进入同一间共享案台；首次加入、已有成果聚焦、失败可见且不留下隐藏登记，不改写源文件、不新增 AI 登记工具。完整重启后，外层与内层都说明「页面已重载、页内高亮未恢复、外层指认已恢复且仍可引用」，不再互相矛盾。版本回看、多条批注与桥接 SDK 等后置项不在本范围。
- 后续已交付（实现与自动化验证已完成，验收状态以各自报告为准）：M3 全画布与按需交互；M4a 只读修订历史；M4b 语义版本线、版本面板与旧版文字对照；M5b 案台交互完善；M5c 单窗与多窗可行性探查；M5d 单窗右栏评审原型；M5e 生产评审插件；M6a 自动改稿与可撤销写回；M6b 单一共享案台内的批注模式（历史）；M6c 单画布共享选区与默认收起批注抽屉；M6d 去顶栏、就地批注与按需高度批注层；M6f 单一批注模式与可见消息去噪；M6g 宿主主题、右侧预留栏紧凑 callout、底部工具条与未发送批注持续编辑；M6h（WI-398 范围）联动双窗、索引聚焦、选中态、连线层级与 1024/900/768 堆叠适配；UI 第 3 批写给 AI 的自然文本（待负责人验收）；批注回应工具卡通道第 1 步（`workbench_reply` 工具卡与宿主活跃批次，待负责人验收）。M5e 把批注、按批提交、真实聊天回执映射、确认与重新打开接到生产 DSH 输入区；M6a 在其上新增逐条确认的入口 HTML 精确写回与撤销最近一次；M6b 消除独立评审客户端入口并统一客户端状态归属；M6c 再取消底部入口与阅看/批注模式，把批注并入共享选区并按需展开右栏抽屉（详见 [M6c 验收记录](docs/m6c-acceptance-report.md)）；M6g 见 [M6g 验收报告](docs/m6g-acceptance-report.md)；M6h 见 [当前 M6h 验收记录](docs/m6h-acceptance-report.md)（右栏新批注输入尝试后已撤回；UI 第 3 批自然文本已实施，待验收；批注回应工具卡通道见 [第 1 步证据](docs/evidence/reply-channel-step1/README.md)，待验收）。

范围、批准原文与停止条件见 [docs/scope-m0-m1.md](docs/scope-m0-m1.md)；M1 设计冻结见 [docs/m1-design.md](docs/m1-design.md)，正式验收与用户确认见 [docs/m1-acceptance-report.md](docs/m1-acceptance-report.md)；三条探针的记录见 [docs/m1-probe1.md](docs/m1-probe1.md)、[docs/m1-probe2.md](docs/m1-probe2.md)、[docs/m1-probe3.md](docs/m1-probe3.md)。

## 目录

```text
dsh-side-workbench/
  packages/
    workbench-core/         # 纯状态核心（无 DSH/DOM/fs 依赖）；dsh-workbench 以 vendor 副本随包加载
    dsh-workbench/          # Host / Client 半区与离线验证；M1 回退仍作为兼容路径保留
      index.js              # Host 入口：工具、会话路由、存储接线与提示
      client.js             # M1 早期客户端源（仅被离线验证读取，不是 exports 入口）
      client-m2.js          # 唯一生产客户端入口：共享案台、批注、历史/版本与写回确认
      lib/                  # M2Manager/M2Server、写回/历史与 R2b 模块；M1 兼容模块
      m1-assets/            # M1 回退路径的案台外壳（兼容；见死代码清单）
      verify-*.mjs          # 离线门禁、探针与历史验证脚本（未接入者见死代码清单）
      probe2/               # 探针 2 的外框 shell 与固定夹具（兼容路径/测试）
      probe3-harness/       # 探针 3 的离线测试夹具（不在打包白名单）
      review/               # 原独立评审包并入的批注壳构建源、测试与模块说明
      review-assets/        # 同源批注壳生成产物（review.html / css / js）
  docs/
    scope-m0-m1.md          # 已批准范围与停止条件
    m0-migration.md         # 迁移、证据、回滚与验收状态
    compatibility.md        # 环境、真机 smoke 清单
    artifact-model.md       # 多制品如何统一（架构约束，非本轮实现承诺）
    m1-design.md            # M1 设计冻结
    m1-acceptance-report.md # M1 正式验收与用户确认
    m1-probe1.md            # 探针 1 的操作、判读与回滚
    m1-probe2.md            # 探针 2 的实现、边界、离线证据与真机操作
    m1-probe3.md            # 探针 3 的实现、边界、离线证据与真机通过结论
    m2a-plan-proposal.md / m2a-acceptance-report.md
    m2b-plan-proposal.md / m2b-acceptance-report.md
    m4a-acceptance-report.md / m4b-acceptance-report.md
    m6h-acceptance-report.md        # M6h WI-398：联动双窗、索引聚焦、选中态、连线与 1024 堆叠
    m6h-design-review.md            # M6h 交互设计评审与原型口径
    prototypes/m6h-native-annotations/ # M6h 只读交互原型与 70/70 验证
    m6g-acceptance-report.md        # M6g 宿主主题、右侧预留栏、底部工具条与未发送持续编辑
    m6f-acceptance-report.md        # M6f 单一批注模式与消息去噪
    m6d-acceptance-report.md        # M6d 去顶栏、就地批注与按需高度批注层
    m6c-acceptance-report.md        # M6c 单画布共享选区、默认收起批注抽屉与重启验收
    m6b-acceptance-report.md        # M6b 单一案台批注模式的历史实现、真机验收与回归证据
    m5e-production-wiring-report.md # 生产插件接线、16 项隔离验收与边界
    m5e-real-gui-verification.md    # 当前桌面 GUI 的真实回执、确认、重开
    dead-code-inventory.md  # R4-1 死代码/兼容/测试夹具引用图 v1（不执行删除）
    evidence/               # 探针、M1–M6h 验收、浏览器、真机与 R0–R2/R4-Prep 整改证据
  package.json              # npm workspaces 与根测试入口
  CHANGELOG.md
  LICENSE
```

> **html-live-preview 已下线（R1-2）**：原 `@local/html-live-preview` 包（M0 的独立预览插件，`/api/html-live` 路由与 39417–39428 静态服务）已删除，不再参与 `npm test`。普通 `.html` / `.htm` 点击统一走共享案台入口；未安装共享案台时回退内置 HTML 预览。旧 origin 的 localStorage、相对资源与任意路径预览不做迁移——旧页面数据不保留、不回填到新入口。

## 验证

记录环境（R2b 最终门禁，2026-12-28）：macOS arm64、DSH `0.4.0-rc.1`、Node `v24.14.1`、npm `11.14.1`。包声明 `engines.dsh = ">=0.4.0-rc.1 <0.5.0"`、`engines.node = "^24.22.3 || >=26.13.1"`；声明的 Node 范围高于本轮实际验证版本，已列入 [兼容性说明](docs/compatibility.md) 的复核项。`@local/dsh-workbench` 是唯一带第三方运行时依赖的包：`zod@4.6.6`（运行时）、`@deepseek-ai/dsh-storage-domain@0.4.0-rc.1`（peer）与 `@deepseek-ai/dsh-storage-json@0.4.0-rc.1`（开发）；`workbench-core` 不声明第三方依赖。不再使用“无第三方运行时依赖”的旧口径。

```bash
npm install
npm test
```

根 `npm test`（等同 `npm run verify`）当前依次运行：`verify:core`（`@local/dsh-workbench` 的探针 1–3、M1 核心/Host/UI、M2a 293、M2b 入口 76、M6 Host 写回 121、M6d 58、M6h 660、M6g 239、R3-2 语言快照 162、R1-4 资源回收 109 等，以及并入的批注壳 79 项）→ `verify:m4b`（M4b 核心 237 项 + M3/M4a/M4b 真实 Chrome 132 项）→ `verify:r1-security`（20/20）→ `verify:r2a`（1467 项）→ `verify:r2b`（572 项）→ `verify:r3m1`（R3-5 134 + R3-4 56）。R1 已修复旧 M3 脚本并把 M4b/M3 纳入默认门禁；R3-2 把 `verify-m6g.mjs` 与英文快照门禁接入默认链。2026-12-30 单插件合并后根 `npm test` 退出码 0（2026-12-29 R3-2 日志仍保留在 [R3-2 全量日志](docs/evidence/r3-m2/full-root-test.log)）；R2b 历史日志见 [docs/evidence/remediation-r2b/final/npm-test.log](docs/evidence/remediation-r2b/final/npm-test.log)。这些计数是当前实测结果；历史里程碑条目保留当时快照，不与应用当前口径混用。

并入主包的批注壳快速门禁是 `npm run verify:review --workspace=@local/dsh-workbench`（根 `npm run verify:m5e` 保留为历史别名）；它不需要浏览器或模型，当前 79 项，核对协议单一来源、`review-assets` 与 `review/src` 当前源文件一致、主包是唯一插件且独立评审包已移除、主包 `apply(ctx)` 固定资源登记/卸载/重名回滚、`ctx.effect` 登记失败回滚、同源 M2 服务的 MIME/HEAD/CSP、错误 Host、未登记名称、路径穿越与 realpath 逃逸拒绝，以及批注回应工具卡通道的宿主/客户端行为（含关闭评审窗不清批次、更新后新 noteIds 同步与同步失败重试）。当前共享案台结构性门禁是 `npm run verify:m6h`（660 项）；`npm run verify:m6g` 现直接运行真实的 `verify-m6g.mjs`（239 项，已纳入 `npm test`）；`verify:m6e` / `verify:m6f` 仍指向 `verify-m6h.mjs`，`verify:m6b` 运行 `verify-m6d.mjs`，历史计数以各里程碑报告为准。模块说明见 [`packages/dsh-workbench/review/README.md`](packages/dsh-workbench/review/README.md)。M5e 的真实浏览器接线验证（16 项）与当前桌面 GUI 真机复验是独立历史证据。单插件收敛后的当前真实 DSH 门禁是 `npm run verify:m2b-live`（7/7，隔离 profile，含 `/health.reviewAssets.available=true` 断言，证据见 [单插件回归证据](docs/evidence/single-workbench/README.md)）；`docs/evidence/m6h/verify-live.mjs`（19 项）是历史探针，当前仍会点击去顶栏后已移除的 `#dockLauncher`，与当前宿主形态不同步，需先更新选择器才能作为门禁；锚点栈真机命令 `node docs/evidence/m6h-anchor-stack/verify-live.mjs`（10 项，同一隔离环境）同为历史证据。批注回应工具卡通道第 1 步的离线证据见 [reply-channel-step1](docs/evidence/reply-channel-step1/README.md)，独立评审修复证据见 [reply-channel-step1-review-fixes](docs/evidence/reply-channel-step1-review-fixes/README.md)。

当前共享案台交互已迭代至 M6h（WI-398 批准范围 + WI-401 锚点栈补齐）：批注界面跟随宿主明暗主题；超过 4 条默认联动双窗并可切索引聚焦，右栏索引吸顶、全部卡片与连线常驻；4 条以内完整卡片按锚点落位、只向下避让并保留滚动与焦点；当前卡片/锚点/连线以全套选中态和层级表达；1024、900、768 在右栏内上下堆叠，560 按宿主全屏边界处理。右栏新批注输入未作为当前交互（UI 第 2 批尝试后已撤回），写给 AI 的自然文本已按 UI 第 3 批实施（[生产证据](docs/evidence/ui-batch3-production/README.md)，待负责人验收）。批注回应已按批准原型接入 `workbench_reply` 工具卡通道（第 1 步；[证据](docs/evidence/reply-channel-step1/README.md)，待负责人验收；主对话仍显示完整自然语言批次，工具卡参数默认折叠，旧正文 JSON 保留兼容回落）。实现、验证与边界见 [M6h 验收记录](docs/m6h-acceptance-report.md) 与 [锚点栈真机验收](docs/evidence/m6h-anchor-stack/README.md)；主题与批注生命周期基线见 [M6g 验收报告](docs/m6g-acceptance-report.md)；R3-2 去宿主 DOM 与语言迁移见 [R3-2 证据](docs/evidence/r3-m2/README.md)。

- `npm run verify:m6h`：共享案台交互的**结构性/源码内省门禁**（660 项），不启动真实宿主；真实浏览器行为由独立 live 脚本覆盖。
- `npm run verify:m6g`：`verify-m6g.mjs`（239 项），已纳入 `npm test`；`node packages/dsh-workbench/verify-r3m2-i18n.mjs` 为 R3-2 英文快照门禁（162 项，也已在默认链内）。
- `npm run check:profile`：只读检查真实 DSH profile 的依赖/bundles/链接/主包自带的三份批注资源/pnpm store 一致性与运行态 `/health`，并拒绝仍残留旧评审包的 profile；不写 profile、不启动服务；详见 [事故记录](docs/evidence/notfound-incident/README.md)。
- `npm run verify:m6h:live`（19 项，历史探针，当前与顶栏/夹具不同步，见上）与 `node docs/evidence/m6h-anchor-stack/verify-live.mjs`（10 项）：隔离 DSH + headless Chrome；不在默认 `npm test` 内，需要本机可启动 DSH 与 Chrome。
- `npm run verify:m2b-live`：隔离 `DSH_HOME` 的真实 DSH + Chrome 流程；R2b v2 路径为 `DSH_WORKBENCH_R2B=1 npm run verify:m2b-live`，不修改桌面 profile。证据见 [r2b-live.log](docs/evidence/remediation-r2b/final/r2b-live.log)。
- `npm run verify:r2b:pack`：把 tarball 安装到临时目录并按包名导入的**内部烟测**（20 项），不是对外分发验证。
- 探针 2/3 的 Chrome 验证默认查找 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 等路径；其他位置用 `CHROME_PATH=/path/to/chrome npm test` 指定。
- 旧里程碑别名仍可用：`verify:m6e` / `verify:m6f` 当前最终运行 `verify-m6h.mjs`，`verify:m6b` 运行 `verify-m6d.mjs`；`verify:m6g` 已指回真实的 `verify-m6g.mjs`；根 `verify:m5e` 现运行并入主包的批注壳测试。live 别名 `verify:m6e:live` / `verify:m6f:live` 指向 M6g live。`verify-m6f.mjs`、`verify-m2-live.mjs`、`verify-m1-integration.mjs` 未被当前脚本接入，见 [死代码清单](docs/dead-code-inventory.md)。本仓当前无 CI，以上门禁需在本机手动执行。

方法、边界与手工 smoke 清单见 [docs/compatibility.md](docs/compatibility.md)。

## 作为 DSH desktop 插件链接

desktop profile 通过本地 `link:` 依赖加载本仓的 `@local/dsh-workbench` 一个组合包——这是当前唯一支持的安装/交付方式；**不发布 npm，不支持 npm/tarball 对外分发**。`workbench-core` 已作为 `dsh-workbench` 的内嵌 `vendor/workbench-core/` 副本打包（无跨包依赖），无需单独 link。profile 的 `dependencies`、`dsh.profile.bundles` 与 `node_modules` 链接中只应保留这个案台包；旧 `@local/dsh-review-workbench` 已退役，若仍在清单中，先移除再安装。把 `~/.dsh/profiles/desktop/package.json` 中 `@local/dsh-workbench` 的 `link:` 值改为本仓 `packages/dsh-workbench` 目录，再用与 profile 的 `.modules.yaml` 中 `packageManager` 一致的 pnpm 更新（基线记录的本机值是 `pnpm@11.28.5`；以你本机 profile 实际记录为准）：

```bash
npx --yes pnpm@11.28.5 --dir "$HOME/.dsh/profiles/desktop" install --ignore-scripts --prefer-offline
# 重启 DSH，使它重新加载插件
```

**安装/升级前先固定 store。** 在 profile 的 `pnpm-workspace.yaml` 写入 `storeDir`，值与 `node_modules/.modules.yaml` 记录的 store 一致；否则 DSH 插件管理可能使用默认 store，在改动插件清单后失败（记录为 `failed` 但 `changed: true`），重启后出现“已安装但未加载”。不要用不匹配的 pnpm 版本，它可能要求清空整个 `node_modules`；若离线 store 有缺口，`--prefer-offline` 允许只补缺包。本机实际切换前后的值、备份与回滚命令在 [docs/m0-migration.md](docs/m0-migration.md)。

安装、升级或插件管理操作失败后，先运行只读检查 `npm run check:profile`（可加 `--profile <目录>`、`--operations <日志>`、`--no-health`）。它会核对 `dependencies`、`bundles`、`node_modules` 链接、主包自带的三份批注资源、pnpm store 一致性与运行态 `/health`；如果 profile 仍包含已退役的 `@local/dsh-review-workbench` 会直接失败；有硬性失败时退出码 1。**若最近一次操作是 `failed + changed` 或 `/health` 报告批注资源未就绪，必须完全退出并重开 DSH 后再检查**；仅刷新页面不够。事故与恢复记录见 [批注分栏 Not found 事故](docs/evidence/notfound-incident/README.md)，规则见 [ADR-005](docs/adr/ADR-005-profile-manifest-store-and-readiness.md) 与 [ADR-006](docs/adr/ADR-006-single-workbench-plugin.md)。重启后仍按 [docs/compatibility.md](docs/compatibility.md) 的 smoke 清单逐项确认。

## 已知边界

- 共享案台的只读服务使用独立 origin、capability 路径与严格 CSP，不读挂载目录之外的文件；原 `@local/html-live-preview` 的进程级/旧 query-token 兼容、宽 `Access-Control-Allow-Origin`、无 iframe `sandbox` 与字面路径校验随包下线一并移除。
- **R2b 默认仍为 v1**：只有 `DSH_WORKBENCH_R2B=1` 才启用 v2/CAS/WriterLease/迁移；真实默认 profile 未迁移、未切换存储。启用/迁移需另行批准备份、恢复演练与回滚窗口，不能把隔离验收写成“生产已启用”。
- **发布/兼容边界**：当前只支持 macOS 桌面 Chromium/Electron 的本地 link 使用；不发布 npm、不支持 npm/tarball 对外分发（pack 仅内部烟测）。R3 的 CMP-02/05、R4-2/R4-3/R4-7、CI 与无障碍/跨平台全量验收仍未完成；R4-5a 已完成桌面基线与修复，但读屏器、触屏、IME、Safari/Firefox 与 R4-5 全量矩阵不在其中。声明 `engines.node = "^24.22.3 || >=26.13.1"` 与实际验证 Node `v24.14.1` 不一致，见 [兼容性说明](docs/compatibility.md)。
- **M1/探针兼容文件仍在包内**：`index-m1.js`、`client.js`、`server.js`、`lib/m1-server.js`、`m1-assets/`、`probe2/` 未删除，仍被回退路径或离线验证引用；`probe3-harness/` 为测试夹具且不在打包白名单。分类、证据与后续删除顺序见 [docs/dead-code-inventory.md](docs/dead-code-inventory.md)。本轮不执行删除，不改变默认 v1/R2b 开关行为。
- M2a/M2b 只实现 HTML 成果：同一会话内可有多份，每份有各自稳定 origin 与站点存储（不同成果不共享 localStorage），不是通用浏览器、编辑器或跨用户隔离方案。M2b 的用户点击只登记被点的那份，不扫目录、不修改源文件；无会话、越界、非法扩展、隐藏文件、符号链接或不可读文件的入口被拒绝。
- M2b 已由用户验收通过，NF-1 已完成并销账。M2b 交付时尚无版本回看与多条批注；这两项后由 M4 与 M5 实现。Markdown / 图片 / Office 等制品的统一适配仍未实施，见 [M2b 计划](docs/m2b-plan-proposal.md) 与 [制品模型约束](docs/artifact-model.md)。
- M6a 起共享案台支持「逐条确认」的入口 HTML 精确写回与「撤销最近一次」：只改当前成果的入口 `.html`（按 `oldText→newText` 精确替换），不修改引用资源（CSS/JS）；写回不自动应用、不调用 AI，必须由用户对每条带改稿建议的批注点「应用」；撤销只针对最近一次成功写回，凭据跨完整重启持久化。评审草稿、批次与回执本身仍只保存在当前页面内存和父端缓存，完整退出 DSH 后不恢复。成果已变化时服务端拒绝写回，UI 显示冲突但不提供自动重试；同批未应用的旧修订建议仅显示「基于旧修订」提示，不改变状态、不自动重试，撤销后提示自动消失。写回边界、错误码与原子替换+失败回滚详见 [M6a 验收记录](docs/m6a-acceptance-report.md)。

## License

[MIT](LICENSE)
