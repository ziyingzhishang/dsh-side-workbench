// 离线验证探针 1 的 Client 装配；它不能替代 DSH 真机重启探针。
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./client.js', import.meta.url), 'utf8');
let mod = null;
globalThis.window = { __ModuleLoader__: { load: (m) => { mod = m; } } };
new Function(src)();

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++; };

ok(mod && mod.id === '@local/dsh-workbench', 'module id 是 @local/dsh-workbench');
const React = {
  createElement: (type, props, ...kids) => ({ type, props, kids }),
};
const plugin = mod.factory((id) => {
  if (id === 'react') return React;
  throw new Error('unexpected require: ' + id);
});
ok(Array.isArray(plugin.inject), 'plugin.inject 是数组');
const declared = new Set(plugin.inject || []);
ok(declared.has('sidebarRightTabs'), 'inject 显式声明 sidebarRightTabs');
ok(declared.has('slots'), 'inject 显式声明 slots');

const calls = { types: [], slots: [] };
const ctx = {
  effect: (fn) => fn(),
};
const services = {
  sidebarRightTabs: {
    register: (def) => { calls.types.push(def); return () => {}; },
  },
  slots: {
    inject: (_slot, fn) => { fn(); return () => {}; },
    register: (meta, comp) => { calls.slots.push({ meta, comp }); return () => {}; },
  },
};
for (const [name, impl] of Object.entries(services)) {
  if (declared.has(name)) ctx[name] = impl;
}
plugin.apply(ctx);

const p1Types = calls.types.filter((def) => def.kind === 'workbench-probe1');
ok(p1Types.length === 1, 'sidebarRightTabs 里恰有一个探针 1 页面 kind');
const type = p1Types[0] || {};
ok(type.kind === 'workbench-probe1', 'kind 是 workbench-probe1');
ok(typeof type.title === 'function' && type.title().includes('M1 探针 1'), '标题可读且带探针名');
ok(Array.isArray(type.guide) && type.guide.length === 1, '引导页只有一个探针 1 入口');
ok(typeof type.guide?.[0]?.title === 'function' && type.guide[0].title().includes('页面标签'), '引导入口标题明确');
const p1Slots = calls.slots.filter((slot) => slot.meta?.key === type.id);
ok(p1Slots.length === 1, '探针 1 正文 slot 注册一次');
ok(p1Slots[0]?.meta?.name === 'sidebar.right.pane.tab', '正文注册到正式页签席位');
ok(p1Slots[0]?.meta?.key === type.id, '正文 slot key 等于 tab definition.id');

const body = p1Slots[0]?.comp;
function flatten(node, out = []) {
  if (node == null || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((child) => flatten(child, out)); return out; }
  if (typeof node === 'object') {
    if (typeof node.props === 'object' && node.props && node.props.children !== undefined) flatten(node.props.children, out);
    flatten(node.kids, out);
  }
  return out;
}

const firstTitle = type.title();
const fresh = body({
  useTabInfo: () => ({ tab: { title: firstTitle }, panel: { id: 'p' } }),
});
const freshText = flatten(fresh).join('|');
ok(fresh?.props?.['data-side-workbench-probe-state'] === 'fresh', '同一加载中打开的正文标为 fresh');
ok(freshText.includes('本次加载中新打开'), '新开文案');
ok(freshText.includes(firstTitle), '正文显示打开时固定标题');

const restored = body({
  useTabInfo: () => ({ tab: { title: 'M1 探针 1 · OLD123' }, panel: { id: 'p' } }),
});
const restoredText = flatten(restored).join('|');
ok(restored?.props?.['data-side-workbench-probe-state'] === 'restored', '标题来自旧加载时标为 restored');
ok(restoredText.includes('已恢复'), '恢复文案');
ok(restoredText.includes('OLD123'), '恢复时显示旧加载的固定标题');
ok(!restoredText.includes('undefined'), '渲染文案不含 undefined');

console.log('\n' + (fail === 0 ? '✅ 探针 1 离线装配与判读通过（仍待真机重启验证）' : `❌ ${fail} 项失败`));
process.exit(fail === 0 ? 0 : 1);
