# ADR-001：产物、受信任壳与 Host 三域隔离

**状态：** 已接受（2026-12-27，项目负责人）
**日期：** 2026-12-27
**决策者：** 项目负责人
**关联：** SEC-01、审计 02 F-01/F-05、03 P1-1、05 D-05；R1-1、R1-3、R1-6

## 背景

当前产物页面与评审壳/外框壳同源。产物脚本可以读取受信任壳 DOM 和全局状态，伪造或合成消息、按钮点击，并构造任意 `edits` 触发写回。CSP 和 HTML 转义只能缓解注入，不能改变同源 DOM 的访问权限，因此这不是可以靠“加固同源”根治的问题。

产品要求保留产物的真实 origin 能力（例如 localStorage、相对 ESM 与相对资源），同时继续支持元素/文字选区、锚点定位、滚动同步、批注与写回。DSH 桌面与 Web 形态、不同端口和子域的接入方式由 D3 约束，本决定只定信任域和交互边界。R0 不允许改生产代码，因此先以独立 fixture 验证可行性。

## 决策

采用**三层 origin**：

1. **Host / DSH GUI origin**：唯一拥有写回、撤销、持久化与最终确认权威；内嵌受信任壳。
2. **受信任壳 origin**：承载评审/批注 UI；内嵌产物；只提交用户意图，不拥有写回 API，也不内嵌写回按钮。
3. **产物 origin**：每个产物独立、不可信；可运行自身脚本以保留预览能力，但不能读 Host/壳 DOM、全局状态或写回接口。

产物和壳只通过窄消息桥通信。所有跨源消息校验 `event.source`、`event.origin`、channel、type 与字段上限；发送必须使用精确 `targetOrigin`。Host 的写回动作只能由 **Host 所有权 UI 的真实用户确认**触发，服务端同时校验 origin、Host 会话/令牌与修订；壳只发送类似 `request-apply` 的意图。缺失的隔离能力可降级为禁用脚本的沙箱预览，**不得**回退到产物与受信任壳同源共享 DOM。

## 考虑的替代方案

### 方案 A：保持同源，靠 CSP、转义和消息校验加固

- **优点：** 不需要改架构，现有选区/覆盖层/全局桥零迁移。
- **缺点：** 产物脚本仍在同一 origin，可以直接读壳 DOM、读取桥接全局、合成消息或点击；CSP 不能约束同源脚本。修复只能不断追加入口，无法给出可验证边界。
- **拒绝原因：** 不满足“产物无法读取受信任壳状态或驱动写回”的安全目标，也已被审计复现。

### 方案 B：沙箱 iframe（opaque origin / `srcdoc`）承载产物

- **优点：** 实现简单，天然隔离 DOM 与状态；可沿用现有壳。
- **缺点：** opaque origin 下 localStorage 抛 `SecurityError`，相对 ESM 与相对资源缺少 base；只能得到降级预览。若未来再补真实 origin，会二次改造。
- **拒绝原因：** 破坏 D2 盘点确认的产品能力；把“安全隔离”做成“功能回退”，且未验证可接受的替代路径。

### 方案 C：产物独立 origin，Host 与受信任壳同源

- **优点：** 已能阻断产物读取 Host/壳；改动量小于三域。
- **缺点：** 壳一旦被注入或出现供应链问题，就能直接触达 Host 的写回 API、令牌与宿主 UI；Host 与壳的信任等级不同却共享权限。
- **拒绝原因：** 未把“受信任评审域”和“最终写回权威”分开；长期会迫使在壳内重复实现 Host 权限检查。

### 方案 D：Host / 受信任壳 / 产物三域（采纳）

- **优点：** 同时隔离不可信产物与受信任 UI；Host 独占写回与持久化权威；壳只做建议和显示。跨源桥仍能保留正常批注流程。
- **缺点：** origin 构造、capability、Host 确认 UI、消息协议和测试矩阵更复杂；需要 R1 按真实 DSH 形态落地，D3 的 hostname/端口/会话接入是前置约束。
- **选择原因：** 这是唯一同时满足安全边界与真实 origin 能力的方向，且 R0 PoC 已证明可行。

## 证据

独立 fixture 在 `host.localhost` / `wb-poc.localhost` / `a-wb-poc.localhost` 三个 origin 上运行；用无头 Chrome 159 完成 20/20 项断言（Node v24.14.1，1440×1000 视口）。关键结果：

- **读取被阻止：** 产物访问 `parent/top` 的 document、状态与 location 全部抛 `SecurityError`；跨源 fetch 壳/Host 文档被 CORS 拦截；泄露壳 URL 后通过 iframe 嵌套壳也被 `frame-ancestors` 阻止。
- **写回不可伪造：** 产物直接 POST Host `/api/apply`（`no-cors` 与 CORS preflight）被拒绝且写回计数为 0；伪造 Host 通道消息被壳与 Host 丢弃并记录；只有 Host 确认后接受 1 次写回，revision `rev-poc-1` → `rev-poc-2`。
- **正常流程可用：** 元素、文字、远处锚点三类选区经桥进入壳并被 Host 登记；产物高亮、滚动同步、壳内点定位与 Host 确认均通过。
- **注入不执行：** 产物注入的选区 HTML 在壳内只作为 `textContent` 显示，未产生元素或脚本执行。

实现、运行命令与逐项结果见 [PoC README](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/README.md>)、[result.json](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/result.json>) 与 [d1-isolation.png](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/poc/d1-isolation/d1-isolation.png>)。

## 后果

### 积极方面

- SEC-01 的主要攻击链（同源 DOM 读取、伪造消息、直接写回）有可复现的隔离方案。
- 产品保留真实 origin 预览；写回权威集中在 Host，可在真实用户手势后做一次性或短时授权，便于审计和撤销。
- R1-1/R1-3 的安全回归有明确行为断言：攻击无效、正常流程可用。

### 消极方面与缓解

- 跨源后选区、覆盖层、滚动同步都要改为桥；桥需防止字段注入、超大消息、伪造来源和重放。**缓解：** 协议白名单/字段上限、精确 origin、Host 端 `session/artifactId/baseRevision` 绑定，R1-6 建真实浏览器攻击与正常流程回归。
- 壳不再是写回按钮的宿主，用户确认路径需要新增 Host 所有权 UI 或 Host 签发的一次性动作凭据。**缓解：** 将确认做成 Host 的显式操作，并由服务端校验能力与修订；不把 iframe 内按钮或 `event.isTrusted` 当作唯一防线。
- 三域增加了本地 hostname/端口、capability、CSP 和测试的复杂度。**缓解：** 先用独立 fixture 验证（本轮已完成）；R1 按 D3 结果收敛 origin 构造和令牌装载，避免散落常量。

### 风险

- **真实代码迁移回归：** PoC 未证明现有 `m3-shell.js`、评审壳与 `client-m2.js` 可无回归替换。**应对：** R1-1 前重跑本 fixture 作为基线，并新增真实壳攻击/正常流程断言；G1 前不撤销旧测试假设。
- **Host 确认可被绕过：** 若 Host API 只检查来源或把确认按钮放在壳内，攻击面仍在。**应对：** 服务端校验 Host origin + 会话/令牌 + revision，确认 UI 只在 Host；R1 必须从不可信页面尝试合成点击并验证失败。
- **真实 DSH 接入不确定：** 桌面 `dsh-app:`、动态端口、会话/cwd 与每成果 origin 的映射未定。**应对：** D3 给出官方 hostname/接入方案后再定 R1 实现；不满足时降级为禁用脚本的沙箱预览，不退回同源。

## 迁移与回滚

- R1 先让新 origin/协议以影子方式并存（若可行），再切换默认路径；旧同源路径必须在 R1-1 后 fail-closed，不能作为默认回退。
- 若跨源实现出现问题时，回退到**禁用产物脚本的沙箱预览**或关闭受影响功能；不得回退到产物可读受信任壳/直接写回的状态。
- PoC 资产保留在 `docs/evidence/remediation-r0/poc/d1-isolation/`，不作为生产依赖；R1 实现必须另有生产代码与测试，不能直接 import 证据目录。

## 相关决策与未决项

- [ADR-002 预览策略](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-002-preview-policy.md>)：遗留预览去留与真实 origin 需求。
- [ADR-003 接入与兼容](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/adr/ADR-003-dsh-integration.md>)：DSH/浏览器/Node 版本与 hostname/令牌接入约束。
- **D1 签署：** 已由项目负责人于 2026-12-27 在 G0 批准三域模型、Host 所有权确认与上述迁移边界。R1-1 开工前仍必须完成 R1 的开工评估与批准。
