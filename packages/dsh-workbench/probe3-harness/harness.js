/* ==========================================================================
 * 探针 3 的离线“会话页”测试替身。
 *
 * 它不做 fetch，也不复刻 Probe3Body 的 React 树；它直接加载生产 client.js 的
 * 页面桥接状态机 createBridge()，把真实 probe=3 外框放进真实跨源 iframe。
 * inputActions 是测试替身：只把收到的引用与提问放进可见草稿，不发送任何消息。
 * ========================================================================== */

window.__ModuleLoader__ = { load(module) { window.__p3ClientModule = module; } };
await import("/client.js");

const mod = window.__p3ClientModule;
if (!mod) throw new Error("client.js 没有调用模块加载器");
const plugin = mod.factory((id) => {
  if (id === "react") return {};
  throw new Error("unexpected require: " + id);
});
const p3 = plugin.__probe3;
const frame = document.getElementById("shell");
const connection = document.getElementById("connection");
const draftEl = document.getElementById("draft");
const deliveryEl = document.getElementById("delivery");
const draftStateEl = document.getElementById("draft-state");

const shellUrl = new URLSearchParams(window.location.search).get("shell");
if (!shellUrl) throw new Error("缺少 shell 查询参数");
const shellOrigin = new URL(shellUrl).origin;

const draft = { nodes: [], rev: 0 };
const calls = {
  insertQuote: [], insertText: [], captureInsertion: 0, submit: 0,
};
let blocked = false;
let failQuestion = false;
let lastDelivery = null;
let messageCount = 0;

const plain = (value) => JSON.parse(JSON.stringify(value));

const actions = {
  insertQuote(text, summary) {
    calls.insertQuote.push(plain({ text, summary }));
    if (blocked) return false;
    draft.nodes.push({ kind: "quote", text, summary: plain(summary) });
    draft.rev += 1;
    renderDraft();
    return true;
  },
  captureInsertion() {
    calls.captureInsertion += 1;
    return { start: draft.nodes.length, end: draft.nodes.length, draftRev: draft.rev };
  },
  insertText(text, span) {
    calls.insertText.push(plain({ text, span }));
    if (failQuestion || !span || span.draftRev !== draft.rev) return false;
    draft.nodes.push({ kind: "text", text });
    draft.rev += 1;
    renderDraft();
    return true;
  },
  submit() {
    calls.submit += 1;
  },
};

function renderDraft() {
  draftEl.replaceChildren();
  for (const node of draft.nodes) {
    const row = document.createElement("div");
    row.className = "node";
    row.dataset.nodeKind = node.kind;
    const label = document.createElement("div");
    label.className = "node-label";
    if (node.kind === "quote") {
      const s = node.summary || {};
      label.textContent = `引用 · ${s.label || ""} · ${s.title || ""} · ${s.detail || ""}`;
    } else {
      label.textContent = "验证提问（与引用分开插入）";
    }
    const body = document.createElement("pre");
    body.className = "node-body";
    body.textContent = node.text;
    row.append(label, body);
    draftEl.append(row);
  }
  draftStateEl.textContent = draft.nodes.length === 0
    ? "草稿 · 未发送"
    : `草稿 · 未发送 · ${draft.nodes.length} 个插入块`;
}
renderDraft();
deliveryEl.textContent = "尚未指认。请在左侧外框里选一个元素或一段文字。";

const bridge = p3.createBridge({
  shellOrigin,
  getFrameWindow: () => frame.contentWindow,
  getActions: () => actions,
  onChange(next) {
    lastDelivery = next;
    deliveryEl.textContent = `[${next.phase}] ${next.text}`;
    if (next.phase === "inserted" || next.phase === "partial") {
      draftStateEl.textContent = next.phase === "inserted"
        ? "草稿 · 已带入 · 未发送"
        : "草稿 · 仅引用已带入 · 未发送";
    }
  },
});

window.addEventListener("message", (event) => {
  messageCount += 1;
  bridge.handleMessage(event);
});
frame.addEventListener("load", () => {
  connection.textContent = "外框已加载 · 等待握手";
});
frame.src = shellUrl.endsWith("probe=3") ? shellUrl : `${shellUrl}${shellUrl.includes("?") ? "&" : "?"}probe=3`;

function setConnectionFromDelivery() {
  const pending = bridge.getPending();
  if (messageCount > 0) {
    connection.dataset.state = "ok";
    connection.textContent = pending ? `已连接 · 回执 ${pending.citation.receipt}` : "已连接 · 等待指认";
  }
}
// 状态机没有暴露外发消息钩子；握手和指认到达后由轮询更新顶部胶囊即可。
const connectionTimer = setInterval(setConnectionFromDelivery, 150);

window.__p3Harness = {
  snapshot() {
    return {
      parentOrigin: location.origin,
      shellOrigin,
      shellSrc: frame.src,
      messageCount,
      delivery: lastDelivery || bridge.getDelivery(),
      pending: bridge.getPending(),
      draft: plain(draft),
      calls: plain(calls),
      connection: connection.textContent,
      components: window.__p3ClientModule ? Object.keys(p3) : [],
    };
  },
  resetDraft() {
    draft.nodes = [];
    draft.rev += 1;
    renderDraft();
  },
  setBlocked(value) { blocked = Boolean(value); },
  setFailQuestion(value) { failQuestion = Boolean(value); },
  stopConnectionTimer() { clearInterval(connectionTimer); },
};
