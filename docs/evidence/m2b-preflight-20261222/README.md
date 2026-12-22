# M2b 入口预检证据 · 2026-12-22

对象：安装的 DSH（app.asar 内 `@deepseek-ai/dsh`）与 feat/m2b 基线 `1baa956`。
环境：隔离临时 `DSH_HOME`；真实 DSH Host、真实会话存储、真实文件浏览树、真实 headless Chrome；仅预检插件是临时插件。工作区夹具位于默认工作区下 `m2b-preflight-gate-20261222/`。不调用模型、不使用凭据（首次登录对话框关闭后继续机检）。

结果：7/7 通过。`run.mjs` 为可复跑的真机预检程序；它把两个现有插件复制到临时目录，并只在临时副本中改写 workbench 端口以免占用桌面的 45831，产品代码未改。

| 断言 | 结果 | 证据 |
|---|---|---|
| P1 真实会话 + 工作区 cwd | 通过 | `host-session.json`、`run.mjs` |
| P2 Host 可用 sessionId 查权威会话与 cwd | 通过 | `host-session.json` |
| P3 文档预览接缝观察到点击的 HTML 绝对路径和同一会话 | 通过 | `probe-events.json`、`probe-action.json` |
| P4 点击产生新的导航 revision=1（非恢复态 0） | 通过 | `probe-action.json` |
| P5 公开 `tab.actions.openTab('workbench', {replaceTab:true})` 成功 | 通过 | `probe-action.json` |
| P6 原 HTML 预览被现有 workbench 原位替换，非新造第二套查看器 | 通过 | `after-open.json`、`02-after-click-workbench.png` |
| P7 打开后的共享案台绑定同一真实 session | 通过 | `after-open.json` |

关键观察：点击工作区文件树中的 `entry.html` 后，HTML 预览正文的 keyed 动作接缝
`sidebar.right.tab.document.action`（以已选文档定义 id 为 entry key）拿到 `useTabInfo()`、
文件绝对路径与当前会话；`navigation.revision === 1`。在动作组件的 effect 中调用
`tab.actions.openTab('workbench', { replaceTab: true })` 后，右栏原标签被现有共享案台标签替换，
DOM 中 workbench 已挂载且旧预览消失。`01-workspace-file-before-click.png` 是点击前文件树，
`02-after-click-workbench.png` 是替换后的真实界面。

范围说明：此门只验证「点击后能判别并触发现有案台」的公开承载路线；登记/聚焦、安全校验、
恢复态与失败提示属后续实现与验收，不在本证据文件内宣称完成。
