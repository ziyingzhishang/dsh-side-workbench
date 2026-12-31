# UI 第 3 批：写给 AI 的自然文本生产证据（2026-12-30）

> **状态：** 生产实施完成，根 `npm test` 退出码 0；批注壳单测 50/50、M6h 660、M3/M4a/M4b 真实 Chrome 132 项通过。**改动已提交并推送到 origin/main，待负责人验收。**
>
> **批准：** 负责人 2026-12-30 “批准生产开工”，按 [UI 第 3 批只读原型](../../prototypes/ui-batch3-natural-text/README.md) 的口径实施。可见文案的变更记录在 [批注交互基线](../../ui-interaction-baseline.md) §3；原型 32/32 证据见 [原型证据](../ui-batch3-natural-text/README.md)。

## 本批改了什么

1. **消息头更自然**：由 `关于《${title}》，我想调整这一处/这几处：` 改为 `《${title}》要调整这 ${notes.length} 处：`；单条也写 `这 1 处`，严格沿用已批准原型。
2. **目标行去类型标签**：由 `1. 标题「目标原文」` / `2. 按钮「目标原文」` 改为 `1. 「目标原文」` / `2. 「目标原文」`；无可见文字时仍为 `1. （无可见文字）`。删除不再使用的 `targetKindLabel`。
3. **隐藏提示同步**：主插件 `buildM2Prompt` 改为识别 `《…》要调整这 N 处：` 开头，并说明“每个编号后是目标原文，紧随其后的缩进文字是他的批注”；序号 `ref` 回执、改稿 JSON 与写回边界不变。
4. **协议源与生成副本同步**：修改唯一来源 `packages/workbench-core/protocol.js` 后运行 `npm run sync:protocol`，同步 `review/src/protocol.mjs`、`client-m2.js` 内嵌协议块、`vendor/workbench-core/protocol.js` 与 `review-assets/review-shell.js`；`verify-r3m1-protocol` 134 项确认无漂移。

同一组两条批注（测试夹具）的前后对比如下；只有头部与目标行改变，34 列折行、三位缩进与批注正文保持：

```text
实施前：
关于《落地提案.html》，我想调整这几处：

1. 标题「季度增长复盘」
   层级不够清楚。
2. 按钮「查看方案」
   不够醒目。
   请提高对比。

实施后：
《落地提案.html》要调整这 2 处：

1. 「季度增长复盘」
   层级不够清楚。
2. 「查看方案」
   不够醒目。
   请提高对比。
```

## 保持不变的部分

- **选区就地输入（UI-INT-01）**：新批注仍在选区旁就地输入；右栏只展示批注卡，没有新的右栏输入区。
- **批注生命周期（UI-INT-02）**：保留已有草稿；入框不自动发送；编辑只标「待更新」；更新原位替换；手动改动输入框后整批冻结；写回仍逐条确认。
- **折行协议**：`wrapForConversation` 的 34 列预算、标点补偿与三位缩进未改。
- **未改**：`verify-m6d.mjs`、写回协议、版本线、R2a/R2b 存储、权限、网络与模型调用。门禁只更新写死旧文案的正向断言，并新增单条 `这 1 处` 与空目标断言；没有把“必须存在”的能力改成“必须不存在”。

## 生产改动与门禁

| 文件 | 变更 |
|---|---|
| [`packages/workbench-core/protocol.js`](../../../packages/workbench-core/protocol.js) | 唯一来源：新头部、去类型标签、删除 `targetKindLabel` |
| [`packages/dsh-workbench/review/src/protocol.mjs`](../../../packages/dsh-workbench/review/src/protocol.mjs) | 同步副本 |
| [`packages/dsh-workbench/client-m2.js`](../../../packages/dsh-workbench/client-m2.js) | 内嵌协议块同步副本 |
| [`packages/dsh-workbench/vendor/workbench-core/protocol.js`](../../../packages/dsh-workbench/vendor/workbench-core/protocol.js) | vendor 同步副本 |
| [`packages/dsh-workbench/review-assets/review-shell.js`](../../../packages/dsh-workbench/review-assets/review-shell.js) | 由 `review/src` 构建的批注壳产物 |
| [`packages/dsh-workbench/index.js`](../../../packages/dsh-workbench/index.js) | 隐藏系统提示识别新头部与目标/批注结构 |
| [`packages/dsh-workbench/review/test/protocol.test.mjs`](../../../packages/dsh-workbench/review/test/protocol.test.mjs) | 双条/单条/空目标新格式断言（单测 49 → 50） |
| [`packages/dsh-workbench/review/test/writeback-protocol.test.mjs`](../../../packages/dsh-workbench/review/test/writeback-protocol.test.mjs) | 单条新头部与无类型目标行断言 |
| [`packages/dsh-workbench/verify-m6h.mjs`](../../../packages/dsh-workbench/verify-m6h.mjs) | 协议源、生成器、行为与隐藏提示断言（654 → 660） |
| [`packages/dsh-workbench/verify-m3.mjs`](../../../packages/dsh-workbench/verify-m3.mjs) | 真实 Chrome 入框断言改为新头部/目标原文；断言不再出现 `标题「…」` |

`verify-m6f.mjs` 是未纳入默认门禁的历史 standalone 脚本，仍保留旧格式断言；本批未改它，避免把历史检查混入当前口径。

## 验证结果

| 验证 | 命令 | 结果 |
|---|---|---|
| 根级全链 | `npm test` | **退出码 0**；M6h **660**、批注壳 **50**、M3/M4a/M4b 真实 Chrome **132**、M6d 58、M6g 239、R3-2 语言快照 162、R1-4 资源回收 109、R3-M1 134+56、R1 安全 20/20、R2a/R2b 全链通过 |
| 批注壳单测 | `node --test packages/dsh-workbench/review/test/*.test.mjs` | 50 tests / 50 pass / 0 fail |
| M6h 离线门禁 | `node packages/dsh-workbench/verify-m6h.mjs` | 660 项断言全部通过 |
| 协议单一来源 | `node packages/dsh-workbench/verify-r3m1-protocol.mjs` | 134 项通过 |
| M3 真实 Chrome | `node packages/dsh-workbench/verify-m3.mjs` | 132 项通过（执行器单独运行一次；Lead 根链再次运行，结果一致） |
| 语法与空白 | `node --check ...`、`git diff --check` | 通过 |

完整根日志见本地 `out/root-npm-test.log` 与退出码 `out/root-npm-test.exit`；局部日志见 `out/review-tests.log`、`out/m6h.log`、`out/r3m1-protocol.log`。`.log` 被仓库忽略，不在提交内；`root-npm-test.exit` 与 `result.json` 入库；长期结论保存在本文件与 [result.json](out/result.json)。

## 证据索引

| 文件 | 内容 |
|---|---|
| [result.json](out/result.json) | 本批验证摘要、关键计数与边界 |
| `out/root-npm-test.log` | 根级全链日志（本地，.log 不入库） |
| `out/review-tests.log` | 批注壳 50/50 单测日志（本地） |
| `out/m6h.log` | M6h 660 项日志（本地） |
| `out/r3m1-protocol.log` | R3-M1 134 项协议日志（本地） |
| [UI 第 3 批只读原型](../../prototypes/ui-batch3-natural-text/README.md) | 设计记录与 32/32 原型断言说明 |
| [原型证据](../ui-batch3-natural-text/README.md) | 原型截图与 32/32 结果 |

## 复跑命令

```bash
npm test
node --test packages/dsh-workbench/review/test/*.test.mjs
node packages/dsh-workbench/verify-m6h.mjs
node packages/dsh-workbench/verify-r3m1-protocol.mjs
node packages/dsh-workbench/verify-m3.mjs
```

## 边界与未覆盖项

- **本批验证时运行中的 DSH 仍是旧 Host**：源码已落盘，但当时运行的宿主进程持有旧系统提示。需要**完整退出并重新打开 DSH** 后，新的隐藏提示、客户端与批注壳才会一起生效；只刷新页面可能造成旧提示配新消息的短暂错位。本轮验证未重启用户当前桌面，也未在真实桌面 profile 上做一次“新增批注 → 添加到对话”的完整往返。
- 本批未重跑 `npm run verify:m2b-live`；真实桌面、真实模型回执与 X 写回链路沿用既有历史证据，不将本次 M3 真实 Chrome 结果外推为端到端模型验收。
- 改稿只涉及可见消息文案与隐藏提示识别；未改浏览器焦点、选区几何、写回协议、版本线或存储。
- 改动已提交并推送到 origin/main，待负责人验收。
