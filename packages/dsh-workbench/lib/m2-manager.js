// 共享案台 M2a 管理器：持久的多成果、恢复/过期、稳定 origin 的 capability 生命周期、
// 按需文件监听。纯 Node；存储域由真实 DSH 注入，也可用内存 fake 离线测试。

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, statSync, lstatSync, realpathSync, watch } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep, relative } from 'node:path';
import {
  ERROR_CODES, WorkbenchError, makeRevisionId, isValidReceipt, cleanText, LIMITS,
  createSessionRecord, createWorkbenchRecord, createArtifactRecord, validateSessionRecord,
  validateWorkbenchRecord, makeTarget, newReceipt, buildM2Citation, publicTarget,
  M2_SCHEMA_VERSION, M2_MAX_WATCHERS, HTML_TYPE, HTML_ADAPTER_ID, HTML_VIEWER_ID, HTML_LAYOUT,
} from '../../workbench-core/index.js';

const HTML_EXT = new Set(['.html', '.htm']);
const MAX_WALK_DEPTH = 8;
const MAX_WALK_FILES = 1000;
const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn']);
const STORAGE_DOMAIN_NAME = 'side_workbench';

// 修订范围 = 入口 + 它自己（含传递）引用的资源。只做静态相对路径扫描：不解析运行时才拼出的
// 地址、不跟随绝对 URL；另一个 HTML 入口是独立成果边界，永远不算依赖。这样同目录注册多少
// 兄弟成果都不改变一件成果的修订，兄弟的入口/私有资源也不泄露进来。
const HTML_REF_ATTR = /\b(?:src|href|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const SRCSET_ATTR = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const CSS_URL_REF = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi;
const CSS_IMPORT_REF = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/gi;
const SCRIPT_BODY = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
const STYLE_BODY = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const STYLE_ATTR = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
// JS 先经 maskJsSource：注释变空白、字符串/模板字面量变 §n§ 占位，再匹配 import/export。
// 这样多行 import { ... } from / export { ... } from、跨行 import(...) 都能识别，而注释、
// 字符串正文或普通语句里出现的 “from "./x"” 文本不会被当成依赖。
const JS_FROM_MASKED = /\b(?:import|export)\b[^;]*?\bfrom\s*\u00a7(\d+)\u00a7/g;
const JS_SIDE_EFFECT_MASKED = /\bimport\s*\u00a7(\d+)\u00a7/g;
const JS_DYNAMIC_MASKED = /\bimport\s*\(\s*\u00a7(\d+)\u00a7\s*\)/g;

function collectRefs(re, text, out) {
  for (const m of text.matchAll(re)) {
    const value = m[1] ?? m[2] ?? m[3];
    if (typeof value === 'string') out.push(value);
  }
}

/** 只在真正的样式来源上调用：去掉 CSS 注释后收集 url()/@import 候选。 */
function collectCssRefs(css, out) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  collectRefs(CSS_URL_REF, clean, out);
  collectRefs(CSS_IMPORT_REF, clean, out);
}

/** JS 词法近似：去掉注释（保留换行），把字符串/模板字面量换成 §n§ 占位符并记回原值。 */
function maskJsSource(source) {
  const strings = [];
  let out = '';
  let i = 0;
  const n = source.length;
  const mask = (value) => { strings.push(value); out += '\u00a7' + (strings.length - 1) + '\u00a7'; };
  function skipQuoted(start, quote) {
    let j = start + 1;
    while (j < n) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === quote) return j + 1;
      if (ch === '\n') return j;
      j += 1;
    }
    return j;
  }
  function skipTemplateExpr(start) {
    let j = start;
    let depth = 1;
    while (j < n) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '"' || ch === "'") { j = skipQuoted(j, ch); continue; }
      if (ch === '`') { j = skipTemplate(j); continue; }
      if (ch === '/' && source[j + 1] === '/') { j += 2; while (j < n && source[j] !== '\n') j += 1; continue; }
      if (ch === '/' && source[j + 1] === '*') {
        j += 2;
        while (j < n && !(source[j] === '*' && source[j + 1] === '/')) j += 1;
        j = Math.min(n, j + 2);
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; if (depth === 0) return j + 1; }
      j += 1;
    }
    return j;
  }
  function skipTemplate(start) {
    let j = start + 1;
    while (j < n) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '`') return j + 1;
      if (ch === '$' && source[j + 1] === '{') { j = skipTemplateExpr(j + 2); continue; }
      j += 1;
    }
    return j;
  }
  while (i < n) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i = Math.min(n, i + 2);
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipQuoted(i, ch);
      mask(source.slice(i + 1, end > i + 1 && source[end - 1] === ch ? end - 1 : end));
      i = end;
      continue;
    }
    if (ch === '`') {
      const end = skipTemplate(i);
      mask(source.slice(i + 1, Math.max(i + 1, end - 1)));
      i = end;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { code: out, strings };
}

/** 提取 JS 模块中的相对 import/export-from/dynamic import 说明符（多行与空白均允许）。 */
function collectJsRefs(source, out) {
  const { code, strings } = maskJsSource(source);
  const take = (m) => {
    const value = strings[Number(m[1])];
    if (typeof value === 'string' && value.startsWith('.')) out.push(value);
  };
  for (const m of code.matchAll(JS_FROM_MASKED)) take(m);
  for (const m of code.matchAll(JS_SIDE_EFFECT_MASKED)) take(m);
  for (const m of code.matchAll(JS_DYNAMIC_MASKED)) take(m);
}

/** M2 宿主机错误码；叠加在 core 领域码之上。 */
export const M2_HOST_CODES = Object.freeze({
  STORAGE_UNAVAILABLE: 'STORAGE_UNAVAILABLE',
  STORAGE_WRITE: 'STORAGE_WRITE',
  HOST_UNAVAILABLE: 'HOST_UNAVAILABLE',
  INVALID_PATH: 'INVALID_PATH',
  OUT_OF_CWD: 'OUT_OF_CWD',
  NOT_FOUND: 'NOT_FOUND',
  READ_FAILED: 'READ_FAILED',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
});

const SESSION_SCHEMA = { parse(value) { return validateSessionRecord(value); } };
const WORKBENCH_SCHEMA = { parse(value) { return validateWorkbenchRecord(value); } };

export const M2_DOMAIN_SPEC = Object.freeze({
  name: STORAGE_DOMAIN_NAME,
  version: M2_SCHEMA_VERSION,
  tables: {
    sessions: { valueSchema: SESSION_SCHEMA },
    workbenches: { valueSchema: WORKBENCH_SCHEMA },
  },
});

// 只在用户显式选择“移除损坏记录并重试”时使用。宿主把坏记录另存备份，不会悄悄覆盖。
export const M2_REPAIR_SPEC = Object.freeze({
  ...M2_DOMAIN_SPEC,
  invalidRecords: 'backup-and-skip',
});

function httpSafeMessage(err) {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err.slice(0, 400);
  const code = err.code ? `${err.code}: ` : '';
  return (code + (err.message || err.name || '操作失败')).slice(0, 400);
}

export class M2Manager {
  constructor({ now, randomHex, debounceMs = 100, storageFacility = null, port = 45831 } = {}) {
    this._now = now || (() => Date.now());
    this._randomHex = randomHex || (() => randomBytes(4).toString('hex'));
    this._debounceMs = debounceMs;
    this.port = port;
    this._facility = storageFacility;
    this._domain = null;
    this._storage = { ok: false, status: storageFacility ? 'closed' : 'error', error: storageFacility ? null : '宿主未提供 storageDomain', canRepair: false, repaired: false };
    this._server = { ok: false, error: null, code: null };
    this._sessions = new Map();
    this._workbenches = new Map();
    this._caps = new Map(); // token -> { sessionId, artifactId }
    this._runtime = new Map(); // sessionId -> { seq, status, error, timing, availability: Map, cap: {token, artifactId}|null }
    this._watchers = new Map(); // key -> { watcher, timer, sessionId, artifactId, root }
    this._watchUnavailable = new Set();
    this._queue = Promise.resolve();
    this._disposed = false;
    this._storageRepaired = false;
  }

  // ———————————————————— 持久层 ————————————————————

  /** 打开持久域；真实 DSH 和离线 fake 都从同一入口过。失败保留可见状态，不建新记录覆盖旧状态。 */
  async init() {
    if (this._domain) return true;
    if (!this._facility) {
      this._storage = { ok: false, status: 'error', error: '宿主未提供 storageDomain', canRepair: false, repaired: false };
      return false;
    }
    this._storage = { ok: true, status: 'opening', error: null, canRepair: false, repaired: false };
    let openedDomain = null;
    try {
      const domain = await this._facility.open(M2_DOMAIN_SPEC);
      openedDomain = domain;
      await this._afterDomainOpen(domain);
      return true;
    } catch (err) {
      this._domain = null;
      this._resetInMemoryState();
      if (openedDomain && typeof openedDomain.close === 'function') {
        try { await openedDomain.close(); } catch { /* 打开失败后的关闭尽力而为 */ }
      }
      const code = err && err.code ? String(err.code) : '';
      this._storage = {
        ok: false, status: 'error', error: httpSafeMessage(err),
        canRepair: code === 'invalid-record' || /invalid-record|invalid record/i.test(String(err && err.message)),
        repaired: false,
      };
      return false;
    }
  }

  /** 用户在可见失败上选择“移除损坏记录并重试”：宿主 backup-and-skip，另存坏记录后打开空域。 */
  async repairStorage() {
    if (this._domain) return true;
    if (!this._facility) return false;
    this._storage = { ok: true, status: 'repairing', error: null, canRepair: false, repaired: false };
    let openedDomain = null;
    try {
      const domain = await this._facility.open(M2_REPAIR_SPEC);
      openedDomain = domain;
      this._storageRepaired = true;
      await this._afterDomainOpen(domain);
      this._storage = { ...this._storage, repaired: true };
      return true;
    } catch (err) {
      this._domain = null;
      this._resetInMemoryState();
      if (openedDomain && typeof openedDomain.close === 'function') {
        try { await openedDomain.close(); } catch { /* 修复失败后的关闭尽力而为 */ }
      }
      this._storage = { ok: false, status: 'error', error: httpSafeMessage(err), canRepair: false, repaired: false };
      return false;
    }
  }

  /** 域打开失败时不能留下半套内存记录或 watcher，避免 state/context 把旧数据当成当前。 */
  _resetInMemoryState() {
    for (const entry of this._watchers.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.watcher.close(); } catch { /* 忽略 */ }
    }
    this._watchers.clear();
    this._watchUnavailable.clear();
    this._sessions.clear();
    this._workbenches.clear();
    this._runtime.clear();
    this._caps.clear();
  }

  async retryStorage() {
    if (this._domain) {
      this._storage = { ...this._storage, ok: true, status: 'ready', error: null };
      return true;
    }
    return this.init();
  }

  async _afterDomainOpen(domain) {
    this._domain = domain;
    this._sessions.clear();
    this._workbenches.clear();
    const sessions = domain.table('sessions');
    const workbenches = domain.table('workbenches');
    for (const [, rec] of workbenches.entries()) {
      validateWorkbenchRecord(rec);
      this._workbenches.set(rec.id, structuredClone(rec));
    }
    for (const [, rec] of sessions.entries()) {
      validateSessionRecord(rec);
      this._sessions.set(rec.sessionId, structuredClone(rec));
      this._runtime.delete(rec.sessionId);
    }
    this._storage = { ok: true, status: 'ready', error: null, canRepair: false, repaired: this._storageRepaired };
    // 恢复时必须重新做 realpath/存在性/摘要校验，不能相信落盘时的旧摘要。
    await this._run(async () => {
      for (const sessionId of [...this._sessions.keys()]) {
        const changed = this._recoverSession(sessionId);
        if (changed) {
          const next = this._sessions.get(sessionId);
          validateSessionRecord(next);
          await this._put('sessions', sessionId, next);
        }
      }
    });
    this._syncWatchers();
  }

  _run(fn) {
    const next = this._queue.then(fn, fn);
    this._queue = next.then(() => undefined, () => undefined);
    return next;
  }

  _requireDomain() {
    if (!this._domain) throw new WorkbenchError(M2_HOST_CODES.STORAGE_UNAVAILABLE, this._storage.error || '成果状态存储尚不可用');
  }

  async _put(tableName, key, value) {
    this._requireDomain();
    try {
      await this._domain.table(tableName).put(key, value);
      this._storage = { ...this._storage, ok: true, status: 'ready', error: null };
    } catch (err) {
      this._storage = { ...this._storage, ok: false, status: 'write-error', error: httpSafeMessage(err), canRepair: false };
      throw new WorkbenchError(M2_HOST_CODES.STORAGE_WRITE, '成果状态写入失败：' + httpSafeMessage(err));
    }
  }

  async _delete(tableName, key) {
    this._requireDomain();
    try {
      await this._domain.table(tableName).delete(key);
      this._storage = { ...this._storage, ok: true, status: 'ready', error: null };
    } catch (err) {
      this._storage = { ...this._storage, ok: false, status: 'write-error', error: httpSafeMessage(err), canRepair: false };
      throw new WorkbenchError(M2_HOST_CODES.STORAGE_WRITE, '成果状态删除失败：' + httpSafeMessage(err));
    }
  }

  // ———————————————————— 路径与修订 ————————————————————

  _validatePresent({ cwd, path }) {
    if (typeof cwd !== 'string' || cwd.length === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '缺少会话工作目录');
    if (typeof path !== 'string' || path.length === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '缺少 path');
    const absPath = resolve(cwd, path);
    if (!HTML_EXT.has(extname(absPath).toLowerCase())) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '只接受 .html/.htm');
    let cwdReal, pathReal;
    try { cwdReal = realpathSync(cwd); pathReal = realpathSync(absPath); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '路径不存在或不可读'); }
    if (pathReal !== cwdReal && !pathReal.startsWith(cwdReal + sep)) throw new WorkbenchError(M2_HOST_CODES.OUT_OF_CWD, '真实路径超出会话 cwd（符号链接逃逸拒绝）');
    if (basename(pathReal).startsWith('.')) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '点开头文件名不能作为成果入口');
    let st;
    try { st = statSync(pathReal); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '文件不可读'); }
    if (!st.isFile()) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '目标不是普通文件');
    if (st.size === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '空文件拒绝');
    return { cwdReal, pathReal, root: dirname(pathReal), entryName: basename(pathReal) };
  }

  /** 从一个文件里提取候选相对引用；返回原始字符串，解析与安全校验交给 _resolveReference。 */
  _references(abs, content) {
    const ext = extname(abs).toLowerCase();
    const refs = [];
    const htmlLike = ext === '.html' || ext === '.htm' || ext === '.svg';
    if (htmlLike) {
      const text = content.toString('utf8');
      // 注释不是引用。脚本正文单独走 JS 扫描；其余标记才作为属性来源。
      const markup = text.replace(/<!--[\s\S]*?-->/g, ' ');
      for (const m of markup.matchAll(SCRIPT_BODY)) collectJsRefs(m[1], refs);
      // 去掉脚本正文后再找 <style>：JS 字符串里的 "<style>url(...)</style>" 不是样式来源。
      const withoutScripts = markup.replace(/(<script\b[^>]*>)[\s\S]*?(<\/script\s*>)/gi, '$1$2');
      for (const m of withoutScripts.matchAll(STYLE_BODY)) collectCssRefs(m[1], refs);
      // 去掉样式正文后再扫属性：CSS 正文里的 "src=..." 文本不是 HTML 属性。
      const tags = withoutScripts.replace(/(<style\b[^>]*>)[\s\S]*?(<\/style\s*>)/gi, '$1$2');
      collectRefs(HTML_REF_ATTR, tags, refs);
      for (const m of tags.matchAll(SRCSET_ATTR)) {
        const value = m[1] ?? m[2] ?? m[3] ?? '';
        for (const part of value.split(',')) {
          const url = part.trim().split(/\s+/)[0];
          if (url) refs.push(url);
        }
      }
      // 只有 style 属性（含 SVG 的 style 属性）才跑 CSS 扫描；其他属性、正文、脚本正文都不跑。
      for (const m of tags.matchAll(STYLE_ATTR)) collectCssRefs(m[1] ?? m[2] ?? m[3] ?? '', refs);
    } else if (ext === '.css') {
      collectCssRefs(content.toString('utf8'), refs);
    } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      collectJsRefs(content.toString('utf8'), refs);
    }
    // JS 说明符只接受相对路径（collectJsRefs 已过滤）；HTML/CSS 里的裸文件名按所在目录相对解析。
    return refs;
  }

  /** 相对引用 → 根内的普通文件真实路径；越界、符号链接、其他 HTML 入口与非法路径都返回 null。 */
  _resolveReference(root, baseFile, raw) {
    let s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || s.startsWith('#')) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//')) return null;
    s = s.split(/[?#]/, 1)[0];
    if (!s) return null;
    try { s = decodeURIComponent(s); } catch { /* 保留原样按字面解析 */ }
    if (!s || s.startsWith('/') || s.includes('\0')) return null;
    const abs = resolve(dirname(baseFile), s);
    if (abs !== root && !abs.startsWith(root + sep)) return null;
    const rel = relative(root, abs);
    if (rel.split(sep).some((seg) => seg.startsWith('.') || SKIP_DIRS.has(seg))) return null;
    if (HTML_EXT.has(extname(abs).toLowerCase())) return null;
    let real;
    try { real = realpathSync(abs); } catch { return null; }
    if (real !== root && !real.startsWith(root + sep)) return null;
    // 路径任一级是符号链接（即使指向根内）都跳过：不跟随符号链接资源，只解析根内普通文件。
    let cursor = root; let st = null;
    for (const seg of rel.split(sep)) {
      cursor = join(cursor, seg);
      try { st = lstatSync(cursor); } catch { return null; }
      if (st.isSymbolicLink()) return null;
    }
    if (!st || !st.isFile()) return null;
    return real;
  }

  _digest(entryPath) {
    const root = dirname(entryPath);
    const list = new Map(); // abs -> { rel, hash }
    const queue = [{ abs: entryPath, depth: 0 }];
    while (queue.length > 0 && list.size < MAX_WALK_FILES) {
      const { abs, depth } = queue.shift();
      if (list.has(abs)) continue;
      let content;
      try { content = readFileSync(abs); }
      catch (err) { if (abs === entryPath) throw err; continue; }
      list.set(abs, { rel: relative(root, abs).split(sep).join('/'), hash: createHash('sha256').update(content).digest('hex') });
      if (depth >= MAX_WALK_DEPTH) continue;
      let refs;
      try { refs = this._references(abs, content); } catch { continue; }
      for (const ref of refs) {
        const target = this._resolveReference(root, abs, ref);
        if (!target || list.has(target)) continue;
        const targetDepth = relative(root, target).split(sep).length - 1;
        if (targetDepth > MAX_WALK_DEPTH) continue;
        queue.push({ abs: target, depth: targetDepth });
      }
    }
    const entries = [...list.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const h = createHash('sha256');
    for (const { rel, hash } of entries) h.update(rel).update('\u0000').update(hash).update('\n');
    return h.digest('hex');
  }

  _sanitizeFsError(err) {
    const code = err && err.code ? String(err.code) : 'UNKNOWN';
    const errno = err && typeof err.errno === 'number' ? ` errno ${err.errno}` : '';
    const name = err && typeof err.path === 'string' ? basename(err.path) : '';
    return `${code}${errno}${name ? ` · ${name}` : ''}`;
  }

  /** 计算某个已登记成果的最新真实路径状态；失败时抛出带原因分类的错误。 */
  _checkArtifact(session, artifact) {
    let cwdReal;
    try { cwdReal = realpathSync(session.cwd); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '会话工作目录不可用'); }
    let pathReal;
    try { pathReal = realpathSync(artifact.path); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '成果文件缺失或不可读'); }
    if (pathReal !== artifact.path) throw new WorkbenchError(M2_HOST_CODES.OUT_OF_CWD, '成果路径解析已改变（符号链接或替换），拒绝换一份文件顶替');
    if (pathReal !== cwdReal && !pathReal.startsWith(cwdReal + sep)) throw new WorkbenchError(M2_HOST_CODES.OUT_OF_CWD, '成果已超出会话 cwd 授权范围');
    if (!HTML_EXT.has(extname(pathReal).toLowerCase())) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '成果入口不再是 .html/.htm');
    let st;
    try { st = statSync(pathReal); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '成果文件不可读'); }
    if (!st.isFile() || st.size === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '成果入口不是非空普通文件');
    return { pathReal, cwdReal };
  }

  _availability(sessionId, artifactId) {
    const rt = this._runtime.get(sessionId);
    return (rt && rt.availability.get(artifactId)) || { available: true, reason: null, code: null };
  }

  _setAvailability(sessionId, artifactId, available, reason, code) {
    const rt = this._ensureRuntime(sessionId);
    rt.availability.set(artifactId, { available, reason: available ? null : (reason || '文件不可用'), code: available ? null : (code || M2_HOST_CODES.NOT_FOUND) });
  }

  _ensureRuntime(sessionId) {
    let rt = this._runtime.get(sessionId);
    if (!rt) {
      rt = {
        seq: 0, status: 'idle', error: null,
        timing: { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null },
        availability: new Map(), cap: null,
      };
      this._runtime.set(sessionId, rt);
    }
    return rt;
  }

  _bump(sessionId) { this._ensureRuntime(sessionId).seq += 1; }

  /** 启动/重开域后的恢复：重算每个成果摘要；离线变化标旧指认过期，文件缺失标不可用。 */
  _recoverSession(sessionId) {
    const session = this._sessions.get(sessionId);
    if (!session) return false;
    let changed = false;
    const rt = this._ensureRuntime(sessionId);
    rt.availability = new Map();
    for (const id of session.order) {
      const artifact = session.artifacts[id];
      try {
        const { pathReal } = this._checkArtifact(session, artifact);
        const revision = makeRevisionId(this._digest(pathReal));
        if (revision !== artifact.revision) { artifact.revision = revision; artifact.revisionChangedAt = this._now(); changed = true; }
        this._setAvailability(sessionId, id, true, null, null);
      } catch (err) {
        this._setAvailability(sessionId, id, false, httpSafeMessage(err), err.code || null);
        if (artifact.target && !artifact.target.stale) {
          artifact.target.stale = true;
          artifact.target.staleReason = 'unavailable';
          changed = true;
        }
      }
      if (artifact.target) {
        // 「已带入输入框」不是重启后的既成事实；有效指认可再次带入。
        if (artifact.target.insertedAt !== null) { artifact.target.insertedAt = null; changed = true; }
        if (!artifact.target.stale && artifact.target.revision !== artifact.revision) {
          artifact.target.stale = true; artifact.target.staleReason = 'revision-changed'; changed = true;
        }
      }
    }
    return changed;
  }

  // ———————————————— 公共操作（工具 / 路由共用） ————————————————

  async present({ sessionId, cwd, path, title }) {
    this._requireDomain();
    const v = this._validatePresent({ cwd, path });
    let revision;
    try { revision = makeRevisionId(this._digest(v.pathReal)); }
    catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取成果目录失败：' + this._sanitizeFsError(err)); }
    const result = await this._run(async () => {
      this._requireDomain();
      const existingSession = this._sessions.get(sessionId);
      const session = existingSession ? structuredClone(existingSession) : createSessionRecord(sessionId, v.cwdReal);
      session.cwd = v.cwdReal;
      let wb = [...this._workbenches.values()].find((w) => w.path === v.pathReal) || null;
      let wbChanged = false;
      const byPath = Object.values(session.artifacts).find((a) => a.path === v.pathReal) || null;
      if ((!wb || wb.id !== byPath?.id) && byPath) {
        // 同一会话已有这份成果但全局登记缺失：沿用原持久 id，不重复登记。
        wb = createWorkbenchRecord({
          id: byPath.id, path: byPath.path, entryName: byPath.entryName,
          type: byPath.type, adapterId: byPath.adapterId, viewerId: byPath.viewerId, layout: byPath.layout,
          createdAt: this._now(),
        });
        wbChanged = true;
      }
      const existingArtifact = wb ? (session.artifacts[wb.id] || null) : null;
      if (!wb) {
        let id;
        do { id = 'wb-' + this._randomHex(); } while (this._workbenches.has(id) || session.artifacts[id]);
        wb = createWorkbenchRecord({
          id, path: v.pathReal, entryName: v.entryName, type: HTML_TYPE, adapterId: HTML_ADAPTER_ID,
          viewerId: HTML_VIEWER_ID, layout: HTML_LAYOUT, createdAt: this._now(),
        });
        wbChanged = true;
      }
      if (!wbChanged) {
        if (wb.entryName !== v.entryName || wb.path !== v.pathReal) wbChanged = true;
      }
      let artifact = session.artifacts[wb.id];
      let created = false;
      const cleanTitle = title == null || title === '' ? null : cleanText(title, LIMITS.title);
      if (!artifact) {
        artifact = createArtifactRecord({ workbench: wb, title: cleanTitle, revision, now: this._now() });
        session.artifacts[wb.id] = artifact; session.order.push(wb.id); created = true;
      } else {
        if (cleanTitle && artifact.title !== cleanTitle) artifact.title = cleanTitle;
        if (artifact.revision !== revision) {
          artifact.revision = revision; artifact.revisionChangedAt = this._now();
          if (artifact.target && !artifact.target.stale) { artifact.target.stale = true; artifact.target.staleReason = 'revision-changed'; }
        }
        artifact.path = v.pathReal; artifact.entryName = v.entryName;
      }
      const previousCurrent = session.currentId;
      const refocused = !created && previousCurrent === wb.id;
      if (previousCurrent !== wb.id) { this._revokeSessionCaps(sessionId); session.currentId = wb.id; }
      const revisionChanged = created || existingArtifact?.revision !== revision;
      // 再次呈报已有成果：聚焦它并保留自己的状态；只递增 openSeq 让侧栏打开。
      session.openSeq += 1;
      validateSessionRecord(session);
      if (wbChanged) { await this._put('workbenches', wb.id, wb); this._workbenches.set(wb.id, wb); }
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._setAvailability(sessionId, wb.id, true, null, null);
      const rt = this._ensureRuntime(sessionId);
      if (previousCurrent !== wb.id || created) rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      rt.status = 'ready'; rt.error = null; rt.cap = null;
      this._bump(sessionId);
      return { created, refocused, artifact, revisionChanged };
    });
    this._syncWatchers();
    return {
      ok: true, presented: true,
      replaced: false,
      refocused: result.refocused,
      created: result.created,
      artifactId: result.artifact.id,
      title: result.artifact.title,
      entry: result.artifact.entryName,
      revision: result.artifact.revision,
      type: result.artifact.type,
      adapterId: result.artifact.adapterId,
      viewerId: result.artifact.viewerId,
      layout: result.artifact.layout,
      revisionChanged: result.revisionChanged,
    };
  }

  /** 切换当前成果：先主动重算摘要（不能把“没收到事件”当无变化），再切换并撤销旧访问。 */
  async activate(sessionId, artifactId) {
    this._requireDomain();
    await this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '没有已呈报的成果');
      if (!old.artifacts[artifactId]) throw new WorkbenchError(M2_HOST_CODES.INVALID_ARGUMENT, '未知成果');
      const session = structuredClone(old);
      const artifact = session.artifacts[artifactId];
      const rt = this._ensureRuntime(sessionId);
      let changed = false;
      try {
        const { pathReal } = this._checkArtifact(session, artifact);
        const revision = makeRevisionId(this._digest(pathReal));
        if (revision !== artifact.revision) {
          artifact.revision = revision; artifact.revisionChangedAt = this._now(); changed = true;
          if (artifact.target && !artifact.target.stale) { artifact.target.stale = true; artifact.target.staleReason = 'revision-changed'; changed = true; }
        }
        this._setAvailability(sessionId, artifactId, true, null, null);
      } catch (err) {
        this._setAvailability(sessionId, artifactId, false, httpSafeMessage(err), err.code || null);
        if (artifact.target && !artifact.target.stale) { artifact.target.stale = true; artifact.target.staleReason = 'unavailable'; changed = true; }
      }
      const switching = old.currentId !== artifactId;
      if (switching) {
        this._revokeSessionCaps(sessionId);
        session.currentId = artifactId;
        rt.cap = null;
        rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      }
      rt.status = 'ready'; rt.error = null;
      if (changed || switching) {
        validateSessionRecord(session);
        await this._put('sessions', sessionId, session);
        this._sessions.set(sessionId, session);
        this._bump(sessionId);
      }
    });
    this._syncWatchers();
    return { ok: true };
  }

  async remove(sessionId, artifactId) {
    this._requireDomain();
    const result = await this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '没有已呈报的成果');
      if (!old.artifacts[artifactId]) throw new WorkbenchError(M2_HOST_CODES.INVALID_ARGUMENT, '未知成果');
      const session = structuredClone(old);
      const wasCurrent = session.currentId === artifactId;
      const title = session.artifacts[artifactId].title;
      delete session.artifacts[artifactId];
      session.order = session.order.filter((id) => id !== artifactId);
      if (wasCurrent) {
        this._revokeSessionCaps(sessionId);
        session.currentId = session.order[0] || null;
        const rt = this._ensureRuntime(sessionId);
        rt.cap = null;
        rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
        rt.status = session.currentId ? 'ready' : 'idle'; rt.error = null;
        if (session.currentId) {
          // 切到下一成果前必须重新校验它当前的修订与可用性；不能用其旧摘要直接当 current。
          const next = session.artifacts[session.currentId];
          try {
            const { pathReal } = this._checkArtifact(session, next);
            const revision = makeRevisionId(this._digest(pathReal));
            if (revision !== next.revision) {
              next.revision = revision; next.revisionChangedAt = this._now();
              if (next.target && !next.target.stale) { next.target.stale = true; next.target.staleReason = 'revision-changed'; }
            }
            this._setAvailability(sessionId, next.id, true, null, null);
          } catch (err) {
            this._setAvailability(sessionId, next.id, false, httpSafeMessage(err), err.code || null);
            if (next.target && !next.target.stale) { next.target.stale = true; next.target.staleReason = 'unavailable'; }
            rt.status = 'error'; rt.error = httpSafeMessage(err);
          }
        }
      }
      const stillUsed = [...this._sessions.values()].some((s) => s.sessionId !== sessionId && s.artifacts[artifactId]);
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      const availability = this._runtime.get(sessionId)?.availability;
      if (availability) availability.delete(artifactId);
      if (!stillUsed) {
        await this._delete('workbenches', artifactId);
        this._workbenches.delete(artifactId);
      }
      this._bump(sessionId);
      return { title, currentId: session.currentId };
    });
    this._syncWatchers();
    return {
      ok: true, removed: true, title: result.title, currentId: result.currentId,
      siteDataNote: '已从案台移除并撤销访问；浏览器内该 origin 的站点数据（localStorage/IndexedDB）没有被清理。',
    };
  }

  async select(sessionId, input) {
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      const session = structuredClone(old);
      const artifact = session.artifacts[session.currentId];
      if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      if (input.artifactId !== artifact.id) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '只能指认当前成果');
      if (!this._availability(sessionId, artifact.id).available) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '当前成果不可用，无法指认');
      if (input.revision !== artifact.revision) throw new WorkbenchError(ERROR_CODES.STALE_REVISION, '修订已过期，请重新指认');
      const target = makeTarget({
        receipt: newReceipt(this._randomHex), artifactId: artifact.id, revision: artifact.revision,
        kind: input.kind, selector: input.selector, tag: input.tag, label: input.label, excerpt: input.excerpt,
      }, this._now());
      artifact.target = target;
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._bump(sessionId);
      return { ok: true, target: publicTarget(target), citation: buildM2Citation(target, artifact) };
    });
  }

  async markInserted(sessionId, receipt) {
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      const artifact = old?.currentId ? old.artifacts[old.currentId] : null;
      if (!old || !artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      if (!isValidReceipt(receipt) || !artifact.target || artifact.target.receipt !== receipt || artifact.target.stale
        || artifact.target.revision !== artifact.revision || !this._availability(sessionId, artifact.id).available) {
        throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '回执不是当前有效选区或已过期');
      }
      const session = structuredClone(old);
      session.artifacts[session.currentId].target.insertedAt = this._now();
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._bump(sessionId);
      return { ok: true, target: publicTarget(session.artifacts[session.currentId].target) };
    });
  }

  async clearTarget(sessionId, receipt) {
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      const session = structuredClone(old);
      const artifact = session.currentId ? session.artifacts[session.currentId] : null;
      if (receipt != null) {
        if (!artifact || !artifact.target || artifact.target.receipt !== receipt) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '回执不是当前选区');
      }
      if (artifact && artifact.target) {
        artifact.target = null;
        await this._put('sessions', sessionId, session);
        this._sessions.set(sessionId, session);
        this._bump(sessionId);
      }
      return { ok: true };
    });
  }

  async ackOpen(sessionId, seqValue) {
    this._requireDomain();
    const n = Number(seqValue);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return { ok: true, ackedOpenSeq: this._sessions.get(sessionId)?.ackedOpenSeq || 0 };
    await this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || n > old.openSeq || n <= old.ackedOpenSeq) return;
      const session = structuredClone(old);
      session.ackedOpenSeq = n;
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._bump(sessionId);
    });
    return { ok: true, ackedOpenSeq: this._sessions.get(sessionId)?.ackedOpenSeq || 0 };
  }

  async markApplied(sessionId, artifactId, revision) {
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      const artifact = old.artifacts[old.currentId];
      if (artifactId !== old.currentId) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '该成果不是当前成果');
      if (revision !== artifact.revision) throw new WorkbenchError(ERROR_CODES.STALE_REVISION, '修订已过期，忽略 applied 回报');
      if (artifactId !== artifact.id) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '未知成果');
      const session = structuredClone(old);
      const target = session.artifacts[old.currentId];
      target.viewedRevision = revision;
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      const rt = this._ensureRuntime(sessionId);
      rt.status = 'ready'; rt.error = null;
      if (rt.timing.appliedAt === null) {
        rt.timing.appliedAt = this._now();
        if (rt.timing.firstSignalAt !== null) rt.timing.lastLatencyMs = rt.timing.appliedAt - rt.timing.firstSignalAt;
      } else if (rt.timing.appliedAt !== this._now()) {
        // 已是同一轮：幂等；不同修订的 applied 仅在上面的 revision 校验通过后才可能到达。
        rt.timing.appliedAt = this._now();
        if (rt.timing.firstSignalAt !== null) rt.timing.lastLatencyMs = rt.timing.appliedAt - rt.timing.firstSignalAt;
      }
      this._bump(sessionId);
      return { ok: true, artifactId, viewedRevision: revision };
    });
  }

  // ———————————————————— 监听与主动重算 ————————————————————

  _syncWatchers() {
    if (this._disposed || !this._domain) return;
    const desired = new Map();
    const add = (session, id) => {
      const artifact = session.artifacts[id];
      if (!artifact) return;
      if (!this._availability(session.sessionId, id).available) return;
      const key = `${session.sessionId}\u0000${id}`;
      desired.set(key, { sessionId: session.sessionId, artifactId: id, root: dirname(artifact.path) });
    };
    // 当前成果永远排在最前：再多的非当前成果也不能把当前画面的更新挤掉。
    for (const session of this._sessions.values()) {
      if (session.currentId) add(session, session.currentId);
    }
    for (const session of this._sessions.values()) {
      for (const id of session.order) if (id !== session.currentId) add(session, id);
    }
    for (const [key, entry] of [...this._watchers]) {
      const want = desired.get(key);
      if (!want || want.root !== entry.root) {
        if (entry.timer) clearTimeout(entry.timer);
        try { entry.watcher.close(); } catch { /* 忽略 */ }
        this._watchers.delete(key);
      }
    }
    const rank = new Map([...desired.keys()].map((key, index) => [key, index]));
    for (const [key, want] of desired) {
      if (this._watchers.has(key) || this._watchUnavailable.has(key)) continue;
      if (this._watchers.size >= M2_MAX_WATCHERS) {
        // 新出现的当前成果优先级更高：腾掉一个最低优先级且尚未轮到的旧监听。
        let victimKey = null; let victimRank = -1;
        for (const existingKey of this._watchers.keys()) {
          const existingRank = rank.has(existingKey) ? rank.get(existingKey) : Number.MAX_SAFE_INTEGER;
          if (existingRank > victimRank) { victimRank = existingRank; victimKey = existingKey; }
        }
        if (victimKey === null || victimRank < rank.get(key)) break;
        const victim = this._watchers.get(victimKey);
        if (victim.timer) clearTimeout(victim.timer);
        try { victim.watcher.close(); } catch { /* 忽略 */ }
        this._watchers.delete(victimKey);
      }
      try {
        const watcher = watch(want.root, { recursive: true }, () => this._onWatchEvent(key));
        watcher.on('error', () => {
          // 平台 watch 出错后不再把“没事件”当没变化；切换前 activate 一定主动重算。
          this._watchUnavailable.add(key);
          const e = this._watchers.get(key);
          if (e) { if (e.timer) clearTimeout(e.timer); try { e.watcher.close(); } catch { /* 忽略 */ } this._watchers.delete(key); }
        });
        this._watchers.set(key, { ...want, watcher, timer: null });
      } catch {
        this._watchUnavailable.add(key);
      }
    }
  }

  _onWatchEvent(key) {
    const entry = this._watchers.get(key);
    if (!entry) return;
    const old = this._sessions.get(entry.sessionId);
    if (old && old.currentId === entry.artifactId) {
      const rt = this._ensureRuntime(entry.sessionId);
      if (rt.timing.appliedAt !== null) rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      if (rt.timing.firstSignalAt === null) rt.timing.firstSignalAt = this._now();
      rt.status = 'updating';
      this._bump(entry.sessionId);
    }
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      this.refreshArtifact(entry.sessionId, entry.artifactId, { signal: true }).catch(() => { /* 结果在 state.host 可见 */ });
    }, this._debounceMs);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
  }

  /** 重算一件成果摘要并落盘。供 watch、切换前后与测试用。 */
  async refreshArtifact(sessionId, artifactId, { signal = false } = {}) {
    if (!this._domain) return { changed: false, error: this._storage.error };
    const result = await this._run(async () => {
      if (!this._domain) return { changed: false, error: this._storage.error };
      const old = this._sessions.get(sessionId);
      if (!old || !old.artifacts[artifactId]) return { changed: false, error: null };
      const oldArt = old.artifacts[artifactId];
      const rt = this._ensureRuntime(sessionId);
      let revision;
      try {
        const { pathReal } = this._checkArtifact(old, oldArt);
        revision = makeRevisionId(this._digest(pathReal));
      } catch (err) {
        const msg = httpSafeMessage(err);
        this._setAvailability(sessionId, artifactId, false, msg, err.code || null);
        let marked = false;
        if (oldArt.target && !oldArt.target.stale) {
          const failed = structuredClone(old);
          const failedArtifact = failed.artifacts[artifactId];
          failedArtifact.target.stale = true; failedArtifact.target.staleReason = 'unavailable';
          validateSessionRecord(failed);
          await this._put('sessions', sessionId, failed);
          this._sessions.set(sessionId, failed);
          marked = true;
        }
        if (old.currentId === artifactId) { rt.status = 'error'; rt.error = msg; }
        this._bump(sessionId);
        return { changed: marked, error: msg, unavailable: true };
      }
      const session = structuredClone(old);
      const artifact = session.artifacts[artifactId];
      const changed = revision !== artifact.revision;
      if (!changed) {
        if (old.currentId === artifactId) {
          rt.timing.stableAt = this._now();
          if (rt.status === 'updating') rt.status = 'ready';
          rt.error = null;
        }
        return { changed: false, error: null, revision };
      }
      artifact.revision = revision;
      artifact.revisionChangedAt = this._now();
      if (artifact.target && !artifact.target.stale) { artifact.target.stale = true; artifact.target.staleReason = 'revision-changed'; }
      this._setAvailability(sessionId, artifactId, true, null, null);
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      if (session.currentId === artifactId) {
        rt.timing.stableAt = this._now();
        rt.status = 'updating'; rt.error = null;
      }
      this._bump(sessionId);
      return { changed: true, error: null, revision };
    });
    if (signal && !result.error && result.revision) {
      const rt = this._runtime.get(sessionId);
      if (rt && this._sessions.get(sessionId)?.currentId === artifactId) rt.timing.stableAt = this._now();
    }
    if (result.unavailable) this._syncWatchers();
    return result;
  }

  // ———————————————————— Capability ————————————————————

  _revokeSessionCaps(sessionId) {
    for (const [token, info] of [...this._caps]) if (info.sessionId === sessionId) this._caps.delete(token);
    const rt = this._runtime.get(sessionId);
    if (rt) rt.cap = null;
  }

  _ensureCap(sessionId, artifact) {
    const rt = this._ensureRuntime(sessionId);
    if (rt.cap && rt.cap.artifactId === artifact.id) {
      const info = this._caps.get(rt.cap.token);
      if (info) return rt.cap.token;
    }
    this._revokeSessionCaps(sessionId);
    const token = randomBytes(24).toString('hex');
    this._caps.set(token, { sessionId, artifactId: artifact.id });
    rt.cap = { token, artifactId: artifact.id };
    return token;
  }

  /** 只读服务按 URL 路径里的 capability 取当前允许访问的成果；旧/换成果后立即失效。 */
  resolveCap(token) {
    if (typeof token !== 'string' || token.length < 16) return null;
    const info = this._caps.get(token);
    if (!info) return null;
    const session = this._sessions.get(info.sessionId);
    if (!session || session.currentId !== info.artifactId) return null;
    const artifact = session.artifacts[info.artifactId];
    if (!artifact) return null;
    if (!this._availability(info.sessionId, info.artifactId).available) return null;
    return { sessionId: info.sessionId, artifactId: info.artifactId, cwd: session.cwd, root: dirname(artifact.path), entryName: artifact.entryName, path: artifact.path };
  }

  // ———————————————————— 对外快照与工具上下文 ————————————————————

  _artifactSummary(session, artifact) {
    const av = this._availability(session.sessionId, artifact.id);
    return {
      id: artifact.id, type: artifact.type, adapterId: artifact.adapterId, viewerId: artifact.viewerId, layout: artifact.layout,
      title: artifact.title, entryName: artifact.entryName, revision: artifact.revision,
      viewedRevision: artifact.viewedRevision, revisionChangedAt: artifact.revisionChangedAt,
      current: session.currentId === artifact.id, hasUpdate: artifact.revision !== artifact.viewedRevision,
      available: av.available, unavailableReason: av.available ? null : av.reason,
    };
  }

  state(sessionId) {
    const session = this._sessions.get(sessionId);
    const rt = this._runtime.get(sessionId);
    const storageUp = Boolean(this._domain) && this._storage.status !== 'error' && this._storage.status !== 'closed';
    let status = session ? (rt ? rt.status : 'idle') : 'idle';
    let error = session && rt ? rt.error : null;
    if (!storageUp) { status = 'error'; error = this._storage.error || '成果状态存储尚不可用'; }
    else if (!this._server.ok && this._server.error) { status = 'error'; error = this._server.error; }
    const base = {
      sessionId, artifacts: [], currentId: null, artifact: null, target: null, artifactUrl: null,
      openSeq: 0, ackedOpenSeq: 0, seq: rt?.seq || 0, status, error,
      timing: rt?.timing ? { ...rt.timing } : null,
      host: {
        port: this.port,
        server: { ok: this._server.ok, error: this._server.error || null },
        storage: { ok: this._storage.ok, status: this._storage.status, error: this._storage.error || null, canRepair: Boolean(this._storage.canRepair), repaired: Boolean(this._storage.repaired) },
        watchers: { active: this._watchers.size, limit: M2_MAX_WATCHERS },
      },
    };
    if (!session) return base;
    const artifacts = session.order.map((id) => this._artifactSummary(session, session.artifacts[id]));
    const current = session.currentId ? session.artifacts[session.currentId] : null;
    base.artifacts = artifacts;
    base.currentId = session.currentId;
    base.openSeq = session.openSeq;
    base.ackedOpenSeq = session.ackedOpenSeq;
    if (current) {
      const av = this._availability(sessionId, current.id);
      base.artifact = this._artifactSummary(session, current);
      base.target = publicTarget(current.target);
      if (av.available && this._server.ok && this._domain) {
        const token = this._ensureCap(sessionId, current);
        base.artifactUrl = `http://${current.id}.localhost:${this.port}/${token}/__wb_shell__/shell.html?rev=${encodeURIComponent(current.revision)}&entry=${encodeURIComponent(current.entryName)}`;
      } else {
        this._revokeSessionCaps(sessionId);
      }
    }
    return base;
  }

  /** 兼容 M1 形状的当前成果摘要（不含 cap/path）；系统提示与工具用。 */
  currentArtifact(sessionId) {
    if (!this._domain) return null;
    const s = this._sessions.get(sessionId);
    if (!s || !s.currentId) return null;
    const a = s.artifacts[s.currentId];
    return { id: a.id, title: a.title, entryName: a.entryName, revision: a.revision };
  }

  /** workbench_context：按回执核对指认是否仍有效；未知/过期不当作当前。 */
  context(sessionId, receipt) {
    if (!this._domain) return { ok: false, artifact: null, target: null, targetStatus: 'none' };
    const s = this._sessions.get(sessionId);
    if (!s) return { ok: true, artifact: null, target: null, targetStatus: 'none' };
    const av = (id) => this._availability(sessionId, id);
    if (receipt == null || receipt === '') {
      const a = s.currentId ? s.artifacts[s.currentId] : null;
      return { ok: true, artifact: a ? { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: true } : null, target: null, targetStatus: 'none' };
    }
    if (!isValidReceipt(receipt)) {
      const a = s.currentId ? s.artifacts[s.currentId] : null;
      return { ok: true, artifact: a ? { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: true } : null, target: null, targetStatus: 'superseded' };
    }
    for (const id of s.order) {
      const a = s.artifacts[id];
      if (!a.target || a.target.receipt !== receipt) continue;
      const usable = av(id).available && !a.target.stale && a.target.revision === a.revision;
      return {
        ok: true,
        artifact: { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: s.currentId === id },
        target: publicTarget(a.target),
        targetStatus: usable ? 'current' : 'stale',
      };
    }
    const a = s.currentId ? s.artifacts[s.currentId] : null;
    return { ok: true, artifact: a ? { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: true } : null, target: null, targetStatus: 'superseded' };
  }

  /** 供 M2 服务或测试用：当前修订/可用性（不暴露 cap）。 */
  availability(sessionId, artifactId) { return this._availability(sessionId, artifactId); }

  // ———————————————————— 生命周期 ————————————————————

  setServerState({ ok, error = null, code = null, port = this.port }) {
    this._server = { ok: Boolean(ok), error: error || null, code: code || null };
    if (port) this.port = port;
    for (const sessionId of this._runtime.keys()) this._bump(sessionId);
  }

  async dispose() {
    this._disposed = true;
    for (const entry of this._watchers.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.watcher.close(); } catch { /* 忽略 */ }
    }
    this._watchers.clear();
    this._watchUnavailable.clear();
    await this._queue.catch(() => undefined);
    const domain = this._domain;
    this._domain = null;
    if (domain && typeof domain.close === 'function') { try { await domain.close(); } catch { /* 关闭期忽略 */ } }
  }
}
