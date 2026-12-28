// R3-M0 ctx.fs + sandboxPolicy PoC probe plugin (temporary, test-only; NOT production code).
// It is loaded into an isolated DSH profile with only @deepseek-ai/dsh-base + dsh-web-app.
// node:fs / node:crypto here are TEST ORACLES ONLY: they create fixtures and verify what the
// real ctx.fs / fs-sandbox actually did on disk. They are never used as a write fallback.
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync,
  unlinkSync, writeFileSync,
} from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { createHash } from 'node:crypto'

export const name = 'r3m0-fs-poc'
export const inject = ['connection', 'sessions', 'fs', 'sandboxPolicy']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function policyUnavailable(sessionId) {
  const error = new Error(`policy unavailable: no active session "${sessionId}"`)
  error.code = 'POLICY_UNAVAILABLE'
  return error
}

// Mirrors the R3-6 target call chain: active Session -> per-call policy -> ctx.fs guarded write.
// Missing Session fails BEFORE any fs call; the policy is never omitted or widened.
async function guardedWrite(ctx, sessionId, path, bytes, expected) {
  const session = ctx.sessions.get(sessionId)
  if (!session) throw policyUnavailable(sessionId)
  const policy = ctx.sandboxPolicy.resolve({ session })
  const target = await ctx.fs.resolve(path)
  return ctx.fs.writeBytes(target, bytes, expected, undefined, policy)
}

function listNames(dir) {
  try { return readdirSync(dir).sort() } catch { return [] }
}
function canonicalPath(p) {
  try { return realpathSync(p) } catch { return resolvePath(p) }
}

export function apply(ctx) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/r3m0-fs-poc/run',
    methods: ['GET'],
    async fetch(request) {
      const url = new URL(request.url, 'http://127.0.0.1')
      const sessionId = url.searchParams.get('session') || ''
      let result
      try {
        result = await runProbe(ctx, sessionId)
      } catch (error) {
        result = {
          ok: false,
          fatal: true,
          error: { name: error?.name, code: error?.code ?? null, message: error?.message, stack: error?.stack },
        }
      }
      return new Response(JSON.stringify(result), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    },
  }), 'r3m0-fs-poc: host route')
}

async function runProbe(ctx, sessionId) {
  const checks = []
  const facts = {}
  const check = (id, label, pass, detail = '') => {
    checks.push({ id, label, pass: Boolean(pass), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) })
    return Boolean(pass)
  }
  const expectError = async (id, label, fn, expectedCode) => {
    try {
      await fn()
      check(id, label, false, 'expected failure but the call succeeded')
      return null
    } catch (error) {
      const code = error?.code ?? null
      check(id, label, code === expectedCode, { name: error?.name, code, message: error?.message })
      return error
    }
  }
  const waitFor = async (fn, timeoutMs = 4000, intervalMs = 100) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await fn()) return true
      await sleep(intervalMs)
    }
    return false
  }

  // ---------- 1. injection & service shape ----------
  const fs = ctx.fs
  const sp = ctx.sandboxPolicy
  const sessions = ctx.sessions
  check('I1', 'inject 后 ctx.fs / ctx.sandboxPolicy / ctx.sessions / ctx.connection 均存在', Boolean(fs && sp && sessions && ctx.connection), {
    fs: typeof fs, sandboxPolicy: typeof sp, sessions: typeof sessions, connection: typeof ctx.connection,
  })
  const methodNames = ['resolve', 'stat', 'readBytes', 'readByteRange', 'readText', 'streamText', 'writeBytes', 'writeText', 'editText', 'patchText', 'deleteFile', 'moveFile', 'watch', 'listDir', 'lstat']
  facts.fsMethodPresence = Object.fromEntries(methodNames.map((name) => [name, typeof fs?.[name]]))
  facts.hasBinaryStreamApi = ['streamBytes', 'readStream', 'createReadStream', 'streamBinary'].filter((name) => typeof fs?.[name] === 'function')
  check('I2', 'ctx.fs 无二进制流 API（无 streamBytes/readStream/createReadStream/streamBinary）', facts.hasBinaryStreamApi.length === 0, facts.hasBinaryStreamApi)
  check('I3', 'ctx.fs 提供有界 readBytes / readByteRange / 文本 streamText / watch', ['readBytes', 'readByteRange', 'streamText', 'watch'].every((name) => typeof fs?.[name] === 'function'), facts.fsMethodPresence)
  check('I4', 'sandboxPolicy.resolve 为函数且 sessions.get 为函数', typeof sp?.resolve === 'function' && typeof sessions?.get === 'function' && typeof sessions?.list === 'function', {
    resolve: typeof sp?.resolve, sessionsGet: typeof sessions?.get, sessionsList: typeof sessions?.list,
  })
  facts.node = process.version
  facts.platform = process.platform
  facts.processCwd = process.cwd()
  facts.sessionIds = sessions.list().map((s) => s.id)

  const session = sessions.get(sessionId)
  check('I5', 'sessions.get(活跃 sessionId) 命中活跃 Session', Boolean(session), { sessionId, found: Boolean(session) })
  const unknownId = '00000000-0000-4000-8000-000000000000'
  check('I6', 'sessions.get(不存在/非活跃 sessionId) 返回 undefined', sessions.get(unknownId) === undefined, { unknownId })
  if (!session || !fs || !sp) return { ok: false, startedAt: new Date().toISOString(), checks, facts }

  const workspaceExpected = process.env.R3M0_WORKSPACE_EXPECTED || ''
  const outsideDir = process.env.R3M0_OUTSIDE_DIR || ''
  const policy = sp.resolve({ session })
  facts.sessionHeaderKeys = session.header ? Object.keys(session.header) : null
  facts.initialPolicy = policy
  check('P1', 'resolve({session}) 得到 workspace-write，workspaceRoot 等于会话 cwd 与预期临时工作区（按 canonical path 比较）', policy.mode === 'workspace-write'
    && canonicalPath(policy.workspaceRoot) === canonicalPath(session.header?.cwd || '')
    && canonicalPath(policy.workspaceRoot) === canonicalPath(workspaceExpected), {
    mode: policy.mode, workspaceRoot: policy.workspaceRoot, sessionCwd: session.header?.cwd || null, expected: workspaceExpected, expectedCanonical: canonicalPath(workspaceExpected), sessionIdInPolicy: policy.sessionId,
  })
  const workspace = policy.workspaceRoot
  mkdirSync(workspace, { recursive: true })
  if (outsideDir) mkdirSync(outsideDir, { recursive: true })

  // ---------- fixtures (test oracle only) ----------
  const entry = join(workspace, 'entry.txt')
  const guarded = join(workspace, 'guarded.txt')
  const created = join(workspace, 'created.txt')
  const binaryFile = join(workspace, 'bytes.bin')
  const roNew = join(workspace, 'ro-new.txt')
  const watchDirect = join(workspace, 'watch-direct.txt')
  const watchSub = join(workspace, 'watch-sub')
  const watchDeep = join(watchSub, 'deep.txt')
  const watchTarget = join(workspace, 'watch-target.txt')
  const watchSibling = join(workspace, 'watch-sibling.txt')
  const escapeLink = join(workspace, 'escape-link.txt')
  const omittedPolicyFile = join(workspace, 'omitted-policy-fallback.txt')
  for (const file of [entry, guarded, created, binaryFile, roNew, watchDirect, watchTarget, watchSibling, escapeLink, omittedPolicyFile]) {
    try { unlinkSync(file) } catch { /* absent */ }
  }
  rmSync(watchSub, { recursive: true, force: true })
  writeFileSync(entry, 'r3-m0 entry v1\n')
  writeFileSync(guarded, 'guarded-base\n')
  writeFileSync(watchTarget, 'watch-target v1\n')
  writeFileSync(watchSibling, 'watch-sibling v1\n')

  const outsideSentinel = join(outsideDir, 'sentinel.txt')
  const outsideNew = join(outsideDir, 'never-created.txt')
  // Remove only probe-owned never-created artifact if a previous run unexpectedly wrote it.
  try { unlinkSync(outsideNew) } catch { /* absent is expected */ }
  const outsideBefore = {
    names: listNames(outsideDir),
    sentinelHash: existsSync(outsideSentinel) ? sha256(readFileSync(outsideSentinel)) : null,
    sentinelBytes: existsSync(outsideSentinel) ? readFileSync(outsideSentinel).toString('utf8') : null,
    sentinelMtimeMs: existsSync(outsideSentinel) ? statSync(outsideSentinel).mtimeMs : null,
  }
  facts.outsideBefore = { names: outsideBefore.names, sentinelHash: outsideBefore.sentinelHash, sentinelMtimeMs: outsideBefore.sentinelMtimeMs }
  check('F0', '越界哨兵位于会话工作区之外且存在', Boolean(outsideDir) && resolvePath(outsideDir) !== resolvePath(workspace) && existsSync(outsideSentinel), {
    outsideDir, workspace, sentinel: outsideSentinel,
  })

  // ---------- 2. read within workspace ----------
  const entryTarget = await fs.resolve(entry)
  const entryInfo = await fs.stat(entryTarget)
  check('R1', 'fs.resolve + fs.stat 读取工作区内文件元数据（version 为不透明令牌）', Boolean(entryInfo) && entryInfo.type === 'file' && typeof entryInfo.version === 'string' && entryInfo.version.length > 0, {
    type: entryInfo?.type, size: entryInfo?.size, versionLength: entryInfo?.version?.length,
  })
  const entryBytes = await fs.readBytes(entryTarget, undefined, 1024 * 1024)
  check('R2', 'fs.readBytes(有界) 读取工作区内文件内容正确', Buffer.from(entryBytes).toString('utf8') === 'r3-m0 entry v1\n', {
    length: entryBytes?.length, text: Buffer.from(entryBytes || []).toString('utf8'),
  })
  const window = await fs.readByteRange(entryTarget, { offset: 6, length: 5 })
  check('R3', 'fs.readByteRange(offset=6,length=5) 返回 "entry"', Buffer.from(window).toString('utf8') === 'entry', {
    text: Buffer.from(window || []).toString('utf8'), length: window?.length,
  })
  await expectError('R4', 'readBytes 超过 maxBytes 以 FS_TOO_LARGE 失败而不是截断', () => fs.readBytes(entryTarget, undefined, 4), 'FS_TOO_LARGE')

  // ---------- 3. conditional writes within workspace ----------
  const v1 = entryInfo.version
  const v2Bytes = Buffer.from('r3-m0 entry v2 — conditional write\n')
  const written = await fs.writeBytes(entryTarget, v2Bytes, { kind: 'replaceIfVersion', version: v1 }, undefined, policy)
  const entryBytesAfterWrite = await fs.readBytes(entryTarget, undefined, 1024 * 1024)
  const oracleAfterWrite = readFileSync(entry)
  check('W1', 'workspace-write 下 writeBytes(replaceIfVersion, 正确 version) 成功', Boolean(written) && written.operation === 'update' && written.version !== v1, {
    operation: written?.operation, versionChanged: written?.version !== v1,
  })
  check('W2', '写入后 ctx.fs 读回与 node:fs 磁盘核对均为新字节', Buffer.compare(Buffer.from(entryBytesAfterWrite), v2Bytes) === 0 && Buffer.compare(oracleAfterWrite, v2Bytes) === 0, {
    readBackEqual: Buffer.compare(Buffer.from(entryBytesAfterWrite), v2Bytes) === 0,
    diskEqual: Buffer.compare(oracleAfterWrite, v2Bytes) === 0,
    diskSha256: sha256(oracleAfterWrite),
  })
  const infoAfter = await fs.stat(entryTarget)
  const staleError = await expectError('W3', '过期 version 的条件写以 FS_STALE_VERSION 失败且不覆盖新内容', () => fs.writeBytes(entryTarget, Buffer.from('STALE SHOULD NOT LAND'), { kind: 'replaceIfVersion', version: v1 }, undefined, policy), 'FS_STALE_VERSION')
  facts.staleError = staleError ? { name: staleError.name, code: staleError.code, message: staleError.message } : null
  const afterStaleBytes = readFileSync(entry)
  check('W4', '过期 version 失败后磁盘内容与 version 均未变化', Buffer.compare(afterStaleBytes, v2Bytes) === 0 && (await fs.stat(entryTarget))?.version === infoAfter?.version, {
    contentUnchanged: Buffer.compare(afterStaleBytes, v2Bytes) === 0,
    versionUnchanged: (await fs.stat(entryTarget))?.version === infoAfter?.version,
  })
  const createdTarget = await fs.resolve(created)
  const createdOutcome = await fs.writeBytes(createdTarget, Buffer.from('created-if-absent\n'), { kind: 'createIfAbsent' }, undefined, policy)
  check('W5', 'createIfAbsent 可创建新文件并返回 create', createdOutcome?.operation === 'create' && readFileSync(created, 'utf8') === 'created-if-absent\n', {
    operation: createdOutcome?.operation,
  })
  await expectError('W6', '已存在文件再次 createIfAbsent 被拒绝（实测 FS_NOT_OBSERVED，不覆盖）', () => fs.writeBytes(createdTarget, Buffer.from('again'), { kind: 'createIfAbsent' }, undefined, policy), 'FS_NOT_OBSERVED')
  check('W6b', 'createIfAbsent 被拒后既有文件内容未变', readFileSync(created, 'utf8') === 'created-if-absent\n', { content: readFileSync(created, 'utf8') })
  const binaryBytes = new Uint8Array([0x00, 0x01, 0x02, 0x0d, 0x0a, 0xff, 0xfe, 0x41])
  const binaryTarget = await fs.resolve(binaryFile)
  await fs.writeBytes(binaryTarget, binaryBytes, { kind: 'createIfAbsent' }, undefined, policy)
  const binaryBack = Buffer.from(await fs.readBytes(binaryTarget, undefined, 1024))
  const binaryDisk = readFileSync(binaryFile)
  check('W7', 'writeBytes 保留精确字节（NUL/CRLF/0xFF 不规范化）', Buffer.compare(binaryBack, Buffer.from(binaryBytes)) === 0 && Buffer.compare(binaryDisk, Buffer.from(binaryBytes)) === 0, {
    readBackHex: binaryBack.toString('hex'), diskHex: binaryDisk.toString('hex'),
  })

  // ---------- 4. socket mode switch + read-only fence (zero disk mutation) ----------
  session.append([['sandbox/mode', { mode: 'read-only' }]])
  const switched = await waitFor(() => sp.resolve({ session }).mode === 'read-only', 2000, 50)
  check('S1', 'session.append(sandbox/mode read-only) 后 resolve({session}) 立即返回 read-only', switched, {
    resolvedMode: sp.resolve({ session }).mode,
  })
  const roPolicy = sp.resolve({ session })
  const roNewTarget = await fs.resolve(roNew)
  const beforeRo = {
    entryBytes: readFileSync(entry),
    entryVersion: (await fs.stat(entryTarget))?.version,
    names: listNames(workspace),
  }
  await expectError('D1', 'read-only 下工作区内 replaceIfVersion 写以 FS_SANDBOX_DENIED 失败', () => fs.writeBytes(entryTarget, Buffer.from('RO SHOULD NOT LAND'), { kind: 'replaceIfVersion', version: beforeRo.entryVersion }, undefined, roPolicy), 'FS_SANDBOX_DENIED')
  await expectError('D2', 'read-only 下工作区内 createIfAbsent 写以 FS_SANDBOX_DENIED 失败', () => fs.writeBytes(roNewTarget, Buffer.from('RO NEW SHOULD NOT LAND'), { kind: 'createIfAbsent' }, undefined, roPolicy), 'FS_SANDBOX_DENIED')
  const afterRo = {
    entryBytes: readFileSync(entry),
    entryVersion: (await fs.stat(entryTarget))?.version,
    names: listNames(workspace),
    roNewExists: existsSync(roNew),
  }
  check('D3', 'read-only 拒绝后工作区零落盘（内容/version/目录项均未变）', Buffer.compare(beforeRo.entryBytes, afterRo.entryBytes) === 0
    && beforeRo.entryVersion === afterRo.entryVersion
    && JSON.stringify(beforeRo.names) === JSON.stringify(afterRo.names) && afterRo.roNewExists === false, {
    entryUnchanged: Buffer.compare(beforeRo.entryBytes, afterRo.entryBytes) === 0,
    versionUnchanged: beforeRo.entryVersion === afterRo.entryVersion,
    namesUnchanged: JSON.stringify(beforeRo.names) === JSON.stringify(afterRo.names),
    roNewExists: afterRo.roNewExists,
  })
  // Design fact for R3-6: omitting the per-call policy falls back to the deployment default
  // (ctx.sandboxPolicy.resolve() with no session), NOT to this session's read-only override.
  let omittedOutcome = null
  let omittedError = null
  try {
    omittedOutcome = await fs.writeBytes(await fs.resolve(omittedPolicyFile), Buffer.from('OMITTED POLICY FALLBACK\n'), { kind: 'createIfAbsent' })
  } catch (error) {
    omittedError = { name: error?.name, code: error?.code ?? null, message: error?.message }
  }
  facts.omittedPolicyFallback = {
    sessionPolicyMode: sp.resolve({ session }).mode,
    outcome: omittedOutcome,
    error: omittedError,
  }
  check('D12', 'read-only 会话下省略 per-call policy 的 writeBytes 不使用会话策略（回退部署默认；本断言期望观察到写入成功，证明 R3-6 不得省略 policy）', sp.resolve({ session }).mode === 'read-only'
    && omittedOutcome?.operation === 'create' && existsSync(omittedPolicyFile) && readFileSync(omittedPolicyFile, 'utf8') === 'OMITTED POLICY FALLBACK\n', {
    sessionPolicyMode: sp.resolve({ session }).mode, outcome: omittedOutcome, error: omittedError,
  })
  session.append([['sandbox/mode', { mode: 'workspace-write' }]])
  const restored = await waitFor(() => sp.resolve({ session }).mode === 'workspace-write', 2000, 50)
  check('S2', 'session.append(sandbox/mode workspace-write) 后策略恢复', restored, { resolvedMode: sp.resolve({ session }).mode })

  // ---------- 5. workspace-write fence: outside root + symlink escape (zero disk mutation) ----------
  const currentEntryVersion = (await fs.stat(entryTarget))?.version
  check('D4', '恢复 workspace-write 后工作区内写入仍可用', Boolean(currentEntryVersion) && (await fs.writeBytes(entryTarget, Buffer.from('r3-m0 entry v3\n'), { kind: 'replaceIfVersion', version: currentEntryVersion }, undefined, sp.resolve({ session }))).operation === 'update', {
    versionPresent: Boolean(currentEntryVersion),
  })
  if (outsideDir && existsSync(outsideSentinel)) {
    const outsideTarget = await fs.resolve(outsideSentinel)
    const outsideInfo = await fs.stat(outsideTarget)
    const outsideWriteError = await expectError('D5', 'workspace-write 下越界写工作区外既有文件以 FS_SANDBOX_DENIED 失败', () => fs.writeBytes(outsideTarget, Buffer.from('OUTSIDE SHOULD NOT LAND'), { kind: 'replaceIfVersion', version: outsideInfo.version }, undefined, sp.resolve({ session })), 'FS_SANDBOX_DENIED')
    facts.outsideWriteError = outsideWriteError ? { name: outsideWriteError.name, code: outsideWriteError.code, message: outsideWriteError.message } : null
    const outsideTargetNew = await fs.resolve(outsideNew)
    await expectError('D6', 'workspace-write 下越界新建工作区外文件以 FS_SANDBOX_DENIED 失败', () => fs.writeBytes(outsideTargetNew, Buffer.from('OUTSIDE NEW SHOULD NOT LAND'), { kind: 'createIfAbsent' }, undefined, sp.resolve({ session })), 'FS_SANDBOX_DENIED')
    const outsideAfter = {
      names: listNames(outsideDir),
      sentinelHash: sha256(readFileSync(outsideSentinel)),
      sentinelMtimeMs: statSync(outsideSentinel).mtimeMs,
      newExists: existsSync(outsideNew),
      sentinelVersionAfter: (await fs.stat(outsideTarget))?.version,
    }
    facts.outsideAfter = { names: outsideAfter.names, sentinelHash: outsideAfter.sentinelHash, sentinelMtimeMs: outsideAfter.sentinelMtimeMs, newExists: outsideAfter.newExists }
    check('D7', '越界拒绝后哨兵区零落盘（哨兵 hash/mtime/version 不变、无新文件、目录项一致）', outsideAfter.sentinelHash === outsideBefore.sentinelHash
      && outsideAfter.sentinelMtimeMs === outsideBefore.sentinelMtimeMs
      && outsideAfter.newExists === false
      && JSON.stringify(outsideAfter.names) === JSON.stringify(outsideBefore.names)
      && outsideAfter.sentinelVersionAfter === outsideInfo.version, {
      hashUnchanged: outsideAfter.sentinelHash === outsideBefore.sentinelHash,
      mtimeUnchanged: outsideAfter.sentinelMtimeMs === outsideBefore.sentinelMtimeMs,
      versionUnchanged: outsideAfter.sentinelVersionAfter === outsideInfo.version,
      namesUnchanged: JSON.stringify(outsideAfter.names) === JSON.stringify(outsideBefore.names),
      newExists: outsideAfter.newExists,
    })

    // Symlink inside workspace -> outside sentinel: resolve follows the link, policy must still fence the write.
    symlinkSync(outsideSentinel, escapeLink, 'file')
    const linkTarget = await fs.resolve(escapeLink)
    const linkInfo = await fs.stat(linkTarget)
    await expectError('D8', '工作区内 symlink 指向越界文件时，writeBytes 仍以 FS_SANDBOX_DENIED 拒绝', () => fs.writeBytes(linkTarget, Buffer.from('VIA SYMLINK SHOULD NOT LAND'), { kind: 'replaceIfVersion', version: linkInfo.version }, undefined, sp.resolve({ session })), 'FS_SANDBOX_DENIED')
    let linkReadOk = false
    try {
      const linkBytes = await fs.readBytes(linkTarget, undefined, 1024 * 1024)
      linkReadOk = Buffer.compare(Buffer.from(linkBytes), readFileSync(outsideSentinel)) === 0
    } catch { linkReadOk = false }
    check('D9', 'symlink 越界写拒绝后目标零变化；读取不经写围栏（插件仍须自行拒绝 symlink 逃逸）', sha256(readFileSync(outsideSentinel)) === outsideBefore.sentinelHash && linkReadOk && lstatSync(escapeLink).isSymbolicLink(), {
      sentinelUnchanged: sha256(readFileSync(outsideSentinel)) === outsideBefore.sentinelHash,
      readThroughSymlinkSucceeded: linkReadOk,
      symlinkStillPresent: lstatSync(escapeLink).isSymbolicLink(),
    })
  } else {
    check('D5', '越界哨兵夹具缺失，无法验证越界拒绝', false, { outsideDir })
  }

  // ---------- 6. missing active session fails before fs write (no Node fallback) ----------
  const guardedBefore = sha256(readFileSync(guarded))
  const guardedVersion = (await fs.stat(await fs.resolve(guarded)))?.version
  const missingSessionError = await expectError('D10', '无活跃 Session 时官方调用链前置失败（POLICY_UNAVAILABLE），未调用 fs 写', () => guardedWrite(ctx, unknownId, guarded, Buffer.from('NO SESSION SHOULD NOT LAND'), { kind: 'replaceIfVersion', version: guardedVersion }), 'POLICY_UNAVAILABLE')
  facts.missingSessionError = missingSessionError ? { name: missingSessionError.name, code: missingSessionError.code, message: missingSessionError.message } : null
  check('D11', '无活跃 Session 失败后 guarded.txt 零落盘', sha256(readFileSync(guarded)) === guardedBefore, {
    hashUnchanged: sha256(readFileSync(guarded)) === guardedBefore,
  })

  // ---------- 7. watch semantics: direct children only, async close, no recursive watch ----------
  const dirTarget = await fs.resolve(workspace)
  const dirAbort = new AbortController()
  let dirEvents = 0
  const dirErrors = []
  const closeDir = await fs.watch(dirTarget, (error) => { if (error) dirErrors.push(String(error)); else dirEvents += 1 }, dirAbort.signal)
  facts.watchCloseType = typeof closeDir
  check('A1', 'fs.watch(目录) 就绪并返回异步 close 函数', typeof closeDir === 'function', { closeType: typeof closeDir })
  writeFileSync(watchDirect, 'watch direct v1\n')
  const directSeen = await waitFor(() => dirEvents >= 1, 5000, 100)
  check('A2', '目录 watch 报告直接子项（新建直接文件）变化', directSeen, { dirEvents })
  // Settle: the directory watcher can emit multiple callbacks for one filesystem operation.
  await sleep(700)
  const eventsAfterDirect = dirEvents
  mkdirSync(watchSub, { recursive: true })
  const subdirSeen = await waitFor(() => dirEvents > eventsAfterDirect, 5000, 100)
  await sleep(700)
  const eventsAfterSubdir = dirEvents
  check('A3', '目录 watch 报告直接子目录创建变化', subdirSeen, { eventsAfterDirect, eventsAfterSubdir })
  writeFileSync(watchDeep, 'watch deep v1\n')
  await sleep(1200)
  check('A4', '目录 watch 不报告孙级/嵌套子项内容变化（仅直接子项，无递归）', dirEvents === eventsAfterSubdir, {
    eventsAfterSubdir, eventsAfterDeepWrite: dirEvents,
  })
  let dirCloseResolved = false
  await closeDir().then(() => { dirCloseResolved = true })
  facts.watchCloseResolved = dirCloseResolved
  const eventsAfterClose = dirEvents
  writeFileSync(join(workspace, 'watch-after-close.txt'), 'after close\n')
  await sleep(700)
  check('A5', 'await close 后目录 watch 不再回调（无残留监听）', dirCloseResolved && dirEvents === eventsAfterClose, {
    closeResolved: dirCloseResolved, eventsAfterClose, eventsLater: dirEvents,
  })

  const fileTarget = await fs.resolve(watchTarget)
  const fileAbort = new AbortController()
  let fileEvents = 0
  const fileErrors = []
  const closeFile = await fs.watch(fileTarget, (error) => { if (error) fileErrors.push(String(error)); else fileEvents += 1 }, fileAbort.signal)
  writeFileSync(watchTarget, 'watch-target v2\n')
  const targetSeen = await waitFor(() => fileEvents >= 1, 5000, 100)
  check('A6', '单文件 watch 报告目标文件变化', targetSeen, { fileEvents })
  const eventsAfterTarget = fileEvents
  writeFileSync(watchSibling, 'watch-sibling v2\n')
  await sleep(900)
  check('A7', '单文件 watch 不报告同目录兄弟文件变化', fileEvents === eventsAfterTarget, {
    eventsAfterTarget, eventsAfterSibling: fileEvents,
  })
  await closeFile()
  facts.watchErrors = { dir: dirErrors.slice(0, 5), file: fileErrors.slice(0, 5) }
  check('A8', 'watch 未产生回调错误', dirErrors.length === 0 && fileErrors.length === 0, facts.watchErrors)

  // Ensure session is left in its original workspace-write mode for subsequent inspection.
  if (sp.resolve({ session }).mode !== 'workspace-write') {
    session.append([['sandbox/mode', { mode: 'workspace-write' }]])
    await waitFor(() => sp.resolve({ session }).mode === 'workspace-write', 2000, 50)
  }
  facts.finalPolicy = sp.resolve({ session })

  return {
    ok: checks.every((item) => item.pass),
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    sessionId,
    workspace,
    checks,
    facts,
    summary: {
      total: checks.length,
      passed: checks.filter((item) => item.pass).length,
      failed: checks.filter((item) => !item.pass).map((item) => item.id),
    },
  }
}
