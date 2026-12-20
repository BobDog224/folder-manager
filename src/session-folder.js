/**
 * One conversation owns one real folder directly under its workspace. The
 * folder is also the conversation's working directory, so files written by the
 * model (relative paths) land inside it without any archive copy step.
 */
import path from 'node:path'

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/

/** Whether a value is a safe DSH Session id to use as one folder segment. */
export function isValidSessionId(value) {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value)
}

/** Convert a platform path to slash-separated form for addresses and display. */
export function toPosixPath(value) {
  return String(value).replace(/\\/g, '/')
}

/** Whether `target` sits strictly inside `root`. */
export function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

/**
 * Resolve the real folder that belongs to one conversation.
 *
 * - A new conversation (or a resumed one that still uses the workspace) gets
 *   `<workspace>/<creation date-time>`.
 * - A conversation already working inside that folder keeps using it.
 * - A conversation whose working directory was deliberately moved elsewhere
 *   (for example a worktree) gets its folder under that current directory, so
 *   it never reaches back into the original workspace.
 * @param {string | undefined} workspaceRoot - Session header's original cwd.
 * @param {string | undefined} currentCwd - current working directory, when known.
 * @param {string} sessionId - validated Session id.
 * @param {number} [createdAt] - Session creation time in epoch milliseconds.
 * @returns {string | undefined} absolute folder path.
 */
export function resolveConversationFolder(workspaceRoot, currentCwd, sessionId, createdAt) {
  if (!isValidSessionId(sessionId)) return undefined
  const root = typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '' ? path.resolve(workspaceRoot) : undefined
  const current = typeof currentCwd === 'string' && currentCwd.trim() !== '' ? path.resolve(currentCwd) : undefined
  if (root === undefined && current === undefined) return undefined
  const base = root ?? current
  const name = conversationFolderName(createdAt, sessionId)
  const expected = path.join(base, name)
  if (current !== undefined) {
    if (current.toLowerCase() === expected.toLowerCase()) return expected
    // A folder from the earlier id-based naming scheme (live Agents only; the
    // existing folders are migrated to date names when the plugin updates).
    if (path.basename(current).toLowerCase() === sessionId.toLowerCase()) return current
    if (root === undefined || current.toLowerCase() !== root.toLowerCase()) {
      // A custom / worktree working directory: keep the conversation's folder
      // inside the directory it is actually using.
      return path.join(current, name)
    }
  }
  return expected
}

/**
 * Human-findable folder name built from the conversation's local creation
 * date and time. Seconds keep two conversations created in the same minute
 * apart. Example: `2026-12-20_17-38-43`.
 * @param {number} [createdAt] - epoch milliseconds.
 * @param {string} [fallback] - used only when no valid timestamp is known.
 */
export function conversationFolderName(createdAt, fallback = 'conversation') {
  const pad = (value) => String(value).padStart(2, '0')
  if (!Number.isFinite(createdAt)) return fallback
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return fallback
  return [
    date.getFullYear(), '-', pad(date.getMonth() + 1), '-', pad(date.getDate()),
    '_', pad(date.getHours()), '-', pad(date.getMinutes()), '-', pad(date.getSeconds()),
  ].join('')
}

/**
 * Extract the final delivery declarations from a Session event range.
 * Only `deliverables/presented` events (successful `present` tool calls) are
 * considered; later declarations of the same path update metadata and order.
 * @param {readonly any[]} events - Session events in log order.
 * @param {string} [workspaceRoot] - base for historical relative declarations.
 * @returns {Array<{key: string, originalPath: string, description?: string, seq: number, turn?: number, index: number, presentedAt: number}>} newest first.
 */
export function extractPresentedFiles(events, workspaceRoot = process.cwd()) {
  const byKey = new Map()
  const base = typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '' ? path.resolve(workspaceRoot) : process.cwd()
  for (const event of Array.isArray(events) ? events : []) {
    if (event === null || typeof event !== 'object' || event.type !== 'deliverables/presented') continue
    const data = event.data
    if (data === null || typeof data !== 'object' || !Array.isArray(data.files)) continue
    const seq = Number.isSafeInteger(event.seq) ? event.seq : 0
    const presentedAt = Number.isFinite(event.time) ? event.time : 0
    for (let index = 0; index < data.files.length; index++) {
      const file = data.files[index]
      if (file === null || typeof file !== 'object' || typeof file.path !== 'string' || file.path.trim() === '') continue
      const originalPath = path.resolve(base, file.path)
      const key = process.platform === 'win32' ? originalPath.toLowerCase() : originalPath
      const previous = byKey.get(key)
      const description = typeof file.description === 'string' && file.description.trim() !== ''
        ? file.description.trim()
        : previous?.description
      byKey.set(key, {
        key,
        originalPath,
        ...(description === undefined ? {} : { description }),
        seq,
        ...(Number.isSafeInteger(data.turn) ? { turn: data.turn } : previous?.turn === undefined ? {} : { turn: previous.turn }),
        index,
        presentedAt,
      })
    }
  }
  return [...byKey.values()].sort((left, right) => right.seq - left.seq || left.index - right.index)
}
