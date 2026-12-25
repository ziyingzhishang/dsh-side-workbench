# @local/dsh-review-workbench · 共享案台批注资源包

M6c 起，批注完全并入 `@local/dsh-workbench` 的唯一共享案台画布，不再是独立评审产品，也不再有底部 dock 或「阅看 ↔ 批注」模式：选区条直接提供「批注」，批注列表只在默认收起的右栏抽屉中显示。**DSH 客户端入口、顶部抽屉开关、画布选区与评审状态全部归 `@local/dsh-workbench` 的 `client-m2.js`**；本包不再导出 `./client`，也不带 `dsh.client` 或 `client.js`。

本包保留的唯一职责，是作为 Host 资源插件把三份固定的同源批注壳文件登记到共享案台的 `extraShellAssets`：`review.html`、`review.css`、`review-shell.js`。批注壳需要读取成果 iframe 的真实 DOM，因此必须与成果同源；本包不注册工具、页签或路由，不另起窗口或服务，也不直接读取用户文件。

当前版本 `0.1.0`。依赖同一 DSH 进程内已加载且提供 `extraShellAssets` 的 `@local/dsh-workbench`。已验证环境为 macOS、DSH Desktop、Node.js 24。

## 在共享案台中的能力

- **单一画布与默认收起的批注抽屉**：成果始终显示在同一共享案台画布；在案台工具中选择元素或文字后，选区条同时提供「带入下一句」与「批注」，批注编辑器贴着画布内联打开。顶部「批注 N」展开或收起右栏抽屉；保存新批注后自动展开，收起后列表仍在，点成果上的编号标记可重新展开并定位。
- **统一成果/修订上下文**：批注壳地址由共享案台当前已显示成果的地址推导（同一成果 ID、同一 `rev`、同一入口）；成果自动重载、外部写入和撤销后的修订切换都由共享案台驱动。
- **单一状态归属**：评审快照按 `sessionId + artifactId` 保存在共享案台客户端；本包只渲染抽屉里的批注列表，外壳在后台握手但默认 `display:none`，展开不是条件替换画布。收起/展开抽屉或同页壳重载恢复同一修订上的批注草稿、批次、回执与写回状态；旧壳回声不能把已应用状态覆盖回 `ready`。**完整退出 DSH 后不恢复评审草稿、批次或回执**；写回凭据由共享案台 Host 持久化，跨完整重启保留。
- **原位批注与真实提交**：在成果的真实 DOM 上点击元素并填写批注；勾选决定哪些草稿进入下一批。提交经 DSH 公开的输入区动作发出 `[[M5D_BATCH …]]` 消息，从真实聊天回合映射 `noteId` 回执，再「确认解决」或「重新打开」。普通回答、其他批次或未知编号不会生成回执。
- **逐条写回与撤销（M6a）**：只经共享案台的写回路由修改当前成果入口 HTML；按 `oldText→newText` 精确替换，由用户对带改稿建议的批注逐条点「应用此建议」触发，不自动改稿。旧 `baseRevision` 由服务端拒绝并显示冲突；撤销只针对最近一次成功写回。
- **状态边界**：写回只改入口 HTML，不改引用资源；不提供跨会话/多成果的评审草稿持久化或写回历史，也不在本轮范围内。

## 同源资源契约

`index.js` 在 Host 启动时只把包内固定三个文件登记到 `dsh-workbench` 的进程级 `extraShellAssets` 注册表；卸载时只清理自己登记的项并保持幂等。`@local/dsh-workbench` 的 `M2Server` 仅接受注册表中的安全文件名与 `.html` / `.css` / `.js` 扩展名，每次请求重新做 realpath 边界校验；批注资源经成果的 capability 路径提供，继承只接受 `GET` / `HEAD`、按成果 Host 隔离和严格 CSP。这个注册表是受信插件的进程内边界，不是给任意页面或外部工具的公开文件接口。

## 安装与启用

生产包由 DSH desktop profile 以本地 `link:` 依赖加载。**必须同时启用同仓的 `@local/dsh-workbench`（提供唯一客户端）与本包（提供三份同源批注资源），并让两者在同一个 DSH 进程中加载。** 在 profile 的 `package.json` 中加入（路径换成实际仓库位置）：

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

保留 `bundles` 中已有的其他条目。用与 profile 的 `.modules.yaml` 中 `packageManager` **一致**的 pnpm 版本更新依赖：

```bash
pnpm --dir "$HOME/.dsh/profiles/desktop" install --ignore-scripts --prefer-offline
```

若在离线 store 有缺口时还需更窄的版本管理，按本仓根 README 的 pnpm 约束操作。安装后必须完全退出并重开 DSH，插件才会重新加载；只刷新页面不能验证新的 Host 资源登记。开发前请按本仓回滚记录备份 profile。若宿主进程没有加载 `dsh-workbench` 或其版本不支持 `extraShellAssets`，批注壳资源会返回 404，不会回退成任意文件读取。

## 使用

1. 在同一 DSH 会话的共享案台呈报一份 HTML 成果，右栏只会出现一个「共享案台」页签；新版没有底部批注入口，批注抽屉默认收起。
2. 在案台工具中选择元素或文字，点击成果目标；选区条同时显示「带入下一句」与「批注」。点「批注」在画布内填写并保存，右栏抽屉自动展开并显示同编号的草稿卡，画布上出现对应编号标记；点顶部「批注 N」可收起或再次展开。
3. 在批次条核对纳入条数，点击「提交本批」。提交由真实输入区发出，可在主窗聊天记录核对 `[[M5D_BATCH …]]` 消息。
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
npm run verify:m6b                               # 仓库根：运行共享案台 M6c 47 项离线验证（兼容入口名）
npm test                                         # 根门禁：既有预览/工作台 + 本包
```

包级测试不依赖 DSH、浏览器或模型，覆盖协议、Host 固定资源登记/卸载、同源 M2 服务的 MIME/HEAD/CSP 与路径逃逸拒绝，以及 `review-assets/` 构建一致性。共享案台集成（唯一画布、默认收起抽屉、共享选区「批注」、编号标记/定位、单一状态归属与成果/修订上下文）由 `packages/dsh-workbench/verify-m6b.mjs` 验证。

M6c 的实现、隔离真机 12/12、当前桌面完整重启观察与回归证据见 [M6c 验收记录](../../docs/m6c-acceptance-report.md)；M6b 作为历史记录保留。历史 M5e 生产接线与 M6a 写回记录保留在仓库 `docs/` 中作为背景，不再代表当前客户端入口。

## 故障排查

- **右栏出现“评审工作台”、底部旧批注 dock 或两个页签**：这是旧客户端进程产物仍在运行的迹象。确认 profile 中的本包与 `@local/dsh-workbench` 已指向当前版本（无旧 `client.js` / `dsh.client`），然后**完整退出并重开 DSH**；仅刷新页面不能替换 Host 进程内旧客户端。不要通过重新创建旧评审页签来“修复”。
- **右栏没有「共享案台」、顶部无「批注 N」，或选区条没有「批注」**：确认 profile 的 `dependencies` 与 `bundles` 都包含 `@local/dsh-workbench`；只加载资源包不足以提供客户端。新版不再有旧 dock「打开批注」。
- **批注页 404**：确认同进程的 `dsh-workbench` 已加载且包含 `extraShellAssets` 支持，再确认包内 `review-assets/` 的三个文件存在。不要放宽静态目录权限。
- **提交后没有回执**：看主窗批次消息之后的助手回合；模型报错、普通回答或 JSON 中 `noteId` 不匹配时不会标记已回复。
- **整页重载/完整重启后草稿丢失**：同一页面内收起/展开抽屉与壳重载由共享案台客户端缓存恢复；完整退出 DSH 不保留评审草稿、批次或回执，见上方状态边界。

## License

[MIT](../../LICENSE)
