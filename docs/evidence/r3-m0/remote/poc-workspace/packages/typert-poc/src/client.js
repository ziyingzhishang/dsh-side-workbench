// R3-M0 PoC Client face: mounts the generated remote contribution through the
// real `remote` service and exercises one unary call plus one downlink stream.
import TYPERT_REMOTE from '../lib/typert.remote-client.js'

const inject = ['remote']

function report(value) {
  window.__TYPERT_POC__ = value
}

async function mountAndProbe(ctx) {
  report({ status: 'mounting', steps: ['apply-started'] })
  const unmount = await ctx.remote.$mount(TYPERT_REMOTE)
  report({ status: 'mounted', steps: ['apply-started', 'remote.$mount resolved'] })
  const fiber = ctx.inject(['remote:poc'], async (inner) => {
    try {
      report({ status: 'running-unary', steps: ['mounted', 'remote:poc service active'] })
      const state = await inner.remote.poc.state()
      report({ status: 'running-stream', state, steps: ['unary resolved'] })
      const handle = inner.remote.poc.watch({ since: 7 })
      const frames = []
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        handle.dispose()
      }, 5000)
      try {
        for await (const frame of handle) frames.push(frame)
      } finally {
        clearTimeout(timer)
      }
      if (timedOut) throw new Error('stream timed out after 5000ms')
      report({ status: 'ok', state, frames, steps: ['unary resolved', 'stream finished'] })
    } catch (error) {
      report({ status: 'error', message: String(error && error.stack || error) })
    }
  })
  // Keep the namespace activation alive for the lifetime of this plugin.
  void fiber
  return async () => {
    await fiber.dispose()
    await unmount()
  }
}

function apply(ctx) {
  return mountAndProbe(ctx)
}

export { apply, inject }
