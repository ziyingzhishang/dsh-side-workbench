// R4-5a 探针集合：在真实浏览器三份文档（主文档 / review iframe / 成果壳 iframe）中执行。
// 纯字符串 + 纯函数，便于 Node 主脚本与离线静态自检共用。

/** 对比度探针：返回 JSON 字符串。参数为 scopeSelector（null = body）。 */
export const CONTRAST_PROBE = String.raw`(function (scopeSelector) {
  function parseColor(input) {
    if (!input || typeof input !== 'string') return null;
    var m = input.match(/rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)/);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  }
  function srgb(c) { var v = c / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function lum(px) { return 0.2126 * srgb(px.r) + 0.7152 * srgb(px.g) + 0.0722 * srgb(px.b); }
  function blend(fg, bg) {
    var a = fg.a === undefined ? 1 : fg.a;
    return { r: Math.round(fg.r * a + bg.r * (1 - a)), g: Math.round(fg.g * a + bg.g * (1 - a)), b: Math.round(fg.b * a + bg.b * (1 - a)), a: 1 };
  }
  function ratio(a, b) { var x = lum(a); var y = lum(b); var hi = Math.max(x, y); var lo = Math.min(x, y); return (hi + 0.05) / (lo + 0.05); }
  function selector(el) {
    var tag = el.tagName.toLowerCase();
    var id = el.id ? '#' + el.id : '';
    var cls = '';
    if (typeof el.className === 'string') {
      var parts = el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2);
      if (parts.length) cls = '.' + parts.join('.');
    }
    return tag + id + cls;
  }
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    return true;
  }
  function effectiveBg(el) {
    var layers = [];
    var node = el;
    while (node && node.nodeType === 1) {
      var cs = getComputedStyle(node);
      var c = parseColor(cs.backgroundColor);
      if (c && c.a > 0) layers.push(c);
      if (c && c.a >= 0.999) break;
      if (node === document.documentElement) break;
      node = node.parentElement;
    }
    var base = { r: 255, g: 255, b: 255, a: 1 };
    var htmlBg = parseColor(getComputedStyle(document.documentElement).backgroundColor);
    var bodyBg = parseColor(getComputedStyle(document.body).backgroundColor);
    if (htmlBg && htmlBg.a >= 0.999) base = htmlBg;
    else if (bodyBg && bodyBg.a >= 0.999) base = bodyBg;
    for (var i = layers.length - 1; i >= 0; i -= 1) base = blend(layers[i], base);
    return base;
  }
  function hasDirectText(el) {
    for (var i = 0; i < el.childNodes.length; i += 1) {
      if (el.childNodes[i].nodeType === 3 && el.childNodes[i].textContent.trim().length) return true;
    }
    return false;
  }
  function isDisabled(el) {
    var a = el;
    while (a && a.nodeType === 1) {
      if (a.disabled || a.getAttribute('aria-disabled') === 'true') return true;
      a = a.parentElement;
    }
    return false;
  }
  var scope = scopeSelector ? document.querySelector(scopeSelector) : document.body;
  var items = [];
  if (!scope) return JSON.stringify({ scope: scopeSelector || 'body', missing: true, items: items, tested: 0, fails: 0 });
  var all = [scope].concat(Array.prototype.slice.call(scope.querySelectorAll('*')));
  function pushItem(el, text, colorStr, isPlaceholder) {
    var cs2 = getComputedStyle(el);
    var fg = parseColor(colorStr);
    if (!fg) return;
    var bg = effectiveBg(el);
    var fgc = blend(fg, bg);
    var cr = ratio(fgc, bg);
    var fs = parseFloat(cs2.fontSize) || 12;
    var fw = cs2.fontWeight;
    var bold = fw === 'bold' || Number(fw) >= 700;
    var large = fs >= 24 || (bold && fs >= 18.66);
    var threshold = large ? 3.0 : 4.5;
    var disabled = isDisabled(el);
    items.push({
      selector: selector(el) + (isPlaceholder ? '::placeholder' : ''),
      text: text, color: colorStr, bg: 'rgb(' + bg.r + ', ' + bg.g + ', ' + bg.b + ')',
      fontSize: fs, fontWeight: String(fw), contrast: Math.round(cr * 100) / 100,
      threshold: threshold, fail: cr < threshold, disabled: disabled, large: large,
    });
  }
  for (var i = 0; i < all.length; i += 1) {
    var el = all[i];
    if (!isVisible(el)) continue;
    if (el.closest('svg')) continue;
    var tagName = el.tagName;
    var isField = tagName === 'TEXTAREA' || tagName === 'INPUT';
    var text = '';
    if (hasDirectText(el)) text = el.textContent.replace(/\s+/g, ' ').trim().slice(0, 36);
    else if (isField) text = String(el.value || '').replace(/\s+/g, ' ').trim().slice(0, 36);
    if (!text && !isField) continue;
    var cs = getComputedStyle(el);
    if (text) pushItem(el, text, cs.color, false);
    if (isField) {
      var placeholder = el.getAttribute('placeholder');
      if (placeholder) {
        var phColor = cs.color;
        try { phColor = getComputedStyle(el, '::placeholder').color || cs.color; } catch (e) { /* */ }
        pushItem(el, '占位符：' + placeholder, phColor, true);
      }
      if (!text && el.getAttribute('aria-label')) {
        // 空字段至少记录 aria-label 以便审计，但不参与对比度（无可见文字）。
        items.push({ selector: selector(el), text: '（空字段 aria-label=' + el.getAttribute('aria-label') + '）', ariaOnly: true, contrast: null, fail: false, disabled: isDisabled(el), fontSize: parseFloat(cs.fontSize) || 12, large: false });
      }
    }
  }
  function countFails(x) { return x.filter(function (i) { return i.fail; }); }
  var measurable = items.filter(function (x) { return !x.ariaOnly; });
  var fails = countFails(measurable);
  var small = measurable.filter(function (x) { return !x.large; });
  var smallActive = small.filter(function (x) { return !x.disabled; });
  var nine = measurable.filter(function (x) { return x.fontSize >= 9 && x.fontSize <= 11.01; });
  return JSON.stringify({
    scope: scopeSelector || 'body',
    theme: (document.querySelector('[data-m2-theme]') && document.querySelector('[data-m2-theme]').getAttribute('data-m2-theme')) || document.documentElement.getAttribute('data-review-theme') || (document.querySelector('.m5d-shell') && document.querySelector('.m5d-shell').getAttribute('data-theme')) || null,
    viewport: { w: innerWidth, h: innerHeight },
    tested: measurable.length, fails: fails.length,
    failItems: fails.slice(0, 60),
    activeSmall: smallActive.length, activeSmallFails: smallActive.filter(function (x) { return x.fail; }).length,
    activeSmallFailItems: smallActive.filter(function (x) { return x.fail; }).slice(0, 30),
    nineToEleven: { total: nine.length, fails: nine.filter(function (x) { return x.fail; }).length, items: nine.slice(0, 15) },
    items: measurable.slice(0, 160),
  });
})(SCOPE_ARG)`;

export function contrastCall(scopeSelector) {
  return CONTRAST_PROBE.replace('SCOPE_ARG', JSON.stringify(scopeSelector));
}

/** 主文档几何探针：stage/artifact/rail/footer/topbar/控件裁切/重叠/横向溢出。 */
export const GEOMETRY_PROBE = String.raw`(function () {
  var round = function (v) { return Math.round(v * 100) / 100; };
  var rectOf = function (el) { if (!el) return null; var r = el.getBoundingClientRect(); return { x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height), right: round(r.right), bottom: round(r.bottom) }; };
  var q = function (s) { return document.querySelector(s); };
  function desc(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    var t = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return { tag: el.tagName.toLowerCase(), id: el.id || '', action: el.getAttribute('data-action') || '', text: t, rect: { x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height), right: round(r.right), bottom: round(r.bottom) }, disabled: !!el.disabled };
  }
  function clippedInfo(el) {
    var r = el.getBoundingClientRect();
    var reasons = [];
    if (r.width < 1 || r.height < 1) reasons.push('zero-size');
    if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) reasons.push('outside-viewport');
    var p = el.parentElement;
    while (p) {
      var cs = getComputedStyle(p);
      if (cs.overflow === 'hidden' || cs.overflow === 'clip' || cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.overflowY === 'hidden' || cs.overflowY === 'clip') {
        var pr = p.getBoundingClientRect();
        if (r.left < pr.left - 1 || r.top < pr.top - 1 || r.right > pr.right + 1 || r.bottom > pr.bottom + 1) {
          reasons.push('clipped-by:' + p.tagName.toLowerCase() + (p.id ? '#' + p.id : '') + (p.className && typeof p.className === 'string' && p.className.split(' ')[0] ? '.' + p.className.split(' ')[0] : ''));
          break;
        }
      }
      p = p.parentElement;
    }
    return { clipped: reasons.length > 0, reasons: reasons };
  }
  function overlap(a, b) {
    if (!a || !b) return 0;
    var x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x));
    var y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));
    return Math.round(x * y);
  }
  var root = q('[data-side-workbench-m2]');
  var stage = q('[data-m2-canvas-stage="true"]');
  var artifact = q('[data-m2-frame="true"]');
  var rail = q('[data-m2-rail-pane="true"]');
  var review = q('[data-dsh-review-frame="true"]');
  var footer = q('[data-m6h-footer="true"]');
  var topbar = q('[data-m6h-topbar="true"]');
  var ps = rectOf(stage), pa = rectOf(artifact), pr = rectOf(rail), pf = rectOf(footer), pt = rectOf(topbar), prf = rectOf(review), proot = rectOf(root);
  var controls = [];
  var controlEls = [].slice.call(document.querySelectorAll('[data-m6h-topbar] button, [data-m6h-topbar] select, [data-m6h-footer-hint], [data-m6h-add-batch]'));
  for (var i = 0; i < controlEls.length; i += 1) {
    var c = controlEls[i];
    var cr = c.getBoundingClientRect();
    if (cr.width <= 0 || cr.height <= 0) continue;
    var cl = clippedInfo(c);
    controls.push({ desc: desc(c), clipped: cl.clipped, reasons: cl.reasons, disabled: !!c.disabled });
  }
  var footerBtn = q('[data-m6h-add-batch="true"]');
  return JSON.stringify({
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    root: { theme: root ? root.getAttribute('data-m2-theme') : null, phase: root ? root.getAttribute('data-m2-phase') : null, artifactId: root ? root.getAttribute('data-m2-artifact-id') : null },
    layout: stage ? stage.getAttribute('data-m2-layout') : null,
    rootRect: proot, stage: ps, topbar: pt, artifact: pa, rail: pr, reviewFrame: prf, footer: pf,
    footerHint: rectOf(q('[data-m6h-footer-hint="true"]')),
    footerButton: footerBtn ? (function () { var r = rectOf(footerBtn); var cs = getComputedStyle(footerBtn); return { rect: r, text: (footerBtn.innerText || '').trim(), label: footerBtn.getAttribute('data-footer-label') || '', disabled: !!footerBtn.disabled, color: cs.color, background: cs.backgroundColor, fontSize: cs.fontSize }; })() : null,
    overflow: {
      docScrollWidth: document.documentElement.scrollWidth, docClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth, bodyClientWidth: document.body.clientWidth,
      stageScrollWidth: stage ? stage.scrollWidth : null, stageClientWidth: stage ? stage.clientWidth : null,
      topbarScrollWidth: topbar ? topbar.scrollWidth : null, topbarClientWidth: topbar ? topbar.clientWidth : null,
      footerScrollWidth: footer ? footer.scrollWidth : null, footerClientWidth: footer ? footer.clientWidth : null,
      railScrollWidth: rail ? rail.scrollWidth : null, railClientWidth: rail ? rail.clientWidth : null,
      viewportOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    },
    // artifact / rail 位于 stage 之内（包含关系），不能按「重叠」计；只检查同级区域互相覆盖。
    overlaps: {
      artifact_rail: overlap(pa, pr), artifact_footer: overlap(pa, pf), rail_footer: overlap(pr, pf), stage_footer: overlap(ps, pf), topbar_stage: overlap(pt, ps),
    },
    controls: controls,
    rightPanel: (function () { var p = q('[data-sidebar-right-panel]'); return p ? (p.getAttribute('data-sidebar-right-panel') || '') : ''; })(),
  });
})()`;

/** review iframe 几何探针：卡片/按钮/索引/输入栏的位置、裁切、重叠、溢出。 */
export const REVIEW_GEOMETRY_PROBE = String.raw`(function () {
  var round = function (v) { return Math.round(v * 100) / 100; };
  var rectOf = function (el) { if (!el) return null; var r = el.getBoundingClientRect(); return { x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height), right: round(r.right), bottom: round(r.bottom) }; };
  function rendered(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  }
  function inView(el) {
    if (!rendered(el)) return false;
    var r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }
  function desc(el) {
    var r = el.getBoundingClientRect();
    var t = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return { tag: el.tagName.toLowerCase(), id: el.id || '', cls: (typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''), action: el.getAttribute('data-action') || '', text: t, rect: { x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height), right: round(r.right), bottom: round(r.bottom) } };
  }
  function clippedInfo(el) {
    var r = el.getBoundingClientRect();
    var reasons = [];
    if (r.width < 1 || r.height < 1) reasons.push('zero-size');
    if (r.right > innerWidth + 0.5 || r.left < -0.5) reasons.push('outside-horizontal');
    var p = el.parentElement;
    while (p && p !== document.documentElement && p !== document.body) {
      var cs = getComputedStyle(p);
      if (cs.overflow === 'hidden' || cs.overflow === 'clip' || cs.overflowX === 'hidden' || cs.overflowX === 'clip') {
        var pr = p.getBoundingClientRect();
        if (r.left < pr.left - 1 || r.right > pr.right + 1) {
          reasons.push('clipped-x-by:' + p.tagName.toLowerCase() + (p.id ? '#' + p.id : '') + (p.className && typeof p.className === 'string' && p.className.split(' ')[0] ? '.' + p.className.split(' ')[0] : ''));
          break;
        }
      }
      p = p.parentElement;
    }
    return { clipped: reasons.length > 0, reasons: reasons };
  }
  function overlap(a, b) {
    if (!a || !b) return 0;
    var x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x));
    var y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));
    return Math.round(x * y);
  }
  var html = document.documentElement;
  var shell = document.querySelector('.m5d-shell');
  var railEl = document.querySelector('.notes-rail');
  var list = document.querySelector('#notesList');
  var index = document.querySelector('#railIndex');
  var composer = document.querySelector('#railComposer');
  var notes = [].slice.call(document.querySelectorAll('.note-card')).map(function (card) {
    var r = rectOf(card);
    return { noteId: card.getAttribute('data-note-id') || '', rect: r, visible: inView(card), clippedX: clippedInfo(card).clipped };
  });
  var overlaps = [];
  for (var i = 0; i < notes.length; i += 1) {
    for (var j = i + 1; j < notes.length; j += 1) {
      var a = overlap(notes[i].rect, notes[j].rect);
      if (a > 0) overlaps.push({ a: notes[i].noteId, b: notes[j].noteId, area: a });
    }
  }
  var controls = [];
  var controlEls = [].slice.call(document.querySelectorAll('.note-menu__trigger, .rail-index__item, .rail-mode__btn, .btn, .chip, .note-menu__item, textarea, select, input'));
  for (var k = 0; k < controlEls.length; k += 1) {
    var el = controlEls[k];
    if (!rendered(el)) continue;
    var cl = clippedInfo(el);
    controls.push({ desc: desc(el), visible: inView(el), clipped: cl.clipped, reasons: cl.reasons });
  }
  return JSON.stringify({
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    theme: { html: html.getAttribute('data-review-theme'), shell: shell ? shell.getAttribute('data-theme') : null, lang: html.getAttribute('lang') },
    shell: rectOf(shell), rail: rectOf(railEl), list: rectOf(list),
    listScroll: list ? { scrollHeight: list.scrollHeight, clientHeight: list.clientHeight, scrollTop: list.scrollTop } : null,
    index: { present: !!index, visible: index ? rendered(index) : false, items: index ? index.querySelectorAll('.rail-index__item').length : 0, rect: index ? rectOf(index) : null },
    composer: { present: !!composer, visible: composer ? rendered(composer) : false, rect: composer ? rectOf(composer) : null },
    notes: notes, noteCount: notes.length, noteOverlaps: overlaps,
    controls: controls,
    overflow: {
      docScrollWidth: html.scrollWidth, docClientWidth: html.clientWidth,
      docOverflowX: html.scrollWidth > html.clientWidth + 1,
      railScrollWidth: railEl ? railEl.scrollWidth : null, railClientWidth: railEl ? railEl.clientWidth : null,
      railOverflowX: railEl ? railEl.scrollWidth > railEl.clientWidth + 1 : false,
      listScrollWidth: list ? list.scrollWidth : null, listClientWidth: list ? list.clientWidth : null,
    },
    cardsRightOverflow: notes.filter(function (n) { return n.rect && n.rect.right > innerWidth + 0.5; }).length,
  });
})()`;

/** 主文档可访问性语义快照。 */
export const TOP_SEMANTICS_EXPR = String.raw`(function () {
  var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
  var root = document.querySelector('[data-side-workbench-m2]');
  var topbar = document.querySelector('[data-m6h-topbar]');
  function visible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  }
  var unnamed = [];
  var focusables = root ? [].slice.call(root.querySelectorAll('button, select, textarea, input, a[href], [tabindex]')).filter(visible) : [];
  for (var i = 0; i < focusables.length; i += 1) {
    var el = focusables[i];
    var name = norm(el.getAttribute('aria-label') || '') || norm(el.getAttribute('title') || '') || norm(el.innerText || '') || norm(el.getAttribute('placeholder') || '');
    if (!name) unnamed.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : ''));
  }
  var sel = topbar ? topbar.querySelector('select') : null;
  var selLabel = sel ? sel.closest('label') : null;
  return JSON.stringify({
    rootTag: root ? root.tagName.toLowerCase() : null,
    rootRole: root ? root.getAttribute('role') : null,
    landmarks: root ? [].slice.call(root.querySelectorAll('header, nav, main, aside, footer, section, [role]')).map(function (el) { return el.tagName.toLowerCase() + (el.getAttribute('role') ? '[role=' + el.getAttribute('role') + ']' : '') + (el.getAttribute('aria-label') ? '{' + el.getAttribute('aria-label') + '}' : '') + (el.id ? '#' + el.id : ''); }).filter(function (v, i, a) { return a.indexOf(v) === i; }).slice(0, 30) : [],
    headings: root ? [].slice.call(root.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(function (h) { return h.tagName.toLowerCase() + ':' + norm(h.innerText).slice(0, 30); }) : [],
    topbarLabels: topbar ? [].slice.call(topbar.querySelectorAll('label')).map(function (l) { return norm(l.innerText); }) : [],
    select: sel ? { id: sel.id || '', ariaLabel: sel.getAttribute('aria-label'), title: sel.getAttribute('title'), labelText: selLabel ? norm(selLabel.innerText) : null, value: sel.value, optionTexts: [].slice.call(sel.options).map(function (o) { return norm(o.textContent); }) } : null,
    topbarButtons: topbar ? [].slice.call(topbar.querySelectorAll('button')).map(function (b) { return { text: norm(b.innerText), ariaLabel: b.getAttribute('aria-label') || '', title: b.getAttribute('title') || '', ariaPressed: b.getAttribute('aria-pressed'), ariaExpanded: b.getAttribute('aria-expanded'), ariaHaspopup: b.getAttribute('aria-haspopup'), ariaControls: b.getAttribute('aria-controls'), disabled: !!b.disabled }; }) : [],
    footer: (function () { var fb = document.querySelector('[data-m6h-add-batch]'); if (!fb) return null; return { tag: fb.tagName.toLowerCase(), text: norm(fb.innerText), ariaLabel: fb.getAttribute('aria-label'), title: fb.getAttribute('title') || '', disabled: !!fb.disabled, ariaDisabled: fb.getAttribute('aria-disabled'), footerLabel: fb.getAttribute('data-footer-label') }; })(),
    footerHint: (function () { var h = document.querySelector('[data-m6h-footer-hint="true"]'); return h ? { tag: h.tagName.toLowerCase(), text: norm(h.innerText), role: h.getAttribute('role') || '', ariaLive: h.getAttribute('aria-live') || '' } : null; })(),
    focusableCount: focusables.length,
    unnamedFocusables: unnamed,
  });
})()`;

/** review iframe 可访问性语义快照。 */
export const REVIEW_SEMANTICS_EXPR = String.raw`(function () {
  var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
  function visible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  }
  var notes = [].slice.call(document.querySelectorAll('.note-card'));
  var cards = notes.map(function (n) {
    return { tag: n.tagName.toLowerCase(), role: n.getAttribute('role'), ariaLabel: n.getAttribute('aria-label'), tabIndex: n.tabIndex, hasTabindexAttr: n.hasAttribute('tabindex'), focusable: n.tabIndex >= 0, text: norm(n.innerText).slice(0, 50) };
  });
  var unnamed = [];
  var focusables = [].slice.call(document.querySelectorAll('button, select, textarea, input, a[href], [tabindex]')).filter(visible);
  for (var i = 0; i < focusables.length; i += 1) {
    var el = focusables[i];
    var name = norm(el.getAttribute('aria-label') || '') || norm(el.getAttribute('title') || '') || norm(el.innerText || '') || norm(el.getAttribute('placeholder') || '');
    if (!name) unnamed.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.getAttribute('data-action') ? '[data-action=' + el.getAttribute('data-action') + ']' : ''));
  }
  var list = document.querySelector('#notesList');
  var index = document.querySelector('#railIndex');
  // 评审输入栏有两种落位：宽布局是原位浮层 #composer，窄抽屉模式是栏内 #railComposer。
  // 若两者都关闭，则回落到真实打开的评审批注内联编辑表单（.note-edit），用于 S5 语义补测。
  var pickComposer = function (el) { return el && !el.hidden && el.querySelector('textarea') ? el : null; };
  var composer = pickComposer(document.querySelector('#composer')) || pickComposer(document.querySelector('#railComposer'));
  var composerSource = composer ? (composer.id || 'composer') : null;
  if (!composer) {
    var edit = document.querySelector('.note-edit');
    if (edit && visible(edit) && edit.querySelector('textarea')) { composer = edit; composerSource = 'note-edit'; }
  }
  var ta = composer ? composer.querySelector('textarea') : null;
  return JSON.stringify({
    shellRole: document.querySelector('.m5d-shell') ? document.querySelector('.m5d-shell').getAttribute('role') : null,
    landmarks: [].slice.call(document.querySelectorAll('[role], header, nav, main, aside, footer')).map(function (el) { return el.tagName.toLowerCase() + (el.getAttribute('role') ? '[role=' + el.getAttribute('role') + ']' : '') + (el.getAttribute('aria-label') ? '{' + el.getAttribute('aria-label') + '}' : '') + (el.id ? '#' + el.id : ''); }).filter(function (v, i, a) { return a.indexOf(v) === i; }).slice(0, 24),
    notesList: list ? { tag: list.tagName.toLowerCase(), role: list.getAttribute('role'), ariaLabel: list.getAttribute('aria-label') } : null,
    cards: cards,
    index: index ? { tag: index.tagName.toLowerCase(), hidden: index.hidden, role: index.getAttribute('role'), ariaLabel: index.getAttribute('aria-label'), buttons: [].slice.call(index.querySelectorAll('.rail-index__item')).map(function (b) { return { text: norm(b.innerText), ariaLabel: b.getAttribute('aria-label') || '', ariaCurrent: b.getAttribute('aria-current'), tabindex: b.getAttribute('tabindex'), hasTabindex: b.hasAttribute('tabindex'), title: b.getAttribute('title') || '', dataNoteId: b.getAttribute('data-note-id') || '' }; }) } : null,
    composer: ta ? { source: composerSource, textareaId: ta.id, ariaLabel: ta.getAttribute('aria-label'), placeholder: ta.getAttribute('placeholder'), describedBy: ta.getAttribute('aria-describedby'), hintText: norm((document.getElementById(ta.getAttribute('aria-describedby') || '') || {}).innerText || ''), labels: [].slice.call(document.querySelectorAll('label[for="' + ta.id + '"]')).map(function (l) { return norm(l.innerText); }), buttons: [].slice.call(composer.querySelectorAll('button')).map(function (b) { return { text: norm(b.innerText), action: b.getAttribute('data-action'), type: b.getAttribute('type') }; }) } : null,
    liveRegions: [].slice.call(document.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"]')).map(function (el) { return { tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || '', ariaLive: el.getAttribute('aria-live') || '', id: el.id || '', text: norm(el.innerText).slice(0, 40) }; }).slice(0, 16),
    buttons: [].slice.call(document.querySelectorAll('.note-card button, [data-action], .chip, textarea')).filter(visible).map(function (b) { return { text: norm(b.innerText || b.getAttribute('placeholder') || '').slice(0, 24), action: b.getAttribute('data-action') || '', ariaLabel: b.getAttribute('aria-label') || '', role: b.getAttribute('role') || '', ariaHaspopup: b.getAttribute('aria-haspopup') || '', ariaExpanded: b.getAttribute('aria-expanded') || '', ariaPressed: b.getAttribute('aria-pressed') || '', tabindex: b.getAttribute('tabindex') || '' }; }).slice(0, 80),
    focusableCount: focusables.length,
    unnamedFocusables: unnamed,
  });
})()`;

/** 成果壳 iframe 的批注输入栏语义。 */
export const SHELL_COMPOSER_EXPR = String.raw`(function () {
  var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
  var ac = document.getElementById('annotationComposer');
  if (!ac) return JSON.stringify(null);
  var ta = document.getElementById('annotationComposerText');
  return JSON.stringify({
    tag: ac.tagName.toLowerCase(), role: ac.getAttribute('role'), ariaLabel: ac.getAttribute('aria-label'), ariaModal: ac.getAttribute('aria-modal'), ariaLabelledby: ac.getAttribute('aria-labelledby'), hidden: ac.hidden,
    textarea: ta ? { id: ta.id, ariaLabel: ta.getAttribute('aria-label'), placeholder: ta.getAttribute('placeholder'), describedBy: ta.getAttribute('aria-describedby'), labels: [].slice.call(document.querySelectorAll('label[for="' + ta.id + '"]')).map(function (l) { return norm(l.innerText); }) } : null,
    buttons: [].slice.call(ac.querySelectorAll('button')).map(function (b) { return { id: b.id || '', text: norm(b.textContent), ariaLabel: b.getAttribute('aria-label') || '', type: b.getAttribute('type') || '', title: b.getAttribute('title') || '' }; }),
    excerpt: norm((document.getElementById('annotationComposerExcerpt') || {}).textContent || ''),
  });
})()`;

/** 主文档当前焦点描述（含是否在顶栏/底栏、focus-visible 与 outline 实测）。 */
export const TOP_ACTIVE_EXPR = String.raw`(function () {
  var a = document.activeElement;
  if (!a) return JSON.stringify({ tag: 'NONE' });
  var attr = function (n) { return a.getAttribute(n); };
  var txt = String(a.innerText || a.value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  var out = {
    tag: a.tagName.toLowerCase(), id: a.id || '',
    cls: (typeof a.className === 'string' ? a.className.trim().split(/\s+/).slice(0, 2).join('.') : ''),
    text: txt, aria: attr('aria-label') || '', action: attr('data-action') || '',
    role: attr('role') || '',
    marker: attr('data-m2-frame') !== null ? 'shell-outer' : (attr('data-dsh-review-frame') !== null ? 'review-frame' : ''),
    inTopbar: !!(a.closest && a.closest('[data-m6h-topbar]')),
    inFooter: !!(a.closest && a.closest('[data-m6h-footer]')),
    inMenu: !!(a.closest && a.closest('.wb-bar__menu')),
    inWb: !!(a.closest && a.closest('[data-side-workbench-m2]')) || attr('data-m2-frame') !== null || attr('data-dsh-review-frame') !== null,
  };
  try { out.focusVisible = a.matches(':focus-visible'); } catch (e) { out.focusVisible = null; }
  if (out.inTopbar || out.inFooter || out.inMenu) {
    var cs = getComputedStyle(a);
    out.outline = cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor;
    out.outlineOffset = cs.outlineOffset;
  }
  return JSON.stringify(out);
})()`;

/** 任意内嵌文档当前焦点描述；焦点在 document.body 时返回 '(body)'。 */
export const INNER_ACTIVE_EXPR = String.raw`(function () {
  var a = document.activeElement;
  if (!a || a === document.body || a === document.documentElement) return JSON.stringify({ tag: '(body)' });
  var txt = String(a.innerText || a.value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  var out = {
    tag: a.tagName.toLowerCase(), id: a.id || '',
    cls: (typeof a.className === 'string' ? a.className.trim().split(/\s+/).slice(0, 2).join('.') : ''),
    text: txt, aria: a.getAttribute('aria-label') || '', action: a.getAttribute('data-action') || '',
    marker: a.tagName === 'IFRAME' ? 'inner-iframe' : '',
  };
  try { out.focusVisible = a.matches(':focus-visible'); } catch (e) { out.focusVisible = null; }
  return JSON.stringify(out);
})()`;

/** 键盘按键定义（CDP Input.dispatchKeyEvent）。 */
export const KEYS = {
  Tab: { key: 'Tab', code: 'Tab', vk: 9, text: null },
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27, text: null },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40, text: null },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38, text: null },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37, text: null },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39, text: null },
  KeyA: { key: 'a', code: 'KeyA', vk: 65, text: null },
};

/** 视口矩阵里一份母案几何是否满足内聚不变量；返回违反列表（空 = 通过）。 */
export function evaluateGeometry(g, r) {
  const v = [];
  if (!g || !g.stage) v.push('stage-missing');
  if (!g.footer) v.push('footer-missing');
  if (!g.artifact) v.push('artifact-missing');
  if (!g.rail) v.push('rail-missing');
  if (!g || !g.overflow) return v.concat('overflow-readings-missing');
  if (g.overflow.viewportOverflowX) v.push('viewport-horizontal-overflow');
  if (g.stage && (g.stage.x < -0.5 || g.stage.right > g.viewport.w + 0.5)) v.push('stage-outside-viewport');
  if (g.overflow.topbarScrollWidth > g.overflow.topbarClientWidth + 1) v.push('topbar-content-overflow');
  if (g.overflow.footerScrollWidth > g.overflow.footerClientWidth + 1) v.push('footer-content-overflow');
  if (g.overflow.stageScrollWidth > g.overflow.stageClientWidth + 1) v.push('stage-horizontal-overflow');
  for (const k of Object.keys(g.overlaps || {})) if (g.overlaps[k] > 1) v.push('overlap:' + k + '=' + g.overlaps[k]);
  if (g.layout === 'split' && g.artifact && g.rail && g.rail.x < g.artifact.right - 0.5) v.push('split-order');
  if (g.layout === 'stacked' && g.artifact && g.rail && g.rail.y < g.artifact.bottom - 0.5) v.push('stacked-order');
  if (g.footer && (g.footer.bottom > g.viewport.h + 0.5 || g.footer.x < -0.5 || g.footer.right > g.viewport.w + 0.5)) v.push('footer-outside-viewport');
  for (const k of ['artifact', 'rail', 'stage']) {
    const rr = g[k];
    if (rr && (rr.x < -0.5 || rr.right > g.viewport.w + 0.5)) v.push(k + '-outside-viewport');
  }
  if (g.stage && g.artifact && (g.artifact.x < g.stage.x - 0.5 || g.artifact.right > g.stage.right + 0.5)) v.push('artifact-exceeds-stage');
  if (g.stage && g.rail && (g.rail.x < g.stage.x - 0.5 || g.rail.right > g.stage.right + 0.5)) v.push('rail-exceeds-stage');
  if (g.stage && g.artifact && g.artifact.bottom > g.stage.bottom + 0.5) v.push('artifact-exceeds-stage-vertically');
  if (g.stage && g.rail && g.rail.bottom > g.stage.bottom + 0.5) v.push('rail-exceeds-stage-vertically');
  for (const c of (g.controls || [])) {
    if (c.clipped) v.push('clipped:' + c.desc.tag + (c.desc.id ? '#' + c.desc.id : '') + ':' + c.desc.text + '[' + (c.reasons || []).join(',') + ']');
  }
  if (r) {
    if (r.overflow && r.overflow.docOverflowX) v.push('review-doc-horizontal-overflow');
    if (r.overflow && r.overflow.railOverflowX) v.push('review-rail-horizontal-overflow');
    if (r.noteOverlaps && r.noteOverlaps.length) v.push('review-note-overlaps:' + r.noteOverlaps.length);
    if (r.cardsRightOverflow) v.push('review-cards-right-overflow:' + r.cardsRightOverflow);
    for (const c of (r.controls || [])) {
      if (c.visible && c.clipped) v.push('review-clipped:' + c.desc.tag + (c.desc.cls ? '.' + c.desc.cls : '') + ':' + c.desc.text + '[' + (c.reasons || []).join(',') + ']');
    }
  }
  return v;
}

/** 汇总多份对比度探针：保留各 scope 原始结果，并合并计数与失败项。 */
export function summarizeContrast(probes) {
  const out = { probes: probes || [], totals: { tested: 0, fails: 0, activeSmall: 0, activeSmallFails: 0, nineToElevenTotal: 0, nineToElevenFails: 0 }, failItems: [], activeSmallFailItems: [], nineToElevenItems: [] };
  for (const [key, p] of Object.entries(probes || {})) {
    if (!p || p.missing) continue;
    out.totals.tested += p.tested || 0;
    out.totals.fails += p.fails || 0;
    out.totals.activeSmall += p.activeSmall || 0;
    out.totals.activeSmallFails += p.activeSmallFails || 0;
    if (p.nineToEleven) { out.totals.nineToElevenTotal += p.nineToEleven.total || 0; out.totals.nineToElevenFails += p.nineToEleven.fails || 0; }
    for (const f of (p.failItems || [])) out.failItems.push(Object.assign({ probe: key, scope: p.scope }, f));
    for (const f of (p.activeSmallFailItems || [])) out.activeSmallFailItems.push(Object.assign({ probe: key, scope: p.scope }, f));
    for (const f of ((p.nineToEleven && p.nineToEleven.items) || [])) out.nineToElevenItems.push(Object.assign({ probe: key, scope: p.scope }, f));
  }
  return out;
}
