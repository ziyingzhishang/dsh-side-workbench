# Changelog

## 0.1.0-probe1 — 2026-12-21 — M1 探针 1（真机通过）

- 新增 `@local/dsh-workbench` workspace；只注册一个正式 `sidebarRightTabs` 页面标签与引导入口，用于验证 DSH 完整重启后布局是否恢复。
- 现有 `@local/html-live-preview` 行为不变。
- 真机通过：用户 2026-12-21 17:21 CST 确认两步重启后旧标签自动恢复、界面判为「已恢复」。判读方式见 [docs/m1-probe1.md](docs/m1-probe1.md)。

## 1.0.0 — 2026-12-21 — M0 独立仓基线

- 将既有 `@local/html-live-preview` 插件按文件原样迁入独立仓库；预览行为、包名、URL 形态均未改变。
- 增加根仓库 workspaces、MIT 许可证、README 与 M0 证据文档。
- 增加 `npm test` 入口；在 Host 验证中逐字锁定 `frame-ancestors` 策略，并补上 `nosniff` / `no-referrer` 回归断言。
- DSH desktop profile 的本地链接改指向新仓；记录切换前状态与可回滚路径。

M0 不增加工作台页面、AI 工具、自动更新或元素指认。M1 的范围与停止条件见 [docs/scope-m0-m1.md](docs/scope-m0-m1.md)。
