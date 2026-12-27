# R0-3 / D1 隔离模型 PoC

**结论：20/20 项浏览器断言通过。** 产物与受信任壳保持独立 origin 时，元素/文字选区、远处锚点定位、滚动同步、批注登记、Host 所有权确认写回都能工作；产物读取受信任 DOM/全局、直接 POST 写回 API、伪造跨源消息、用 iframe 嵌套壳均被阻止。本目录是**独立 fixture，不是生产实现**；R0 未修改任何生产代码。

## 1. 运行

环境：macOS arm64、Node v24.14.1、Google Chrome 159.0.8154.113；视口 1440×1000。

```bash
node docs/evidence/remediation-r0/poc/d1-isolation/run-poc.mjs
```

脚本会自起本机回环服务（动态端口）、启动无头 Chrome、执行 20 项断言、写入 `result.json` 和 `d1-isolation.png`，随后关闭 Chrome 与服务。不需要安装依赖。Chrome 不在默认路径时用 `CHROME_BIN` 指向可执行文件。

**证据文件**

- [result.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/result.json>)：每项断言的实际观察值、服务端拒绝记录、Host 接受次数与写回结果。
- [run.txt](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/run.txt>)：最近一次运行的控制台输出。
- [d1-isolation.png](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/d1-isolation.png>)：三条批注、已写回状态与产物高亮的真实浏览器截图。

## 2. 信任域与 origin

同一回环端口、三个不同 hostname，浏览器因此视为三个 origin：

| origin | 角色 | 关键权限 |
| --- | --- | --- |
| `http://host.localhost:<port>` | 受信任 Host（模拟 DSH 外框） | 唯一拥有写回 API 与确认 UI；内嵌受信任壳 |
| `http://wb-poc.localhost:<port>` | 受信任评审壳 | 接收 Host 同步的批注状态；内嵌产物；只向产物发受限的 `highlight` / `scroll-to` |
| `http://a-wb-poc.localhost:<port>` | 不可信产物 | 运行自己的 HTML/CSS/ESM、localStorage、相对资源；内嵌桥只向壳发 `selection` / `scroll` |

三个 origin 各自携带随机 capability 路径；Host API 另外要求 `Origin` 精确等于 Host origin 与随机 `X-Host-Token`，只接受 Host 的真实用户点击产生的一次 POST。`frame-ancestors` 禁止壳被产物嵌套：

- Host：`frame-src <shell>; frame-ancestors 'none'`；
- 壳：`frame-src <artifact>; frame-ancestors <host>`；
- 产物：`frame-ancestors <shell> <host>; base-uri 'none'; object-src 'none'`。

这验证的是**“跨源 + 服务端/消息校验 + Host 所有权确认”**的组合，而不是把 CSP 当成唯一隔离手段。

## 3. 跨源桥协议（PoC 范围）

产物桥（`bridge.js`）只发送两种消息，均使用壳的精确 origin：

- `selection`：`kind`（`element` / `text`）、`selector`（最多 300 字符）、`tag`、`text`（最多 1000 字符）、`rect`、`scrollY`；
- `scroll`：`scrollY`。

壳只把 `text` 作为 `textContent` 显示，不解析 HTML。壳向产物只发送 `highlight`（受限批注列表：`id`、`number`、`selector`）与 `scroll-to`（`selector`）。壳没有写回按钮；写回必须由 Host 所有权的确认条承接。

Host 通道（`wb-poc-host`）在此 PoC 中用于 Host↔壳的同步与“请求写回”；壳只能发 `request-apply` 意图，Host 在收到后显示确认条，真实指针点击后才调用 `/api/apply`。产物伪造该 channel 的消息会在壳与 Host 两侧被丢弃并记录。

## 4. 断言与证据对照

| 组 | 断言 | 结果 |
| --- | --- | --- |
| 隔离事实 | T01 三个 origin 互异且 `ancestorOrigins` 正确；T02 CSP 嵌入边界；T03 产物 localStorage/相对 ESM/相对 JSON/CSS 可用 | 通过 |
| 读取边界 | T04 产物访问 `parent/top` 的 document、状态与 location 全部抛异常；T05 跨源 fetch 壳/Host 文档被 CORS 阻止；T17 即便泄露壳 URL 也无法在产物内嵌壳 | 通过 |
| 消息/API 边界 | T06 产物直接 POST Host API（含 `no-cors` 与 CORS preflight）被拒绝且 0 次写回；T07/T08/T15 伪造 Host 通道被壳与 Host 拒绝；T20 拒绝记录只来自产物 origin | 通过 |
| 正常流程 | T09 元素点选；T10 注入的选区 HTML 只成为文本；T11–T13 元素/文字/远处锚点三条批注进入 Host、壳与产物高亮；T14 滚动双向同步与壳内点定位 | 通过 |
| 写回所有权 | T16 壳只发 `request-apply`；Host 确认前 0 次写回；确认后接受 1 次，Host revision `rev-poc-1` → `rev-poc-2`，壳同步为已写回；真实 CDP 鼠标点击命中 Host 确认按钮 | 通过 |
| 纵深 | T18 产物 sandbox 为 `allow-scripts allow-same-origin`，受信任代码与桥未使用 `postMessage(..., '*')`；T19 截图为真实浏览器画面；T20 两侧安全日志非空且来源符合预期 | 通过 |

服务端最终计数：`hostApiAccepted = 1`，`writeback.count = 1`，`writeback.appliedNoteIds = ["n1"]`。完整观察值见 [result.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/result.json>)。本轮没有把恶意 HTML PoC 接入当前 DSH 实例，改用合成 fixture。

## 5. 对生产的意义与未验证项

**已证明可行**

- 同端口不同 hostname 足以在浏览器中形成跨源；受信任壳保留在独立 origin，产物保持自己的真实 origin 与 ESM/localStorage 能力。
- 跨源后正常批注链路不需降级为纯文本；选区、锚点、滚动、高亮都能用窄消息桥维持。
- 把写回最终确认放在 Host 所有权 UI，并用 Host 侧 token/origin 校验服务端 API，能阻断产物直接触发写回。

**未验证 / 生产迁移前必须重新确认**

- 该 PoC 是独立合成实现，未证明现有 `m3-shell.js`、`review-shell`、`client-m2.js` 可以无回归替换；R1-1/R1-3 仍需按真实代码做浏览器攻击回归与正常流程回归。
- 真实 DSH 的 Connection 路由与 origin/host 变化（桌面 `dsh-app:`、子域命名、端口/home 注入）尚未接入；D1 的推荐需要 D3 的版本与接入结论约束。
- 多产物并发、每会话多 capability、嵌套 iframe、跨域图片/字体/CORS 资源、Safari/Firefox、窄视口/缩放/触屏/IME 均未在本轮验证。
- PoC 的全量运行消耗已计入 R0-3；不计为生产实现或 R1 开工。

## 6. 文件

- 服务端：[poc-server.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/poc-server.mjs>)
- 浏览器验收：[run-poc.mjs](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/run-poc.mjs>)
- 页面与脚本：[public/](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/public>)
- 决策记录：[ADR-001 隔离模型](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-001-isolation-model.md>)
