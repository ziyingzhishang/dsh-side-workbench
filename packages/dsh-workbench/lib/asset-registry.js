// R3-4：共享案台受信壳资产的显式注册表。
//
// 由 dsh-workbench Host 插件在 Cordis 服务 `ctx.workbench.assets` 上提供；
// 评审壳等受信同源资源包通过 `inject = ['workbench']` 取得并登记。不再由
// 各插件直接读写进程级 globalThis 符号。注册表只做登记/归属/冲突校验，
// 请求时仍由 M2Server 做 realpath 边界、扩展名与响应预算校验。

import { isAbsolute, resolve } from 'node:path';
import { statSync } from 'node:fs';

const ASSET_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ASSET_EXTS = new Set(['.html', '.css', '.js']);
const MAX_OWNER_LENGTH = 128;

function assetExtension(name) {
  const match = /\.[^.]+$/.exec(name);
  return match ? match[0].toLowerCase() : '';
}

function requireSafePath(absPath) {
  if (typeof absPath !== 'string' || absPath.length === 0 || absPath.includes('\0')) {
    throw new Error('asset path must be a non-empty absolute path');
  }
  if (!isAbsolute(absPath)) throw new Error('asset path must be absolute');
  // 拒绝明显的段穿越；最终仍以 realpath 边界为准（见 M2Server._serveFile）。
  if (absPath.split(/[\\/]+/).includes('..')) throw new Error('asset path must not contain ..');
  const normalized = resolve(absPath);
  let stat;
  try {
    stat = statSync(normalized);
  } catch {
    throw new Error('asset file does not exist');
  }
  if (!stat.isFile()) throw new Error('asset path must be a regular file');
  return normalized;
}

function requireOwner(owner) {
  if (typeof owner !== 'string' || owner.trim().length === 0) throw new Error('asset owner required');
  if (owner.length > MAX_OWNER_LENGTH) throw new Error('asset owner too long');
  return owner.trim();
}

export class WorkbenchAssetRegistry {
  #entries = new Map();

  /**
   * 登记一个固定受信壳资产。名称重复（无论 owner 是否相同）都拒绝；返回
   * 幂等的撤销函数，只允许原 owner/原路径撤销自己登记的条目。
   */
  register(name, absPath, owner) {
    if (typeof name !== 'string' || !ASSET_NAME_RE.test(name)) throw new Error('invalid asset name');
    if (!ASSET_EXTS.has(assetExtension(name))) throw new Error('unsupported asset extension');
    const safeOwner = requireOwner(owner);
    if (this.#entries.has(name)) throw new Error(`asset already registered: ${name}`);
    const normalizedPath = requireSafePath(absPath);
    const entry = { name, absPath: normalizedPath, owner: safeOwner };
    this.#entries.set(name, entry);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (this.#entries.get(name) === entry) this.#entries.delete(name);
    };
  }

  /** 仅 owner 可撤销；返回是否实际删除。 */
  unregister(name, owner) {
    const entry = this.#entries.get(name);
    if (!entry) return false;
    if (entry.owner !== owner) return false;
    this.#entries.delete(name);
    return true;
  }

  /** 返回登记资源的绝对路径；未登记返回 null。 */
  get(name) {
    const entry = this.#entries.get(name);
    return entry ? entry.absPath : null;
  }

  /** 诊断/测试用的只读快照，不泄露路径。 */
  list() {
    return [...this.#entries.values()].map(({ name, owner }) => ({ name, owner }));
  }

  get size() {
    return this.#entries.size;
  }
}
