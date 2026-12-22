# dsh-side-workbench · 共享案台

在 DSH 里，和 AI 对同一个看得见的成果持续协作：AI 带来成果并修改，改完自动可见，我能指出位置让下一句生效。源文件仍是唯一事实来源；工作台不是另一个编辑器、聊天框或通用浏览器。

> **当前状态（2026-12-22）：M0、M1、M2a 已验收；M2b 已实现、机检与真机验证通过，等待用户明确确认，暂不写「M2b 通过」。** M1 在真实 HTML 工作副本上完成连续 5 轮协作往返，用户于 09:34 CST 确认通过（[M1 验收报告](docs/m1-acceptance-report.md)）；M2a 的稳定 origin、跨重启恢复与只读隔离经用户确认通过（[M2a 验收报告](docs/m2a-acceptance-report.md)）。M2b 的入口与恢复提示证据见 [M2b 验收报告（待用户确认）](docs/m2b-acceptance-report.md)。

## 当前范围（M0 + M1 + M2a；M2b 候选中）

- 在独立 Git 仓里保留现有插件，后续每次改动都有版本与回滚点。
- 包名仍是 `@local/html-live-preview`，仍接管 `.html` / `.htm` 预览，仍用独立 `127.0.0.1` 端口恢复 localStorage、ES module 与相对资源。
- 补齐 README、MIT `LICENSE`、`CHANGELOG.md`、根 `npm test`、`frame-ancestors` 金断言、真机 smoke 清单和 profile 链接回滚记录；`@local/html-live-preview` 保持 M0 行为不变。
- M1：`@local/dsh-workbench` 在会话右侧栏提供共享案台。`workbench_present` 呈报当前工作目录内的 `.html`，`workbench_context` 核对回执与 target；源文件变化后自动检测修订，已有草稿/焦点/选区时暂缓并提示「有新修订」，由用户决定何时应用；元素/文字指认经引用进入下一句，由用户手动发送。状态机与安全契约在 `workbench-core`。
- M2a：一个真实会话里有可切换的多份成果；Host 持久化成果、修订、指认与回执，完整重启后恢复；每份成果保留稳定 origin 与自己的站点存储；只读服务用 capability 路径隔离，源文件仍是唯一事实来源。动态提示只描述当前成果；失效/被替换的旧回执不能带入下一句。
- M2b（**已实现，待用户确认，不算已验收**）：工作区点击 `.html` / `.htm` 时，从内置 HTML 预览或 `@local/html-live-preview` 的文档工具栏进入同一间共享案台；首次加入、已有成果聚焦、失败可见且不留下隐藏登记，不改写源文件、不新增 AI 登记工具。完整重启后，外层与内层都说明「页面已重载、页内高亮未恢复、外层指认已恢复且仍可引用」，不再互相矛盾。版本回看、多条批注与桥接 SDK 等后置项不在本范围。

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
      client.js             # 共享案台页与引导页
      lib/                  # WorkbenchManager 与 M1Server
      m1-assets/            # 案台外壳、严格 CSP 样式与脚本
      verify-*.mjs          # 探针、M1 核心 / Host / UI 与独立集成验证
      probe2/               # 探针 2 的外框 shell 与固定夹具
      probe3-harness/       # 探针 3 的离线父页面与输入框替身（不是 DSH 真机）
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
    evidence/               # 探针、M1/M2a 验收与 M2b 真机候选证据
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

根 `npm test`（等同 `npm run verify`）先运行以下三组既有预览离线验证，再运行 `@local/dsh-workbench` 的探针 1–3、M1 核心 / Host / UI、M2a 回归与 NF-1 真渲染、M2b 入口离线验证；这些子套件含真实 headless Chrome 鼠标点击、拖选、跨源 iframe 往返与重启恢复提示。2026-12-22 M2b 候选最终门禁：M2a 回归 326 项、M2b 入口离线 75 项；日志见 [npm-run-verify.log](docs/evidence/m2b-final-20261222/npm-run-verify.log)。M1 独立集成验证另以 `node packages/dsh-workbench/verify-m1-integration.mjs` 运行，本次候选复跑 398/398，见 [verify-m1-integration.log](docs/evidence/m2b-final-20261222/verify-m1-integration.log)。

1. **route**：假 Cordis `ctx` 装配 Host 入口，验证路由不重复、方法分派与 `requestBody` 契约。
2. **client**：假模块加载器与假 `ctx`，验证 `inject` 声明、文档预览定义、slot 注册与失败态文案。
3. **host**：真实启动 `LivePreviewServer`，验证 token 路径段、相对子资源、ESM MIME、无/错 token 拒绝、目录逃逸拒绝，以及 `frame-ancestors` 和基础响应头金断言。

Host 验证优先监听 39417；若当前 DSH 已占用，会顺延端口并明确检查 `stableOrigin=false`，不会停掉正在运行的应用。详细说明与手工 smoke 见 [docs/compatibility.md](docs/compatibility.md)。

M2b 真机验收不在默认 `npm test` 内（它需要本机安装的 DSH 与 Chrome，并会在默认工作区短暂生成夹具）。在 macOS 本机可运行 `npm run verify:m2b-live`：脚本临时复制插件到隔离目录、分配彼此独立的 DSH / Chrome / 共享案台端口、使用临时 `DSH_HOME`，真实点击文件树、点击成果元素建立选区并完整重启 DSH；它不需要模型凭据，不调用模型，也不改桌面 profile。2026-12-22 最终运行 34/34 通过（安装 live-preview 28 项 + 不带 live-preview 的内置路径 6 项），结果见 [result.json](docs/evidence/m2b-live/result.json)（同目录有日志与 8 张截图），汇总见 [M2b 验收报告](docs/m2b-acceptance-report.md)。探针 2 / 3 的 Chrome 验证默认查找 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 等候选路径；其他安装位置用 `CHROME_PATH=/path/to/chrome npm test` 指定。机检和真机自动化都不替代用户对 M2b 的验收确认。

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
- 当前 M2b 是待用户确认的候选，不把机检通过写成用户验收；NF-1 的实现与回归已完成，但不在用户确认前销账。版本回看、多条批注、Markdown / 图片 / Office 等制品的统一适配均未实施，见 [M2b 计划](docs/m2b-plan-proposal.md) 与 [制品模型约束](docs/artifact-model.md)。

## License

[MIT](LICENSE)
