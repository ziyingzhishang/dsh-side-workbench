/* 成果自己的外部模块脚本。它只是证明：用户 CSP 下自有的脚本仍可运行，
 * 而且暂停选取模式不会永久拦截成果自身的点击。
 *
 * __probe2Mutations 是探针的观测哨：外框若往成果里注入脚本、样式或改属性，
 * 这里会记到 DOM 变更次数；用户自己点按钮产生的文字更新也会计入。
 */
window.__probe2FixtureReady = true;
window.__probe2Mutations = 0;

const mutations = new MutationObserver((records) => {
  window.__probe2Mutations += records.length;
});
mutations.observe(document.documentElement, {
  subtree: true,
  childList: true,
  attributes: true,
  characterData: true,
});

let readCount = 0;
const counter = document.getElementById('counter');
counter.addEventListener('click', () => {
  readCount += 1;
  counter.textContent = `记录一次已读 · ${readCount}`;
  counter.dataset.count = String(readCount);
});
