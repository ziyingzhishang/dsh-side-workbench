# @local/workbench-core · 共享案台纯状态核心

`@local/workbench-core@0.1.0` 是共享案台的纯状态库：会话 store、成果/修订、target、回执、引用清洗与 M2 记录校验。它不依赖 DSH、DOM 或 `node:fs`，可被 Host、离线测试或构建工具直接导入。

## 职责与内容

- `store.js` / `citation.js` / `prompt.js` / `receipt.js` / `revision.js` / `errors.js`：会话与修订状态、回执/引用、动态提示和错误码。
- `m2.js`：M2 会话、成果、历史与版本元数据、target 的创建/校验，以及稳定的公开投影。
- `index.js`：包的唯一公开入口，重导出上述模块。

## 使用关系

- 本包是状态契约的**权威源**；`@local/dsh-workbench` 在 `vendor/workbench-core/` 保留逐文件副本用于随包加载，不声明跨包依赖。修改核心后需同步 vendor 副本，`node packages/dsh-workbench/verify-m1-core.mjs` 会逐文件核对。
- `@local/workbench-core` 以 `private: true` 留在仓库内，**不发布 npm、不支持 tarball 对外分发**；`npm pack` 仅作为内部烟测。实际交付由 DSH desktop profile 以 `link:` 加载 `@local/dsh-workbench`，无需单独 link 本包。
- 运行时 v1/v2 存储开关由 `@local/dsh-workbench` 决定，本包不读写磁盘，也不单独决定持久化布局。

## 验证

在仓库根运行：

```bash
npm test                                  # 根默认离线门禁
node packages/dsh-workbench/verify-m1-core.mjs  # 核心断言 + vendor 同步守卫
npm pack --dry-run --workspace=@local/workbench-core
```

本包没有独立测试脚本；状态与校验行为由 `@local/dsh-workbench` 的离线门禁与 R2b 套件覆盖。当前门禁与已知限制见 [仓库根 README](../../README.md) 与 [兼容性说明](../../docs/compatibility.md)。

## License

[MIT](LICENSE)
