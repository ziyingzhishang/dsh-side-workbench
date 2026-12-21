# Changelog

## 1.0.0 — 2026-12-21 — M0 独立仓基线

- 将既有 `@local/html-live-preview` 插件按文件原样迁入独立仓库；预览行为、包名、URL 形态均未改变。
- 增加根仓库 workspaces、MIT 许可证、README 与 M0 证据文档。
- 增加 `npm test` 入口；在 Host 验证中逐字锁定 `frame-ancestors` 策略，并补上 `nosniff` / `no-referrer` 回归断言。
- DSH desktop profile 的本地链接改指向新仓；记录切换前状态与可回滚路径。

M0 不增加工作台页面、AI 工具、自动更新或元素指认。M1 的范围与停止条件见 [docs/scope-m0-m1.md](docs/scope-m0-m1.md)。
