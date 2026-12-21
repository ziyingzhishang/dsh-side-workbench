# Changelog

## 0.1.0-probe2 — 2026-12-21 — M1 探针 2（真机通过）

- 真机通过：用户 2026-12-21 23:25 CST 回复「探针2通过」，确认 DSH 正式页面标签中同源外框的标注与逐行描边；判读与复核步骤见 [docs/m1-probe2.md](docs/m1-probe2.md)。
- `@local/dsh-workbench` 增加第二个正式 `sidebarRightTabs` 页面 kind 与引导入口「探针 2 · 同源外框」；探针 1 保留。
- Host 增加 `POST /api/dsh-workbench/probe2/open`：懒启动随机端口 + 一次性 token 的临时本机服务；只服务固定外框 / 夹具文件。
- 外框与成果真实同源：元素按“唯一 id 优先、否则 nth-of-type 路径”定位，文字用原生选区 + `Range.getClientRects()` 逐行描边；描边仅在外框 overlay 上，不注入成果、不放松成果的严格 `meta CSP`；另有暂停模式让成果自己的按钮恢复工作。
- 新增真实 headless Chrome 离线验证（真实鼠标点击 / 拖选、未改写审计、380px 重排）共 65 项全绿；证据截图在 `docs/evidence/`。
- `@local/html-live-preview` 零行为修改。探针 2 复用已有 profile `link:`，未新增 profile 变更。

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
