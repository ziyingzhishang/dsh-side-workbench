# R1-5 包闭包（REL-02 / REL-03 / CMP-04 / REL-07）

## 结论

- `@local/workbench-core` 的 `files` 已补齐缺失的 `m2.js`，其自身 tarball 在干净目录独立导入成功（35 项导出）。
- `@local/dsh-workbench` 采用 **vendor 内嵌** 方案：把 `workbench-core` 的 8 个模块副本内嵌进 `vendor/workbench-core/`，跨包相对导入（`../workbench-core/index.js`、`../../workbench-core/index.js`）改为 `./vendor/workbench-core/index.js`，**不声明跨包 `dependencies`**。其 tarball 在干净目录独立导入成功（6 项导出），且 tarball 内无跨包相对导入。
- `@local/dsh-review-workbench` tarball 独立导入成功（3 项导出），作为回归对照。
- 三个组合包（`workbench-core` / `dsh-workbench` / `dsh-review-workbench`）均声明 `engines.node` 与 `engines.dsh`；运行时未直接 import 官方 `@deepseek-ai/*` 包，故不声明官方运行时包 peer（审计 REL-07 第 446 行明确「当前不导入则不需要为此添加无意义 peer」）。

## vendor 内嵌方案（而非 `dependencies` 方案）

审计 REL-03 给出两条修复路径（`04-release-quality.md:295-296`）：
1. 改为标准包依赖（`dependencies: { "@local/workbench-core": "^0.1.0" }` + 包名解析）。
2. 把 `workbench-core` 作为 `dsh-workbench` 的公开导出并走包名解析。

实际采用 **vendor 内嵌**（与审计两条建议略有出入，但满足同一验收目标「打包产物脱离仓库可独立导入」且不引入跨包依赖/registry 顺序问题）：

| 项目 | 内容 |
| --- | --- |
| 内嵌位置 | `packages/dsh-workbench/vendor/workbench-core/`（8 文件：citation/errors/index/m2/prompt/receipt/revision/store.js） |
| 同步机制 | `verify-m1-core.mjs` 内置 vendor==权威源码逐文件一致性守卫，防 vendoring 漂移 |
| 跨包依赖 | 无（`dsh-workbench/package.json` 无 `dependencies`/`peerDependencies`） |
| 入口导入 | `index.js` / `lib/*.js` 用 `./vendor/workbench-core/index.js` 相对路径，tarball 内可解析 |

注意：CHANGELOG 旧稿一度误写为「显式声明 dependencies + 改为 `@local/workbench-core`」，已更正为 vendor 方案（见 `CHANGELOG.md` 0.1.0-r1「包闭包」条）。README 安装节「及其依赖 @local/workbench-core」也已更正为「vendor 内嵌、无需单独 link」。

## 验证命令与结果

完整日志见同目录 [`tarball-import.log`](tarball-import.log)，核心结论：

```text
workbench-core        import('.../package/index.js') → IMPORT_OK exports=35（含 m2.js）
dsh-workbench         import('.../package/index.js') → IMPORT_OK exports=6（vendor 8 文件，无跨包相对导入）
dsh-review-workbench  import('.../package/index.js') → IMPORT_OK exports=3
```

退出码均为 0。`dsh-workbench` 的 `./client` 入口（`client-m2.js`）在 Node 下 `import()` 报 `window is not defined`，属**预期行为**：它是浏览器客户端模块，顶层使用 `window.__ModuleLoader__.load(...)`，只供打包器/浏览器消费，不构成包闭包缺陷。

## engines / peer

三包 `engines`（机器可读，可被安装器读取）：

```text
workbench-core        engines.node = "^24.22.3 || >=26.13.1"；engines.dsh = ">=0.4.0-rc.1 <0.5.0"
dsh-workbench         engines.node = "^24.22.3 || >=26.13.1"；engines.dsh = ">=0.4.0-rc.1 <0.5.0"
dsh-review-workbench  engines.node = "^24.22.3 || >=26.13.1"；engines.dsh = ">=0.4.0-rc.1 <0.5.0"
```

`peerDependencies` 未声明：运行时未 import 官方 `@deepseek-ai/*`，符合审计建议。
