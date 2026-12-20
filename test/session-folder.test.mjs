import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
  extractPresentedFiles,
  isValidSessionId,
  resolveConversationFolder,
  toPosixPath,
} from '../src/session-folder.js'

function presentedEvent(seq, turn, files, time = 1000 + seq) {
  return { type: 'deliverables/presented', seq, time, data: { turn, callId: 'call-' + seq, files } }
}

test('resolveConversationFolder uses a direct child folder and is stable once the Agent works in it', () => {
  const root = 'D:\\Codes\\demo'
  const id = 'session-abc'
  const folder = path.join(root, id)
  assert.equal(isValidSessionId(id), true)
  assert.equal(isValidSessionId('../escape'), false)
  assert.equal(resolveConversationFolder(root, root, id), folder)
  assert.equal(resolveConversationFolder(root, folder, id), folder)
  assert.equal(resolveConversationFolder(root, undefined, id), folder)
  // A deliberately moved working directory (for example a worktree) gets its own child folder.
  const worktree = 'D:\\Codes\\demo-worktree'
  assert.equal(resolveConversationFolder(root, worktree, id), path.join(worktree, id))
  assert.equal(resolveConversationFolder(undefined, root, id), folder)
  assert.equal(resolveConversationFolder(root, root, '../escape'), undefined)
  assert.equal(toPosixPath('a\\b\\c'), 'a/b/c')
})

test('extractPresentedFiles keeps only final declarations, deduplicates paths, and uses the newest metadata', () => {
  const workspace = 'D:\\Codes\\demo'
  const report = path.join(workspace, 'session-abc', 'report.docx')
  const plan = path.join(workspace, 'session-abc', 'docs', 'plan.md')
  const events = [
    { type: 'tool/call', seq: 1, time: 11, data: { name: 'write', arguments: '{}' } },
    { type: 'workspace/changes', seq: 2, time: 12, data: {} },
    presentedEvent(10, 1, [{ path: report, description: '初稿' }, { path: plan }]),
    presentedEvent(20, 2, [{ path: report, description: '最终报告' }]),
    presentedEvent(30, 3, [{ path: 'session-abc/docs/plan.md', description: '相对路径' }, { path: report }]),
    { type: 'deliverables/presented', seq: 31, time: 22, data: { turn: 3, callId: 'bad', files: [{ path: '   ' }, { nope: 1 }] } },
  ]
  const extracted = extractPresentedFiles(events, workspace)
  // Newest declaration first: seq 30's plan then report; seq-20 metadata for report is superseded.
  assert.deepEqual(extracted.map((item) => path.basename(item.originalPath)), ['plan.md', 'report.docx'])
  assert.equal(extracted[0].originalPath, path.resolve(workspace, 'session-abc/docs/plan.md'))
  assert.equal(extracted[0].description, '相对路径')
  assert.equal(extracted[0].seq, 30)
  assert.equal(extracted[1].originalPath, report)
  assert.equal(extracted[1].description, '最终报告')
  assert.equal(extracted[1].seq, 30)
  assert.equal(extracted[1].turn, 3)
  assert.equal(extracted.length, 2)
})
