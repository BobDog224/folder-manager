import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply, inject, name } from '../index.js'
import { API_PATH } from '../src/api.js'

const CREATED = new Date(2026, 0, 2, 3, 4, 5).getTime()
const FOLDER = '2026-01-02_03-04-05'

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

function makeCtx({ roots = [], live = new Map(), query } = {}) {
  const routes = []
  const listeners = { 'agent/created': [], 'session/created': [] }
  const warnings = []
  const current = new Map()
  const setCalls = []
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    webServer: { register(route) { routes.push(route); return () => {} } },
    effect(fn) { return fn() },
    on(event, callback) { (listeners[event] ??= []).push(callback); return () => {} },
    sessions: {
      get: (id) => live.get(id),
      list: () => [...live.values()],
    },
    workingDirectory: {
      get: (session) => current.get(session.id) ?? session.header.cwd,
      async set(agent, folder) {
        setCalls.push([agent.id, folder])
        current.set(agent.id, folder)
        return folder
      },
    },
    get: (key) => (key === 'sessionQuery' ? query : undefined),
  }
  return { ctx, routes, listeners, warnings, current, setCalls }
}

test('Host wiring registers the route and gives every root conversation a folder', async (t) => {
  const root = workspace(t)
  const otherRoot = workspace(t)
  const existing = { id: 'session-existing', header: { id: 'session-existing', cwd: otherRoot, delegationDepth: 0, createdAt: CREATED } }
  const subagent = { id: 'subagent-1', header: { id: 'subagent-1', cwd: otherRoot, delegationDepth: 1, parentSession: 'session-existing', createdAt: CREATED } }
  const query = {
    listSessions: async () => [
      { header: existing.header, live: false, persisted: true },
      { header: subagent.header, live: false, persisted: true },
    ],
  }
  const h = makeCtx({ query })
  assert.equal(name, 'session-files')
  assert.deepEqual([...inject].sort(), ['sessions', 'webServer', 'workingDirectory'])
  apply(h.ctx)

  assert.equal(h.routes.length, 1)
  assert.equal(h.routes[0].kind, 'exact')
  assert.equal(h.routes[0].path, API_PATH)
  assert.equal(h.routes[0].auth, 'required')
  assert.equal(typeof h.routes[0].handler, 'function')
  assert.equal(h.listeners['agent/created'].length, 1)
  assert.equal(h.listeners['session/created'].length, 1)

  assert.equal(await waitFor(() => existsSync(path.join(otherRoot, FOLDER))), true)
  assert.equal(existsSync(path.join(otherRoot, 'subagent-1')), false)

  h.listeners['session/created'][0]({ id: 'session-new', header: { id: 'session-new', cwd: root, delegationDepth: 0, createdAt: CREATED } })
  assert.equal(await waitFor(() => existsSync(path.join(root, FOLDER))), true)
  assert.equal(h.warnings.length, 0)
})

test('agent/created makes the conversation folder the Agent working directory', async (t) => {
  const root = workspace(t)
  const h = makeCtx()
  apply(h.ctx)
  const session = { id: 'session-abc', header: { id: 'session-abc', cwd: root, delegationDepth: 0, createdAt: CREATED } }
  const agent = { id: 'session-abc', session }
  h.current.set('session-abc', root)

  await h.listeners['agent/created'][0]({ agent, signal: undefined })
  const expected = path.join(root, FOLDER)
  assert.equal(existsSync(expected), true)
  assert.deepEqual(h.setCalls, [['session-abc', expected]])
  assert.equal(h.current.get('session-abc'), expected)

  // Resuming an Agent that is already inside its folder does not move it again.
  setCallsReset(h.setCalls)
  await h.listeners['agent/created'][0]({ agent, signal: undefined })
  assert.equal(h.setCalls.length, 0)
})

test('subagent Agents do not get their own conversation folder', async (t) => {
  const root = workspace(t)
  const h = makeCtx()
  apply(h.ctx)
  const session = { id: 'subagent-x', header: { id: 'subagent-x', cwd: root, delegationDepth: 1, parentSession: 'session-parent', createdAt: CREATED } }
  const agent = { id: 'subagent-x', session }
  await h.listeners['agent/created'][0]({ agent, signal: undefined })
  assert.equal(existsSync(path.join(root, FOLDER)), false)
  assert.equal(h.setCalls.length, 0)
})

function setCallsReset(calls) {
  calls.length = 0
}
