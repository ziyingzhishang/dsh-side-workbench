# dsh-side-workbench · 共享案台

在 DSH 里，和 AI 对同一个看得见的成果持续协作：AI 带来成果并修改，改完自动可见，我能指出位置让下一句生效。源文件仍是唯一事实来源；工作台不是另一个编辑器、聊天框或通用浏览器。

> **当前状态：M0 已验收；M1 探针 1（页面标签重启恢复）真机通过（2026-12-21 17:21 CST）。M1 探针 2（同源外框选取）进行中。** `@local/html-live-preview` 仍保持 M0 行为不变；新增的 `@local/dsh-workbench` 目前只有一个最小页面标签探针，不是完整工作台。M1 的共享案台页面、AI 呈报、自动更新、指认回传及三条真机探针的通过结论尚未成立；本仓不宣称已经达到 M1 验收。

## 当前范围（M0）

- 在独立 Git 仓里保留现有插件，后续每次改动都有版本与回滚点。
- 包名仍是 `@local/html-live-preview`，仍接管 `.html` / `.htm` 预览，仍用独立 `127.0.0.1` 端口恢复 localStorage、ES module 与相对资源。
- 补齐 README、MIT `LICENSE`、`CHANGELOG.md`、根 `npm test`、`frame-ancestors` 金断言、真机 smoke 清单和 profile 链接回滚记录。
- **不新增功能。** 不在搬家时预拆 `workbench-core` / `dsh-workbench` 空包；M1 探针通过后再按批准方案拆最小核心。现在的代码结构是刻意的 1:1 迁移。

范围、批准原文与停止条件见 [docs/scope-m0-m1.md](docs/scope-m0-m1.md)；探针 1 的最小实现、两步真机操作与判读见 [docs/m1-probe1.md](docs/m1-probe1.md)。

## 目录

```text
dsh-side-workbench/
  packages/
    html-live-preview/      # 现有插件，M0 期间 1:1 基线
    dsh-workbench/          # M1 探针；当前只有页面标签重启恢复探针
      index.js              # Host：/api/html-live/resolve 与 status
      client.js             # Client：接管 html/htm 的预览渲染体
      lib/server.js         # 独立 localhost 静态服务
      verify-*.mjs          # 三组可重复离线验证
      test/fixture/         # 相对资源、ESM 与主文档夹具
  docs/
    scope-m0-m1.md          # 已批准范围与停止条件
    m0-migration.md         # 迁移、证据、回滚与验收状态
    compatibility.md        # 环境、真机 smoke 清单
    artifact-model.md       # 多制品如何统一（架构约束，非本轮实现承诺）
    m1-probe1.md            # 探针 1 的操作、判读与回滚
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

根 `npm test` 先运行以下三组既有预览离线验证，再运行 `@local/dsh-workbench` 的探针 1 装配与判读检查：

1. **route**：假 Cordis `ctx` 装配 Host 入口，验证路由不重复、方法分派与 `requestBody` 契约。
2. **client**：假模块加载器与假 `ctx`，验证 `inject` 声明、文档预览定义、slot 注册与失败态文案。
3. **host**：真实启动 `LivePreviewServer`，验证 token 路径段、相对子资源、ESM MIME、无/错 token 拒绝、目录逃逸拒绝，以及 `frame-ancestors` 和基础响应头金断言。

Host 验证优先监听 39417；若当前 DSH 已占用，会顺延端口并明确检查 `stableOrigin=false`，不会停掉正在运行的应用。详细说明与手工 smoke 见 [docs/compatibility.md](docs/compatibility.md)。

## 作为 DSH desktop 插件链接

desktop profile 通过本地 `link:` 依赖加载本包。先把 `~/.dsh/profiles/desktop/package.json` 中 `@local/html-live-preview` 的 `link:` 值改为本仓 `packages/html-live-preview`，再用与 profile 的 `.modules.yaml` 中 `packageManager` 一致的 pnpm 更新（本机是 `11.28.5`）：

```bash
npx --yes pnpm@11.28.5 --dir "$HOME/.dsh/profiles/desktop" install --ignore-scripts --prefer-offline
# 重启 DSH，使它重新加载插件
```

不要用不匹配的 pnpm 版本，它可能要求清空整个 `node_modules`；若离线 store 有缺口，`--prefer-offline` 允许只补缺包。本机实际切换前后的值、备份与回滚命令在 [docs/m0-migration.md](docs/m0-migration.md)。重启后按 [docs/compatibility.md](docs/compatibility.md) 的 smoke 清单逐项确认。

## 已知边界

- 当前服务使用进程级 token、旧 query-token 兼容、宽 `Access-Control-Allow-Origin`、无 iframe `sandbox`，路径校验只做字面解析而非 `realpath`。这些是 **M0 刻意保留的旧行为**，不是安全模型；M1 的最小安全护槛必须在真机探针与验收前补上，M2 才做完整隔离、稳定 origin 与跨重启恢复。
- M1 先用本地交互式 HTML 验证一条完整协作往返；三条关键探针（页面标签重启恢复、同源外框选取、指认进入真实下一轮）任一失败，就停在方案层，不用复制路径、截图或贴报错冒充闭环。
- Markdown、图片、视频、Word、PPT、Excel 等制品如何统一，已作为设计约束记录在 [docs/artifact-model.md](docs/artifact-model.md)；M1 只实现 HTML 适配器，不为这些格式预先承诺交付时间或功能。

## License

[MIT](LICENSE)
