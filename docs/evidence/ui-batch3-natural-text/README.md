# UI 第 3 批自然文本原型证据（2026-12-30）

> **状态：** 只读原型证据；未修改生产代码。负责人已批准该口径，生产实施与回归见 [UI 第 3 批生产证据](../ui-batch3-production/README.md)。
> **原型与范围说明：** [UI 第 3 批只读原型](../../prototypes/ui-batch3-natural-text/README.md)
> **交互基线：** [批注交互基线](../../ui-interaction-baseline.md)（UI-INT-01 选区就地输入、UI-INT-02 不自动发送与冻结）

## 复跑命令

```bash
node docs/prototypes/ui-batch3-natural-text/verify.mjs
```

结果：**32/32 通过**，退出码 0；运行期无 JS 异常或警告。逐项断言与详情见 [result.json](out/result.json)。

## 本轮覆盖

- **文案**：开头改为 `《季度增长复盘》要调整这 2 处：`；目标行去掉「标题 / 按钮 / 段落」类型标签，只留编号与目标原文；继续保持不含“我的批注：”“请先理解我的意图”。
- **折行**：批注沿用 34 列预算预折行，三位缩进；对照面板给出 141 → 133 字的可见字符差异。
- **生命周期**：入框保留已有草稿、不自动发送；编辑只标“待更新”；原位更新不重复批次；用户手动改动输入框后整批冻结。
- **选区就地输入**：右栏不出现新批注输入区；点正文打开选区旁输入并聚焦；空批注就地报错；保存后右栏新增、正文编号更新、对照面板同步，输入框不变。
- **布局**：1440 与 1024 页面无横向溢出；1024 宿主输入区堆叠到工作台下方，就地输入不越界。
- **深浅主题**：深色只翻转宿主与工作台；成果纸张保持浅底深字；批注文字、卡片与选中的标题保持足够对比度。

## 原型自检中修掉的问题

1. `[data-mode]` 选择器误命中工作台自身，点击正文时事件冒泡触发 `setMode`，关闭刚打开的选区输入。现限定为 `button[data-mode]`。
2. 深色主题把 `--selection` 覆写为深橄榄色，与浅色纸张上的深色标题对比不足。现保留纸张浅色选区，并新增对比度断言。

## 截图索引

| 文件 | 内容 |
| --- | --- |
| [`00-light-draft-with-bar-1440.png`](out/00-light-draft-with-bar-1440.png) | 带原型切换条 |
| [`01-light-draft-1440.png`](out/01-light-draft-1440.png) | 浅色 · 待添加；新旧文案对照 |
| [`02-light-inserted-1440.png`](out/02-light-inserted-1440.png) | 浅色 · 已入框，未发送 |
| [`03-light-dirty-1440.png`](out/03-light-dirty-1440.png) | 浅色 · 已修改，等待原位更新 |
| [`04-light-frozen-1440.png`](out/04-light-frozen-1440.png) | 浅色 · 已冻结 |
| [`05-light-inline-composer-open-1440.png`](out/05-light-inline-composer-open-1440.png) | 选区旁就地输入打开 |
| [`05-light-note-saved-1440.png`](out/05-light-note-saved-1440.png) | 新批注进入右栏，输入框未变 |
| [`06-1024-inserted.png`](out/06-1024-inserted.png) | 1024 堆叠与就地输入 |
| [`07-dark-inserted-1440.png`](out/07-dark-inserted-1440.png) | 深色宿主 + 浅色成果纸张 |

## 边界

- 静态原型，不接网络、不读写存储、不调用真实发送，不接真实批注/写回。
- 未验证真实宿主插件注入、真实拖选文字、IME、读屏器、触屏与跨浏览器。
- 原型阶段未修改 `verify-m6d.mjs`、`verify-m6h.mjs`、`verify-m3.mjs` 的既有断言；生产实施只更新写死旧文案的正向断言，见生产证据。
