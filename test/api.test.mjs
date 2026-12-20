import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createSessionFilesHandler, listSessionFiles } from '../src/api.js'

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

function liveSession(root, events, id = 'session-abc') {
  return {
    id,
    header: { id, cwd: root, delegationDepth: 0, createdAt: CREATED },
    inheritedEventCount: 0,
    readEvents: async () => events,
  }
}

const CREATED = new Date(2026, 0, 2, 3, 4, 5).getTime()
const FOLDER = '2026-01-02_03-04-05'

function presented(id, file, description) {
  return {
    type: 'deliverables/presented', seq: 7, time: 7000,
    data: { turn: 2, callId: 'c1', files: [{ path: file, ...(description ? { description } : {}) }] },
  }
}

test('GET reports the real conversation folder and final deliverables without copying files', async (t) => {
  const root = workspace(t)
  const folder = path.join(root, FOLDER)
  mkdirSync(path.join(folder, 'output'), { recursive: true })
  const report = path.join(folder, 'output', 'report.txt')
  writeFileSync(report, 'final report')
  const events = [
    { type: 'tool/result', seq: 1, time: 1, data: {} },
    presented('session-abc', report, '最终报告'),
  ]
  let ready = true
  const handler = createSessionFilesHandler({
    getSession: (id) => (id === 'session-abc' ? liveSession(root, events) : undefined),
    getWorkingDirectory: () => root,
    getSessionPersistence: () => undefined,
    isReady: () => ready,
  })
  const res = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['cache-control'], 'no-store')
  const body = res.json()
  assert.equal(body.ok, true)
  assert.equal(body.sessionId, 'session-abc')
  assert.equal(body.workspaceRoot, root)
  assert.equal(body.folder.absolutePath, folder)
  assert.equal(body.folder.relativePath, FOLDER)
  assert.equal(body.items.length, 1)
  const item = body.items[0]
  assert.equal(item.name, 'report.txt')
  assert.equal(item.description, '最终报告')
  assert.equal(item.originalPath, report)
  assert.equal(item.originalRelative, `${FOLDER}/output/report.txt`)
  assert.equal(item.size, 12)
  assert.equal(item.final, true)
  assert.equal(existsSync(path.join(folder, 'files')), false)
  assert.equal(existsSync(path.join(folder, 'manifest.json')), false)

  ready = false
  const stopped = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(stopped.statusCode, 503)
  assert.equal(stopped.json().error.code, 'not-ready')
})

test('a stored conversation lists final deliverables from its Session log', async (t) => {
  const root = workspace(t)
  const folder = path.join(root, FOLDER)
  mkdirSync(folder, { recursive: true })
  const report = path.join(folder, 'old-report.md')
  writeFileSync(report, 'old final')
  const events = [presented('session-old', report, '旧会话交付')]
  const query = {
    listSessions: async () => [{ header: { id: 'session-old', cwd: root, delegationDepth: 0, createdAt: CREATED }, live: false, persisted: true }],
    readSession: async (id) => ({ session: { id, cwd: root, createdAt: CREATED }, inheritedEventCount: 0, events: id === 'session-old' ? events : [] }),
  }
  const handler = createSessionFilesHandler({
    getSession: () => undefined,
    getSessionQuery: () => query,
    getWorkingDirectory: () => root,
    isReady: () => true,
  })
  const res = await call(handler, 'GET', '/session-files/api?sessionId=session-old')
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().folder.absolutePath, folder)
  assert.deepEqual(res.json().items.map((item) => item.name), ['old-report.md'])
  assert.equal(res.json().items[0].description, '旧会话交付')
})

test('a missing final file is still listed as a declaration, without file metadata', async (t) => {
  const root = workspace(t)
  const missing = path.join(root, FOLDER, 'gone.txt')
  const listed = await listSessionFiles({
    sessionId: 'session-abc',
    getSession: () => liveSession(root, [presented('session-abc', missing)]),
    getWorkingDirectory: () => root,
  })
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].originalPath, missing)
  assert.equal('size' in listed.items[0], false)
})

test('the endpoint is owner-only, GET-only, and validates its Session query', async (t) => {
  const root = workspace(t)
  const handler = createSessionFilesHandler({
    getSession: (id) => (id === 'session-abc' ? liveSession(root, []) : undefined),
    getWorkingDirectory: () => root,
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

test('unexpected failures become sanitized 500 responses', async (t) => {
  const root = workspace(t)
  const handler = createSessionFilesHandler({
    getSession: () => liveSession(root, []),
    getWorkingDirectory: () => root,
    getSessionQuery: () => { throw new Error('secret stack trace') },
    isReady: () => true,
  })
  const res = await call(handler, 'GET', '/session-files/api?sessionId=session-abc')
  assert.equal(res.statusCode, 500)
  assert.equal(res.json().error.code, 'internal')
  assert.doesNotMatch(res.body, /secret|stack/i)
})
