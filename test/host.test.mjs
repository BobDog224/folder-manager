import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply, inject, name } from '../index.js'
import { API_PATH } from '../src/api.js'

function workspace(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-session-files-host-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function waitFor(check, timeoutMs = 1000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return check()
}

test('Host wiring registers the exact owner-authenticated route and creates a folder per conversation', async (t) => {
  const root = workspace(t)
  const otherRoot = workspace(t)
  const report = path.join(root, 'report.txt')
  writeFileSync(report, 'final report')
  const routes = []
  const effects = []
  const listeners = {}
  const warnings = []
  const live = {
    id: 'session-live',
    header: { cwd: root, delegationDepth: 0 },
    inheritedEventCount: 0,
    readEvents: async () => [{
      type: 'deliverables/presented', seq: 5, time: 5000,
      data: { turn: 2, callId: 'call-1', files: [{ path: report, description: '最终报告' }] },
    }],
  }
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    webServer: { register(route) { routes.push(route); return () => {} } },
    effect(fn) { const value = fn(); effects.push(value) },
    on(event, callback) { listeners[event] = callback; return () => {} },
    sessions: { get: (id) => (id === 'session-live' ? live : undefined), list: () => [live] },
    workingDirectory: { get: (session) => session?.header?.cwd ?? root },
    get: () => undefined,
  }
  assert.equal(name, 'session-files')
  assert.deepEqual([...inject].sort(), ['sessions', 'webServer', 'workingDirectory'])
  apply(ctx)

  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'exact')
  assert.equal(routes[0].path, API_PATH)
  assert.equal(routes[0].auth, 'required')
  assert.equal(typeof routes[0].handler, 'function')
  assert.equal(typeof listeners['session/created'], 'function')
  assert.equal(typeof listeners['session/event'], 'function')

  const liveFolder = path.join(root, '.dsh', 'session-files', 'session-live')
  assert.equal(await waitFor(() => existsSync(liveFolder)), true)

  // A successful present event archives immediately, without opening the tab.
  listeners['session/event'](live, { type: 'deliverables/presented', seq: 5, time: 5000 })
  const manifestPath = path.join(liveFolder, 'manifest.json')
  assert.equal(await waitFor(() => existsSync(manifestPath)), true)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.equal(manifest.items.length, 1)
  assert.equal(manifest.items[0].name, 'report.txt')
  assert.equal(manifest.items[0].description, '最终报告')
  assert.equal(readFileSync(manifest.items[0].archivePath, 'utf8'), 'final report')

  listeners['session/created']({
    id: 'session-new',
    header: { cwd: otherRoot, delegationDepth: 0 },
  })
  const newFolder = path.join(otherRoot, '.dsh', 'session-files', 'session-new')
  assert.equal(await waitFor(() => existsSync(newFolder)), true)

  listeners['session/created']({
    id: 'session-subagent',
    header: { cwd: otherRoot, delegationDepth: 1 },
  })
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(existsSync(path.join(otherRoot, '.dsh', 'session-files', 'session-subagent')), false)
  assert.equal(warnings.length, 0)
})
