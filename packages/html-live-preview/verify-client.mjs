// 离线验证 client.js：用假 ctx 真跑 apply()，断言注册确实发生。
// 关键防线：假 ctx 里的服务**只能**来自 plugin.inject 声明 —— 复现 Cordis 真实语义。
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./client.js', import.meta.url), 'utf8');

// 1) 伪造模块加载器容器
let mod = null;
globalThis.window = {
  __ModuleLoader__: { load: (m) => { mod = m; } },
};
new Function(src)();

if (!mod || typeof mod.factory !== 'function') {
  console.error('❌ factory 未注册'); process.exit(1);
}
if (mod.id !== '@local/html-live-preview') {
  console.error('❌ module id 不对:', mod.id); process.exit(1);
}

// 2) 伪造 require('react')
const React = {
  createElement: (type, props, ...kids) => ({ type, props, kids }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useCallback: (f) => f,
  useMemo: (f) => f(),
  useRef: (v) => ({ current: v }),
};
const require = (id) => {
  if (id === 'react') return React;
  throw new Error('unexpected require: ' + id);
};

const plugin = mod.factory(require);
console.log('plugin.name =', plugin.name);
console.log('plugin.inject =', JSON.stringify(plugin.inject));

// 3) 断言工具
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++; };

// 4) 假 ctx：只挂 plugin.inject 声明的服务（旧版直接把 documentPreviews 塞进来，
//    等于替插件补上漏声明的 inject，导致假通过 —— 这正是本次缺陷未被发现的根因）。
const calls = { previews: [], slots: [], locale: [] };
const services = {
  slots: {
    inject: (slotName, fn) => { fn(); return () => {}; },
    register: (meta, comp) => { calls.slots.push({ meta, comp }); return () => {}; },
  },
  locale: {
    bind: (ns) => (k) => `[${ns}]${k}`,
    register: (ns, dict) => { calls.locale.push(ns); return () => {}; },
  },
  documentPreviews: {
    register: (def) => { calls.previews.push(def); return () => {}; },
  },
};
const declared = new Set(Array.isArray(plugin.inject) ? plugin.inject : []);
ok(declared.has('documentPreviews'),
  `plugin.inject 声明了跨插件服务 documentPreviews (实际 = ${JSON.stringify([...declared])})`);

const ctx = { effect: (fn) => { const d = fn(); return d; } };
for (const [name, impl] of Object.entries(services)) {
  if (declared.has(name)) ctx[name] = impl;
}

try {
  plugin.apply(ctx);
} catch (err) {
  console.error('❌ apply() 抛错（多半是漏声明 inject 的跨插件服务）:', err && err.message);
  process.exit(1);
}

// 5) 断言
ok(calls.previews.length === 1, `documentPreviews.register 调用次数 = ${calls.previews.length} (期望 1)`);
const def = calls.previews[0] || {};
ok(def.priority === 'extension', `priority = ${JSON.stringify(def.priority)} (期望 extension，才能盖过 builtin)`);
ok(Array.isArray(def.extensions) && def.extensions.join(',') === 'html,htm', `extensions = ${JSON.stringify(def.extensions)}`);
ok(typeof def.id === 'string' && def.id.length > 0, `id = ${JSON.stringify(def.id)}`);
ok(def.loading === 'bytes-complete', `loading = ${JSON.stringify(def.loading)}`);
ok(typeof def.title === 'function', 'title 是函数');

ok(calls.slots.length === 1, `slots.register 调用次数 = ${calls.slots.length} (期望 1)`);
const slot = calls.slots[0] || {};
ok(slot.meta && slot.meta.name === 'sidebar.right.tab.document', `slot.name = ${JSON.stringify(slot.meta && slot.meta.name)}`);
ok(slot.meta && slot.meta.key === def.id, `slot.key 与 definition.id 一致 (${JSON.stringify(slot.meta && slot.meta.key)})`);
ok(typeof slot.comp === 'function', '渲染组件是函数');

// ★ 回归防线：t 是箭头函数（bind 返回 (key,params)=>string），不是字典对象。
//   渲染体必须用 t('failed') 而非 t.failed —— 后者恒为 undefined，
//   失败态文案会渲染成 "undefined：<err>"。
const FLAT = [];
(function walk(node) {
  if (node == null) return;
  if (typeof node === 'string') { FLAT.push(node); return; }
  if (Array.isArray(node)) { node.forEach(walk); return; }
  if (typeof node === 'object') {
    if (typeof node.type === 'string') {
      // 宿主标签
    }
    walk(node.kids);
    return;
  }
})(slot.comp({ t: (k) => `<${k}>`, resourceAddress: undefined, useResource: undefined }));
const text = FLAT.join('|');
ok(!text.includes('undefined'), `渲染体文案无 undefined（实际 = ${JSON.stringify(text)}）`);
ok(text.includes('<resolving>') || text.includes('<loading>'), `idle 态取到本地化文案（实际 = ${JSON.stringify(text)}）`);

console.log('\n' + (fail === 0 ? '✅ 全部通过：apply() 确实会注册接管定义与渲染体' : `❌ ${fail} 项失败`));
process.exit(fail === 0 ? 0 : 1);
