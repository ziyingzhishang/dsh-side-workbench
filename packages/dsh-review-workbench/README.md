# @local/dsh-review-workbench · 共享案台批注资源包

M6c 起，批注完全并入 `@local/dsh-workbench` 的唯一共享案台画布，不再是独立评审产品，也不再有独立评审客户端或「阅看 ↔ 批注」模式。当前交互为「浏览 / 批注」两态，批注态直接点选元素或拖选文字；M6h 起批注常驻右侧批注栏，底部页脚承载唯一主操作，不再收进默认收起的抽屉。**DSH 客户端入口、页脚、画布选区与评审状态全部归 `@local/dsh-workbench` 的 `client-m2.js`**；本包不再导出 `./client`，也不带 `dsh.client` 或 `client.js`。

本包保留的唯一职责，是作为 Host 资源插件把三份固定的同源批注壳文件登记到共享案台提供的 `ctx.workbench.assets` 服务：`review.html`、`review.css`、`review-shell.js`。批注壳需要读取成果 iframe 的真实 DOM，因此必须与成果同源；本包不注册工具、页签或路由，不另起窗口或服务，也不直接读取用户文件。

当前版本 `0.1.0`。通过 `inject = ['workbench']` 依赖同一 DSH 进程内已加载且提供 `workbench` 服务（`ctx.workbench.assets`）的 `@local/dsh-workbench`；未加载该 Host 时本包不会登记任何资源。R2b 已验证环境（2026-12-28）为 macOS arm64、DSH `0.4.0-rc.1`、Node `v24.14.1`；这不是跨平台或跨版本兼容承诺，详见 [兼容性说明](../../docs/compatibility.md)。

## 在共享案台中的能力

- **常驻右栏、联动双窗与索引聚焦（M6h）**：成果始终显示在同一共享案台画布；批注态点选元素或拖选文字并保存后，批注常驻右侧批注栏，不再收进默认收起的抽屉。超过 4 条时右栏显示编号索引：默认「联动双窗」保留全部完整卡片并让右栏独立滚动，可切换「索引聚焦」只看当前一张；点索引、点卡片或点成果内锚点会同步定位卡片、连线与锚点高亮。当前卡片具备整卡底色、外环、外发光与左侧内条，当前连线加粗着色，其余可见线低对比，冻结线弱化；任一端不可见时该线隐藏、滚回重现。1024/900/768 且右栏舞台宽度小于 520px 时成果在上、批注栏在下（栏高为舞台高度 42%，180–380px），连线沿批注栏左侧 4px 总线进入，不穿过栏内文字；560 宽按宿主全屏右栏边界验收。存在批注时成果 iframe 向右栏让出空间，不覆盖正文。
- **统一成果/修订上下文**：批注壳地址由共享案台当前已显示成果的地址推导（同一成果 ID、同一 `rev`、同一入口）；成果自动重载、外部写入和撤销后的修订切换都由共享案台驱动。
- **单一状态归属**：评审快照按 `sessionId + artifactId` 保存在共享案台客户端；本包只渲染抽屉里的批注列表，外壳在后台握手但默认 `display:none`，展开不是条件替换画布。收起/展开抽屉或同页壳重载恢复同一修订上的批注草稿、批次、回执与写回状态；旧壳回声不能把已应用状态覆盖回 `ready`。**完整退出 DSH 后不恢复评审草稿、批次或回执**；写回凭据由共享案台 Host 持久化，跨完整重启保留。
- **宿主主题、原位批注与显式入框（M6g 基线）**：批注界面跟随宿主 `body[data-ds-dark-theme]` 同步明暗主题。在成果的真实 DOM 上点击元素、拖选文字并填写批注；勾选决定哪些草稿进入下一批。底部页脚唯一主操作「添加到对话 / 更新到对话 / 已冻结」把批次作为自然语言追加到主窗输入框，保留已有草稿、不自动发送；`inserted` 仍可改/删/调整纳入，修改后按钮显式变为「更新到对话」，只替换原批次范围；输入框里的批次被用户手动改动后整批与批注冻结只读，不再覆盖用户文字。可见消息只含编号目标、用户批注与改动意图，批次/回执细节在隐藏协议中；手动发送后从真实聊天回合按可见序号映射回执，再「确认解决」或「重新打开」。普通回答、其他批次或未知编号不会生成回执。
- **逐条写回与撤销（M6a）**：只经共享案台的写回路由修改当前成果入口 HTML；按 `oldText→newText` 精确替换，由用户对带改稿建议的批注逐条点「应用此建议」触发，不自动改稿。旧 `baseRevision` 由服务端拒绝并显示冲突；撤销只针对最近一次成功写回。
- **状态边界**：写回只改入口 HTML，不改引用资源；不提供跨会话/多成果的评审草稿持久化或写回历史，也不在本轮范围内。

## 同源资源契约

`index.js` 在 Host 启动时只把包内固定三个文件通过 `ctx.workbench.assets.register(name, absPath, owner)` 登记到 `dsh-workbench` 提供的服务；登记失败（重名、非法名称/扩展名、路径校验失败）会回滚本插件已登记的条目并抛出，卸载时只按 owner 撤销自己登记的项且保持幂等。`@local/dsh-workbench` 的 `M2Server` 只接受服务注册表中的安全文件名与 `.html` / `.css` / `.js` 扩展名，每次请求重新做 realpath 边界校验；批注资源经成果的 capability 路径提供，继承只接受 `GET` / `HEAD`、按成果 Host 隔离和严格 CSP。这个注册表是受信插件的进程内边界，不是给任意页面或外部工具的公开文件接口。

**R3-M1（2026-12-28）兼容说明：** 新 Host 优先读取 `ctx.workbench.assets`；旧版评审包写入的 `globalThis[Symbol.for('dsh-workbench.extraShellAssets.v1')]` 仅作为限期兼容回退，删除任务见 [R3-M1 证据与删除任务](../../docs/evidence/r3-m1/README.md)。新评审包必须搭配提供 `workbench` 服务的新 Host；反向降级（新评审包 + 旧 Host）会因依赖缺失而不登记。

## 安装与启用

生产包由 DSH desktop profile 以本地 `link:` 依赖加载。当前**不发布 npm，也不支持 npm/tarball 对外分发**；`npm pack` 仅作为内部烟测。**必须同时启用同仓的 `@local/dsh-workbench`（提供唯一客户端）与本包（提供三份同源批注资源），并让两者在同一个 DSH 进程中加载。** 在 profile 的 `package.json` 中加入（路径换成实际仓库位置）：

```json
{
  "dependencies": {
    "@local/dsh-workbench": "link:/absolute/path/to/dsh-side-workbench/packages/dsh-workbench",
    "@local/dsh-review-workbench": "link:/absolute/path/to/dsh-side-workbench/packages/dsh-review-workbench"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@local/dsh-workbench",
        "@local/dsh-review-workbench"
      ]
    }
  }
}
```

保留 `bundles` 中已有的其他条目。**先在 profile 的 `pnpm-workspace.yaml` 固定 `storeDir`，值与 `node_modules/.modules.yaml` 记录的 store 一致**，再用与 `.modules.yaml` 中 `packageManager` **一致**的 pnpm 版本更新依赖：

```bash
pnpm --dir "$HOME/.dsh/profiles/desktop" install --ignore-scripts --prefer-offline
```

若在离线 store 有缺口时还需更窄的版本管理，按本仓根 README 的 pnpm 约束操作。安装前可运行只读检查 `npm run check:profile` 核对依赖/bundles/链接/store 与批注资源；它不写 profile。安装后必须完全退出并重开 DSH，插件才会重新加载；只刷新页面不能验证新的 Host 资源登记。开发前请按本仓回滚记录备份 profile。若宿主进程没有加载 `dsh-workbench` 或其版本不提供 `workbench` 服务，本包因 `inject = ['workbench']` 不会加载，批注壳资源会返回 404，不会回退成任意文件读取。旧版评审包 + 新 Host 的过渡期由 Host 的限期旧符号回退保证可用；两侧包应同版本安装并一起升级。

## 使用

1. 在同一 DSH 会话的共享案台呈报一份 HTML 成果，右栏只会出现一个「共享案台」页签；成果与常驻批注栏/页脚同屏。
2. 在案台工具切到「批注」，直接拖选文字或点选元素，在画布内就地填写并保存；可继续添加。批注常驻右侧批注栏；超过 4 条时用栏顶编号索引与「联动双窗 / 索引聚焦」切换，点索引或成果内锚点会同步定位。
3. 核对批注纳入状态，点页脚「添加到对话」。只向真实主窗输入框追加自然语言批次，不自动发送；在主窗核对文字后自行发送。若继续编辑了尚未发送的批注，底部主按钮显式变为「更新到对话」，点它只更新输入框原批次；若直接手动编辑了输入框中的批次，再点更新会被宿主识别为手动改动并冻结整批。
4. 等待真实模型回合，在对应批注卡查看 AI 回应；逐条「确认解决」「重新打开」，或对带 `change` 的批注「应用此建议」并由共享案台提示写回/冲突/可撤销状态。

## 构建

`src/protocol.mjs`、`src/review-shell-core.js`、`src/view.js`、`src/view.css` 是批注抽屉壳的源文件；根目录 `review-assets/` 是提交到仓库的生成产物。客户端源文件与批注状态、画布选区、抽屉开关均在 `@local/dsh-workbench`。修改本包源文件后执行：

```bash
npm run build --workspace=@local/dsh-review-workbench
```

`src/build.mjs` 的 `renderReviewOutputs()` 只返回 `{ assets }`，不生成客户端 bundle；包级测试会核对提交的三份资源与当前源文件完全一致，并确认 `client.js` / `src/client-core.js` 已移除、manifest 不再导出客户端。

## 验证

```bash
npm run verify:m5e                               # 仓库根：运行本包测试（历史入口名保留）
npm run verify:m6h                               # 仓库根：运行当前共享案台结构性门禁（600 项）
npm test                                         # 根门禁：共享案台全部离线门禁 + 本包
```

包级测试不依赖 DSH、浏览器或模型，当前为 **47 项**，覆盖协议、Host 固定资源登记/卸载/重名回滚、同源 M2 服务的 MIME/HEAD/CSP 与路径逃逸拒绝，`replyCount`/`repliedAt` 同步白名单，以及 `review-assets/` 构建一致性。`packages/dsh-workbench/verify-m6h.mjs` 是**结构性/源码内省门禁**：它检查唯一画布、两态批注、常驻右栏、联动双窗/索引聚焦、选中态与连线层级、1024/900/768 堆叠、入框更新/手动冻结、单一状态归属与成果/修订上下文的相关源码/产物契约，不启动真实浏览器；真实 DSH + headless Chrome 的交互验证由 `npm run verify:m6h:live`（19 项）与 `node docs/evidence/m6h-anchor-stack/verify-live.mjs`（10 项）提供，均不在默认 `npm test` 内。`verify:m6g` 现已指向真实的 `verify-m6g.mjs`（239 项，已纳入默认门禁）；`verify:m6f` / `verify:m6e` 仍指向 `verify-m6h.mjs`，`verify:m6b` 运行 `verify-m6d.mjs`。R3-2 的英文快照门禁为 `verify-r3m2-i18n.mjs`（162 项）。

M6h（WI-398 范围）的实现、隔离真机 19/19 与回归证据见 [M6h 验收记录](../../docs/m6h-acceptance-report.md)；4 条以内锚点落位/避让/滚动补偿已由 WI-401 补齐（隔离真机 10/10，见 [锚点栈真机验收](../../docs/evidence/m6h-anchor-stack/README.md)），右栏新批注输入与写给 AI 的自然文本未开工。M6g 的主题与批注生命周期基线、隔离真机 13/13 见 [M6g 验收报告](../../docs/m6g-acceptance-report.md)；M6c 的隔离真机 12/12 与当前桌面重启观察作为历史记录保留在 [M6c 验收记录](../../docs/m6c-acceptance-report.md)，M6b 亦保留为历史。历史 M5e 生产接线与 M6a 写回记录保留在仓库 `docs/` 中作为背景，不再代表当前客户端入口。

## 故障排查

- **右栏出现“评审工作台”、底部旧批注 dock 或两个页签**：这是旧客户端进程产物仍在运行的迹象。确认 profile 中的本包与 `@local/dsh-workbench` 已指向当前版本（无旧 `client.js` / `dsh.client`），然后**完整退出并重开 DSH**；仅刷新页面不能替换 Host 进程内旧客户端。不要通过重新创建旧评审页签来“修复”。
- **右栏没有「共享案台」或没有常驻批注栏/页脚，或选区条没有「批注」**：确认 profile 的 `dependencies` 与 `bundles` 都包含 `@local/dsh-workbench`；只加载资源包不足以提供客户端。新版不再有旧 dock「打开批注」或旧的收起式批注抽屉。
- **批注栏显示 Not found / 批注页 404**：先完整退出并重开 DSH（仅刷新不会重新登记 Host 资源），然后运行 `npm run check:profile`。它会核对 profile 的 `dependencies`、`dsh.profile.bundles`、`node_modules` 链接、三份 `review-assets/` 与 pnpm store；若最近一次插件操作是 `failed + changed`，或 `/health` 的 `reviewAssets.available` 为 `false`，按 [批注分栏 Not found 事故](../../docs/evidence/notfound-incident/README.md) 恢复 profile 后再次完整重启。同时确认同进程的 `dsh-workbench` 提供 `ctx.workbench.assets`（新版评审包用 `inject = ['workbench']` 依赖它），且包内三个 `review-assets/` 文件存在。若是旧版评审包 + 新 Host，确认 Host 仍保留限期旧符号回退；不要放宽静态目录权限。
- **提交后没有回执**：看主窗批次消息之后的助手回合；模型报错、普通回答或 JSON 中 `noteId` 不匹配时不会标记已回复。
- **整页重载/完整重启后草稿丢失**：同一页面内收起/展开抽屉与壳重载由共享案台客户端缓存恢复；完整退出 DSH 不保留评审草稿、批次或回执，见上方状态边界。

## License

[MIT](LICENSE)
