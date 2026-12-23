# 共享案台 M4a · 只读修订历史生产接线验收说明

- 日期：2026-12-23
- 状态：**实现与自动化验收到此完成；仍待用户验收，不写入验收结论**
- 范围：已批准的 M4a 只读修订历史。不恢复写回、不扩展制品类型。

## 交付范围

生产壳在 M3 基础上接入真实本机修订历史：

- Host 在制品根目录之外维护修订快照，按修订保存，保留策略之外的旧修订会如实标记为未捕获。
- 只有 capability 绑定当前制品的请求可读取历史快照；历史快照在 `sandbox="allow-same-origin"` 的 iframe 中呈现，脚本、链接、表单和输入控件均不可交互。
- 生产壳提供入口、修订列表、只读回看、旧入口页可见文本差异和变化说明；缺失、不完整、安装前未捕获不伪造旧版本。
- 进入历史视图后父级停止自动切帧；返回当前后恢复常规更新，并恢复原阅读位置、滚动位置和选区。
- 原生 `<dialog>` 承担焦点约束与 Esc；打开历史抽屉或切换历史版本不会推进当前修订。

## 验证命令与结果

### 1. M4a 真实 Chrome 验收

```bash
npm run verify:m4a
```

该命令运行 `packages/dsh-workbench/verify-m3.mjs`，覆盖 M3 回归和 M4a 历史接线。本次最终结果：

- **80 项通过**，真实 Chrome（CDP）与真实 Host/manager 后端。
- 覆盖要点：
  - 真实修订快照落盘；旧快照保持旧标题，不随后续当前文件变化。
  - 历史列表、只读回看、文本差异、变化文件和差异高亮。
  - 历史视图期间后台出现新修订时，当前画面不自动切帧。
  - 返回当前后恢复原选区、滚动焦点和常规更新。
  - 缺失快照显示不可用，不冒充旧版本。
  - 历史快照的 `<a>` 去除 `href`、按钮和输入禁用、表单提交被阻止；在快照里点击控件不导航、不离开只读视图。
  - 原生 dialog 焦点、Esc 关闭、窄宽布局和受限能力入口。
- 关键复核：仅指认画面实际停留的修订（`viewedRevision`）；尚未应用的新修订不能提前成为指认对象。

### 2. 全量离线回归

```bash
npm test
```

该命令运行 `html-live-preview` 与 `dsh-workbench` 的离线验证。最终结果：

- `html-live-preview` 通过。
- `dsh-workbench`：280 项通过；M2b 入口：75 项通过。
- 无顶层/嵌套测试失败。

> `verify-m3.mjs` 会动态重新生成 `docs/evidence` 下六张既有探针截图。最终交付前已恢复这些动态产物，避免把测试运行造成的像素差异混入本次差异。

## 主要改动位置

- `packages/dsh-workbench/lib/m4-history.js`：历史快照存储、保留策略、只读快照读取与文本差异。
- `packages/dsh-workbench/lib/m2-manager.js`、`lib/m2-server.js`、`index.js`：捕获接入、历史/快照 API、能力校验。
- `packages/dsh-workbench/m2-assets/m3-shell.js`、`m3-shell.css`、`m4-history.css`、`shell.html`：入口、只读回看、差异视图、交互与样式。
- `packages/dsh-workbench/verify-m3.mjs`、`verify-m2.mjs`：真实浏览器与离线回归覆盖。
- `docs/prototypes/m4a-revision-history/`：先前已呈报的独立原型，不属于生产文件。

## 已知边界与遗留

- 本次不包含写回（应用旧版本）、蓝图/原型等其它制品类型或对外分享。
- 历史差异只比较旧入口页的可见文本，并说明变化文件数；不是通用代码 diff，也不对隐藏脚本/样式逐行比较。
- 生产壳仍限于当前获批配置（常规 localStorage/ESM 场景）；Service Worker、PWA 安装或外部浏览器转发不在本次范围。
- 旧工作项 `WI-368` 的完成仅是执行侧回执，不等于用户验收。
