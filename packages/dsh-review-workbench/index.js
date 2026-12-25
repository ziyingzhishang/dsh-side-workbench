/* @local/dsh-review-workbench · Host 半区
 * 只做一件事：把包内同源评审壳的固定资源登记到 dsh-workbench 的进程级
 * extraShellAssets 注册表。评审壳必须与成果同源，才能读取真实成果 iframe 的 DOM。
 * 不注册工具、不启动第二个服务、不读取用户文件。
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const name = 'dsh-review-workbench';
export const inject = [];

const REGISTRY_KEY = Symbol.for('dsh-workbench.extraShellAssets.v1');
const ASSET_NAMES = ['review.html', 'review.css', 'review-shell.js'];

export function apply(ctx) {
  const assetsRoot = fileURLToPath(new URL('./review-assets/', import.meta.url));
  const entries = ASSET_NAMES.map((name) => [name, resolve(assetsRoot, name)]);
  const registry = globalThis[REGISTRY_KEY] instanceof Map ? globalThis[REGISTRY_KEY] : new Map();
  globalThis[REGISTRY_KEY] = registry;
  for (const [name, abs] of entries) registry.set(name, abs);
  const dispose = () => {
    const current = globalThis[REGISTRY_KEY];
    if (!(current instanceof Map)) return;
    for (const [name, abs] of entries) if (current.get(name) === abs) current.delete(name);
    if (!current.size) delete globalThis[REGISTRY_KEY];
  };
  if (ctx && typeof ctx.effect === 'function') ctx.effect(() => dispose, 'dsh-review-workbench: same-origin review assets');
  else if (typeof ctx?.on === 'function') { try { ctx.on('dispose', dispose); } catch { /* 测试无事件总线 */ } }
}
