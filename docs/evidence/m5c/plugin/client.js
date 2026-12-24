/* M5c 可行性探针 · 客户端
 * 1) 在 conversation.input.dock 插一条主窗 UI，读 sessionId，并用 inputActions 写入草稿；
 * 2) 注册一个 sidebar.right.pane.tab，先用 sidebarRight.openTab() 看停靠页签，再调用 float() 看同窗浮动面板；
 * 3) 注册 conversation.session.panel.section 作为观察项（空白 Hero 会话不挂载 Chat aside）。
 * 只作只读探针；插入的只是草稿，不提交、不读写文件。
 */
window.__ModuleLoader__.load({
  id: '@local/m5c-probe',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const DOCK_ID = 'm5c-probe-dock';
    const TAB_ID = '@local/m5c-probe/float';
    const TAB_KIND = 'm5c-probe-float';

    function ProbeDock(props) {
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : '';
      const actions = props.inputActions;
      if (typeof window !== 'undefined') {
        window.__m5cProbeDockDebug = {
          keys: Object.keys(props).sort(),
          actionMethods: actions ? Object.keys(actions).sort() : [],
          sessionId,
        };
      }
      const [result, setResult] = React.useState('未点击');
      function insertMarker() {
        const marker = 'm5c-probe-draft-' + Math.random().toString(36).slice(2, 8);
        let inserted = false;
        let error = '';
        try {
          inserted = !!(actions && typeof actions.insertText === 'function'
            && actions.insertText(marker, actions.captureInsertion ? actions.captureInsertion() : undefined) === true);
        } catch (e) { error = String(e && e.message || e); }
        window.__m5cProbeInsert = { marker, inserted, error };
        setResult(inserted ? '已插入 ' + marker : '插入失败' + (error ? '：' + error : ''));
      }
      function showDocked() {
        let info = null;
        try {
          const sb = window.__m5cProbe && window.__m5cProbe.sidebarRight;
          if (!sb) throw new Error('探针没有拿到 sidebarRight');
          sb.openTab(TAB_KIND);
          const rec = typeof sb.active === 'function' ? sb.active() : null;
          info = { active: rec ? { id: rec.id, kind: rec.kind, title: rec.title } : null, floated: false };
          if (!rec) throw new Error('openTab 后没有活动 tab');
        } catch (e) {
          info = { ...(info || {}), floated: false, error: String(e && e.message || e) };
        }
        window.__m5cProbeDockTab = info;
        setResult(info.active ? '探针页签已打开' : '打开失败：' + info.error);
      }
      function showFloating() {
        let info = null;
        try {
          const sb = window.__m5cProbe && window.__m5cProbe.sidebarRight;
          if (!sb) throw new Error('探针没有拿到 sidebarRight');
          const opened = window.__m5cProbeDockTab;
          const rec = opened && opened.active ? opened.active : (typeof sb.active === 'function' ? sb.active() : null);
          info = { active: rec ? { id: rec.id, kind: rec.kind, title: rec.title } : null, floated: false };
          if (!rec) throw new Error('没有已打开的探针 tab');
          sb.float(rec.id);
          info.floated = true;
        } catch (e) {
          info = { ...(info || {}), floated: false, error: String(e && e.message || e) };
        }
        window.__m5cProbeFloat = info;
        setResult(info.floated ? '已把探针页签浮动出来' : '浮动失败：' + info.error);
      }
      return h('section', {
        'data-m5c-probe': 'dock',
        'data-m5c-probe-session': sessionId,
        lang: 'zh-CN',
        style: {
          display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
          margin: '0 auto 8px', padding: '7px 12px', maxWidth: '820px',
          border: '1px solid rgba(130, 170, 255, .45)', borderRadius: '10px',
          background: 'rgba(25, 45, 80, .55)', color: '#dbe7ff', fontSize: '12px',
        },
      },
        h('strong', { style: { fontWeight: 600 } }, 'M5c 主窗插槽探针'),
        h('span', { 'data-m5c-probe-session-text': 'true' }, sessionId ? 'session ' + sessionId.slice(0, 12) : '尚无 session'),
        h('span', { 'data-m5c-probe-actions': 'true' }, actions ? 'inputActions 可用' : 'inputActions 缺失'),
        h('button', {
          type: 'button', 'data-m5c-probe-insert': 'true', onClick: insertMarker,
          style: { padding: '3px 10px', borderRadius: '6px', border: '1px solid #9cb8ff', background: 'transparent', color: '#e8f0ff', cursor: 'pointer' },
        }, '插入探针草稿'),
        h('button', {
          type: 'button', 'data-m5c-probe-open': 'true', onClick: showDocked,
          style: { padding: '3px 10px', borderRadius: '6px', border: '1px solid #9cb8ff', background: 'transparent', color: '#e8f0ff', cursor: 'pointer' },
        }, '打开并停靠探针页签'),
        h('button', {
          type: 'button', 'data-m5c-probe-float': 'true', onClick: showFloating,
          style: { padding: '3px 10px', borderRadius: '6px', border: '1px solid #9cb8ff', background: 'transparent', color: '#e8f0ff', cursor: 'pointer' },
        }, '把探针页签浮动出来'),
        h('span', { 'data-m5c-probe-result': 'true', role: 'status' }, result),
      );
    }

    function ProbeTab(props) {
      const info = props.useTabInfo ? props.useTabInfo() : null;
      const floating = !!(info && info.panel && info.panel.isFloating);
      return h('div', {
        'data-m5c-probe-tab': floating ? 'float' : 'docked',
        lang: 'zh-CN',
        style: { padding: '16px', color: '#dbe7ff', fontSize: '13px' },
      }, floating ? 'M5c 探针：当前是同窗浮动面板（isFloating=true）' : 'M5c 探针：当前在停靠的右侧栏内（isFloating=false）');
    }

    function ProbePanelSection(props) {
      const [resolved, setResolved] = React.useState([false, false]);
      const rowStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '8px 0', borderTop: '1px solid rgba(130,170,255,.18)', fontSize: '12px', color: '#dbe7ff' };
      return h('div', {
        'data-m5c-probe-panel': 'section',
        'data-m5c-probe-presentation': props.presentation,
        lang: 'zh-CN',
        style: { padding: '8px 12px 10px', color: '#dbe7ff', fontSize: '12px' },
      },
        h('strong', { style: { fontSize: '13px' } }, 'M5c 评审批次探针'),
        h('div', { 'data-m5c-probe-panel-state': 'presentation', style: { marginTop: '4px', opacity: .72 } }, 'presentation=' + props.presentation),
        ...resolved.map((done, index) => h('div', {
          key: index, 'data-m5c-probe-row': index, 'data-m5c-probe-resolved': done ? 'true' : 'false', style: rowStyle,
        },
          h('span', {}, '批注 ' + (index + 1) + '：' + (done ? '已解决' : '待你确认')),
          h('button', {
            type: 'button', 'data-m5c-probe-item': index,
            onClick: () => setResolved((prev) => prev.map((value, i) => i === index ? !value : value)),
            style: { padding: '3px 8px', borderRadius: '6px', border: '1px solid #9cb8ff', background: 'transparent', color: '#e8f0ff', cursor: 'pointer' },
          }, done ? '重新打开' : '确认解决'),
        )),
      );
    }

    return {
      name: 'm5c-probe',
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
          { name: 'conversation.input.dock', id: DOCK_ID, order: 100 }, ProbeDock,
        )), 'm5c-probe: main-window input dock');
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID, kind: TAB_KIND, title: () => 'M5c 浮动探针',
        }), 'm5c-probe: probe tab type');
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: TAB_ID }, ProbeTab,
        )), 'm5c-probe: probe tab body');
        ctx.effect(() => ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section', id: 'm5c-probe-panel', order: 20, label: () => 'M5c 评审批次',
        }, ProbePanelSection)), 'm5c-probe: session panel section');
        if (typeof window !== 'undefined') window.__m5cProbe = { sidebarRight: ctx.sidebarRight };
      },
    };
  },
});
