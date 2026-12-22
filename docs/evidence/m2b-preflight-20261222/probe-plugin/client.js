window.__ModuleLoader__.load({
  id: '@local/m2b-preflight-probe',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const KEYS = [
      '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/html',
      '@local/html-live-preview/html',
    ]
    window.__m2bProbeEvents = window.__m2bProbeEvents || []
    function Probe(props) {
      const tabInfo = props.useTabInfo()
      const tab = tabInfo?.tab
      const snapshot = props.useResource ? props.useResource(tab?.contentId || '') : undefined
      const absolutePath = snapshot && snapshot.value ? snapshot.value.absolutePath : undefined
      React.useEffect(() => {
        const nav = tab?.navigation || {}
        const info = {
          at: Date.now(),
          sessionId: props.sessionId || null,
          contentId: tab?.contentId || null,
          absolutePath: absolutePath || null,
          navigation: { revision: nav.revision, address: nav.address, params: nav.params || null },
          pane: tabInfo?.panel || null,
          visible: tab?.visible,
          key: props.__probeKey || null,
        }
        window.__m2bProbeEvents.push(info)
        if (nav.revision > 0 && typeof absolutePath === 'string' && /\.(html?|xhtml)$/i.test(absolutePath)) {
          if (!window.__m2bProbeAction) {
            window.__m2bProbeAction = { ...info, called: true, ok: false }
            try {
              tab.actions.openTab('workbench', { replaceTab: true })
              window.__m2bProbeAction.ok = true
            } catch (error) {
              window.__m2bProbeAction.error = String(error && (error.stack || error.message || error))
            }
          }
        }
      }, [tab?.contentId, tab?.navigation?.revision, absolutePath])
      return null
    }
    function withKey(key) {
      const Bound = (props) => h(Probe, { ...props, __probeKey: key })
      return Bound
    }
    return {
      name: 'm2b-preflight-probe',
      inject: ['slots'],
      apply(ctx) {
        for (const key of KEYS) {
          ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.action', () => ctx.slots.register({
            name: 'sidebar.right.tab.document.action',
            key,
            inject: () => ({}),
          }, withKey(key))), 'm2b-preflight-probe: action ' + key)
        }
      },
    }
  },
})
