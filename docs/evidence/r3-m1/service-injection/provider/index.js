// R3-M1 / R3-4 准入探针：只验证 Cordis 服务注入、注册校验与生命周期，不是生产实现。
const ASSET_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ASSET_EXT_RE = /\.(?:html|css|js)$/i;

function createAssetService() {
  const entries = new Map();
  const register = (name, absPath, owner = 'anonymous') => {
    if (!ASSET_NAME_RE.test(name)) throw new Error('invalid asset name');
    if (!ASSET_EXT_RE.test(name)) throw new Error('unsupported asset extension');
    if (typeof absPath !== 'string' || !absPath.startsWith('/')) throw new Error('asset path must be absolute');
    if (entries.has(name)) throw new Error(`asset already registered: ${name}`);
    entries.set(name, { absPath, owner });
    return () => {
      const current = entries.get(name);
      if (current && current.owner === owner && current.absPath === absPath) entries.delete(name);
    };
  };
  return {
    register,
    unregister(name, owner) {
      const current = entries.get(name);
      if (!current) return false;
      if (owner !== undefined && current.owner !== owner) return false;
      entries.delete(name);
      return true;
    },
    get: (name) => entries.get(name)?.absPath ?? null,
    list: () => [...entries].map(([name, entry]) => ({ name, owner: entry.owner })),
  };
}

export const name = 'r3m1-provider';

export function apply(ctx) {
  const assets = createAssetService();
  ctx.provide('workbench', { assets });
}
