import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  MANIFEST_VERSION,
  extractPresentedFiles,
  extractProducedFiles,
  readSessionManifest,
  sessionFolderRelative,
  syncSessionArchive,
} from '../src/archive.js'

function workspace(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-session-files-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(dir, relative, content) {
  const file = path.join(dir, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

function presentedEvent(seq, turn, files, time = 1000 + seq) {
  return { type: 'deliverables/presented', seq, time, data: { turn, callId: 'call-' + seq, files } }
}

test('extractPresentedFiles keeps final deliveries only, deduplicates paths, and uses the latest declaration', (t) => {
  const dir = workspace(t)
  const report = writeFile(dir, 'docs/report.txt', 'v1')
  const plan = writeFile(dir, 'notes/plan.md', 'plan')
  const other = path.join(dir, '..', 'other-plan.txt')
  const events = [
    { type: 'tool/result', seq: 1, time: 11, data: { message: { isError: false } } },
    { type: 'workspace/changes', seq: 2, time: 12, data: {} },
    presentedEvent(10, 1, [{ path: report, description: '报告初稿' }, { path: plan }]),
    presentedEvent(20, 2, [{ path: report, description: '最终报告' }]),
    presentedEvent(30, 3, [{ path: other, description: '外部文件' }, { path: report }]),
    { type: 'deliverables/presented', seq: 31, time: 22, data: { turn: 3, callId: 'bad', files: [{ path: '   ' }, { nope: 1 }] } },
  ]
  const extracted = extractPresentedFiles(events)
  // Newest first: the two seq-30 files keep their in-event order, then plan (seq 10).
  assert.deepEqual(extracted.map((item) => path.basename(item.originalPath)), ['other-plan.txt', 'report.txt', 'plan.md'])
  assert.equal(extracted[0].originalPath, path.resolve(other))
  assert.equal(extracted[0].description, '外部文件')
  assert.equal(extracted[0].seq, 30)
  assert.equal(extracted[1].originalPath, path.resolve(report))
  assert.equal(extracted[1].description, '最终报告')
  assert.equal(extracted[1].seq, 30)
  assert.equal(extracted[2].originalPath, path.resolve(plan))
  assert.equal(extracted[2].description, undefined)
  assert.equal(extracted.length, 3)

  // Historical relative declarations resolve against the Session workspace, not the Host cwd.
  const relative = extractPresentedFiles([presentedEvent(50, 5, [{ path: 'docs/relative.txt' }])], dir)
  assert.equal(relative[0].originalPath, path.join(dir, 'docs', 'relative.txt'))
})

test('syncSessionArchive copies final files into the session folder, updates changed files, and keeps the manifest', async (t) => {
  const root = workspace(t)
  const report = writeFile(root, 'docs/report.txt', 'version one')
  const plan = writeFile(root, 'notes/plan.md', 'plan body')
  const externalDir = workspace(t)
  const external = writeFile(externalDir, 'external.txt', 'outside body')
  const sessionId = 'session-test'
  const folder = path.join(root, '.dsh', 'session-files', sessionId)

  const events = [
    presentedEvent(10, 1, [{ path: report, description: '报告初稿' }, { path: plan }]),
    presentedEvent(20, 2, [{ path: report, description: '最终报告' }]),
    presentedEvent(30, 3, [{ path: external, description: '外部文件' }]),
  ]
  const presented = extractPresentedFiles(events)
  let now = 5000
  const first = await syncSessionArchive({ sessionId, workspaceRoot: root, presented, now: () => now++ })

  assert.equal(sessionFolderRelative(sessionId), '.dsh/session-files/session-test')
  assert.equal(first.folder.absolutePath, folder)
  assert.equal(first.folder.relativePath, '.dsh/session-files/session-test')
  assert.deepEqual(first.items.map((item) => item.name), ['external.txt', 'report.txt', 'plan.md'])
  assert.deepEqual(first.warnings, [])

  const reportItem = first.items.find((item) => item.name === 'report.txt')
  assert.equal(reportItem.description, '最终报告')
  assert.equal(reportItem.originalPath, path.resolve(report))
  assert.equal(reportItem.originalRelative, 'docs/report.txt')
  assert.equal(reportItem.archiveRelative, '.dsh/session-files/session-test/files/docs/report.txt')
  assert.equal(reportItem.archivePath, path.join(folder, 'files', 'docs', 'report.txt'))
  assert.equal(readFileSync(reportItem.archivePath, 'utf8'), 'version one')
  assert.equal(reportItem.size, statSync(report).size)

  const planItem = first.items.find((item) => item.name === 'plan.md')
  assert.equal(planItem.archiveRelative, '.dsh/session-files/session-test/files/notes/plan.md')
  assert.equal(readFileSync(planItem.archivePath, 'utf8'), 'plan body')

  const externalItem = first.items.find((item) => item.name === 'external.txt')
  const digest = createHash('sha1').update(path.resolve(external).toLowerCase()).digest('hex').slice(0, 10)
  assert.equal(externalItem.originalRelative, undefined)
  assert.equal(externalItem.archiveRelative, `.dsh/session-files/session-test/files/_external/${digest}-external.txt`)
  assert.equal(readFileSync(externalItem.archivePath, 'utf8'), 'outside body')

  const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8'))
  assert.equal(manifest.version, MANIFEST_VERSION)
  assert.equal(manifest.version, 3)
  assert.equal(manifest.sessionId, sessionId)
  assert.equal(manifest.folder, '.dsh/session-files/session-test')
  assert.equal(manifest.items.length, 3)
  assert.ok(manifest.items.every((item) => item.final === true))
  assert.deepEqual(await readSessionManifest(folder, sessionId), manifest)

  // An unchanged pass does not rewrite the manifest or bump updatedAt.
  const updatedAt = first.updatedAt
  now = 9000
  const unchanged = await syncSessionArchive({ sessionId, workspaceRoot: root, presented, now: () => now++ })
  assert.equal(unchanged.updatedAt, updatedAt)
  assert.deepEqual(unchanged.items, first.items)

  // A changed source is detected by size/mtime and copied again.
  writeFileSync(report, 'version two is longer')
  const future = new Date(Date.now() + 5000)
  utimesSync(report, future, future)
  const changed = await syncSessionArchive({ sessionId, workspaceRoot: root, presented, now: () => now++ })
  assert.notEqual(changed.updatedAt, updatedAt)
  const changedItem = changed.items.find((item) => item.name === 'report.txt')
  assert.equal(readFileSync(changedItem.archivePath, 'utf8'), 'version two is longer')
  assert.equal(changedItem.size, statSync(report).size)

  // Deleting the original later keeps the archived copy and the list entry.
  rmSync(report)
  const afterDelete = await syncSessionArchive({ sessionId, workspaceRoot: root, presented, now: () => now++ })
  const kept = afterDelete.items.find((item) => item.name === 'report.txt')
  assert.ok(kept)
  assert.equal(readFileSync(kept.archivePath, 'utf8'), 'version two is longer')

  // Without a live event list, the existing manifest is served as-is.
  const stored = await syncSessionArchive({ sessionId, workspaceRoot: root, presented: undefined })
  assert.deepEqual(stored.items, afterDelete.items)
  assert.equal(stored.updatedAt, afterDelete.updatedAt)
})

test('syncSessionArchive creates an empty folder/manifest and skips unavailable sources with warnings', async (t) => {
  const root = workspace(t)
  const sessionId = 'session-empty'
  let now = 100
  const empty = await syncSessionArchive({ sessionId, workspaceRoot: root, presented: [], now: () => now++ })
  assert.deepEqual(empty.items, [])
  assert.equal(existsSync(empty.folder.absolutePath), true)
  const manifest = JSON.parse(readFileSync(path.join(empty.folder.absolutePath, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.items, [])

  const missing = path.join(root, 'not-created', 'ghost.txt')
  const warnings = []
  const result = await syncSessionArchive({
    sessionId,
    workspaceRoot: root,
    presented: [{ key: 'ghost', originalPath: missing, seq: 1, index: 0, presentedAt: 10 }],
    logger: { warn: (message) => warnings.push(message) },
    now: () => now++,
  })
  assert.deepEqual(result.items, [])
  assert.equal(result.warnings.length, 1)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /ghost\.txt/)
})

test('extractProducedFiles takes successful write/edit mutations, deduplicates, and ignores failed or read calls', (t) => {
  const dir = workspace(t)
  const report = writeFile(dir, 'docs/report.txt', 'report')
  const relativeScript = writeFile(dir, 'scripts/build.py', 'print(1)')
  const created = writeFile(dir, 'notes/created.md', 'created')
  const call = (seq, turn, callId, name, args) => ({ type: 'tool/call', seq, time: seq, data: { turn, step: 1, callId, name, arguments: JSON.stringify(args) } })
  const result = (seq, turn, callId, ok = true, meta) => ({
    type: 'tool/result', seq, time: seq,
    data: {
      turn, step: 1,
      message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError: !ok },
      ...(meta === undefined ? {} : { meta }),
    },
  })
  const events = [
    call(1, 1, 'w1', 'write', { file_path: report, content: 'report body' }),
    result(2, 1, 'w1', true, { operation: 'create', path: report }),
    call(3, 1, 'w2', 'write', { file_path: path.join(dir, 'failed.txt'), content: 'nope' }),
    result(4, 1, 'w2', false),
    call(5, 1, 'r1', 'read', { file_path: report }),
    result(6, 1, 'r1', true),
    call(7, 1, 'e1', 'edit', { file_path: report, old_string: 'report', new_string: 'report final' }),
    result(8, 1, 'e1', true, { operation: 'update', path: report }),
    call(9, 1, 's1', 'str_replace_editor', { command: 'create', path: 'scripts/build.py', file_text: 'print(1)' }),
    result(10, 1, 's1', true),
    call(11, 1, 's2', 'str_replace_editor', { command: 'view', path: relativeScript }),
    result(12, 1, 's2', true),
    call(13, 1, 's3', 'str_replace_editor', { command: 'create', path: 'notes/created.md', file_text: 'created' }),
    result(14, 1, 's3', true),
    call(15, 1, 'e2', 'edit', { file_path: path.join(dir, 'noop.txt'), old_string: 'a', new_string: 'a' }),
    result(16, 1, 'e2', true),
    call(17, 1, 'p1', 'apply_patch', { input: [
      '*** Begin Patch',
      '*** Update File: scripts/build.py',
      '@@',
      '-print(1)',
      '+print(2)',
      '*** Add File: notes/from-patch.md',
      '+hello',
      '*** End Patch',
    ].join('\n') }),
  ]
  const produced = extractProducedFiles(events, dir)
  assert.deepEqual(produced.map((item) => item.originalPath), [report, relativeScript, created, path.join(dir, 'notes', 'from-patch.md')])
  assert.equal(produced[0].turn, 1)
  assert.equal(new Set(produced.map((item) => item.key)).size, 4)
})

test('syncSessionArchive archives all produced files but only present declarations become final', async (t) => {
  const root = workspace(t)
  const report = writeFile(root, 'docs/report.txt', 'final report')
  const script = writeFile(root, 'scripts/build.py', 'print("build")')
  const notes = writeFile(root, 'notes/draft.md', 'intermediate notes')
  const sessionId = 'session-all-files'
  const presented = extractPresentedFiles([presentedEvent(20, 2, [{ path: report, description: '最终报告' }])], root)
  const produced = extractProducedFiles([
    { type: 'tool/call', seq: 1, time: 1, data: { turn: 1, callId: 'c1', name: 'write', arguments: JSON.stringify({ file_path: report, content: 'final report' }) } },
    { type: 'tool/result', seq: 2, time: 2, data: { turn: 1, message: { isError: false, source: { callId: 'c1' } }, meta: { path: report } } },
    { type: 'tool/call', seq: 3, time: 3, data: { turn: 1, callId: 'c2', name: 'write', arguments: JSON.stringify({ file_path: script, content: 'print("build")' }) } },
    { type: 'tool/result', seq: 4, time: 4, data: { turn: 1, message: { isError: false, source: { callId: 'c2' } }, meta: { path: script } } },
    { type: 'tool/call', seq: 5, time: 5, data: { turn: 1, callId: 'c3', name: 'write', arguments: JSON.stringify({ file_path: notes, content: 'intermediate notes' }) } },
    { type: 'tool/result', seq: 6, time: 6, data: { turn: 1, message: { isError: false, source: { callId: 'c3' } }, meta: { path: notes } } },
  ], root)
  const result = await syncSessionArchive({ sessionId, workspaceRoot: root, presented, produced, now: () => 100 })
  assert.equal(result.items.length, 3)
  assert.equal(result.items[0].name, 'report.txt')
  assert.equal(result.items[0].final, true)
  assert.equal(result.items[0].description, '最终报告')
  const scriptItem = result.items.find((item) => item.name === 'build.py')
  assert.equal(scriptItem.final, false)
  assert.equal(scriptItem.description, undefined)
  assert.equal(scriptItem.archiveRelative, '.dsh/session-files/session-all-files/files/scripts/build.py')
  assert.equal(readFileSync(scriptItem.archivePath, 'utf8'), 'print("build")')
  const notesItem = result.items.find((item) => item.name === 'draft.md')
  assert.equal(notesItem.final, false)
  assert.equal(readFileSync(notesItem.archivePath, 'utf8'), 'intermediate notes')
  assert.deepEqual(result.warnings, [])

  // A produced source that no longer exists is skipped silently; a missing final source still warns.
  rmSync(script)
  const next = await syncSessionArchive({ sessionId, workspaceRoot: root, presented, produced })
  assert.ok(next.items.some((item) => item.name === 'report.txt'))
  assert.equal(next.items.some((item) => item.name === 'build.py'), true) // existing copy remains in the manifest
  const missingFinal = path.join(root, 'docs', 'gone.txt')
  const warn = await syncSessionArchive({
    sessionId,
    workspaceRoot: root,
    presented: [{ key: missingFinal, originalPath: missingFinal, seq: 99, index: 0, presentedAt: 99 }],
    produced: [],
  })
  assert.equal(warn.items.length, 0)
  assert.equal(warn.warnings.length, 1)
  assert.match(warn.warnings[0], /gone\.txt/)
})

test('syncSessionArchive rejects invalid session ids and missing workspaces', async (t) => {
  const root = workspace(t)
  await assert.rejects(syncSessionArchive({ sessionId: '../escape', workspaceRoot: root, presented: [] }), (error) => error.code === 'invalid-session')
  await assert.rejects(syncSessionArchive({ sessionId: 'session-ok', workspaceRoot: '', presented: [] }), (error) => error.code === 'no-workspace')
})
