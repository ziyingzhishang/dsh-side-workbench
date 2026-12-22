# dsh-side-workbench · 共享案台

在 DSH 里，和 AI 对同一个看得见的成果持续协作：AI 带来成果并修改，改完自动可见，我能指出位置让下一句生效。源文件仍是唯一事实来源；工作台不是另一个编辑器、聊天框或通用浏览器。

> **当前状态（2026-12-22）：M0 与 M1 已验收，M2 未批准。** 三条探针按序真机通过后，M1 在真实 HTML 工作副本上完成连续 5 轮协作往返：命中 5/5、输入保护 5/5、p50=370 ms、p95=505 ms，回归全绿；用户于 **2026-12-22 09:34 CST** 明确确认「M1 通过」。详见 [M1 验收报告](docs/m1-acceptance-report.md)。

## 当前范围（M0 + M1）

- 在独立 Git 仓里保留现有插件，后续每次改动都有版本与回滚点。
- 包名仍是 `@local/html-live-preview`，仍接管 `.html` / `.htm` 预览，仍用独立 `127.0.0.1` 端口恢复 localStorage、ES module 与相对资源。
- 补齐 README、MIT `LICENSE`、`CHANGELOG.md`、根 `npm test`、`frame-ancestors` 金断言、真机 smoke 清单和 profile 链接回滚记录；`@local/html-live-preview` 保持 M0 行为不变。
- M1：`@local/dsh-workbench` 在会话右侧栏提供共享案台。`workbench_present` 呈报当前工作目录内的 `.html`，`workbench_context` 核对回执与 target；源文件变化后自动检测修订，已有草稿/焦点/选区时暂缓并提示「有新修订」，由用户决定何时应用；元素/文字指认经引用进入下一句，由用户手动发送。状态机与安全契约在 `workbench-core`。
- **M1 边界**：会话、修订与 target 状态只在 Host 内存；成果服务每次 Host 启动使用新的随机端口，不承诺稳定 origin 或 localStorage 跨重启保留；`workbench_present` / `workbench_context` 是固定两种工具，未做桥接 SDK、版本对照、多条批注与多制品适配器。完整隔离、恢复与生命周期属于尚未批准的 M2。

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
    evidence/               # 探针截图与 m1-formal 正式验收证据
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

根 `npm test` 先运行以下三组既有预览离线验证，再运行 `@local/dsh-workbench` 的探针 1–3、M1 核心、M1 Host 与 M1 UI 验证（共 9 个子套件，含真实 headless Chrome 鼠标点击、拖选与跨源 iframe 往返）。M1 独立集成验证另以 `node packages/dsh-workbench/verify-m1-integration.mjs` 运行；正式验收时 398/398 通过，记录见 [M1 验收报告](docs/m1-acceptance-report.md)。

1. **route**：假 Cordis `ctx` 装配 Host 入口，验证路由不重复、方法分派与 `requestBody` 契约。
2. **client**：假模块加载器与假 `ctx`，验证 `inject` 声明、文档预览定义、slot 注册与失败态文案。
3. **host**：真实启动 `LivePreviewServer`，验证 token 路径段、相对子资源、ESM MIME、无/错 token 拒绝、目录逃逸拒绝，以及 `frame-ancestors` 和基础响应头金断言。

Host 验证优先监听 39417；若当前 DSH 已占用，会顺延端口并明确检查 `stableOrigin=false`，不会停掉正在运行的应用。详细说明与手工 smoke 见 [docs/compatibility.md](docs/compatibility.md)。

探针 2 / 3 的 Chrome 验证默认查找 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 等候选路径；其他安装位置用 `CHROME_PATH=/path/to/chrome npm test` 指定。该验证不替代 DSH 真机确认。

## 作为 DSH desktop 插件链接

desktop profile 通过本地 `link:` 依赖加载本包。先把 `~/.dsh/profiles/desktop/package.json` 中 `@local/html-live-preview` 的 `link:` 值改为本仓 `packages/html-live-preview`，再用与 profile 的 `.modules.yaml` 中 `packageManager` 一致的 pnpm 更新（本机是 `11.28.5`）：

```bash
npx --yes pnpm@11.28.5 --dir "$HOME/.dsh/profiles/desktop" install --ignore-scripts --prefer-offline
# 重启 DSH，使它重新加载插件
```

不要用不匹配的 pnpm 版本，它可能要求清空整个 `node_modules`；若离线 store 有缺口，`--prefer-offline` 允许只补缺包。本机实际切换前后的值、备份与回滚命令在 [docs/m0-migration.md](docs/m0-migration.md)。重启后按 [docs/compatibility.md](docs/compatibility.md) 的 smoke 清单逐项确认。

## 已知边界

- 当前服务使用进程级 token、旧 query-token 兼容、宽 `Access-Control-Allow-Origin`、无 iframe `sandbox`，路径校验只做字面解析而非 `realpath`。这些是 **M0 刻意保留的旧行为**，不是安全模型；M1 的最小安全护槛必须在真机探针与验收前补上，M2 才做完整隔离、稳定 origin 与跨重启恢复。
- 探针 2 使用随机端口 + 一次性 token，只服务固定夹具，**不是** M2 的稳定 origin；它已在 DSH 真机确认通过，验证同源读取、逐行描边与未改写。外框与成果同源是该探针为读取 DOM 主动选择的前提，不是最终安全模型。
- 探针 3 已由用户真机确认通过：引用与提问落入真实输入框并可见、可移除，带入后未自动发送；用户手动发送后，模型答出本次回执码 P3-E951D70F 与目标 #report-title。离线验证仍使用测试替身，不是 DSH 真机截图。详见 [docs/m1-probe3.md](docs/m1-probe3.md)。
- M1 先用本地交互式 HTML 验证一条完整协作往返；三条关键探针（页面标签重启恢复、同源外框选取、指认进入真实下一轮）任一失败，就停在方案层，不用复制路径、截图或贴报错冒充闭环。
- Markdown、图片、视频、Word、PPT、Excel 等制品如何统一，已作为设计约束记录在 [docs/artifact-model.md](docs/artifact-model.md)；M1 只实现 HTML 适配器，不为这些格式预先承诺交付时间或功能。

## License

[MIT](LICENSE)
