# M0 迁移与回滚记录

- 迁移时间：2026-12-21 16:26–16:29 CST
- 状态：**M0 已验收（2026-12-21 16:35 CST）。** 代码、测试、文档、profile 链接与真机 smoke 均通过；下一步进入 M1 探针。
- 新仓：`/Users/xudong/Documents/deepseek-harness/dsh-side-workbench`
- 旧源目录：`/Users/xudong/Documents/deepseek-harness/default-workspace/packages/html-live-preview`（至今原样保留，作为快速回退副本；运行时已不再引用）

## 仓库与提交

| 提交 | 内容 |
|---|---|
| `de021d0` `chore: import html-live-preview baseline` | 把旧插件 11 个文件逐文件导入 `packages/html-live-preview`。此时 `diff -qr 旧目录 新目录` 无输出。 |
| HEAD 的第二提交 | 仅 M0 基线：根 workspaces、`package-lock.json`、`.gitignore`、`LICENSE`、`README.md`、`CHANGELOG.md`、`docs/`；改插件 `package.json`（MIT 与 `test` 入口）与 `verify-host.mjs`（响应头断言）。 |

行为代码（`index.js`、`client.js`、`lib/server.js`、`cordis.patch.yml`、夹具）在 M0 中一个字节都没有改。迁移前的逐文件 sha256 清单保存在回退目录的 `old-plugin.sha256`。

## 离线验证

2026-12-21 在新仓根目录执行：

```bash
npm install --ignore-scripts --no-audit --no-fund
npm test
```

结果：**exit 0，三组全过，共 40 行 ✅（含分组标题）。**

- route：2 条路由、无重复 path、POST/GET/HEAD 分派、`requestBody=buffered`、空 body/无 path 均 400。
- client：`documentPreviews` 已显式 inject；优先接管 `html,htm`；slot 注册，文案无 `undefined`。
- host：真实启动服务；39417 被运行中的 DSH 占用，顺延到 39418 并正确报告 `stableOrigin=false`；主文档、相对 JSON、ESM MIME、无/错 token、目录字面逃逸都符合预期；新增并逐字通过：

  ```text
  frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell
  ```

  并断言 `X-Content-Type-Options: nosniff` 与 `Referrer-Policy: no-referrer`。此断言是当前基线的金断言，不表示该策略已是最小权限；M1 收紧策略时应有意更新它。

## Profile 链接切换

目标文件：`~/.dsh/profiles/desktop/package.json`、`pnpm-lock.yaml`、`node_modules/@local/html-live-preview`、`node_modules/.pnpm/lock.yaml`。

| 项 | 切换前 | 切换后 |
|---|---|---|
| `package.json` 依赖 | `link:/Users/xudong/Documents/deepseek-harness/default-workspace/packages/html-live-preview` | `link:/Users/xudong/Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview` |
| `node_modules` 链接 | `../../../../../Documents/deepseek-harness/default-workspace/packages/html-live-preview` | `../../../../../Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview` |
| `pnpm-lock.yaml` specifier | 旧绝对 link | 新绝对 link |
| lock 的 version | `link:../../../Documents/deepseek-harness/default-workspace/packages/html-live-preview` | `link:../../../Documents/deepseek-harness/dsh-side-workbench/packages/html-live-preview` |

实际更新命令（用与 profile 的 `packageManager` 元数据一致的 pnpm；不跑生命周期脚本）：

```bash
npx --yes pnpm@11.28.5 --dir "$HOME/.dsh/profiles/desktop" install --ignore-scripts --prefer-offline
```

- profile 的 `.modules.yaml` 记录 `packageManager: pnpm@11.28.5`，用系统默认的 pnpm 10 会因 store/布局不同要求清除 modules，所以必须用 `11.28.5`。
- 离线模式会报 `huashu-design` 的 Git tarball 不在 store 中；联网后本次 8.5 秒完成。pnpm 汇报清理了 12 个内部旧包，但顶层目录快照前后无条目减少，`package.json` 的 **13/13 个直接依赖**都仍存在且可读；`diff` 确认 `package.json` 只改一行，根 lock 只改该 link 的 specifier/version。
- 切换后 `test "$(readlink -f ...)" = ".../dsh-side-workbench/packages/html-live-preview"` 通过，入口 `import('./index.js')` 仍导出 `apply,inject,name`；当前进程 `/health` 返回 `{"ok":true,"port":39417,"mounts":1}`。
- **当前 DSH 进程在重启前仍持有内存里已加载的旧模块。** 链接已切换不等于真机已重新加载；M0 真机 smoke 必须在重启后完成。

切换前备份（不要提交进仓库）：

```text
/Users/xudong/Documents/deepseek-harness/.m0-backup-20261221-162606/
  package.json                 sha256 d32294735d01a0770dda57ad0a88183db7ea5b91f68777103792bdb3bb01c2b7
  pnpm-lock.yaml               sha256 a389ca674e09cfcd1e80c09bccd8fa5ad4caff57b57a23f882c3c336b2c35751
  node_modules-link.txt
  modules.yaml
  pnpm-internal-lock.yaml
  old-plugin.sha256
  node_modules.before-m0relink/  （APFS 克隆，657M，含完整的旧链接状态）
```

## 回滚（恢复到切换前）

先正常退出 DSH，再在终端执行（不要在本会话里直接退出 DSH）：

```bash
P="$HOME/.dsh/profiles/desktop"
BK="/Users/xudong/Documents/deepseek-harness/.m0-backup-20261221-162606"

# 1. 确认备份存在
test -f "$BK/package.json" && test -d "$BK/node_modules.before-m0relink"

# 2. 恢复 package 与根 lock
cp "$BK/package.json" "$P/package.json"
cp "$BK/pnpm-lock.yaml" "$P/pnpm-lock.yaml"

# 3. 用快照恢复 node_modules 的链接状态（先移走当前目录，不直接 rm）
mv "$P/node_modules" "$P/node_modules.m0-relinked"
cp -c -R "$BK/node_modules.before-m0relink" "$P/node_modules"

# 4. 核对确实回到旧目录
readlink -f "$P/node_modules/@local/html-live-preview"
# 期望 .../default-workspace/packages/html-live-preview

# 5. 重新启动 DSH，按 compatibility.md 的 smoke 清单确认旧预览
```

旧源目录目前仍在原处，因此以上回滚能直接重链。若以后把它归档/删除，回滚可以用新仓的首个提交恢复一份逐字节相同的旧目录：`git -C /Users/xudong/Documents/deepseek-harness/dsh-side-workbench archive de021d0 packages/html-live-preview | tar -x -C /Users/xudong/Documents/deepseek-harness/default-workspace`。

## M0 验收核对

| 项 | 状态 | 证据 |
|---|---|---|
| 独立仓、MIT、根 workspaces、文档 | 完成 | 本文件、README、LICENSE、CHANGELOG、`git log` |
| 1:1 迁移、不加功能 | 完成 | 首提交 `de021d0`；与旧目录 `diff -qr`；行为代码零修改 |
| `npm test` 全绿、`frame-ancestors` 金断言 | 完成 | 2026-12-21 exit 0；三组全过；host 断言逐字通过 |
| profile 运行时引用指向新仓 | 完成 | 四处链接已核对；旧路径在活跃配置中 0 命中（历史 `.bak-*` 不算运行时引用） |
| 真机原预览仍正常 | 完成 | 用户正常重启 DSH 后打开 `hlp-selfcheck/index.html`，确认自检页六行全绿并回复「M0 smoke 通过」（2026-12-21 16:35 CST）；新进程（PID 19160）从新仓路径提供 39417 服务。 |
| 旧目录不再被引用 | 完成（运行时） | `package.json` / lock / 内部 lock / `.modules.yaml` 均无旧路径；目录暂留作回退副本，后续可在确认无需快速回退后归档或删除 |

## 验收结论

M0 全部验收项通过。用户确认取代了等待项；本记录不把离线测试当作真机证据。下一阶段按顺序只启动 M1 第一条探针。
