# @local/dsh-workbench · 共享案台 Host 与客户端

`@local/dsh-workbench@0.2.0` 是共享案台的 Host 与客户端组合包：在 DSH 内呈报工作目录中的 HTML 成果，并围绕同一成果提供修订、批注、对话入框、精确写回与修订历史。源文件始终是唯一事实来源。

## 入口与职责

| 项 | 当前职责 |
| --- | --- |
| `exports["."]` → `index.js` | Host 入口：`workbench_present` / `workbench_context` / `workbench_reply` 工具、`review/batch` 批次路由、会话路由、M2 Server 与存储接线 |
| `exports["./client"]` → `client-m2.js` | 唯一生产客户端入口：共享案台画布、批注、版本/历史、对话入框与写回确认 |
| `dsh.bundle.patch` | `cordis.patch.yml`，作为 Host bundle 加载 |
| `dsh.client` | `platform: "web"`、`immediately: true` |
| `vendor/workbench-core/` | 随包加载的 `@local/workbench-core` 逐文件副本；不声明跨包依赖 |
| `ctx.workbench.assets` | 受信壳资产注册服务：本 Host 在 `apply` 中用 `ctx.provide('workbench', { assets })` 提供，并在同一 `apply` 中调用 `registerReviewAssets(assets, { owner: name })` 登记三份批注壳资源。旧 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 仅限期兼容，删除任务见 [R3-M1 证据](../../docs/evidence/r3-m1/README.md) |
| `review/`、`review-assets/` | 原独立评审包并入的批注壳构建源、79 项包级测试与三份同源提交产物；不发布为 npm 包，不单独启用。见 [review/README.md](review/README.md) |

当前能力包括：多成果持久化与切换、会话/成果恢复、稳定 origin、只读修订历史与语义版本线、批注与对话入框、批注回应工具卡通道（`workbench_reply`，旧 JSON 回执保留兼容回落）、逐条确认的入口 HTML 写回与撤销、R2a 的测量/文件服务预算/watcher/轮询收敛，以及 R2b 的逐记录 v2 存储、CAS、WriterLease、历史原子性与 GC。**R2b 的生产默认仍为 v1**：只有显式设置 `DSH_WORKBENCH_R2B=1` 才启用 v2/CAS/租约/迁移；真实默认 profile 未迁移，启用前需另行批准备份、恢复演练与回滚窗口。

## 安装（仅本地 link）

当前只通过 DSH desktop profile 的本地 `link:` 依赖交付，且 profile 只需启用本包一个插件。**不发布 npm，也不支持 npm/tarball 对外分发**；`npm pack` 与 `verify:r2b:pack` 只作为内部打包烟测，不代表可对外安装。完整安装、回滚与 profile 更新步骤见 [仓库根 README](../../README.md)，启动后按 [兼容性和 smoke](../../docs/compatibility.md) 核对。

包声明：

- `engines.node = "^24.22.3 || >=26.13.1"`，`engines.dsh = ">=0.4.0-rc.1 <0.5.0"`。
- 运行时依赖 `zod@4.6.6`；peer `@deepseek-ai/dsh-storage-domain@0.4.0-rc.1`；开发依赖 `@deepseek-ai/dsh-storage-json@0.4.0-rc.1`。
- R2b 已验证环境为 macOS arm64、DSH `0.4.0-rc.1`、Node `v24.14.1`、npm `11.14.1`；`engines.node` 与实际验证 Node 的差异见兼容性说明中的待复核项。

## 验证

在仓库根运行：

```bash
npm test                        # 根默认门禁：verify:core + verify:m4b + R1 安全 + R2a + R2b + R3-M1
npm run verify:review --workspace=@local/dsh-workbench  # 并入主包的批注壳回归（79 项；verify:m5e 为历史别名）
npm run build:review --workspace=@local/dsh-workbench   # 由 review/src 重建 review-assets
npm run verify:m6h              # 共享案台交互的结构性/源码内省门禁（当前 660 项）
npm run verify:m6g              # M6g 门禁（239 项，已纳入默认 npm test）
node verify-r3m2-i18n.mjs       # R3-2 语言迁移英文快照（162 项，已纳入默认 npm test）
npm run verify:m6h:live         # 隔离 DSH + headless Chrome 真机（19 项，不在默认门禁）
npm run verify:r2b              # R2b 存储/租约/迁移/历史/GC/manager（572 项）
npm run verify:r2b:pack         # tarball 内部烟测：临时目录安装并按包名导入（20 项）
npm run verify:r3m1             # R3-M1：R3-5 协议单一来源 134 项 + R3-4 资产注册服务 56 项
npm run verify:m2b-live         # 隔离 DSH_HOME 的真实浏览器流程；R2b v2 路径加 DSH_WORKBENCH_R2B=1
```

只读 profile 检查在仓库根运行：`npm run check:profile`。它不属于 `npm test`，因为需要真实 profile 与运行中的 DSH；有硬性不一致时退出码 1，不写 profile、不启动服务。规则与事故背景见 [ADR-005](../../docs/adr/ADR-005-profile-manifest-store-and-readiness.md) 与 [批注分栏 Not found 事故](../../docs/evidence/notfound-incident/README.md)。

`verify` 中的离线套件包含探针 1–3、M1 核心/Host/UI、M2a/M2b、M6 写回、M6d、M6h、M6g、R3-2 语言快照、R1 资源回收、R3-M1（R3-5 协议 134 项、R3-4 资产注册 56 项）以及并入的批注壳 79 项（含批注回应工具卡通道实现与评审修复的 28 项宿主/客户端行为测试）。M6h 离线门禁以源码/产物内省为主（见 `verify-m6h.mjs` 文件头），不能替代真实浏览器行为验证；真机脚本与 R2b 验收日志见 [兼容性说明](../../docs/compatibility.md)。默认门禁不会加载真实 DSH profile，也不会调用模型凭据（live 脚本按需使用本机 DSH 与 headless Chrome）。当前交互基线以选区就地批注为准；UI 第 2 批曾尝试右栏输入，已撤回，见 [批注交互基线](../../docs/ui-interaction-baseline.md)。批注回应工具卡通道第 1 步见 [证据](../../docs/evidence/reply-channel-step1/README.md)，独立评审修复见 [证据](../../docs/evidence/reply-channel-step1-review-fixes/README.md)。

## 兼容与历史路径（本轮未删除）

包内仍包含 M1 回退与探针相关路径：`index-m1.js`、`client.js`、`server.js`、`lib/m1-server.js`、`lib/workbench-manager.js`、`m1-assets/`、`probe2/`。其中 `index.js` 在缺少 `storageDomain` 时调用 `index-m1.js`；`probe2/` 由该回退路径的探针路由使用；`client.js` 当前只被离线验证脚本读取，**不是** `exports["./client"]` 的生产入口。`probe3-harness/` 只是探针 3 的离线测试夹具，不在打包白名单中。

这些文件不是已确认的死代码，也未在本轮删除；保留原因、引用证据、打包清单与后续 R4-2 处理建议见 [docs/dead-code-inventory.md](../../docs/dead-code-inventory.md)。R3-M1（R3-5 协议/上限单一来源与 R3-4 资产注册 Cordis 服务）与 R3-2（去宿主 DOM 业务依赖，两项 P1 已收口、真实 DSH 隔离回归 22/22，待负责人验收）已实现并验证；R3-1（CMP-02）、R3-6（CMP-05）与 R4 主体尚未完成，不能宣称完全符合 DSH 规范或可发布；已知 R4-2/R4-3/R4-5 等未关闭项见根 README 与审计报告。

## License

[MIT](LICENSE)
