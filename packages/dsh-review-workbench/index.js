/* @local/dsh-review-workbench · Host 半区
 * 只做一件事：把包内同源评审壳的固定资源登记到 dsh-workbench 提供的
 * `ctx.workbench.assets` 服务。评审壳必须与成果同源，才能读取真实成果 iframe 的 DOM。
 * 不注册工具、不启动第二个服务、不读取用户文件。
 *
 * R3-4：不再直接读写进程级 globalThis 注册表；依赖通过 Cordis inject 声明。
 * 登记失败（与其它插件重名或资源校验不通过）会回滚本插件已登记的条目并抛出，
 * 卸载时只按 owner 撤销自己登记的条目。
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const name = 'dsh-review-workbench';
export const inject = ['workbench'];

const ASSET_NAMES = ['review.html', 'review.css', 'review-shell.js'];

export function apply(ctx) {
  const assets = ctx?.workbench?.assets;
  if (!assets || typeof assets.register !== 'function') {
    throw new Error('dsh-review-workbench requires the workbench.assets service from dsh-workbench');
  }
  const assetsRoot = fileURLToPath(new URL('./review-assets/', import.meta.url));
  const entries = ASSET_NAMES.map((assetName) => [assetName, resolve(assetsRoot, assetName)]);
  const disposers = [];
  const dispose = () => {
    while (disposers.length) {
      const disposer = disposers.pop();
      try { if (typeof disposer === 'function') disposer(); } catch { /* 卸载期尽力而为 */ }
    }
  };
  try {
    for (const [assetName, abs] of entries) {
      const disposer = assets.register(assetName, abs, name);
      if (typeof disposer !== 'function') throw new Error('workbench.assets.register must return a disposer');
      disposers.push(disposer);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  try {
    if (ctx && typeof ctx.effect === 'function') {
      ctx.effect(() => dispose, 'dsh-review-workbench: same-origin review assets');
    } else if (typeof ctx?.on === 'function') {
      ctx.on('dispose', dispose);
    } else {
      throw new Error('dsh-review-workbench requires ctx.effect or a dispose event');
    }
  } catch (error) {
    dispose();
    throw error;
  }
}
