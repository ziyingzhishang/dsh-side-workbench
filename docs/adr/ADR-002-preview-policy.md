# ADR-002：弃用并下线遗留 `html-live-preview`

**状态：** 已接受（2026-12-27，项目负责人）
**日期：** 2026-12-27
**决策者：** 项目负责人
**关联：** SEC-02、CMP-01、审计 02 F-04、03 §4.7；R1-2、R4

## 背景

`@local/html-live-preview` 提供独立 origin 的 HTML 预览，使 localStorage、相对 ESM 与相对资源可用。但它的文件服务把 HTML 所在目录整体暴露，路径只做词法前缀检查，符号链接可逃出授权根；审计 05 已复现同目录 `.env` 返回 200、`/etc/hosts` 符号链接可读。它还有全局 token 写入所有响应（含 `/health`）、`ACAO: *`、无 Host 校验和异步 disposer 等问题。审计 05 明确：只补 `realpath` 不足以关闭，必须同时收紧授权模型。

R0 盘点（[preview-inventory.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/preview-inventory.md>)）确认：

- 当前 desktop 与 web profile 均未安装/启用该包；当前 Host 进程没有加载它，39417–39428 无监听；
- 点击 HTML 的正常入口已由 `dsh-workbench` 的文档动作接管，最终进入共享案台；即使临时装回遗留插件，新点击仍会被替换（M2b 场景 A/B 已验收）；
- 插件没有访问日志、计数器或遥测，不能证明历史使用频次，也不能证明浏览器中旧 origin 没有残留数据；
- 真实 origin 的 HTML 需求已有共享案台的每成果独立子域承接（M2a 已真机验证跨重启 localStorage/IndexedDB 与 A/B 隔离）。

> 其中 M2a/M2b 验收来自仓库已有报告与 M2b 真机脚本记录，本轮 R0 未重新运行这些 live/真机脚本；本轮重新核实的是 profile、Host 进程/端口与入口接管源码。

## 决策

**选 C：弃用并下线遗留 `@local/html-live-preview`，不保留其为独立预览路径。**

- R1-2 移除其 `documentPreviews` 注册、`/api/html-live` 路由注册和服务启动；不再把它列为 profile 依赖/bundle；删除或归档旧 query token 兼容与无调用者的 `release` 代码。
- 真实 origin 的 HTML 预览统一走共享案台；未安装共享案台的配置回退到 DSH 内置沙箱 HTML 预览，并在 README/CHANGELOG/发布说明中说明其限制与替代路径。
- 旧 `127.0.0.1:39417–39428` origin 的 localStorage/IndexedDB **不自动迁移**；在 D2 明确要求前不承诺导出工具。
- 不保留“只显示迁移提示页”的旧服务保活；弃用通知通过发布说明/文档完成。若负责人要求一次性 UI 提示，排入 R1-2 的明确范围。

## 考虑的替代方案

### 方案 A：保留为显式可信模式（逐文件/目录确认 + allowlist + realpath + 可撤销 capability）

- **优点：** 可保留轻量独立预览、localStorage/ESM 与任意绝对路径预览。
- **缺点：** 需要新增信任 UI、allowlist/资源发现、Host 校验、capability 撤销、固定端口和跨重启 origin 处理；仍是第二套 loopback 服务；用户点“信任”后页面仍可能外发读到的数据。盘点没有发现足够强的保留需求。
- **不选原因：** 工程量和剩余风险最高，收益缺少已证实需求支撑。

### 方案 B：收敛到共享网关

- **优点：** 复用 M2 的每成果子域、Host 绑定、capability、realpath、CSP 与路径校验；架构方向正确。
- **缺点：** 现有 M2 仍按入口 `dirname` 提供目录树内允许扩展名的文件，不等于逐文件 allowlist；且只保留当前成果 capability、依赖会话/cwd、固定 45831、扩展名范围较窄。仅迁移到 M2 不能完全关闭 SEC-02，只是缩小暴露面。
- **不选原因：** 若不叠加显式信任与 allowlist，不能作为 SEC-02 的关闭方案；而当前点击路径通过共享案台已实现，额外保留轻量模式会趋近 A 的复杂度。

### 方案 C：弃用并下线（采纳）

- **优点：** 直接移除第二套 loopback 服务和整目录/符号链接暴露面；当前 desktop 已停用，正常点击体验预计无变化；实现与验收最简单。
- **缺点：** 失去轻量独立预览和任意绝对路径 HTML 预览；旧 origin 站点存储不再可见；可能影响其他机器/手工启用该包的用户。
- **选线原因：** 当前无已证实的保留需求，且共享案台已承接真实 origin 需求；风险最低、可验证性最好。

## 影响与配置

| 场景 | 选 C 后的行为 |
| --- | --- |
| 已安装共享案台的 desktop/web | HTML 点击仍由共享案台接管；不请求 `/api/html-live/*` |
| 未安装共享案台 | 回退到内置沙箱 HTML 预览（脚本受限，无 localStorage/相对 ESM/相对资源）；文档给出安装共享案台的路径 |
| 依赖旧 origin localStorage/IndexedDB | 不迁移；接受旧数据不可见 |
| 其他机器/手工 profile 仍启用旧包 | 不属于当前 desktop/web 已核实范围；R1 验收需检查 profile 与运行态端口/路由，发布说明要求用户移除旧依赖 |
| 旧包用于回滚/排障 | Git 历史和旧目录保留，但恢复启用会重新引入 CMP-01；只能临时排障，不得用于不可信 HTML，不得作为默认回退 |

## D2 必答问题

| 编号 | 回答 |
| --- | --- |
| D2-Q1 是否还需要不进入共享案台的轻量 HTML 预览独立入口？ | **否**。点击入口已由共享案台承接，真实 origin 需求由共享案台满足；没有证据表明需要保留轻量入口。若负责人回答“是”，本 ADR 的 C 不生效，需要按 A+B 重新评估并补授权模型。 |
| D2-Q2 若保留，选 A 还是 B、最低门槛？ | **不在本轮选择**。若未来恢复，最低必须叠加“默认拒绝 + 显式逐文件/目录确认 + allowlist + 逐请求 realpath 包含 + 可撤销 capability + 可见退出”，不得只补 realpath 或去掉 `ACAO *` 后默认开启。 |
| D2-Q3 是否接受失去旧 origin 存储与任意绝对路径预览？ | **接受**。无证据表明当前存在必须保留的旧 origin 数据；任意绝对路径预览超出共享案台的会话/cwd 边界，属于有意收窄。 |
| D2-Q4 共享案台是否作为唯一真实 origin 替代？其固定端口/扩展名/单 capability 是否算缺口？ | **是**。M2b 已覆盖正常点击路径，M2a 已验证每成果真实 origin 与存储隔离。固定 45831、允许扩展名范围、单当前成果 capability 与目录读取残余面需在 R1/R2 记录并知悉；本决定不把它们宣称为已修复。 |
| D2-Q5 选 C 是否要删除前一个版本的可见弃用提示？ | **发布说明 + README/CHANGELOG 足够**；不额外保留服务。若负责人要求一次性 UI 提示，必须列入 R1-2 范围并由其单独批准，不能延长旧服务默认启用。 |

## 证据与未验证项

- 当前配置、运行态与入口接管的命令/源码证据见 [preview-inventory.md](</Users/xudong/Documents/deepseek-harness/dsh-side-workbench/docs/evidence/remediation-r0/research/preview-inventory.md>)。
- 本轮未在浏览器重新执行恶意 HTML PoC；SEC-02 的 P1 依据审计 05 的服务端复现与本轮源码核对，不能写成“本轮已浏览器复现”。
- 未读取用户 HTML、session 内容或浏览器站点存储；无法证明旧 origin 是否仍有数据，故不承诺迁移工具。
- 只检查了本机 desktop/web profile；其他机器或手工配置的 profile 仍需 R1-2 验收与发布说明覆盖。

## 迁移、验收与回滚

- **迁移：** HTML 点击走共享案台；无共享案台时用内置沙箱预览；文档说明能力差异。R4 再清理包、脚本、文档中的过期引用（此前保留证据与历史）。
- **R1-2 验收：** profile 无该依赖/bundle；重启后 39417–39428 无监听；HTML 点击不再请求 `/api/html-live/*`；有/无共享案台分别进入共享案台/内置预览；路由、注册与服务代码不再存在可调用入口；README/CHANGELOG 说明迁移。
- **回滚：** 正常回退只需保持内置预览/共享案台；紧急恢复旧包只允许在受控排障且明确风险，不恢复默认启用，不用于不可信 HTML。安全修复不得回滚为整目录暴露。

## 签署

**已接受（2026-12-27，项目负责人，G0）：** 选择 **C（弃用并下线）**；D2-Q1 为“否”，接受 D2-Q3/Q4 的收窄与残余风险，D2-Q5 采用发布说明而非保活旧服务。**D2 签署不等于 SEC-02 已关闭**；必须在 R1-2 实现并验收后才关闭。
