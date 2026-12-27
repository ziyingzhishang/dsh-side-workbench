# dsh-side-workbench · 共享案台

在 DSH 里，和 AI 对同一个看得见的成果持续协作：AI 带来成果并修改，改完自动可见，我能指出位置让下一句生效。源文件仍是唯一事实来源；工作台不是另一个编辑器、聊天框或通用浏览器。

> **当前状态（2026-12-23）：M0、M1、M2a、M2b 已验收。** M1 在真实 HTML 工作副本上完成连续 5 轮协作往返，用户于 09:34 CST 确认通过（[M1 验收报告](docs/m1-acceptance-report.md)）；M2a 的稳定 origin、跨重启恢复与只读隔离经用户确认通过（[M2a 验收报告](docs/m2a-acceptance-report.md)）。用户于 2026-12-23 08:42 CST 明确确认 M2b 验收通过，入口、恢复提示与证据见 [M2b 验收报告](docs/m2b-acceptance-report.md)。

> **后续交付（2026-12-26）：** 在已验收基线上继续实现了只读修订历史、语义版本线与评审工作台。自动化与当前桌面 GUI 的真实模型「发送 → 回执 → 确认 → 重开」闭环均已通过；这些后续里程碑尚无用户验收记录，不改变上方 M0–M2b 的验收结论。M6a 新增逐条确认的入口 HTML 精确写回与可撤销，并在隔离 DSH 中用当前真实模型 `foohoo/deepseek-v4-flash` 通过「真实回执 → 写回 → 冲突 → 撤销 → 重启」35/35 项复验（见 [M6a 验收记录](docs/m6a-acceptance-report.md)）。**M6c（历史交互）** 取消底部批注入口与 M6b 的「阅看 ↔ 批注」模式：共享案台始终是一张画布，选区条同时提供「带入下一句」与「批注」，批注在画布内编辑，列表以默认收起的右栏抽屉呈现并与画布编号联动；客户端与唯一评审状态仍归 `@local/dsh-workbench`，`@local/dsh-review-workbench` 只提供同源抽屉壳资源。见 [M6c 验收记录](docs/m6c-acceptance-report.md)；[M6b 验收记录](docs/m6b-acceptance-report.md) 保留为历史。**M6g（主题与批注生命周期基线）** 批注界面跟随宿主明暗主题，条目收进右侧预留栏，底部工具条统一总数/列表与「添加到对话」，入框未发送仍可编辑并显式「更新到对话」，手动改动后冻结。见 [M6g 验收报告](docs/m6g-acceptance-report.md)。**M6h（当前生产实现，WI-398 范围）** 常驻右栏升级为超过 4 条的联动双窗与索引聚焦，当前卡片/锚点/连线具有选中态与层级，1024/900/768 在右栏内上下堆叠，560 按宿主全屏边界处理；4 条以内锚点落位/避让/滚动补偿已由 WI-401 补齐（隔离真机 10/10），右栏新批注输入与写给 AI 的自然文本尚未开工。见 [M6h 验收记录](docs/m6h-acceptance-report.md) 与 [锚点栈真机验收](docs/evidence/m6h-anchor-stack/README.md)。M5e 生产接线与真机复验见 [M5e 生产接线报告](docs/m5e-production-wiring-report.md)、[M5e 真机复验](docs/m5e-real-gui-verification.md)，修订历史见 [M4a](docs/m4a-acceptance-report.md)、[M4b](docs/m4b-acceptance-report.md)。

## 里程碑范围（M0–M5e）

- 在独立 Git 仓里保留现有插件，后续每次改动都有版本与回滚点。
- 包名仍是 `@local/html-live-preview`，仍接管 `.html` / `.htm` 预览，仍用独立 `127.0.0.1` 端口恢复 localStorage、ES module 与相对资源。
- 补齐 README、MIT `LICENSE`、`CHANGELOG.md`、根 `npm test`、`frame-ancestors` 金断言、真机 smoke 清单和 profile 链接回滚记录；`@local/html-live-preview` 保持 M0 行为不变。
- M1：`@local/dsh-workbench` 在会话右侧栏提供共享案台。`workbench_present` 呈报当前工作目录内的 `.html`，`workbench_context` 核对回执与 target；源文件变化后自动检测修订，已有草稿/焦点/选区时暂缓并提示「有新修订」，由用户决定何时应用；元素/文字指认经引用进入下一句，由用户手动发送。状态机与安全契约在 `workbench-core`。
- M2a：一个真实会话里有可切换的多份成果；Host 持久化成果、修订、指认与回执，完整重启后恢复；每份成果保留稳定 origin 与自己的站点存储；只读服务用 capability 路径隔离，源文件仍是唯一事实来源。动态提示只描述当前成果；失效/被替换的旧回执不能带入下一句。
- M2b（**已验收**）：工作区点击 `.html` / `.htm` 时，从内置 HTML 预览或 `@local/html-live-preview` 的文档工具栏进入同一间共享案台；首次加入、已有成果聚焦、失败可见且不留下隐藏登记，不改写源文件、不新增 AI 登记工具。完整重启后，外层与内层都说明「页面已重载、页内高亮未恢复、外层指认已恢复且仍可引用」，不再互相矛盾。版本回看、多条批注与桥接 SDK 等后置项不在本范围。
- 后续已交付（实现与自动化验证已完成，验收状态以各自报告为准）：M3 全画布与按需交互；M4a 只读修订历史；M4b 语义版本线、版本面板与旧版文字对照；M5b 案台交互完善；M5c 单窗与多窗可行性探查；M5d 单窗右栏评审原型；M5e 生产评审插件；M6a 自动改稿与可撤销写回；M6b 单一共享案台内的批注模式（历史）；M6c 单画布共享选区与默认收起批注抽屉；M6d 去顶栏、就地批注与按需高度批注层；M6f 单一批注模式与可见消息去噪；M6g 宿主主题、右侧预留栏紧凑 callout、底部工具条与未发送批注持续编辑；M6h（WI-398 范围）联动双窗、索引聚焦、选中态、连线层级与 1024/900/768 堆叠适配。M5e 把批注、按批提交、真实聊天回执映射、确认与重新打开接到生产 DSH 输入区；M6a 在其上新增逐条确认的入口 HTML 精确写回与撤销最近一次；M6b 消除独立评审客户端入口并统一客户端状态归属；M6c 再取消底部入口与阅看/批注模式，把批注并入共享选区并按需展开右栏抽屉（详见 [M6c 验收记录](docs/m6c-acceptance-report.md)）；M6g 见 [M6g 验收报告](docs/m6g-acceptance-report.md)；M6h 见 [当前 M6h 验收记录](docs/m6h-acceptance-report.md)（余项未开工）。

范围、批准原文与停止条件见 [docs/scope-m0-m1.md](docs/scope-m0-m1.md)；M1 设计冻结见 [docs/m1-design.md](docs/m1-design.md)，正式验收与用户确认见 [docs/m1-acceptance-report.md](docs/m1-acceptance-report.md)；三条探针的记录见 [docs/m1-probe1.md](docs/m1-probe1.md)、[docs/m1-probe2.md](docs/m1-probe2.md)、[docs/m1-probe3.md](docs/m1-probe3.md)。

## 目录

```text
dsh-side-workbench/
  packages/
    html-live-preview/      # 既有预览插件，保持 M0 行为
      index.js              # Host：/api/html-live/resolve 与 status
      client.js             # Client：接管 html/htm 的预览渲染体
      lib/server.js         # 独立 localhost 静态服务
      verify-*.mjs          # 三组可重复离线验证
      test/fixture/         # 相对资源、ESM 与主文档夹具
    workbench-core/         # 无 Node/DSH 依赖的成果、修订、target、引用与回执状态机
    dsh-workbench/          # Host / Client 半区、M1 只读成果服务与离线验证
      index.js              # 工具、会话路由与提示装配
      client.js             # 早期共享案台页与引导页
      client-m2.js          # 生产客户端入口：共享案台、顶部批注抽屉与唯一评审状态
      lib/                  # WorkbenchManager 与 M1Server
      m1-assets/            # 案台外壳、严格 CSP 样式与脚本
      verify-*.mjs          # 探针、M1 核心 / Host / UI 与独立集成验证
      probe2/               # 探针 2 的外框 shell 与固定夹具
      probe3-harness/       # 探针 3 的离线父页面与输入框替身（不是 DSH 真机）
    dsh-review-workbench/   # M6c 同源批注抽屉壳资源包（依赖同进程加载的 dsh-workbench；不再发布客户端）
      README.md             # 安装、审查资源契约、批注/回执流程、状态边界与包级测试
      index.js              # Host：只登记三份固定同源批注壳资源
      src/                  # 批注壳、协议与纯函数构建源
      test/                 # 协议、构建一致性与 Host 资源边界测试
      review-assets/        # 同源评审壳生成产物（review.html / css / js）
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
    evidence/               # 探针、M1–M6h 验收、浏览器与真机证据
  package.json              # npm workspaces 与根测试入口
  CHANGELOG.md
  LICENSE
```

## 验证

记录环境：macOS、Node v24.14.1、npm 11.14.1、pnpm 10.33.0（2026-12-21）。插件没有第三方运行时依赖。

```bash
npm install
npm test
```

根 `npm test`（等同 `npm run verify`）先运行以下三组既有预览离线验证，再运行 `@local/dsh-workbench` 的探针 1–3、M1 核心 / Host / UI、M2a 回归与 NF-1 真渲染、M2b 入口离线验证、M6a 写回/撤销门禁、M6d 无顶栏/就地批注/按需批注层验证（56 项）与 M6h 当前交互门禁（448 项），最后运行 `@local/dsh-review-workbench` 的包级测试（26 项）；前面这些子套件含真实 headless Chrome 鼠标点击、拖选、跨源 iframe 往返与重启恢复提示。2026-12-22 M2b 验收所用最终门禁：M2a 回归 326 项、M2b 入口离线 75 项；日志见 [npm-run-verify.log](docs/evidence/m2b-final-20261222/npm-run-verify.log)。M1 独立集成验证另以 `node packages/dsh-workbench/verify-m1-integration.mjs` 运行，当时验收复跑 398/398，见 [verify-m1-integration.log](docs/evidence/m2b-final-20261222/verify-m1-integration.log)。M6h 的最终日志见 [docs/evidence/m6h/npm-test.log](docs/evidence/m6h/npm-test.log)；WI-401 复跑见 [锚点栈 npm-test.log](docs/evidence/m6h-anchor-stack/npm-test.log)。

评审资源包的快速门禁是 `npm run verify:m5e`（等同 `npm test --workspace=@local/dsh-review-workbench`，入口名保留）；它不需要浏览器或模型，核对协议、`review-assets` 与当前源文件一致、`client.js`/`src/client-core.js` 已移除且 manifest 不再导出客户端、Host 固定资源登记/卸载、同源 M2 服务的 MIME/HEAD/CSP、错误 Host、未登记名称、路径穿越与 realpath 逃逸拒绝。当前共享案台门禁是 `npm run verify:m6h`（448 项）；旧里程碑的 `verify:m6g` / `verify:m6f` / `verify:m6e` / `verify:m6b` 入口保留为兼容别名或历史入口，历史计数以各里程碑报告为准。包说明见 [`packages/dsh-review-workbench/README.md`](packages/dsh-review-workbench/README.md)。M5e 的真实浏览器接线验证（16 项）与当前桌面 GUI 真机复验是独立历史证据；当前 M6h 真机命令是 `npm run verify:m6h:live`（19 项，需本机可启动 headless Chrome，不需要模型凭据）；锚点栈真机命令是 `node docs/evidence/m6h-anchor-stack/verify-live.mjs`（10 项，同一隔离环境）。

当前共享案台交互已迭代至 M6h（WI-398 批准范围 + WI-401 锚点栈补齐）：批注界面跟随宿主明暗主题；超过 4 条默认联动双窗并可切索引聚焦，右栏索引吸顶、全部卡片与连线常驻；4 条以内完整卡片按锚点落位、只向下避让并保留滚动与焦点；当前卡片/锚点/连线以全套选中态和层级表达；1024、900、768 在右栏内上下堆叠，560 按宿主全屏边界处理。离线门禁是 `npm run verify:m6h`（448 项）；隔离 DSH + headless Chrome 的真机命令是 `npm run verify:m6h:live`（19 项）与 `node docs/evidence/m6h-anchor-stack/verify-live.mjs`（10 项）。右栏新批注输入与写给 AI 的自然文本仍未开工；`verify:m6e` / `verify:m6f` / `verify:m6g` 及对应 live 别名保留为历史入口。实现、验证与边界见 [M6h 验收记录](docs/m6h-acceptance-report.md) 与 [锚点栈真机验收](docs/evidence/m6h-anchor-stack/README.md)；主题与批注生命周期基线见 [M6g 验收报告](docs/m6g-acceptance-report.md)。

1. **route**：假 Cordis `ctx` 装配 Host 入口，验证路由不重复、方法分派与 `requestBody` 契约。
2. **client**：假模块加载器与假 `ctx`，验证 `inject` 声明、文档预览定义、slot 注册与失败态文案。
3. **host**：真实启动 `LivePreviewServer`，验证 token 路径段、相对子资源、ESM MIME、无/错 token 拒绝、目录逃逸拒绝，以及 `frame-ancestors` 和基础响应头金断言。

Host 验证优先监听 39417；若当前 DSH 已占用，会顺延端口并明确检查 `stableOrigin=false`，不会停掉正在运行的应用。详细说明与手工 smoke 见 [docs/compatibility.md](docs/compatibility.md)。

M2b 真机验收不在默认 `npm test` 内（它需要本机安装的 DSH 与 Chrome，并会在默认工作区短暂生成夹具）。在 macOS 本机可运行 `npm run verify:m2b-live`：脚本临时复制插件到隔离目录、分配彼此独立的 DSH / Chrome / 共享案台端口、使用临时 `DSH_HOME`，真实点击文件树、点击成果元素建立选区并完整重启 DSH；它不需要模型凭据，不调用模型，也不改桌面 profile。2026-12-22 最终运行 34/34 通过（安装 live-preview 28 项 + 不带 live-preview 的内置路径 6 项），结果见 [result.json](docs/evidence/m2b-live/result.json)（同目录有日志与 8 张截图），汇总见 [M2b 验收报告](docs/m2b-acceptance-report.md)。探针 2 / 3 的 Chrome 验证默认查找 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 等候选路径；其他安装位置用 `CHROME_PATH=/path/to/chrome npm test` 指定。机检和真机自动化提供验收证据，用户已于 2026-12-23 08:42 CST 确认 M2b 通过。

## 作为 DSH desktop 插件链接

desktop profile 通过本地 `link:` 依赖加载本包。先把 `~/.dsh/profiles/desktop/package.json` 中 `@local/html-live-preview` 的 `link:` 值改为本仓 `packages/html-live-preview`，再用与 profile 的 `.modules.yaml` 中 `packageManager` 一致的 pnpm 更新（本机是 `11.28.5`）：

```bash
npx --yes pnpm@11.28.5 --dir "$HOME/.dsh/profiles/desktop" install --ignore-scripts --prefer-offline
# 重启 DSH，使它重新加载插件
```

不要用不匹配的 pnpm 版本，它可能要求清空整个 `node_modules`；若离线 store 有缺口，`--prefer-offline` 允许只补缺包。本机实际切换前后的值、备份与回滚命令在 [docs/m0-migration.md](docs/m0-migration.md)。重启后按 [docs/compatibility.md](docs/compatibility.md) 的 smoke 清单逐项确认。

## 已知边界

- `@local/html-live-preview` 保留 M0 的进程级/旧 query-token 兼容、宽 `Access-Control-Allow-Origin`、无 iframe `sandbox` 与字面路径校验；这些是既有预览插件的兼容行为，不是安全模型。共享案台的只读服务使用独立 origin、capability 路径与严格 CSP，不读挂载目录之外的文件。
- M2a/M2b 只实现 HTML 成果：同一会话内可有多份，每份有各自稳定 origin 与站点存储（不同成果不共享 localStorage），不是通用浏览器、编辑器或跨用户隔离方案。M2b 的用户点击只登记被点的那份，不扫目录、不修改源文件；无会话、越界、非法扩展、隐藏文件、符号链接或不可读文件的入口被拒绝。
- M2b 已由用户验收通过，NF-1 已完成并销账。M2b 交付时尚无版本回看与多条批注；这两项后由 M4 与 M5 实现。Markdown / 图片 / Office 等制品的统一适配仍未实施，见 [M2b 计划](docs/m2b-plan-proposal.md) 与 [制品模型约束](docs/artifact-model.md)。
- M6a 起评审插件支持「逐条确认」的入口 HTML 精确写回与「撤销最近一次」：只改当前成果的入口 `.html`（按 `oldText→newText` 精确替换），不修改引用资源（CSS/JS）；写回不自动应用、不调用 AI，必须由用户对每条带改稿建议的批注点「应用」；撤销只针对最近一次成功写回，凭据跨完整重启持久化。评审草稿、批次与回执本身仍只保存在当前页面内存和父端缓存，完整退出 DSH 后不恢复。成果已变化时服务端拒绝写回，UI 显示冲突但不提供自动重试；同批未应用的旧修订建议仅显示「基于旧修订」提示，不改变状态、不自动重试，撤销后提示自动消失。写回边界、错误码与原子替换+失败回滚详见 [M6a 验收记录](docs/m6a-acceptance-report.md)。

## License

[MIT](LICENSE)
