# 批注壳（review）· @local/dsh-workbench 内置模块

原独立 `@local/dsh-review-workbench` 已于 2026-12-30 整体并入 `@local/dsh-workbench`（见 [ADR-006](../../../docs/adr/ADR-006-single-workbench-plugin.md)）。本目录保存批注壳的构建源、测试与同源资源，不是独立 npm 包，也不再单独安装或启用。生产安装、升级与 profile 排障以 [仓库根 README](../../../README.md) 和主包说明为准。

M6c 起，批注完全并入 `@local/dsh-workbench` 的唯一共享案台画布，不再有独立评审客户端或「阅看 ↔ 批注」模式。当前交互为「浏览 / 批注」两态，批注态直接点选元素或拖选文字；M6h 起批注常驻右侧批注栏，底部页脚承载唯一主操作，不再收进默认收起的抽屉。**DSH 客户端入口、页脚、画布选区与评审状态全部归主包的 `client-m2.js`**；主包不导出独立评审客户端，本目录不带 `dsh.client` 或 `client.js`。

本模块的唯一职责，是由主插件在 `apply` 中把三份固定的同源批注壳文件登记到共享案台提供的 `ctx.workbench.assets` 服务：`review.html`、`review.css`、`review-shell.js`。批注壳需要读取成果 iframe 的真实 DOM，因此必须与成果同源；本模块不注册工具、页签或路由，不另起窗口或服务，也不直接读取用户文件。当前主包版本 `0.2.0`。R2b 已验证环境（2026-12-28）为 macOS arm64、DSH `0.4.0-rc.1`、Node `v24.14.1`；这不是跨平台或跨版本兼容承诺，详见 [兼容性说明](../../../docs/compatibility.md)。

## 在共享案台中的能力

- **常驻右栏、联动双窗与索引聚焦（M6h）**：成果始终显示在同一共享案台画布；批注态点选元素或拖选文字并保存后，批注常驻右侧批注栏，不再收进默认收起的抽屉。超过 4 条时右栏显示编号索引：默认「联动双窗」保留全部完整卡片并让右栏独立滚动，可切换「索引聚焦」只看当前一张；点索引、点卡片或点成果内锚点会同步定位卡片、连线与锚点高亮。当前卡片具备整卡底色、外环、外发光与左侧内条，当前连线加粗着色，其余可见线低对比，冻结线弱化；任一端不可见时该线隐藏、滚回重现。1024/900/768 且右栏舞台宽度小于 520px 时成果在上、批注栏在下（栏高为舞台高度 42%，180–380px），连线沿批注栏左侧 4px 总线进入，不穿过栏内文字；560 宽按宿主全屏右栏边界验收。存在批注时成果 iframe 向右栏让出空间，不覆盖正文。
- **新批注选区就地输入（M6d 基线）**：元素点选或文字拖选确认后，在选区旁就地打开批注编辑器，输入框接住焦点，保存/取消后清理选区；右栏承接已保存批注的列表与连线，不替代新批注输入。UI 第 2 批曾尝试把新批注输入迁到右栏，已按 [批注交互基线](../../../docs/ui-interaction-baseline.md) 撤回；当前证据见 [UI 第 2 批撤回](../../../docs/evidence/ui-batch2-correction/README.md)。
- **批注卡次级菜单键盘（2026-12-30）**：菜单打开后焦点进入首项；Tab/Shift+Tab 在菜单内首尾环绕、不逃逸到成果 iframe；右栏重绘/重排后按同一 `data-action` 恢复焦点，动作项缺失时回落到首项；Escape 关闭菜单并把焦点还给触发按钮。
- **统一成果/修订上下文**：批注壳地址由共享案台当前已显示成果的地址推导（同一成果 ID、同一 `rev`、同一入口）；成果自动重载、外部写入和撤销后的修订切换都由共享案台驱动。
- **单一状态归属**：评审快照按 `sessionId + artifactId` 保存在共享案台客户端；主包只渲染批注列表，外壳在后台握手但默认 `display:none`，展开不是条件替换画布。收起/展开抽屉或同页壳重载恢复同一修订上的批注草稿、批次、回执与写回状态；旧壳回声不能把已应用状态覆盖回 `ready`。**完整退出 DSH 后不恢复评审草稿、批次或回执**；写回凭据由共享案台 Host 持久化，跨完整重启保留。
- **宿主主题、原位批注与显式入框（M6g 基线，UI 第 3 批自然文本）**：批注界面跟随宿主 `body[data-ds-dark-theme]` 同步明暗主题。在成果的真实 DOM 上点击元素、拖选文字并填写批注；勾选决定哪些草稿进入下一批。底部页脚唯一主操作「添加到对话 / 更新到对话 / 已冻结」把批次作为自然语言追加到主窗输入框，保留已有草稿、不自动发送；`inserted` 仍可改/删/调整纳入，修改后按钮显式变为「更新到对话」，只替换原批次范围；输入框里的批次被用户手动改动后整批与批注冻结只读，不再覆盖用户文字。可见消息头部为 `《成果》要调整这 N 处：`，每条目标只写编号与目标原文（不再带“标题 / 按钮 / 段落 / 元素”类型标签），后随用户批注；批次/回执细节在隐藏协议中。手动发送后从真实聊天回合按可见序号映射回执，再「确认解决」或「重新打开」。普通回答、其他批次或未知编号不会生成回执。
- **逐条写回与撤销（M6a）**：只经共享案台的写回路由修改当前成果入口 HTML；按 `oldText→newText` 精确替换，由用户对带改稿建议的批注逐条点「应用此建议」触发，不自动改稿。旧 `baseRevision` 由服务端拒绝并显示冲突；撤销只针对最近一次成功写回。
- **状态边界**：写回只改入口 HTML，不改引用资源；不提供跨会话/多成果的评审草稿持久化或写回历史，也不在本轮范围内。

## 同源资源契约

主包 `index.js` 在 `apply` 中调用 `registerReviewAssets(assets, { owner: name })`（`lib/review-assets.js`），把包内固定三个文件通过 `ctx.workbench.assets.register(name, absPath, owner)` 登记到主包提供的工作台服务；登记失败（重名、非法名称/扩展名、路径校验失败）会回滚本模块已登记的条目并抛出，卸载时只按 owner 撤销本模块登记的项且保持幂等。`M2Server` 只接受服务注册表中的安全文件名与 `.html` / `.css` / `.js` 扩展名，每次请求重新做 realpath 边界校验；批注资源经成果的 capability 路径提供，继承只接受 `GET` / `HEAD`、按成果 Host 隔离和严格 CSP。这个注册表是受信插件的进程内边界，不是给任意页面或外部工具的公开文件接口。

**R3-M1（2026-12-28）兼容说明：** 新 Host 优先读取 `ctx.workbench.assets`；旧独立评审包时代写入的 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 仅作为限期兼容回退，删除任务见 [R3-M1 证据与删除任务](../../../docs/evidence/r3-m1/README.md)。当前主包不再写这个旧符号；旧 profile 中若仍有独立评审包，它已无法被安装，应先按根 README 移除并完整重启。

## 安装与启用

本目录不单独安装，也不应出现在 profile 的依赖或 `bundles` 中。生产安装/升级只通过 `@local/dsh-workbench`：profile 的 `dependencies`、`dsh.profile.bundles` 与 `node_modules` 链接中只保留主包，旧的 `@local/dsh-review-workbench` 必须移除。完整步骤见 [仓库根 README](../../../README.md)；安装前可运行只读 `npm run check:profile`，它会拒绝仍留在 profile 中的旧评审包并在运行态核对三份批注资源。安装后必须完全退出并重开 DSH，插件才会重新加载；只刷新页面不能验证新的 Host 资源登记。

## 使用

1. 在同一 DSH 会话的共享案台呈报一份 HTML 成果，右栏只会出现一个「共享案台」页签；成果与常驻批注栏/页脚同屏。
2. 在案台工具切到「批注」，直接拖选文字或点选元素，在画布内就地填写并保存；可继续添加。批注常驻右侧批注栏；超过 4 条时用栏顶编号索引与「联动双窗 / 索引聚焦」切换，点索引或成果内锚点会同步定位。
3. 核对批注纳入状态，点页脚「添加到对话」。只向真实主窗输入框追加自然语言批次，不自动发送；在主窗核对文字后自行发送。若继续编辑了尚未发送的批注，底部主按钮显式变为「更新到对话」，点它只更新输入框原批次；若直接手动编辑了输入框中的批次，再点更新会被宿主识别为手动改动并冻结整批。
4. 等待真实模型回合，在对应批注卡查看 AI 回应；逐条「确认解决」「重新打开」，或对带 `change` 的批注「应用此建议」并由共享案台提示写回/冲突/可撤销状态。

## 构建

`review/src/protocol.mjs`、`review/src/review-shell-core.js`、`review/src/view.js`、`review/src/view.css` 是批注壳的源文件；主包根目录的 `review-assets/` 是提交到仓库的生成产物。修改源文件后执行：

```bash
npm run build:review --workspace=@local/dsh-workbench
```

`src/build.mjs` 的 `renderReviewOutputs()` 只返回 `{ assets }`，不生成客户端 bundle；包级测试会核对提交的三份资源与当前源文件完全一致，并核对主包发布 `review-assets`、主包是唯一插件、独立评审包目录已移除。

## 验证

```bash
npm run verify:review --workspace=@local/dsh-workbench   # 批注壳与主包回归，79 项
npm run verify:m6h --workspace=@local/dsh-workbench      # 当前共享案台结构性门禁
npm test                                                # 仓库根全量离线门禁
```

包级测试不依赖 DSH、浏览器或模型，当前为 **79 项**，覆盖协议单一来源、批注壳源文件与提交产物一致、主包 `apply(ctx)` 的固定资源登记/卸载/重名回滚、`ctx.effect` 登记失败回滚、`M2Server` 的 MIME/HEAD/CSP 与路径逃逸拒绝、`replyCount`/`repliedAt` 同步白名单、批注回应工具卡通道（`workbench_reply` 工具 schema/执行、`review/batch` 路由、客户端事件投影与回填优先级、旧 JSON 回落、宿主批次同步、更新后新 `noteIds` 同步、关闭评审窗不清活跃批次与同步失败重试），以及独立评审包已退役和主包发布 `review-assets`。真实 DSH + headless Chrome 的交互验证由主包 live 脚本与 [M6h 验收记录](../../../docs/m6h-acceptance-report.md) 覆盖，不在默认 `npm test` 内。批注回应通道的离线证据见 [reply-channel-step1](../../../docs/evidence/reply-channel-step1/README.md)，独立评审修复见 [reply-channel-step1-review-fixes](../../../docs/evidence/reply-channel-step1-review-fixes/README.md)。

## 故障排查

- **右栏仍出现旧「评审工作台」页签或底部旧批注 dock**：说明进程仍在跑旧客户端。确认 profile 只启用 `@local/dsh-workbench` 且没有旧 `@local/dsh-review-workbench`，然后**完整退出并重开 DSH**；仅刷新页面不能替换 Host 进程内旧客户端。
- **右栏没有「共享案台」或没有常驻批注栏/页脚**：确认 profile 的 `dependencies` 与 `bundles` 都包含 `@local/dsh-workbench`；本模块随主包加载，不需要第二个插件。
- **批注栏显示 Not found / 批注页 404**：先完整退出并重开 DSH，然后运行 `npm run check:profile`。它会核对 profile 的 `dependencies`、`dsh.profile.bundles`、`node_modules` 链接、主包内三份 `review-assets/` 与 pnpm store；若最近一次插件操作是 `failed + changed`，或 `/health` 的 `reviewAssets.available` 为 `false`，按 [批注分栏 Not found 事故](../../../docs/evidence/notfound-incident/README.md) 恢复 profile 后再次完整重启。若 profile 仍残留 `@local/dsh-review-workbench`，移除后重装主包；不要放宽静态目录权限。
- **提交后没有回执**：看主窗批次消息之后的助手回合；模型报错、普通回答或 JSON 中 `noteId` 不匹配时不会标记已回复。
- **整页重载/完整重启后草稿丢失**：同一页面内收起/展开抽屉与壳重载由共享案台客户端缓存恢复；完整退出 DSH 不保留评审草稿、批次或回执，见上方状态边界。

## License

[MIT](../LICENSE)
