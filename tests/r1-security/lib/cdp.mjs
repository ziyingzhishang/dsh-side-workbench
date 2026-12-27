// 最小 Chrome DevTools Protocol 客户端；仅测试夹具使用。
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(fn, timeoutMs = 15000, label = 'condition', intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  for (;;) {
    try { const value = await fn(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() >= deadline) throw new Error(`等待超时：${label}${lastError ? ' — ' + lastError.message : ''}`);
    await sleep(intervalMs);
  }
}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.console = [];
    this.exceptions = [];
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP connect failed')), { once: true });
    });
    return new Cdp(ws);
  }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      const text = (message.params.args || []).map((a) => (a && (a.value !== undefined ? a.value : a.description)) || '').join(' ');
      this.console.push(text);
    } else if (message.method === 'Runtime.exceptionThrown') {
      this.exceptions.push(message.params.exceptionDetails);
    }
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('CDP timeout: ' + method));
      }, 10000);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  async enable() {
    await this.send('Runtime.enable');
    await this.send('Page.enable');
  }
  async eval(expression, { awaitPromise = true, userGesture = true } = {}) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails.exception;
      throw new Error('页面求值失败：' + (ex && (ex.description || ex.value) || result.exceptionDetails.text));
    }
    return result.result.value;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

export async function listTargets(debugPort) {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  return response.json();
}

/** 打开某个 target 的连接；每次用完关闭，减少 OOPIF 重新导航后的陈旧连接。 */
export async function withTarget(debugPort, predicate, fn) {
  const targets = await listTargets(debugPort);
  const target = targets.find(predicate);
  if (!target) throw new Error('target not found');
  const cdp = await Cdp.open(target.webSocketDebuggerUrl);
  try { await cdp.enable(); return await fn(cdp, target); }
  finally { cdp.close(); }
}

export async function evalTarget(debugPort, predicate, expression) {
  return withTarget(debugPort, predicate, (cdp) => cdp.eval(expression));
}
