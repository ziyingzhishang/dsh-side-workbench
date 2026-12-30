/* @local/dsh-workbench · 同源批注壳资源登记
 * 批注壳（review.html / review.css / review-shell.js）由主插件自带并自行登记到
 * `workbench.assets` 服务；原独立 @local/dsh-review-workbench 包已整体并入本包。
 * 批注壳必须与成果同源，才能读取真实成果 iframe 的 DOM。
 * 不注册工具、不启动第二个服务、不读取用户文件。
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { REVIEW_ASSET_NAMES } from './m2-server.js';

export { REVIEW_ASSET_NAMES };

export const REVIEW_ASSET_OWNER = 'dsh-workbench';

/**
 * 把三份固定批注壳资源登记到共享案台的受信资源注册表。
 * 登记失败（重名、非法名称/扩展名、路径校验失败）会回滚本次已登记的条目并抛出；
 * 返回的 disposer 幂等，只按 owner 撤销本次登记的条目。
 *
 * @param {{ register: (name: string, absPath: string, owner: string) => () => void }} assets
 * @param {{ owner?: string, root?: URL }} [options]
 * @returns {() => void}
 */
export function registerReviewAssets(assets, { owner = REVIEW_ASSET_OWNER, root = new URL('../review-assets/', import.meta.url) } = {}) {
  if (!assets || typeof assets.register !== 'function') {
    throw new Error('dsh-workbench review assets require the workbench.assets registry');
  }
  const assetsRoot = fileURLToPath(root);
  const entries = REVIEW_ASSET_NAMES.map((assetName) => [assetName, resolve(assetsRoot, assetName)]);
  const disposers = [];
  const dispose = () => {
    while (disposers.length) {
      const disposer = disposers.pop();
      try { if (typeof disposer === 'function') disposer(); } catch { /* 卸载期尽力而为 */ }
    }
  };
  try {
    for (const [assetName, abs] of entries) {
      const disposer = assets.register(assetName, abs, owner);
      if (typeof disposer !== 'function') throw new Error('workbench.assets.register must return a disposer');
      disposers.push(disposer);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}
