# 兼容性与真机 smoke

## 已实测环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-21 |
| 系统 | macOS 27.3（本机） |
| DSH | 0.3.0-rc.4（`/Applications/DeepSeek Harness.app`，bundle 版本同号） |
| Node | v24.14.1 |
| npm | 11.14.1 |
| pnpm | 10.33.0 |
| 插件 | `@local/html-live-preview@1.0.0`（M0 保留原包名与版本） |

这不是跨版本兼容性承诺。DSH 是移动中的宿主，升级后先跑离线测试，再按下面清单在真机确认。

## 离线回归（每次改动后）

```bash
cd /Users/xudong/Documents/deepseek-harness/dsh-side-workbench
npm test
```

- **route**：假 Cordis `ctx`；每个 path 只注册一次、`POST/GET/HEAD` 分派、`requestBody=buffered`。
- **client**：假模块加载器、只提供 `inject` 声明服务的假 ctx；`documentPreviews` 注册、优先级、`slots` 注册、文案无 `undefined`。
- **host**：真实监听 localhost 的临时服务器。39417 被正在运行的 DSH 占用时会顺延，并显式断言 `stableOrigin=false`。检查主文档、相对 JSON、ESM MIME、无/错 token 拒绝、目录字面逃逸拒绝、`frame-ancestors` 金断言、`nosniff`、`no-referrer`。

离线绿色只说明这几条代码路径符合预期，**不能代替**真机 smoke，也不能证明 M1 的探针。

## 真机 smoke（M0 切换链接后，重启 DSH）

前置：M0 已把 profile 的 `@local/html-live-preview` link 指向本仓；DSH 已退出并重启（仅重载页面不等于 Host 重新加载插件）。详见 [m0-migration.md](m0-migration.md)。

- [ ] DSH 启动无插件加载失败；日志中没有从旧 `default-workspace/packages/html-live-preview` 取包。
- [ ] 在默认工作区打开 `hlp-selfcheck/index.html` 的预览。
- [ ] 正文是**独立 origin 的 HTML 预览**：顶部可见「独立 origin：localStorage / ES module / 相对资源可用」提示栏，不是内置的纯文本/受限沙箱视图。
- [ ] 页面自检显示六行「✅ 全部通过」；localStorage、relative fetch、ES module 等自检项都正常。
- [ ] 打开任意另一个 `.html` 仍能看到相同顶栏；没有新增空白、报错或手动刷新要求。
- [ ] 页内「在浏览器打开」仍指向 `http://127.0.0.1:<port>/m/...`，不在浏览器地址栏出现查询串 token。

用户只需确认看到的页面；终端测试不需要用户复述。若某行标红，请把该行文字贴回。

## 运行观察（只读）

```bash
lsof -nP -iTCP:39417 -sTCP:LISTEN   # 正常应看到 DSH 的 Preview 服务端口
curl -s http://127.0.0.1:39417/health # 若端口被偏好占用：{"ok":true,"port":39417,"mounts":...}
```

`/health` 不带 token 只返回端口和 mount 数量，不返回文件内容或 token；这是诊断用途。M0 不修安全发现，M1 的最小安全护槛要在实现中收紧并验证。

## 已知未覆盖（M0 明确不冒充已验）

- 页面标签跨 DSH 重启恢复；同源外框内元素选取；指认进入真实下一轮——这三条属于 M1 探针，M0 未实现。
- 跨重启稳定 origin：端口首次占用时 `stableOrigin=false`，localStorage 可能不保留；不以持久化为 M0 卖点。
- 符号链接真实路径逃逸、宽 CORS、进程级全局 token、旧 query token 兼容、iframe 无 sandbox：均为既有基线问题，M1 最小护槛 / M2 完整隔离的范围，不在 M0 偷改。
- Windows / Linux、其他 DSH 版本、其他 Node 版本：未测。
