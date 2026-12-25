# 共享案台 M6b · 单一共享案台内的批注模式

- 日期：2026-12-25（Asia/Shanghai）
- 状态：**实现、全量离线门禁与隔离真机机检完成；待用户验收。**
- 范围：在既有共享案台内把评审收为「阅看 ↔ 批注」模式，统一入口、成果/修订上下文与客户端状态归属；不做独立 review 产品。本轮不包含跨页面重载/完整重启的草稿持久化、多条建议连续应用、新制品类型。

## 1. 结论

1. **一个产品页签。** 隔离真机中右栏只有「共享案台」一个成果页签；输入区 dock「打开批注」把同一案台切到批注模式，页签数量不增加，也没有第二个评审 iframe 或独立评审入口（M6b-1、M6b-2）。
2. **评审状态归共享案台。** 生产客户端仍是 `@local/dsh-workbench` 的 `client-m2.js`；评审桥、批次协议、写回桥与 `reviewCache` 已并入其中。`@local/dsh-review-workbench` 不再是 DSH 客户端，只提供固定同源壳资源。
3. **模式切换保留同一成果修订与草稿。** 批注 → 阅看会卸载评审 iframe，但父端按「会话 + 成果」保存的缓存仍保留当前修订和三条批注；切回批注后原修订、显示序号与原文恢复，草稿不丢失（M6b-3、M6b-4）。
4. **既有评审/写回能力未回退。** 提交本批、回执映射、逐条应用、外部冲突、撤销、完整重启后的撤销，均由未改动的 M6a 真机脚本在同一合并客户端上回归通过（30/30）。
5. **门禁闭环。** 最终根 `npm test` 退出码 0；M6b 专用离线 37 项、隔离真机 34/34。首轮根门禁发现并修正了一处已过时的 M2b 静态测试（见 §4.3），失败日志保留，最终重跑通过。

## 2. 交付内容

| 范围 | 文件 | 结果 |
| --- | --- | --- |
| 生产入口 | `packages/dsh-workbench/client-m2.js` | 合并评审桥、状态缓存、模式请求与同源评审壳地址推导；仍只有一个右栏 `workbench` 页签，dock 槽位归共享案台 |
| 离线门禁 | `packages/dsh-workbench/verify-m6b.mjs` | 37 项：入口/页签唯一性、评审包无客户端导出、会话 × 成果状态隔离、旧回声不回退权威状态、模式请求序号、同源壳地址与兼容别名 |
| 回归边界 | `packages/dsh-workbench/verify-m2.mjs`、`packages/dsh-workbench/verify-m2b-entry.mjs` | 只有已定位的显式批注提交处理函数允许出现 `actions.submit()`；阅看、引用、M2b 入口等其余路径仍不得出现发送动作 |
| 评审资源包 | `packages/dsh-review-workbench/package.json`、`src/build.mjs`、测试与 README | 移除 `client.js`、`src/client-core.js`、`dsh.client` 与 `./client` 导出；`renderReviewOutputs()` 只返回 `{ assets }`，壳资源仍与源码一致 |
| 脚本文档 | 根 `package.json`、`README.md`、本报告与 `CHANGELOG.md` | 根 `verify:m6b` 接入；保留 M6a/M5e 历史记录并标注其历史边界 |

**评审包仍须被 DSH 作为 Host bundle 加载。** 它虽不再是客户端，但仍通过 workbench 的 `extraShellAssets` 登记固定三份同源壳资源（`review.html`、`review.css`、`review-shell.js`）。删除整个包会导致 `/__wb_shell__/review.html` 不可用。

## 3. 行为与边界

### 3.1 入口与上下文

- 「共享案台」是唯一产品页签；页内模式栏只有「阅看」「批注」两个模式。
- dock 的「打开批注」调用共享案台的模式请求（带会话级单调序号），由同一 `M2Body` 消费；不注册第二页签。
- 批注壳地址从当前已显示成果的修订推导，仍走同源 `/__wb_shell__/review.html` 与受限路由，不接受任意外部地址。
- 为兼容既有 M5e/M6a 真机脚本，保留 `window.__dshReviewWorkbench === window.__dshWorkbenchReview` 诊断别名、既有 iframe 标记与 dock 查询属性；它们不构成第二个入口或第二份状态。

### 3.2 状态归属

- 客户端导出 `__workbenchM2.review`：`getSnapshot` / `acceptSnapshot` 按 `sessionId + artifactId` 隔离保存评审快照；`requestMode` / `getModeRequest` / `clearModeRequest` 管理进入批注的请求。
- 阅看模式卸载评审 iframe，但不清空 `reviewCache`；批注模式重新挂载后由同一快照恢复批注、批次与写回凭据。
- 已应用/已写回状态由共享案台权威保留，较旧的评审壳回声不能将批注覆盖回 `ready`。

### 3.3 已知限制（不冒充已实现）

- 当前模式是页面内 React 状态，默认「阅看」；整页重载或从右栏切换导致 `M2Body` 卸载后回到阅看，**模式选择不持久化**。
- 批注草稿、批次、回执与父端缓存仅在页面生命周期内；完整退出并重启 DSH 后不恢复。M6a 的写回凭据由 Host 持久化，重启后可继续撤销最近一次写回，这是两条不同状态。
- 阅看 ↔ 批注切换会重建评审 iframe；恢复依据是快照，不保证未提交输入焦点或滚动位置。
- 本轮真机使用确定性注入的助手回执夹具验证写回/撤销/重启链路，**未在 M6b 真机轮次重新调用真实模型**；不将 M5e/M6a 的真实模型记录扩大为 M6b 的复验结论。

## 4. 验证证据

### 4.1 离线门禁

| 命令/范围 | 结果 |
| --- | --- |
| `npm run verify:m6b` | 37 项通过 |
| `node packages/dsh-workbench/verify-m2.mjs` | 283 项通过 |
| `node packages/dsh-workbench/verify-m2b-entry.mjs` | 75 项通过 |
| `node packages/dsh-workbench/verify-m6-writeback.mjs` | 121 项通过（由根门禁日志确认） |
| `npm test`（仓库根） | **退出码 0**；M2a 283、M2b 75、M6 Host 121、M6b 37，评审包 `node --test` 24 pass / 0 fail，既有预览与探针套件全部通过 |

最终根门禁日志：[`npm-test.log`](evidence/m6b/npm-test.log)。

### 4.2 隔离真机机检

- 脚本：[`docs/evidence/m6b/verify-live.mjs`](evidence/m6b/verify-live.mjs)
- 环境：隔离 `DSH_HOME`、临时 workspace 与夹具、本机 headless Chrome，不读取/修改真实用户成果或桌面会话。
- 命令：`M6B_OUT="$PWD/docs/evidence/m6b/out" node docs/evidence/m6b/verify-live.mjs`
- 最终结果：**34/34 PASS**，`out/evidence.json` 中 `ok=true`、34 个 check 全部 `pass=true`、`exceptions=[]`、`consoleErrors=[]`。日志：[`run.log`](evidence/m6b/run.log)。
- 其中 M6a 兼容回归 30 项 + M6b 专属 4 项：唯一页签/默认阅看、dock 进入同页批注、切回阅看卸载 iframe 且缓存保留、切回批注原修订/序号/文案恢复。
- M6a 原脚本未修改直接回归：`docs/evidence/m6b/regression-out/evidence.json` 为 `ok=true`、30/30，0 异常、0 console error。

归档截图（1440×1000）：

- [`00-overview-1440.png`](evidence/m6b/out/00-overview-1440.png)：默认阅看，右栏仅共享案台。
- [`00b-mode-roundtrip-1440.png`](evidence/m6b/out/00b-mode-roundtrip-1440.png)：回到批注模式，三条草稿仍在。
- [`03-applied-1440.png`](evidence/m6b/out/03-applied-1440.png)、[`04-conflict-1440.png`](evidence/m6b/out/04-conflict-1440.png)、[`05-undone-1440.png`](evidence/m6b/out/05-undone-1440.png)、[`06-restart-undone-1440.png`](evidence/m6b/out/06-restart-undone-1440.png)：写回、冲突、撤销与重启后撤销的 M6a 回归画面。

### 4.3 本轮发现并处理的门禁问题

1. **旧 M2b 静态断言未适配合并客户端。** 首轮根 `npm test` 在 `verify-m2b-entry.mjs` 的「入口不引入发送动作」处失败，因为 `client-m2.js` 现在同时承载评审，其显式 `handleReviewSubmitRequest` 内必须调用 `actions.submit()`。已与 `verify-m2` 相同口径，只排除该已定位处理函数，并保留 M2b 入口等其余代码不得出现发送动作的断言；单独重跑 75 项、根门禁最终通过。首轮失败日志保留在 [`npm-test-first-failed.log`](evidence/m6b/npm-test-first-failed.log)，这是测试口径更新，不是自动发送回归。
2. **真机脚本的时序与比较字段加固。** 首版通过后审计发现切换模式前应等待父端缓存收到三条批注；已加显式等待，并把 M6b-4 比较加强为同时核对显示序号与原文。第一次加固运行 33/34，原因是新加的 `number` 字段被误用于 M6b-3 的缓存比较投影（缓存仅有 id/comment），已修正投影；最终重跑 34/34。该失败日志保留在 [`run-hardening-attempt-failed.log`](evidence/m6b/run-hardening-attempt-failed.log)，不隐藏过程。

## 5. 验收建议

1. 在已重新加载新客户端的 DSH 中，确认右栏只有一个「共享案台」页签，输入区「打开批注」不新增页签。
2. 在批注模式创建若干草稿，切换「阅看」再切回「批注」，确认同一修订与草稿原文仍在。
3. 如有需要，再核对右栏切到别的页签或整页重载后回到默认「阅看」——这是本轮明确边界，不作为故障。
4. 若验收通过，请明确回复确认；在此之前本报告只记为「实现与验证完成，待用户验收」。
