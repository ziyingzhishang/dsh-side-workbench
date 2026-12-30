import assert from 'node:assert/strict';
import test from 'node:test';
import { createViewHarness, safeState, draftNote } from './review-test-helpers.mjs';

// R1-3 行为测试：真实执行 src/view.js 的渲染，验证来自快照/回执的不可信文本
// 进入 innerHTML 时全部转义（不是只看源码里有没有 escapeHtml 调用）。
const PAYLOADS = {
  comment: '<img src=x onerror="window.__pwn=1">',
  reply: "<script>alert('reply')</script>",
  label: '"><svg onload=alert(2)>',
  selector: '#sec"><img src=x onerror=alert(3)>',
  changeMessage: '<iframe srcdoc="<script>alert(4)</script>"></iframe>',
  oldText: '<b>old</b>',
  newText: '<img src=x onerror=alert(5)>',
  composerError: '<i>composer-error</i>',
  excerpt: '<b>excerpt</b>',
  text: '</textarea><script>alert(6)</script>',
  batchError: '<img src=x onerror=alert(7)>',
};

function maliciousState() {
  const note = draftNote({
    anchor: { selector: PAYLOADS.selector, label: PAYLOADS.label, kind: 'element', textStart: null, textEnd: null, excerpt: PAYLOADS.label },
    targetId: PAYLOADS.selector,
    label: PAYLOADS.label,
    comment: `第一行 ${PAYLOADS.comment}\n第二行`,
    reply: PAYLOADS.reply,
    change: { baseRevision: 'rv0', edits: [{ oldText: PAYLOADS.oldText, newText: PAYLOADS.newText }] },
    changeStatus: 'ready',
    changeMessage: PAYLOADS.changeMessage,
  });
  return safeState({
    currentRevision: 'rv1',
    notes: [note],
    composer: {
      anchor: { selector: '#target', label: PAYLOADS.label, kind: 'element', textStart: null, textEnd: null, excerpt: PAYLOADS.excerpt },
      text: PAYLOADS.text,
      error: PAYLOADS.composerError,
    },
    batchSeq: 1,
    batches: [{
      id: 'b-1', number: 1, noteIds: [note.id], message: '', status: 'error', error: PAYLOADS.batchError,
      replyCount: 0, createdAt: '2026-01-01T00:00:00.000Z', submittedAt: null, insertedAt: null, repliedAt: null, baseRevision: 'rv0',
    }],
    submitting: false,
  });
}

test('R1-3 行为：批注卡、编号与改稿建议里的注入文本都被转义', () => {
  const harness = createViewHarness();
  const { app } = harness.mount(maliciousState());
  try {
    const notesHtml = harness.byId('notesList').innerHTML;
    for (const raw of [PAYLOADS.comment, PAYLOADS.reply, PAYLOADS.label, PAYLOADS.changeMessage, PAYLOADS.oldText, PAYLOADS.newText]) {
      assert.ok(!notesHtml.includes(raw), `notesList 出现了未转义文本：${raw}`);
    }
    assert.ok(notesHtml.includes('&lt;img src=x onerror=&quot;window.__pwn=1&quot;&gt;'), '批注正文必须 HTML 转义');
    assert.ok(notesHtml.includes('&lt;script&gt;alert(&#39;reply&#39;)&lt;/script&gt;'), 'AI 回执必须 HTML 转义');
    assert.ok(notesHtml.includes('&quot;&gt;&lt;svg onload=alert(2)&gt;'), '锚点 label 必须转义引号与标签');
    assert.ok(notesHtml.includes('&lt;b&gt;old&lt;/b&gt;') && notesHtml.includes('&lt;img src=x onerror=alert(5)&gt;'), '改稿前后文必须转义');
    assert.ok(notesHtml.includes('&lt;iframe srcdoc=&quot;&lt;script&gt;alert(4)&lt;/script&gt;&quot;&gt;&lt;/iframe&gt;'), '改稿状态文案必须转义');
    assert.ok(notesHtml.includes('<br>'), '批注换行仍走受控的 <br> 渲染');
    assert.ok(notesHtml.includes('第一行 &lt;img src=x onerror=&quot;window.__pwn=1&quot;&gt;<br>第二行'));

    const pinsHtml = harness.byId('pinsLayer').innerHTML;
    assert.ok(!pinsHtml.includes(PAYLOADS.label), '编号按钮出现未转义 label');
    assert.ok(!pinsHtml.includes(PAYLOADS.selector), '编号按钮出现未转义 selector');
    assert.ok(pinsHtml.includes('&lt;svg onload=alert(2)&gt;'), '编号 aria-label 中的 label 必须转义');
    assert.ok(pinsHtml.includes('data-target-id="' + '#sec&quot;&gt;&lt;img src=x onerror=alert(3)&gt;' + '"'), 'data-target-id 属性必须使用转义后的值');

    const composerHtml = harness.byId('composer').innerHTML;
    for (const raw of [PAYLOADS.composerError, PAYLOADS.excerpt, PAYLOADS.text, PAYLOADS.label]) {
      assert.ok(!composerHtml.includes(raw), `composer 出现了未转义文本：${raw}`);
    }
    assert.ok(composerHtml.includes('&lt;i&gt;composer-error&lt;/i&gt;'), 'composer.error 必须转义');
    assert.ok(composerHtml.includes('&lt;b&gt;excerpt&lt;/b&gt;'), '选区摘录必须转义');
    assert.ok(composerHtml.includes('&lt;/textarea&gt;&lt;script&gt;alert(6)&lt;/script&gt;'), 'composer.text 必须转义');

    const barHtml = harness.byId('batchBar').innerHTML;
    assert.ok(!barHtml.includes(PAYLOADS.batchError), '批次栏出现未转义错误文案');
    assert.ok(barHtml.includes('&lt;img src=x onerror=alert(7)&gt;'), '批次错误必须转义');
  } finally {
    app.destroy();
  }
});

test('R1-3 行为：纯文本字段保持正常显示（转义不破坏中文与换行）', () => {
  const harness = createViewHarness();
  const note = draftNote({
    comment: '请把「结论」提前\n并补一句依据',
    reply: '好的，已按建议修改。',
    label: '标题 h1',
  });
  const { app } = harness.mount(safeState({ notes: [note] }));
  try {
    const html = harness.byId('notesList').innerHTML;
    assert.ok(html.includes('请把「结论」提前<br>并补一句依据'));
    assert.ok(html.includes('好的，已按建议修改。'));
    assert.ok(html.includes('标题 h1'));
    assert.ok(html.includes('AI 回应'));
    assert.ok(html.includes('data-note-id="n-1-1"'));
  } finally {
    app.destroy();
  }
});
