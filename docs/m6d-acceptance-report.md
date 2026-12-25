# 共享案台 M6d · 去顶部行、就地批注与按需高度批注层

> **状态（2026-12-25）：实现、离线门禁、根仓库回归与隔离真机验收已完成；待用户验收。** M6d 在 M6c「一张共享画布、统一批注状态」的基础上，把批注入口从顶部标题行移到案台边缘，并把「先选中、再点批注」改为「选中后直接写」。M6c 验收记录保留为历史过程，当前交互以本报告为准。

## 1. 本轮目标与结果

- **删除自建顶部标题行。** 共享案台不再渲染「共享案台 / 成果名 / 修订短号 / 批注 N」这一整行，成果画布直接占满右栏；DSH 自身的「共享案台」页签与窗口栏不属于本行，保留不动。
- **选区后直接就地批注。** 元素或文字选区确认后自动弹出批注编辑器，贴着选区优先放在下方、空间不足时翻到上方并夹在画布内；底部选区条在编辑时隐藏，避免重复入口。取消或保存后同一选区不反复弹框，选区条可继续用于「带入下一句」或再次写批注。
- **在编辑器中也能带入下一句。** 批注编辑器新增「带入下一句」按钮，不必先保存批注；带入只写入输入框，不自动发送，已带入时显示「已带入输入框 · 未发送」，避免重复带入。
- **案台旁的批注入口。** 批注数为 0 时没有入口；创建第一条草稿后，案台右缘出现纵向「批注 N」开关，展开后变为「收起批注 N」并移到批注层左侧。`N` 用横向数字徽标显示，10 条时仍完整读作「10」。保存批注不再自动展开批注层。
- **按需高度的批注层。** 点入口才显示 `role=dialog`、`aria-modal=false` 的右侧浮层。高度取内容自然高度与案台可用高度的较小值：1 条 344 px、2 条 453 px，10 条长批注自然高度超过页面时封顶 942 px（962 px 案台高度减上下各 10 px），页脚保留，只在层内滚动，不撑破页面。保留 Escape 关闭、收起入口和全部草稿。
- **跨 origin 测量。** 批注壳位于独立 origin 的 iframe，父窗不能直接测量其 DOM；改为父窗 `postMessage` 请求 `measure-layer`，子壳临时 `data-measure=true` 解除拉伸，量出 `.notes-rail` 自然高度后回报，父窗按可用高度封顶，子壳随即移除标记，不留可见变化。

## 2. 实现落点

| 范围 | 文件 | 变化 |
|---|---|---|
| 生产客户端 | `packages/dsh-workbench/client-m2.js` | 删除自建顶部标题行和旧顶部批注开关；新增案台旁入口、批注层、自然高度状态与跨源测量/重试；监听 Escape；批注层默认关闭，保存新批注后不再自动展开。 |
| 共享画布 | `packages/dsh-workbench/m2-assets/m3-shell.js`、`m3-shell.css`、`shell.html` | 选区确认后自动打开就地编辑器；按选区范围计算上下翻转位置；编辑时隐藏选区条；批注编辑器增加「带入下一句」及已带入状态；取消/保存后同一选区不重复弹出。 |
| 批注壳 | `packages/dsh-review-workbench/src/view.js`、`view.css`、`review-shell-core.js` 及生成产物 | 更新抽屉空态/页脚提示；增加 `data-measure` 自然高度布局；监听 `measure-layer` 并回传 `measure-layer-result`；同源评审壳资源已重新构建并与源文件一致。 |
| 离线门禁 | `packages/dsh-workbench/verify-m6d.mjs` | 新的 M6d 套件，共 **56 项**断言；覆盖无顶部行、自动就地编辑器、位置翻转、带入下一句、右缘入口、按需高度、跨源协议、Escape 与旧入口移除。`verify:m6b` 保留为兼容别名。 |
| 真机脚本 | `docs/evidence/m6d/verify-live.mjs` | 新隔离 DSH + 真实 Chrome 流程，覆盖无顶栏、首次自动就地批注、按需层高、10 条封顶滚动、Escape 与只读保持。 |

## 3. 验证结果

### 3.1 离线门禁与根回归

- M6d 离线：`node verify-m6d.mjs`，退出码 0，**56 项通过**。
- 根仓库：`npm test`，退出码 0。日志见 [`evidence/m6d/npm-test.log`](evidence/m6d/npm-test.log)。共 **188 个通过标记**；M2a 283 项、M2b 入口 75 项、M6d 56 项均通过，评审包 `node --test` **24 pass / 0 fail**。
- 评审包构建产物与当前源文件一致性测试通过；生产客户端入口仍是 `client-m2.js`，评审包不导出第二个 DSH 客户端。

### 3.2 隔离真机（真实 DSH + 真实 Chrome）

运行 `node docs/evidence/m6d/verify-live.mjs`，**14/14 通过**。日志见 [`evidence/m6d/live-run.log`](evidence/m6d/live-run.log)，逐项数据见 [`evidence/m6d/out/evidence.json`](evidence/m6d/out/evidence.json)。

环境使用隔离 `DSH_HOME`、临时工作区、独立端口、真实 headless Chrome/CDP；不复制真实模型凭据，也不调用模型。流程与结果：

1. **M6d-1、2** 右栏仍只有「共享案台」一张成果页签，自建顶部行与页内标题为 0，画布从栏顶铺满；无旧 dock、模式属性或第二套可见成果。
2. **M6d-3** 批注 0 时入口与批注层均不存在/关闭；批注壳仍在后台完成同源握手，没有额外可见画布。
3. **M6d-4** 真实点选标题后，不点选区条按钮便自动打开就地编辑器；`placement=below`，编辑器按选区定位且夹在画布内；选区条隐藏，编辑器有「带入下一句」「取消」「保存批注」。
4. **M6d-5** 保存第一条后，唯一 store 出现编号 1 的 draft，画布出现编号标记 1；右缘才出现入口「批注 1」，层保持关闭。
5. **M6d-6** 点入口打开 `role=dialog`、`aria-modal=false` 的批注层，紧贴右缘且入口相邻；1 条时层高 344 px、列表无滚动；入口文字为「收起批注 1」。
6. **M6d-7** 再点入口收起批注层，`aria-hidden=true`、`display:none`，入口回到画布右缘，成果与 1 条草稿保留。
7. **M6d-8、9** 层收起时从第二次真实选区保存第 2 条，编号连续为 1/2，入口更新为「批注 2」并保持关闭；重新打开后 2 条均在，层高自然增长到 453 px，仍小于可用高度 942 px，内容不截断。
8. **M6d-10、11** 追加到 10 条长批注期间层不自动弹出；入口读作「批注 10」，同一 store 保留 10 条 draft 与 1–10 连续编号。打开后层高封顶 942 px（可用高度 942 px），列表 `scrollHeight=1671`、`clientHeight=709` 且 `overflow-y:auto`，页脚可见，页面无溢出，只有层内滚动。
9. **M6d-12** 焦点在入口时按 Escape 关闭批注层，入口回右缘，10 条草稿与文案完整保留；键盘监听同时覆盖父窗与批注 iframe。
10. **M6d-13、14** 全程入口 HTML、引用 CSS/JS 字节与入口权限未变，未触发自动写回；无未捕获页面异常，主窗始终只有一张可见案台。

关键截图：

- [`00-initial-no-topbar-no-entry-1440.png`](evidence/m6d/out/00-initial-no-topbar-no-entry-1440.png)：首屏无自建顶部行、无批注入口。
- [`cursor-01-first-selection-auto-composer-1440.png`](evidence/m6d/out/cursor-01-first-selection-auto-composer-1440.png)：点选后直接就地写批注，选区条隐藏。
- [`02-first-note-layer-natural-height-1440.png`](evidence/m6d/out/02-first-note-layer-natural-height-1440.png)：1 条时入口与自然高度批注层。
- [`05-two-notes-layer-grown-with-content-1440.png`](evidence/m6d/out/05-two-notes-layer-grown-with-content-1440.png)：2 条时层高随内容增长。
- [`06-ten-notes-entry-with-layer-closed-1440.png`](evidence/m6d/out/06-ten-notes-entry-with-layer-closed-1440.png)：10 条时层仍关闭，右缘入口显示完整的「批注 10」。
- [`07-ten-notes-layer-capped-inner-scroll-1440.png`](evidence/m6d/out/07-ten-notes-layer-capped-inner-scroll-1440.png)：10 条时层高封顶、页脚保留、仅层内滚动。
- [`08-escape-closed-layer-ten-notes-preserved-1440.png`](evidence/m6d/out/08-escape-closed-layer-ten-notes-preserved-1440.png)：Escape 关闭后入口与 10 条草稿仍在。

![第一条批注的自然高度批注层与案台旁入口](evidence/m6d/out/02-first-note-layer-natural-height-1440.png)

## 4. 边界与未在本轮重复证明的部分

- **批注草稿仍只在页面内存与父端缓存中**：M6c 已知的完整重启后草稿清空边界不变；M6d 不宣称跨重启持久化。
- **当前用户桌面完整重启未在本轮重复**：本轮真机证据来自隔离 DSH 与真实 Chrome。生产插件文件已更新并通过根门禁；当前桌面运行中的旧客户端是否需要完整重启/刷新后才能看到 M6d 交互，需现场确认后再作为“当前桌面已生效”证据。
- **未新调用真实模型，也未在真机上重走写回**：本轮仅验证批注交互、批注层与只读保持；写回/撤销继续由根门禁 M6 Host 121 项与历史 M6a 真机记录覆盖。
- **批注层是覆盖在案台上的右侧浮层**：展开时会遮住其下方部分成果与选区条，关掉即恢复；它不替换成果、不建第二份画布，也不改变成果文件。
- **底部选区条并非完全移除**：M6d 去掉的是自建顶部行；选区条在编辑批注时暂时隐藏，取消/保存后回来，保留「带入下一句」与再次写批注的能力。

## 5. 验收建议

1. 刷新/重新载入已更新插件后，右栏应只见 DSH 自身「共享案台」页签，不再有「共享案台 / 成果名 / 修订短号 / 批注 N」自建标题行。
2. 在案台工具坞启用元素或文字选择并点选：批注编辑器应自动贴近选区出现，底部选区条暂时隐藏；直接写入并保存后，右缘出现「批注 1」，批注层保持收起。
3. 点击右缘入口展开：1–2 条时层高应贴合内容；继续追加到 10 条长批注后重开，层应封顶在页面内、页脚可见、只有列表内部滚动；按 Escape 或点「收起批注」后 10 条内容均保留。
