# @local/dsh-review-workbench · 共享案台评审工作台

在 DSH 的单窗界面里，对当前共享成果逐条批注、按批提交、接收 AI 回执并确认或重新打开批注。它是 M5d 隔离原型的生产包：右栏承载评审页，主窗仍承载会话与真实输入区；不另起窗口、不另起服务。写回只针对用户逐条确认的入口 HTML 精确改动，不自动改稿、不修改引用资源。

当前版本 `0.1.0`，依赖同一 DSH 进程内已加载的 `@local/dsh-workbench`。已验证环境为 macOS、DSH Desktop `0.4.0-alpha.1`、Node.js 24。

## 能力与边界

- **右栏评审页**：通过 `sidebarRightTabs` 注册「评审工作台」页签，在 `conversation.input.dock` 注册批次条。会话切换时按 `sessionId` 隔离；客户端轮询 `/api/dsh-workbench/m2/state?session=…`，跟随当前成果及其修订。
- **原位批注**：启用批注模式后，在当前成果的真实 DOM 上点击元素；保存后生成带目标路径与可读标签的草稿。勾选决定哪些草稿进入下一批，未勾选的不会发送。
- **经真实输入区提交**：点击「提交本批」后，评审壳把批次消息交给生产客户端，再调用 DSH 公开的 `inputActions.setDraft` 与 `submit`。消息带 `[[M5D_BATCH …]]` 唯一标记，客户端从真实聊天 DOM 识别用户消息与助手回合，再将状态同步到评审页。
- **回执映射**：优先解析助手回复中的 JSON 代码块：

  ```json
  {"batchId":"b-1","items":[{"noteId":"n-1-1","reply":"回应或改动说明","needsConfirmation":true}]}
  ```

  只接受当前批次与当前批注的 `noteId`；省略 `batchId` 时，`noteId` 必须全部属于本批。没有 JSON 时兼容逐行 `[NOTE:n-1-1] 回应`。普通回答、其他批次或未知编号不会生成回执卡；真实模型请求失败会显示错误态，不伪造回执。
- **确认与重新打开**：「确认解决」把批注切到 `resolved` 并同步批次条；「重新打开」回到待确认并保留 AI 回应。只有仍为草稿的批注会进入待发送集合。
- **精确写回与撤销（M6a）**：插件不注册任意文件写工具，只经 `@local/dsh-workbench` 的 `writeback/apply` / `writeback/undo` 路由写回当前成果的入口 HTML。写回按 `oldText→newText` 精确替换，逐条由用户点「应用此建议」触发，不自动应用、不调用 AI；撤销只针对最近一次成功写回，凭据跨完整重启持久化。成果已变化时服务端拒绝写回，UI 显示冲突但不提供自动重试。同批仍 `ready` 但 `baseRevision` 落后于当前修订的建议会提示「此建议基于旧修订」；提示不改状态、不替代服务端 CAS，撤销使修订回退后自动消失。
- **状态边界**：批注与回执保存在当前页面的会话内存和父端缓存中；评审壳整帧重载后可由父端缓存恢复，完整退出 DSH 后不会恢复评审草稿、批次或回执。写回凭据（最近一次 applied/undone 状态与修订）由 `@local/dsh-workbench` 的 Host 持久化，跨完整重启保留；跨会话/多成果的写回历史与批注持久化不在本包范围。

## 同源资源契约

评审壳需要读取成果 iframe 的真实 DOM，因此必须与成果同源。`index.js` 在 Host 启动时只把包内固定三个文件登记到 `dsh-workbench` 的进程级 `extraShellAssets` 注册表：`review.html`、`review.css`、`review-shell.js`；卸载时只清理自己登记的项，不注册额外工具或路由。

`@local/dsh-workbench` 的 `M2Server` 仅接受注册表中的安全文件名与 `.html` / `.css` / `.js` 扩展名，每次请求重新做 realpath 边界校验。评审页仍经成果的 capability 路径提供，继承只接受 `GET` / `HEAD`、按成果 Host 隔离和严格 CSP。这个注册表是受信插件的进程内边界，不是给任意页面或外部工具的公开文件接口。

## 安装与启用

生产包由 DSH desktop profile 以本地 `link:` 依赖加载。**必须同时启用同仓的 `@local/dsh-workbench`，并让两者在同一个 DSH 进程中加载。** 在 profile 的 `package.json` 中加入（路径换成实际仓库位置）：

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

若在离线 store 有缺口时还需更窄的版本管理，按本仓根 README 的 pnpm 约束操作。安装后必须完全退出并重开 DSH，插件才会重新加载；只刷新页面不能验证新的 Host 资源登记。开发前请按本仓回滚记录备份 profile。若宿主进程没有加载 `dsh-workbench` 或其版本不支持 `extraShellAssets`，评审壳资源会返回 404，不会回退成任意文件读取。

## 使用

1. 在同一 DSH 会话的共享案台呈报一份 HTML 成果，确认右栏显示当前成果与修订短码。
2. 打开右栏「评审工作台」，启用批注模式，点击成果中的目标元素并填写批注；按同一画面中的提示保存草稿。
3. 在评审页左下的批次条核对纳入的条数，点击「提交本批」。提交由真实输入区发出，可在主窗聊天记录核对 `[[M5D_BATCH …]]` 消息。
4. 等待真实模型回合。成功时在对应批注卡查看 AI 回应；失败时按界面显示的错误处理，不会出现假回执。
5. 逐条「确认解决」或在同一张卡「重新打开」。确认和重开都会同步批次条，AI 回应保留。

## 构建

`src/client-core.js`、`src/protocol.mjs`、`src/review-shell-core.js`、`src/view.js`、`src/view.css` 是源文件；根目录的 `client.js` 与 `review-assets/` 是提交到仓库的生成产物。修改源文件后执行：

```bash
npm run build --workspace=@local/dsh-review-workbench
```

`src/build.mjs` 也导出只计算不写盘的 `renderReviewOutputs()`，包级测试会核对提交产物与当前源文件完全一致，避免源文件与真机加载产物漂移。

## 验证

```bash
npm test --workspace=@local/dsh-review-workbench   # 包级 14 项，约 1 秒内
npm run verify:m5e                                 # 仓库根的同义入口
npm test                                           # 根门禁：既有预览/工作台 + 本包
```

包级测试不依赖 DSH、浏览器或模型，覆盖：

- 协议：批次消息内容与完整批次号隔离、JSON 候选提取、批次/批注归属、重复项、兜底逐行格式与拒绝伪回执；
- Host：固定资源登记/卸载、`ctx.on('dispose')` 兼容、经 `M2Server` 同源提供资源时的 MIME/CSP/HEAD、错误 Host、未登记名称、路径穿越及 realpath 逃逸拒绝；
- 构建：`client.js` 与 `review-assets/` 全部与当前源文件一致。

真实桌面接线及跨帧验证见 [M5e 生产接线报告](../../docs/m5e-production-wiring-report.md)；当前桌面 GUI 的真实模型回执、确认与重开见 [M5e 真机复验](../../docs/m5e-real-gui-verification.md)。M6a 的隔离真实模型复验（真实回执 → 写回 → 冲突 → 撤销 → 重启，35/35）见 [M6a 验收记录](../../docs/m6a-acceptance-report.md)。真机验收脚本和截图在 [`docs/evidence/m5e`](../../docs/evidence/m5e) 与 [`docs/evidence/m5e-real-gui`](../../docs/evidence/m5e-real-gui)，脚本不是包级测试的依赖。

## 故障排查

- **右栏没有评审页签或批次条**：确认 profile 的 `dependencies` 与 `bundles` 都包含本包，重开 DSH 后查看 Host 日志；仅对本包执行 `npm test` 不能证明桌面已加载。
- **评审页 404**：先确认同进程的 `dsh-workbench` 已加载且包含 `extraShellAssets` 支持；再确认包内 `review-assets/` 的三个文件存在。不要用放宽静态目录权限来绕过。
- **提交后没有回执**：看主窗批次消息之后的助手回合。模型报错、只有普通回答或 JSON 中 `noteId` 不匹配时，本包不会标记为已回复；这属于模型输出/请求状态，不是本地映射成功。
- **整页重载后状态丢失**：本包只保证评审壳整帧重载时由父端缓存恢复；完整重启 DSH 不保留，见上方状态边界。

## License

[MIT](../../LICENSE)
