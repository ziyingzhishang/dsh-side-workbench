# 兼容性与真机 smoke

> 当前口径（2026-12-30，单插件合并后回归）。此前基于 M0 `@local/html-live-preview` 与 39417 端口的说明已失效；相关历史见 [CHANGELOG](../CHANGELOG.md) 与 [m0-migration.md](m0-migration.md)，`html-live-preview` 已于 R1-2 下线。原独立评审包已并入主包，见 [ADR-006](adr/ADR-006-single-workbench-plugin.md)。

## 当前已验证环境

| 项 | 值 |
| --- | --- |
| 日期 | 2026-12-30（单插件合并后全链回归；R4-5a live 证据为 2026-12-29） |
| 系统 | macOS arm64（本机） |
| DSH | `0.4.0-rc.1`（`/Applications/DeepSeek Harness.app`，本机安装版本） |
| Node | `v24.14.1` |
| npm | `11.14.1` |
| 交付 | 本地 `link:`：`@local/dsh-workbench@0.2.0`（内含原评审包的批注壳资源）；`@local/workbench-core@0.1.0` 以 `dsh-workbench` 的 `vendor/workbench-core/` 副本加载 |
| 浏览器 | 本机 headless Google Chrome（自动化 live / Chrome 套件） |

包声明的 `engines.dsh = ">=0.4.0-rc.1 <0.5.0"` 覆盖上述实测 DSH 版本。包声明的 `engines.node = "^24.22.3 || >=26.13.1"` **高于**本轮实际验证的 Node `v24.14.1`；本机在 workspace 本地 link 下完成了 R2a/R2b 验证，但两者不一致的事实保留为待复核项（负责人：lead；建议在 R4-4 后续或下一迭代与 DSH 宿主 Node 基线统一），不据此宣称 Node 版本支持矩阵。

## 支持范围与已知限制

- **唯一支持的交付方式**是 DSH desktop profile 的本地 `link:`，且 profile 只需启用 `@local/dsh-workbench` 一个插件。workspace 包均为 `private: true`；**不发布 npm，不支持 npm/tarball 对外分发**，也不以官方插件索引/registry 收录为目标。`npm pack`、`npm run verify:r2b:pack` 仅作为内部打包烟测。
- **已实测平台**只有 macOS 桌面 Chromium/Electron 主路径。Windows、Linux、其他 DSH 版本或其他 Node 版本未验证。
- **R4-5a 已完成（桌面可访问性/兼容基线）**：隔离 DSH + 真实 Chrome/CDP 的修复后 live 为 **57 PASS / 0 FAIL** + 2 limitation + 5 探索 + 2 信息；覆盖写回确认栏焦点/ARIA/Escape、顶栏「更多」菜单键盘环绕与还焦点、WCAG AA 对比度（亮/暗）、容器宽度驱动的窄栏折叠、200% 等效 CSS 缩放与 560–1024 视口。详情、截图与限制见 [R4-5a 证据](evidence/r4-5a/README.md)。
- **仍未验收/未覆盖**：Safari/Firefox、触屏、IME、读屏器（VoiceOver/NVDA）与真实 OS 缩放。K18/K19 的成果区内真实 `Cmd+A` 选区仍需真人键盘复核；R1-6 的键盘流程是 Chrome 夹具级回归，不构成无障碍认证。**R4-5a 不等于 R4-5 全量完成**。
- **存储默认值**：R2b 默认关闭，真实默认 profile 继续使用 v1，不自动迁移；只有显式 `DSH_WORKBENCH_R2B=1` 才启用 v2/CAS/WriterLease/迁移。详见下文。
- **CI 缺失**：仓库当前没有 CI 配置，默认/专项门禁需在 macOS 本机手动执行。
- **R3/R4 主体未关闭**：CMP-02（手写 Fetch 控制面）、CMP-05（用户文件绕过 `ctx.fs`）仍在；CMP-03（宿主 DOM 业务依赖）的实现随 R3-2 提交 `8ce23e3`，待负责人验收后关闭。R4-2 删除、R4-3 测试/文档一致性、R4-5 全量兼容无障碍、R4-7 最终验收与 CI 未完成。当前不能宣称“完全符合 DSH 规范/可发布”。

## 依赖

`@local/dsh-workbench` 声明：

- 运行时依赖 `zod@4.6.6`；
- peer `@deepseek-ai/dsh-storage-domain@0.4.0-rc.1`；
- 开发依赖 `@deepseek-ai/dsh-storage-json@0.4.0-rc.1`。

`@local/workbench-core` 不声明第三方依赖。此前“没有第三方运行时依赖”的表述已过时。依赖与打包闭包以 [package-lock.json](../package-lock.json) 和包清单为准。

## 离线回归

```bash
npm install
npm test              # 等同 npm run verify
```

根 `npm test` 当前顺序为：`verify:core`（`dsh-workbench` 离线套件，含并入的批注壳 79 项）→ `verify:m4b`（M4b 核心 + 真实 Chrome 的 M3/M4a/M4b）→ `verify:r1-security` → `verify:r2a` → `verify:r2b` → `verify:r3m1`。

2026-12-30 单插件合并后根 `npm test` 退出码 0；UI 第 2 批撤回并恢复选区就地输入后再次退出码 0；UI 第 3 批自然文本实施后再次退出码 0；批注回应工具卡通道第 1 步接入后再次退出码 0；独立评审批注修复后再次退出码 0。当前关键计数：M2a 293、M2b 入口 76、M6 Host 写回 121、M6d 58、M6h **660**、M6g **239**、R3-2 语言快照 **162**、R1-4/R3-2 资源回收 **109**、并入主包的批注壳 **79**（含批注回应通道及评审修复 28 项）；M4b 核心 237 + 真实 Chrome **132**；R1 安全 20/20；R2a 1467；R2b 572；R3-M1 184；`verify:r2b:pack` 20。当前交互基线以选区就地批注为准，UI 第 2 批尝试的右栏新批注输入已撤回；UI 第 3 批只改可见文案与隐藏提示，不改变输入位置与生命周期；批注回应工具卡通道在活跃批次时改用 `workbench_reply` 工具卡回填、保留旧正文 JSON 兼容回落，批注回应通道本身不改消息格式（可见批次头由 UI 第 3 批调整）；见 [批注交互基线](ui-interaction-baseline.md)、[UI 第 2 批撤回证据](evidence/ui-batch2-correction/README.md)、[UI 第 3 批生产证据](evidence/ui-batch3-production/README.md) 与 [批注回应工具卡通道证据](evidence/reply-channel-step1/README.md)（评审修复见 [reply-channel-step1-review-fixes](evidence/reply-channel-step1-review-fixes/README.md)）。历史 R3-2 日志见 [R3-2 全量日志](evidence/r3-m2/lead-full-root-test.log)；R2b 历史日志见 [evidence/remediation-r2b/final/npm-test.log](evidence/remediation-r2b/final/npm-test.log)、[r2b-gate.log](evidence/remediation-r2b/final/r2b-gate.log)、[r2b-pack.log](evidence/remediation-r2b/final/r2b-pack.log)。

R4-5a 修复后隔离 live：**57 PASS / 0 FAIL / 2 limitation / 5 探索 / 2 信息**；原始结果与逐条摘要见 [out-fix/result.json](evidence/r4-5a/out-fix/result.json) 与 [out-fix/run.log](evidence/r4-5a/out-fix/run.log)。该 live 使用隔离 DSH_HOME/workspace，不把结论冒充真实桌面 profile 的用户验收。

说明：

- `M6h` 离线门禁主要是有边界的**源码/产物内省**（文件头自述），不启动真实 DSH/Chrome；真实交互需单独跑 live。
- 默认门禁包含探针/Chrome 套件与 M3/M4 真实 Chrome；探针 2/3 的 Chrome 默认查找 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 等路径，其他位置用 `CHROME_PATH=/path/to/chrome npm test`。
- 本文件在 2026-12-30 单插件合并后更新，并已重跑根 `npm test`；R4-5a live 结果仍来自 2026-12-29 的归档证据，未重新跑 R4-5a live。历史里程碑行文中的数字是当时快照，不代表当前门禁。

## 真机 smoke（本地 link 更新后，完整重启 DSH）

前置：profile 的 `dependencies`、`bundles` 与 `node_modules` 链接只包含 `@local/dsh-workbench`；旧 `@local/dsh-review-workbench` 不得残留；`workbench-core` 不需要单独 link；profile 的 `pnpm-workspace.yaml` 必须固定与 `node_modules/.modules.yaml` 一致的 `storeDir`。安装后先运行只读 `npm run check:profile`（残留旧评审包会失败），再**完整退出并重开 DSH**（仅刷新页面不等于重新加载 Host 插件）。安装步骤见 [仓库根 README](../README.md)；规则见 [ADR-005](adr/ADR-005-profile-manifest-store-and-readiness.md) 与 [ADR-006](adr/ADR-006-single-workbench-plugin.md)。

- [ ] DSH 启动日志无插件加载失败、无缺包；profile 中没有旧 `@local/html-live-preview` 或 `@local/dsh-review-workbench` 依赖/bundle。
- [ ] `curl http://127.0.0.1:45831/health` 返回 `reviewAssets.available: true`；`npm run check:profile` 无硬性失败。
- [ ] 在会话中呈报或点击一个工作区 `.html`/`.htm`：进入共享案台，不再出现独立 `html-live-preview` 页签/预览服务。
- [ ] 共享案台右侧批注分栏正常加载（空态、批注列表或新批注入口），不显示 `Not found`；若显示缺件提示，按 [批注 Not found 事故](evidence/notfound-incident/README.md) 检查 profile 并完整重启。
- [ ] 共享案台右栏只有一个画布与批注栏/页脚；可选元素/文字、保存批注、查看批注常驻右栏与锚点连线。
- [ ] 点击「添加到对话」只追加输入框、不自动发送；提交批次后可见回执能映射回批注，确认/重新打开可用。
- [ ] 带改稿建议的批注经“确认应用”写回入口 HTML，资源文件不变；撤销最近一次写回可恢复。
- [ ] 完整重启后成果、修订、版本/历史上下文与有效指认恢复；评审草稿/批次/回执不跨完整退出持久化（预期边界）。
- [ ] 可选 R2b 路径（仅隔离环境）：按下方开关确认 v2/迁移/租约/诊断；不在真实默认 profile 上操作。

若某行失败，请保留日期、DSH 版本、终端/日志片段与复现步骤。离线绿色不能代替真机 smoke。

## R2b 默认关闭与隔离启用

- 代码依据：[packages/dsh-workbench/index.js](../packages/dsh-workbench/index.js) `apply()` 中 `if (!ctx.storageDomain) return m1.apply(ctx)`，以及 `const r2bEnabled = process.env.DSH_WORKBENCH_R2B === '1'`（约第 110 行）。未设置时 `dataRoot`/`storageRoot` 为空，继续 v1。
- 默认真实 profile **未迁移、未切换**。R2b 的 572 项、打包 20 项与隔离 live 15 项证明的是实现能力，不是生产默认启用。
- 隔离验证：`DSH_WORKBENCH_R2B=1 npm run verify:m2b-live` 使用临时 `DSH_HOME`、独立 DSH/Chrome/案台端口，不修改桌面 profile；日志见 [r2b-live.log](evidence/remediation-r2b/final/r2b-live.log) 与 [r2b-live-result.json](evidence/remediation-r2b/final/r2b-live-result.json)。
- 未来若在真实 profile 默认启用，需另行批准备份、迁移预检、降级/回滚与恢复演练。

## 已下线历史（不要再按旧说明操作）

- `@local/html-live-preview` 包、`/api/html-live` 路由、`html-live-preview` 的 39417–39428 静态服务与 `documentPreviews` 注册已于 R1-2 删除；不再参与 `npm test`，也没有 `/health` 诊断端口。
- 旧 origin 的 localStorage、相对资源与任意路径预览不做迁移；普通 HTML 点击走共享案台，未安装共享案台时回退 DSH 内置预览。
- 旧 `verify-probe*`、M1 回退文件的保留原因见 [docs/dead-code-inventory.md](dead-code-inventory.md)；本轮不删除、不改变默认行为。

## 证据与索引

- [R4-Prep 证据索引](evidence/r4-prep/README.md)
- [R2a 执行报告 §3](audit-20261227/10-r2a-execution-report.md)、[R2b 执行报告 §3](audit-20261227/14-r2b-execution-report.md)、[R1 执行报告](audit-20261227/09-r1-execution-report.md)
- [15 下一迭代评估](audit-20261227/15-r3-r4-next-iteration-assessment.md)
- [死代码清单 v1](dead-code-inventory.md)
