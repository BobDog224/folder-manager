import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createSessionFilesHandler, createSessionFilesService } from '../src/api.js'

function workspace(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-session-files-api-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    ended: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    end(value) { this.body = value === undefined ? '' : String(value); this.ended = true },
    json() { return JSON.parse(this.body) },
  }
}

async function call(handler, method, url, peer = { principal: { kind: 'owner' } }) {
  const res = response()
  await handler({ method, url, headers: {} }, res, peer)
  assert.equal(res.ended, true)
  return res
}

function liveSession(root, events) {
  return {
    header: { cwd: root },
    inheritedEventCount: 0,
    readEvents: async () => events,
  }
}

test('GET returns archived final deliverables for a live Session and copies the files', async (t) => {
  const root = workspace(t)
  const report = path.join(root, 'docs', 'report.txt')
  mkdirSync(path.dirname(report), { recursive: true })
  writeFileSync(report, 'final report')
  const events = [
    { type: 'tool/result', seq: 1, time: 1, data: {} },
    { type: 'deliverables/presented', seq: 7, time: 7000, data: { turn: 2, callId: 'c1', files: [{ path: report, description: '最终报告' }] } },
  ]
  let ready = true
  const warnings = []
  const handler = createSessionFilesHandler({
    getSession: (id) => (id === 'session-abc' ? liveSession(root, events) : undefined),
    getWorkingDirectory: () => root,
    getSessionPersistence: () => undefined,
    isReady: () => ready,
    logger: { warn: (...args) => warnings.push(args) },
  })

  const res = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  const body = res.json()
  assert.equal(body.ok, true)
  assert.equal(body.sessionId, 'session-abc')
  assert.equal(body.workspaceRoot, root)
  assert.equal(body.folder.relativePath, '.dsh/session-files/session-abc')
  assert.equal(body.folder.absolutePath, path.join(root, '.dsh', 'session-files', 'session-abc'))
  assert.equal(body.items.length, 1)
  assert.equal(body.archiveCount, 1)
  const item = body.items[0]
  assert.equal(item.name, 'report.txt')
  assert.equal(item.description, '最终报告')
  assert.equal(item.originalRelative, 'docs/report.txt')
  assert.equal(item.archiveRelative, '.dsh/session-files/session-abc/files/docs/report.txt')
  assert.equal(readFileSync(item.archivePath, 'utf8'), 'final report')
  assert.equal(warnings.length, 0)

  // A stored (non-live) Session is served from its manifest once it exists.
  const storedHandler = createSessionFilesHandler({
    getSession: () => undefined,
    getWorkingDirectory: () => root,
    getSessionPersistence: () => ({ stat: async (id) => (id === 'session-abc' ? { header: { cwd: root } } : undefined) }),
    isReady: () => true,
  })
  const stored = await call(storedHandler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(stored.statusCode, 200)
  assert.deepEqual(stored.json().items, body.items)

  ready = false
  const stopped = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(stopped.statusCode, 503)
  assert.equal(stopped.json().error.code, 'not-ready')
})

test('GET fills the folder with root and subagent produced files while returning only final deliverables', async (t) => {
  const root = workspace(t)
  const report = path.join(root, 'docs', 'report.txt')
  const script = path.join(root, 'scripts', 'build.py')
  const note = path.join(root, 'notes', 'subagent-draft.md')
  for (const [file, body] of [[report, 'final report'], [script, 'print(1)'], [note, 'subagent notes']]) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
  const callEvent = (seq, callId, file, body) => ({
    type: 'tool/call', seq, time: seq,
    data: { turn: 1, step: 1, callId, name: 'write', arguments: JSON.stringify({ file_path: file, content: body }) },
  })
  const resultEvent = (seq, callId, file) => ({
    type: 'tool/result', seq, time: seq,
    data: { turn: 1, step: 1, meta: { path: file }, message: { isError: false, source: { callId } } },
  })
  const rootEvents = [
    callEvent(1, 'c-report', report, 'final report'), resultEvent(2, 'c-report', report),
    callEvent(3, 'c-script', script, 'print(1)'), resultEvent(4, 'c-script', script),
    { type: 'deliverables/presented', seq: 5, time: 5000, data: { turn: 1, callId: 'p', files: [{ path: report, description: '最终报告' }] } },
  ]
  const childEvents = [
    callEvent(10, 'c-note', note, 'subagent notes'), resultEvent(11, 'c-note', note),
  ]
  const childId = 'subagent-1'
  const records = [
    { header: { id: 'session-abc', cwd: root, delegationDepth: 0 }, live: true, persisted: true },
    { header: { id: childId, cwd: root, delegationDepth: 1, parentSession: 'session-abc' }, live: false, persisted: true },
  ]
  const query = {
    listSessions: async () => records,
    readSession: async (id) => {
      if (id !== childId) throw new Error('unexpected session ' + id)
      return { session: { id: childId, cwd: root }, inheritedEventCount: 0, events: childEvents }
    },
  }
  const handler = createSessionFilesHandler({
    getSession: (id) => (id === 'session-abc' ? liveSession(root, rootEvents) : undefined),
    getWorkingDirectory: () => root,
    getSessionQuery: () => query,
    isReady: () => true,
  })
  const res = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(res.statusCode, 200)
  const body = res.json()
  assert.deepEqual(body.items.map((item) => item.name), ['report.txt'])
  assert.equal(body.items[0].final, true)
  assert.equal(body.archiveCount, 3)
  const folder = path.join(root, '.dsh', 'session-files', 'session-abc')
  const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8'))
  assert.equal(manifest.version, 3)
  assert.equal(manifest.items.length, 3)
  assert.deepEqual(manifest.items.filter((item) => item.final).map((item) => item.name), ['report.txt'])
  assert.equal(readFileSync(path.join(folder, 'files', 'scripts', 'build.py'), 'utf8'), 'print(1)')
  assert.equal(readFileSync(path.join(folder, 'files', 'notes', 'subagent-draft.md'), 'utf8'), 'subagent notes')
  // Reopening the non-live root serves the manifest's final subset, not the intermediates.
  const stored = createSessionFilesHandler({
    getSession: () => undefined,
    getWorkingDirectory: () => root,
    getSessionPersistence: () => ({ stat: async (id) => (id === 'session-abc' ? { header: { cwd: root } } : undefined) }),
    isReady: () => true,
  })
  const storedRes = await call(stored, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(storedRes.statusCode, 200)
  assert.deepEqual(storedRes.json().items.map((item) => item.name), ['report.txt'])
  assert.equal(storedRes.json().archiveCount, 3)
})

test('the endpoint is owner-only, GET-only, and validates its Session query', async (t) => {
  const root = workspace(t)
  const handler = createSessionFilesHandler({
    getSession: (id) => (id === 'session-abc' ? liveSession(root, []) : undefined),
    getWorkingDirectory: () => root,
    getSessionPersistence: () => undefined,
    isReady: () => true,
  })
  for (const peer of [null, {}, { principal: { kind: 'guest' } }]) {
    const res = await call(handler, 'GET', '/session-files/api?sessionId=session-abc', peer)
    assert.equal(res.statusCode, 403)
    assert.equal(res.json().error.code, 'forbidden')
  }
  const post = await call(handler, 'POST', '/session-files/api?sessionId=session-abc')
  assert.equal(post.statusCode, 405)
  assert.equal(post.headers.allow, 'GET')
  assert.equal(post.json().error.code, 'method-not-allowed')
  for (const url of ['/session-files/api', '/session-files/api?sessionId=', '/session-files/api?sessionId=../escape']) {
    const res = await call(handler, 'GET', url)
    assert.equal(res.statusCode, 400)
    assert.equal(res.json().error.code, 'invalid-session')
  }
  const missing = await call(handler, 'GET', '/session-files/api?sessionId=session-unknown')
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.json().error.code, 'session-not-found')
})

test('unexpected storage failures become sanitized 500 responses', async (t) => {
  const root = workspace(t)
  const notDirectory = path.join(root, 'not-a-directory')
  writeFileSync(notDirectory, 'x')
  const warnings = []
  const handler = createSessionFilesHandler({
    getSession: () => ({ header: { cwd: notDirectory }, inheritedEventCount: 0, readEvents: async () => [] }),
    getWorkingDirectory: () => notDirectory,
    isReady: () => true,
    logger: { warn: (...args) => warnings.push(args) },
  })
  const res = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(res.statusCode, 500)
  assert.equal(res.json().error.code, 'internal')
  assert.equal(res.body.includes('ENOTDIR'), false)
  assert.equal(warnings.length, 1)
})

test('a failed event read falls back to the existing manifest rather than failing the request', async (t) => {
  const root = workspace(t)
  const report = path.join(root, 'report.txt')
  writeFileSync(report, 'report')
  const events = [{ type: 'deliverables/presented', seq: 3, time: 300, data: { turn: 1, callId: 'c', files: [{ path: report }] } }]
  const base = createSessionFilesHandler({
    getSession: () => liveSession(root, events),
    getWorkingDirectory: () => root,
    isReady: () => true,
  })
  const first = await call(base, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(first.statusCode, 200)

  const warnings = []
  const broken = createSessionFilesHandler({
    getSession: () => ({
      header: { cwd: root },
      inheritedEventCount: 0,
      readEvents: async () => { throw new Error('event log offline') },
    }),
    getWorkingDirectory: () => root,
    isReady: () => true,
    logger: { warn: (...args) => warnings.push(args) },
  })
  const second = await call(broken, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(second.statusCode, 200)
  assert.deepEqual(second.json().items, first.json().items)
  assert.equal(second.json().warnings.length, 1)
  assert.match(second.json().warnings[0], /event log could not be read/)
  assert.equal(warnings.length, 1)
})

test('a missing source file is reported as a warning while other items still list', async (t) => {
  const root = workspace(t)
  const report = path.join(root, 'report.txt')
  writeFileSync(report, 'report')
  const missing = path.join(root, 'missing.txt')
  const events = [{
    type: 'deliverables/presented', seq: 9, time: 9000,
    data: {
      turn: 1, callId: 'c1',
      files: [{ path: report }, { path: missing }],
    },
  }]
  const loggerWarnings = []
  const handler = createSessionFilesHandler({
    getSession: () => liveSession(root, events),
    getWorkingDirectory: () => root,
    isReady: () => true,
    logger: { warn: (...args) => loggerWarnings.push(args) },
  })
  const res = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json().items.map((item) => item.name), ['report.txt'])
  assert.equal(res.json().warnings.length, 1)
  assert.match(res.json().warnings[0], /missing\.txt/)
  assert.equal(loggerWarnings.length, 1)
})

test('backfillAll gives every root conversation a folder, skips subagent sessions, and is idempotent', async (t) => {
  const root = workspace(t)
  const report = path.join(root, 'docs', 'old-report.txt')
  mkdirSync(path.dirname(report), { recursive: true })
  writeFileSync(report, 'old final report')
  const events = [{
    type: 'deliverables/presented', seq: 12, time: 12000,
    data: { turn: 3, callId: 'call-old', files: [{ path: report, description: '旧会话最终报告' }, { path: 'docs/relative.txt' }] },
  }]
  const records = [
    { header: { id: 'session-old', cwd: root, delegationDepth: 0 }, live: false, persisted: true },
    { header: { id: 'session-empty', cwd: root, delegationDepth: 0 }, live: false, persisted: true },
    { header: { id: 'session-agent', cwd: root, delegationDepth: 1 }, live: false, persisted: true },
  ]
  const snapshots = {
    'session-old': { session: { id: 'session-old', cwd: root }, inheritedEventCount: 0, events },
    'session-empty': { session: { id: 'session-empty', cwd: root }, inheritedEventCount: 0, events: [{ type: 'tool/result', seq: 1, data: {} }] },
    'session-agent': { session: { id: 'session-agent', cwd: root }, inheritedEventCount: 0, events },
  }
  const warnings = []
  const query = {
    listSessions: async () => records,
    readSession: async (id) => snapshots[id],
  }
  const service = createSessionFilesService({
    getSession: () => undefined,
    getWorkingDirectory: () => root,
    getSessionQuery: () => query,
    logger: { warn: (...args) => warnings.push(args) },
  })
  const first = await service.backfillAll()
  assert.equal(first.supported, true)
  assert.equal(first.scanned, 2)
  assert.equal(first.archived, 1)
  assert.equal(first.skipped, 1) // session-agent is a subagent; empty roots now still get a folder
  assert.equal(first.failed, 0)

  const folder = path.join(root, '.dsh', 'session-files', 'session-old')
  const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8'))
  assert.equal(manifest.items.length, 1)
  assert.equal(manifest.items[0].name, 'old-report.txt')
  assert.equal(manifest.items[0].description, '旧会话最终报告')
  assert.equal(readFileSync(manifest.items[0].archivePath, 'utf8'), 'old final report')
  const emptyFolder = path.join(root, '.dsh', 'session-files', 'session-empty')
  assert.equal(existsSync(emptyFolder), true)
  assert.deepEqual(JSON.parse(readFileSync(path.join(emptyFolder, 'manifest.json'), 'utf8')).items, [])
  assert.equal(existsSync(path.join(root, '.dsh', 'session-files', 'session-agent')), false)
  // The relative declaration in the old log resolved against that Session's workspace.
  assert.equal(warnings.length, 1) // docs/relative.txt is missing and is reported, not silently dropped

  const second = await service.backfillAll()
  assert.equal(second.archived, 0)
  assert.equal(second.scanned, 2)
  assert.equal(second.skipped, 3) // session-old manifest exists, session-empty has no deliveries, session-agent skipped
})
