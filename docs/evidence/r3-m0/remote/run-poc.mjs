#!/usr/bin/env node
/**
 * R3-M0 Remote 生成链隔离 PoC runner.
 *
 * Builds the third-party single package @local/typert-poc from the checked-in
 * poc-workspace, installs it (as a link) into a throwaway DSH web profile,
 * starts a real DSH Web Host on an ephemeral port and drives a real headless
 * Chrome page through the DSH Client plugin. The Client plugin mounts the
 * generated remote contribution through ctx.remote.$mount and invokes one
 * unary Remote method plus one downlink stream. The runner records HTTP and
 * WebSocket frames and asserts both Gateway carriers were exercised.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../../..')
const outDir = join(here, 'out')
const generatedDir = join(outDir, 'generated')
const DSH_APP_BIN = process.env.DSH_APP_BIN
  ?? '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
const DSH_BIN = process.env.DSH_BIN
  ?? '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'
const CHROME_BIN = process.env.CHROME_BIN
  ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const KEEP = process.env.KEEP === '1'
const FS_TIMEOUT = 90_000

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const sha256 = text => createHash('sha256').update(text).digest('hex')
const redact = text => text.replace(/token=[^&\s"']+/g, 'token=***')
const assert = (id, pass, detail) => ({ id, pass: Boolean(pass), detail })

const lines = []
function log(message) {
  const line = `[r3m0-remote] ${message}`
  console.log(line)
  lines.push(line)
}

function run(command, args, options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error(`timeout after ${options.timeout ?? 300_000}ms: ${command} ${args.join(' ')}`))
    }, options.timeout ?? 300_000)
    child.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      if (code === 0) {
        resolveRun({ stdout, stderr })
      } else {
        const detail = [
          `command failed (code=${code}, signal=${signal}): ${command} ${args.join(' ')}`,
          stdout.slice(-6_000),
          stderr.slice(-6_000),
        ].join('\n')
        reject(new Error(detail))
      }
    })
  })
}

async function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      last = error
    }
    await delay(250)
  }
  throw new Error(`timeout waiting for ${label}${last ? `: ${last.message}` : ''}`)
}

function connectCdp(url) {
  return new Promise((resolveConnect, reject) => {
    const socket = new WebSocket(url)
    const pending = new Map()
    const listeners = new Set()
    let sequence = 0
    socket.addEventListener('open', () => {
      resolveConnect({
        send(method, params = {}, sessionId) {
          const id = ++sequence
          const payload = { id, method, params }
          if (sessionId !== undefined) payload.sessionId = sessionId
          return new Promise((resolveCall, rejectCall) => {
            pending.set(id, { resolve: resolveCall, reject: rejectCall })
            socket.send(JSON.stringify(payload))
          })
        },
        on(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        close() {
          socket.close()
        },
      })
    })
    socket.addEventListener('error', () => reject(new Error('CDP WebSocket error')))
    socket.addEventListener('message', event => {
      const message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      if (message.id !== undefined) {
        const call = pending.get(message.id)
        if (!call) return
        pending.delete(message.id)
        if (message.error) call.reject(new Error(`${message.error.message} (${message.error.code})`))
        else call.resolve(message.result ?? {})
        return
      }
      for (const listener of listeners) listener(message)
    })
    socket.addEventListener('close', () => {
      for (const call of pending.values()) call.reject(new Error('CDP socket closed'))
      pending.clear()
    })
  })
}

async function stopGroup(child) {
  if (!child || child.exitCode !== null) return
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  await Promise.race([once(child, 'exit').catch(() => {}), delay(3_000)])
  if (child.exitCode !== null) return
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
  await Promise.race([once(child, 'exit').catch(() => {}), delay(1_000)])
}

async function main() {
  await mkdir(outDir, { recursive: true })
  await rm(generatedDir, { recursive: true, force: true })
  await mkdir(generatedDir, { recursive: true })

  if (!existsSync(DSH_APP_BIN)) throw new Error(`DSH app binary not found: ${DSH_APP_BIN}`)
  if (!existsSync(CHROME_BIN)) throw new Error(`Chrome binary not found: ${CHROME_BIN}`)

  const runRoot = await mkdtemp(join(tmpdir(), 'r3m0-remote-poc-'))
  const pocDir = join(runRoot, 'poc')
  const homeDir = join(runRoot, 'home')
  const workspaceDir = join(runRoot, 'workspace')
  const chromeDir = join(runRoot, 'chrome')
  const profileDir = join(homeDir, 'profiles', 'web')
  await mkdir(workspaceDir, { recursive: true })
  await mkdir(chromeDir, { recursive: true })
  await mkdir(homeDir, { recursive: true })
  log(`run root ${runRoot}`)

  let dshChild
  let chromeChild
  let cdp
  let result
  let failed = false
  const startedAt = new Date().toISOString()

  try {
    await cp(join(here, 'poc-workspace'), pocDir, { recursive: true })
    log('copy poc-workspace ok')

    log('npm ci (pinned lockfile)')
    await run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: pocDir, timeout: 600_000 })

    log('tsc host face')
    await run(join(pocDir, 'node_modules', '.bin', 'tsc'),
      ['-p', 'packages/typert-poc/tsconfig.host.json'], { cwd: pocDir })

    log('typert generator (third-party single package)')
    const generatorRun = await run(process.execPath, ['generate.mjs'], { cwd: pocDir })
    lines.push(generatorRun.stdout.trim())

    log('esbuild client face + ModuleLoader wrapper')
    await run(join(pocDir, 'node_modules', '.bin', 'esbuild'), [
      'packages/typert-poc/src/client.js',
      '--bundle',
      '--format=cjs',
      '--platform=browser',
      '--target=es2022',
      '--external:zod',
      '--outfile=packages/typert-poc/lib/client.bundle.cjs',
    ], { cwd: pocDir })
    await run(process.execPath, ['build-client.mjs'], { cwd: pocDir })
    await rm(join(pocDir, 'packages/typert-poc/lib/client.bundle.cjs'), { force: true })

    const libDir = join(pocDir, 'packages/typert-poc/lib')
    const hostJs = await readFile(join(libDir, 'typert.host.js'), 'utf8')
    const remoteJs = await readFile(join(libDir, 'typert.remote-client.js'), 'utf8')
    const remoteDts = await readFile(join(libDir, 'typert.remote-client.d.ts'), 'utf8')
    const clientJs = await readFile(join(libDir, 'client.js'), 'utf8')
    await cp(libDir, generatedDir, {
      recursive: true,
      filter: source => !source.endsWith('.tsbuildinfo') && !source.endsWith('.map'),
    })
    const artifacts = {
      host: { bytes: Buffer.byteLength(hostJs), sha256: sha256(hostJs) },
      remoteClient: { bytes: Buffer.byteLength(remoteJs), sha256: sha256(remoteJs) },
      remoteClientDts: { bytes: Buffer.byteLength(remoteDts), sha256: sha256(remoteDts) },
      client: { bytes: Buffer.byteLength(clientJs), sha256: sha256(clientJs) },
    }
    log(`artifacts host=${artifacts.host.bytes}B remote=${artifacts.remoteClient.bytes}B client=${artifacts.client.bytes}B`)

    const dshEnv = {
      ...process.env,
      DSH_HOME: homeDir,
      ELECTRON_RUN_AS_NODE: '1',
    }
    log('initialize isolated web profile')
    await run(DSH_APP_BIN, [DSH_BIN, 'web', '--help'], { cwd: workspaceDir, env: dshEnv })
    log('install @local/typert-poc into isolated web profile')
    await run(DSH_APP_BIN, [DSH_BIN, 'plugin', '--profile', 'web', 'add',
      `link:${join(pocDir, 'packages', 'typert-poc')}`], { cwd: workspaceDir, env: dshEnv })

    const profilePackage = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    const profileLink = profilePackage.dependencies?.['@local/typert-poc']
    const bundles = profilePackage.dsh?.profile?.bundles ?? []

    const dshLog = { stdout: '', stderr: '' }
    dshChild = spawn(DSH_APP_BIN, [DSH_BIN, 'web', '--no-open', '--port', '0'], {
      cwd: workspaceDir,
      env: dshEnv,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    dshChild.stdout.on('data', chunk => { dshLog.stdout += chunk })
    dshChild.stderr.on('data', chunk => { dshLog.stderr += chunk })
    const webUrl = await waitFor(
      () => dshLog.stdout.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/)?.[1],
      90_000,
      'DSH web URL',
    )
    const redactedUrl = redact(webUrl)
    log(`DSH web ready at ${redactedUrl}`)

    const chromeLog = { stdout: '', stderr: '' }
    chromeChild = spawn(CHROME_BIN, [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${chromeDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--no-sandbox',
      'about:blank',
    ], {
      cwd: workspaceDir,
      env: process.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    chromeChild.stdout.on('data', chunk => { chromeLog.stdout += chunk })
    chromeChild.stderr.on('data', chunk => { chromeLog.stderr += chunk })
    const activePort = await waitFor(async () => {
      const file = join(chromeDir, 'DevToolsActivePort')
      if (!existsSync(file)) return null
      const content = await readFile(file, 'utf8')
      const [port, path] = content.trim().split('\n')
      return port && path ? { port, path } : null
    }, 30_000, 'Chrome DevToolsActivePort')
    cdp = await connectCdp(`ws://127.0.0.1:${activePort.port}${activePort.path}`)

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
    const sendSession = (method, params) => cdp.send(method, params, sessionId)

    const apiRequests = []
    const apiResponses = []
    const wsConnections = new Map()
    const wsSent = []
    const wsReceived = []
    const consoleErrors = []

    cdp.on(message => {
      const { method, params } = message
      if (message.sessionId !== sessionId) return
      if (method === 'Network.requestWillBeSent') {
        const url = params.request.url
        if (new URL(url).pathname.startsWith('/api/poc/')) {
          apiRequests.push({
            requestId: params.requestId,
            method: params.request.method,
            url: redact(url),
            postData: params.request.postData?.slice(0, 2_000),
          })
        }
      } else if (method === 'Network.responseReceived') {
        const url = params.response.url
        if (new URL(url).pathname.startsWith('/api/poc/')) {
          apiResponses.push({ requestId: params.requestId, status: params.response.status, url: redact(url) })
        }
      } else if (method === 'Network.webSocketCreated') {
        if (new URL(params.url).pathname === '/api/remote.mux') {
          wsConnections.set(params.requestId, redact(params.url))
        }
      } else if (method === 'Network.webSocketFrameSent') {
        wsSent.push({ requestId: params.requestId, payload: params.response.payloadData })
      } else if (method === 'Network.webSocketFrameReceived') {
        wsReceived.push({ requestId: params.requestId, payload: params.response.payloadData })
      } else if (method === 'Runtime.exceptionThrown') {
        consoleErrors.push({
          kind: 'exception',
          text: (params.exceptionDetails?.exception?.description
            ?? params.exceptionDetails?.text
            ?? 'unknown exception').slice(0, 2_000),
        })
      } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        consoleErrors.push({
          kind: 'console.error',
          text: params.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 2_000),
        })
      }
    })

    await sendSession('Network.enable')
    await sendSession('Runtime.enable')
    await sendSession('Page.enable')
    await sendSession('Page.navigate', { url: webUrl })
    log('Chrome navigating to isolated DSH Web UI')

    let probe = null
    const deadline = Date.now() + FS_TIMEOUT
    while (Date.now() < deadline) {
      const evaluation = await sendSession('Runtime.evaluate', {
        expression: 'window.__TYPERT_POC__ ?? null',
        returnByValue: true,
        awaitPromise: true,
      })
      probe = evaluation.result?.value ?? null
      if (probe && ['ok', 'error'].includes(probe.status)) break
      await delay(250)
    }
    await delay(800)

    const diagnostics = await sendSession('Runtime.evaluate', {
      expression: `(() => {
        const boot = window.__DSH_BOOT__
        return {
          title: document.title,
          probe: window.__TYPERT_POC__ ?? null,
          boot: boot ? {
            rev: boot.rev,
            entries: boot.entries
              .filter(entry => /typert-poc|api-remotes|api-gateway/.test(entry.id))
              .map(entry => ({
                id: entry.id,
                url: entry.url,
                inject: entry.inject,
                external: entry.external,
                immediately: entry.immediately,
              })),
          } : null,
        }
      })()`,
      returnByValue: true,
      awaitPromise: true,
    })
    const page = diagnostics.result?.value ?? {}
    probe = page.probe ?? probe

    let screenshot = null
    try {
      await sendSession('Runtime.evaluate', {
        expression: `(() => {
          for (const button of document.querySelectorAll('button')) {
            if ((button.textContent || '').trim() === '继续') button.click()
          }
          const previous = document.getElementById('r3m0-remote-overlay')
          if (previous) previous.remove()
          const overlay = document.createElement('pre')
          overlay.id = 'r3m0-remote-overlay'
          overlay.textContent = 'R3-M0 Remote PoC — runner-injected diagnostic overlay (not product UI)\\n'
            + 'window.__TYPERT_POC__ = ' + JSON.stringify(window.__TYPERT_POC__ ?? null, null, 2)
          overlay.style.cssText = 'position:fixed;inset:24px;z-index:2147483647;margin:0;padding:20px;background:#0d1117;color:#c9f7d4;font:13px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;overflow:auto;border:2px solid #2ea043;border-radius:12px'
          document.documentElement.appendChild(overlay)
          return true
        })()`,
        returnByValue: true,
        awaitPromise: true,
      })
      await delay(400)
      const shot = await sendSession('Page.captureScreenshot', { format: 'png' })
      screenshot = Buffer.from(shot.data, 'base64')
      await writeFile(join(outDir, 'screenshot.png'), screenshot)
    } catch (error) {
      lines.push(`screenshot failed: ${error.message}`)
    }

    const redactedDsh = `${redact(dshLog.stdout)}\n--- stderr ---\n${redact(dshLog.stderr)}`
    const redactedChrome = `${redact(chromeLog.stdout)}\n--- stderr ---\n${redact(chromeLog.stderr)}`
    await writeFile(join(outDir, 'dsh-log-redacted.txt'), redactedDsh)
    await writeFile(join(outDir, 'chrome-log-redacted.txt'), redactedChrome)

    const sentObjects = wsSent.map(frame => {
      let parsed
      try { parsed = JSON.parse(frame.payload) } catch { parsed = null }
      return { ...frame, parsed }
    })
    const receivedObjects = wsReceived.map(frame => {
      let parsed
      try { parsed = JSON.parse(frame.payload) } catch { parsed = null }
      return { ...frame, parsed }
    })
    const watchOpen = sentObjects.find(frame => frame.parsed?.type === 'open'
      && frame.parsed?.endpoint === 'poc/watch')
    const watchStreamId = watchOpen?.parsed?.streamId
    const watchFrames = receivedObjects.filter(frame => frame.parsed?.type === 'item'
      && frame.parsed?.streamId === watchStreamId)
    const watchValues = watchFrames.map(frame => frame.parsed.value)
    const wsConnectionsList = [...wsConnections.entries()].map(([requestId, url]) => ({ requestId, url }))
    const watchSocketUrl = watchOpen
      ? (wsConnections.get(watchOpen.requestId) ?? null)
      : null
    const unaryRequest = apiRequests.find(request => new URL(request.url).pathname === '/api/poc/state')
    const unaryResponse = apiResponses.find(response => new URL(response.url).pathname === '/api/poc/state')
    const unaryPostData = unaryRequest?.postData ? JSON.parse(unaryRequest.postData) : null
    const bootEntry = page.boot?.entries?.find(entry => entry.id === '@local/typert-poc')
    const expectedState = JSON.stringify({ rev: 7, note: 'hello-from-typert-poc' })
    const expectedFrames = JSON.stringify([
      { rev: 7, text: 'tick-7' },
      { rev: 8, text: 'tick-8' },
    ])

    const assertions = [
      assert('G1', hostJs.includes('createTypertRemoteInfo') && hostJs.includes("'poc/state'") && hostJs.includes("'poc/watch'"),
        'generated typert.host.js carries poc/state and poc/watch descriptors'),
      assert('G2', remoteJs.includes('TYPERT_REMOTE = createTypertRemoteInfo') && remoteJs.includes('export default TYPERT_REMOTE'),
        'generated typert.remote-client.js default-exports TYPERT_REMOTE'),
      assert('G3', remoteDts.includes("'poc/state': () => Promise<RemoteResult<PocState>>")
        && remoteDts.includes("'poc/watch': (request: PocWatchRequest, signal?: AbortSignal) => RemoteStreamHandle<PocWatchFrame, never>"),
        'generated .d.ts declares remote namespace methods and stream handle'),
      assert('G4', clientJs.includes('window.__ModuleLoader__.load({') && clientJs.includes('id: "@local/typert-poc"')
        && clientJs.includes('require("zod")') && clientJs.includes('mountAndProbe')
        && clientJs.includes('// packages/typert-poc/lib/typert.remote-client.js'),
        'client.js is a ModuleLoader factory; zod stays external and generated remote code is inlined'),
      assert('I1', profileDir.startsWith(runRoot) && !profileDir.startsWith(join(process.env.HOME ?? '/nonexistent', '.dsh')),
        `DSH_HOME is isolated under run root: ${profileDir}`),
      assert('I2', String(profileLink).startsWith('link:')
        && bundles.includes('@deepseek-ai/dsh-base') && bundles.includes('@deepseek-ai/dsh-web-app')
        && bundles.includes('@local/typert-poc') && !bundles.some(name => name.includes('workbench')),
        `profile bundles = ${JSON.stringify(bundles)}`),
      assert('B1', bootEntry && bootEntry.url.includes('@local/typert-poc') && Array.isArray(bootEntry.inject)
        && bootEntry.inject.includes('@deepseek-ai/dsh-api-remotes'),
        `boot graph row = ${JSON.stringify(bootEntry)}`),
      assert('B2', unaryRequest?.method === 'POST' && unaryResponse?.status === 200
        && unaryPostData?.method === 'poc/state' && unaryPostData?.type === 'client-request',
        `unary request ${unaryRequest?.method} ${unaryRequest?.url} -> HTTP ${unaryResponse?.status}, method=${unaryPostData?.method}`),
      assert('B3', probe?.status === 'ok' && probe?.state?.ok === true
        && JSON.stringify(probe.state.value) === expectedState && probe?.steps?.includes('unary resolved'),
        `probe unary state = ${JSON.stringify(probe?.state)}`),
      assert('B4', watchOpen && watchOpen.parsed.payload?.args?.request?.since === 7
        && typeof watchStreamId === 'string' && watchSocketUrl?.includes('/api/remote.mux'),
        `stream open ${watchOpen?.parsed?.endpoint} on ${watchSocketUrl}, streamId=${watchStreamId}`),
      assert('B5', watchFrames.length === 2 && JSON.stringify(watchValues) === expectedFrames
        && JSON.stringify(probe?.frames) === expectedFrames,
        `stream items = ${JSON.stringify(watchValues)}; probe.frames = ${JSON.stringify(probe?.frames)}`),
      assert('B6', consoleErrors.length === 0 && probe?.steps?.includes('stream finished'),
        `console errors = ${consoleErrors.length}; probe.steps = ${JSON.stringify(probe?.steps)}`),
    ]
    const verdict = assertions.every(item => item.pass) ? 'PASS' : 'FAIL'

    result = {
      capturedAt: new Date().toISOString(),
      startedAt,
      verdict,
      environment: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        chrome: CHROME_BIN,
        dshAppBin: DSH_APP_BIN,
        dshBin: DSH_BIN,
      },
      isolation: {
        runRoot,
        dshHome: homeDir,
        workspace: workspaceDir,
        profile: profileDir,
        profileBundles: bundles,
        profileLink,
        webUrl: redactedUrl,
      },
      artifacts,
      assertions,
      probe,
      page: { title: page.title, boot: page.boot },
      gatewayEvidence: {
        unary: {
          request: unaryRequest,
          response: unaryResponse,
          decodedPostData: unaryPostData,
        },
        stream: {
          socket: watchSocketUrl,
          openFrame: watchOpen?.parsed ?? null,
          streamId: watchStreamId ?? null,
          itemFrames: watchValues,
          rawFramesSent: sentObjects
            .filter(frame => frame.parsed?.endpoint === 'poc/watch')
            .map(frame => frame.parsed),
          rawFramesReceived: receivedObjects
            .filter(frame => frame.parsed?.streamId === watchStreamId)
            .map(frame => frame.parsed),
        },
        webSocketConnections: wsConnectionsList,
        apiRequests,
        apiResponses,
      },
      consoleErrors,
      logs: {
        dsh: 'out/dsh-log-redacted.txt',
        chrome: 'out/chrome-log-redacted.txt',
        screenshot: screenshot ? 'out/screenshot.png' : null,
      },
    }

    log(verdict === 'PASS' ? `PASS ${assertions.length}/${assertions.length}` : 'FAIL')
    for (const item of assertions) {
      log(`${item.pass ? 'PASS' : 'FAIL'} ${item.id}: ${item.detail}`)
    }
  } catch (error) {
    failed = true
    result = {
      capturedAt: new Date().toISOString(),
      startedAt,
      verdict: 'FAIL',
      error: redact(String(error?.stack ?? error)),
    }
    log(`ERROR ${redact(String(error?.message ?? error))}`)
  } finally {
    if (cdp) {
      try { cdp.close() } catch {}
    }
    await stopGroup(chromeChild)
    await stopGroup(dshChild)
    let removed = false
    if (!KEEP && !failed) {
      await rm(runRoot, { recursive: true, force: true })
      removed = true
    }
    if (result) {
      result.runRootRemoved = removed
      if (!removed) result.retainedRunRoot = runRoot
    }
    await writeFile(join(outDir, 'result.json'), JSON.stringify(result, null, 2))
    lines.push(`[r3m0-remote] result written to ${join(outDir, 'result.json')}`)
    await writeFile(join(outDir, 'run.log'), `${lines.join('\n')}\n`)
    if (failed || result?.verdict !== 'PASS') process.exitCode = 1
  }
}

await main()
