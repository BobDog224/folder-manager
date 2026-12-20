/**
 * Per-session file archive. Each conversation owns one folder inside its
 * workspace: `.dsh/session-files/<sessionId>/`. The folder holds every file
 * produced by the conversation (successful write/edit/str_replace_editor
 * mutations, including subagent work, plus files declared through `present`).
 * The right sidebar shows only the `present`ed final deliverables. The Session
 * log is the source of truth, so the archive is a derived, rebuildable cache.
 */
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const ARCHIVE_DIR = '.dsh'
export const SESSION_FILES_DIR = 'session-files'
export const FILES_DIR = 'files'
export const MANIFEST_NAME = 'manifest.json'
export const MANIFEST_VERSION = 3

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/
const WINDOWS_RESERVED = /[<>:"/\\|?*\u0000-\u001f]/g

/** Error with a stable code and HTTP status for the plugin's API. */
export class ArchiveError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'ArchiveError'
    this.code = code
    this.status = status
  }
}

/** Whether a value is a safe DSH Session id to use as one folder segment. */
export function isValidSessionId(value) {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value)
}

/** Workspace-relative POSIX path of one Session's archive folder. */
export function sessionFolderRelative(sessionId) {
  return [ARCHIVE_DIR, SESSION_FILES_DIR, sessionId].join('/')
}

/** Convert a platform path to slash-separated form for addresses and display. */
export function toPosixPath(value) {
  return String(value).replace(/\\/g, '/')
}

/** Stable lookup key for one original file; Windows paths are case-insensitive. */
function originalKey(originalPath) {
  const normalized = path.resolve(originalPath)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Whether `target` sits strictly inside `root`. */
function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

/**
 * Extract the final delivery declarations from a Session event range.
 * Later declarations of the same path update description, turn, and sequence;
 * reads, writes, edits, and every other event type are ignored.
 * @param {readonly any[]} events - Session events in log order.
 * @param {string} [workspaceRoot] - base for historical relative `path` declarations.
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
      // Older Session logs may carry a workspace-relative declaration; resolve it
      // against that Session's workspace, never the Host process working directory.
      const originalPath = path.resolve(base, file.path)
      const key = originalKey(originalPath)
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

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** First-party mutation path from one tool call's model-produced arguments. */
function mutationPath(name, argsRaw) {
  let args
  try { args = JSON.parse(argsRaw) } catch { return null }
  if (!isRecord(args)) return null
  if (name === 'write') return typeof args.content === 'string' && typeof args.file_path === 'string' && args.file_path.trim() !== '' ? args.file_path : null
  if (name === 'edit') {
    return typeof args.old_string === 'string' && args.old_string.length > 0
      && typeof args.new_string === 'string' && args.old_string !== args.new_string
      && (args.replace_all === undefined || typeof args.replace_all === 'boolean')
      && typeof args.file_path === 'string' && args.file_path.trim() !== ''
      ? args.file_path : null
  }
  if (name === 'str_replace_editor') {
    if (typeof args.path !== 'string' || args.path.trim() === '') return null
    if (args.command === 'create') return typeof args.file_text === 'string' ? args.path : null
    if (args.command === 'str_replace') {
      return typeof args.old_str === 'string' && args.old_str.length > 0
        && (args.new_str === undefined || typeof args.new_str === 'string') ? args.path : null
    }
    if (args.command === 'insert') {
      return typeof args.insert_line === 'number' && Number.isInteger(args.insert_line) && args.insert_line >= 0
        && typeof args.new_str === 'string' ? args.path : null
    }
  }
  return null
}

/** File targets touched by an `apply_patch` tool call's patch text. */
function applyPatchPaths(argsRaw) {
  let args
  try { args = JSON.parse(argsRaw) } catch { return [] }
  if (!isRecord(args) || typeof args.input !== 'string') return []
  const paths = []
  for (const line of args.input.split(/\r?\n/)) {
    const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to|Rename to):\s*(.+?)\s*$/.exec(line)
    if (match) paths.push(match[1])
  }
  return paths
}

/**
 * Extract the files a Session produced through successful first-party mutation
 * calls (`write`, `edit`, mutating `str_replace_editor`), mirroring DSH's
 * produced-file definition. Reads, failed calls, and non-mutation tools are
 * ignored. Paths are resolved against the Session's workspace.
 * @param {readonly any[]} events - Session events in log order.
 * @param {string} [workspaceRoot] - base for relative mutation paths.
 * @returns {Array<{key: string, originalPath: string, seq: number, turn?: number, producedAt: number}>} first-seen order.
 */
export function extractProducedFiles(events, workspaceRoot = process.cwd()) {
  const base = typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '' ? path.resolve(workspaceRoot) : process.cwd()
  const calls = new Map()
  const byKey = new Map()
  const add = (candidate, event, turn) => {
    if (typeof candidate !== 'string' || candidate.trim() === '') return
    const originalPath = path.resolve(base, candidate)
    const key = originalKey(originalPath)
    if (byKey.has(key)) return
    byKey.set(key, {
      key,
      originalPath,
      seq: Number.isSafeInteger(event.seq) ? event.seq : 0,
      ...(Number.isSafeInteger(turn) ? { turn } : {}),
      producedAt: Number.isFinite(event.time) ? event.time : 0,
    })
  }
  for (const event of Array.isArray(events) ? events : []) {
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'tool/call') {
      const data = event.data
      if (isRecord(data) && data.callId !== undefined && data.callId !== null && typeof data.name === 'string') {
        const rawArguments = typeof data.arguments === 'string' ? data.arguments : ''
        if (data.name === 'apply_patch') {
          // DSH's workspace-changes recorder captures apply_patch targets too,
          // even though they are absent from the native "produced" definition.
          for (const candidate of applyPatchPaths(rawArguments)) add(candidate, event, data.turn)
          continue
        }
        calls.set(String(data.callId), mutationPath(data.name, rawArguments))
      }
      continue
    }
    if (event.type !== 'tool/result') continue
    const data = event.data
    const message = isRecord(data) ? data.message : undefined
    if (!isRecord(message) || message.isError === true) continue
    const callId = message.source && message.source.callId !== undefined ? message.source.callId : message.toolCallId
    if (callId === undefined || callId === null) continue
    const argumentPath = calls.get(String(callId))
    if (argumentPath === null || argumentPath === undefined) continue
    const metaPath = isRecord(data) && isRecord(data.meta) ? data.meta.path : undefined
    const candidate = typeof metaPath === 'string' && path.isAbsolute(metaPath) ? metaPath : argumentPath
    if (typeof candidate !== 'string' || candidate.trim() === '') continue
    add(candidate, event, isRecord(data) ? data.turn : undefined)
  }
  return [...byKey.values()]
}

/** Plan the archived copy of one original file inside the Session folder. */
function planArchivePath(workspaceRoot, sessionDir, sessionId, originalPath) {
  if (isInside(sessionDir, originalPath)) {
    return {
      archivePath: originalPath,
      archiveRelative: toPosixPath(path.relative(workspaceRoot, originalPath)),
      inPlace: true,
    }
  }
  let relative
  if (isInside(workspaceRoot, originalPath)) {
    relative = path.join(FILES_DIR, path.relative(workspaceRoot, originalPath))
  } else {
    const base = path.basename(originalPath).replace(WINDOWS_RESERVED, '_').slice(0, 120) || 'file'
    const digest = createHash('sha1').update(originalKey(originalPath)).digest('hex').slice(0, 10)
    relative = path.join(FILES_DIR, '_external', digest + '-' + base)
  }
  const archivePath = path.join(sessionDir, relative)
  return {
    archivePath,
    archiveRelative: toPosixPath(path.join(sessionFolderRelative(sessionId), relative)),
    inPlace: false,
  }
}

async function statFile(candidate) {
  try {
    const info = await stat(candidate)
    return info.isFile() ? info : undefined
  } catch {
    return undefined
  }
}

/** Read one Session's manifest; malformed files are treated as absent. */
export async function readSessionManifest(sessionDir, sessionId) {
  let raw
  try {
    raw = await readFile(path.join(sessionDir, MANIFEST_NAME), 'utf8')
  } catch {
    return undefined
  }
  try {
    const value = JSON.parse(raw)
    if (value === null || typeof value !== 'object' || (value.version !== 1 && value.version !== 2 && value.version !== MANIFEST_VERSION)
      || value.sessionId !== sessionId || !Array.isArray(value.items)) return undefined
    return value
  } catch {
    return undefined
  }
}

async function writeManifest(sessionDir, manifest) {
  const target = path.join(sessionDir, MANIFEST_NAME)
  const temporary = target + '.' + process.pid + '.' + randomUUID() + '.tmp'
  await writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  await rename(temporary, target)
}

/**
 * Reconcile one Session's folder with every produced file and final delivery.
 *
 * `produced` is the list of successful mutation targets to archive;
 * `presented` is the list of `present` declarations (the final deliverables).
 * When both are `undefined` (for example a stored Session that is not live),
 * the existing manifest is returned without copying anything. Otherwise every
 * file is checked against its archived copy by size and mtime and copied only
 * when missing or changed. Files are never removed from disk here; a missing
 * non-final source is skipped, while a missing final source without any archive
 * copy is reported as a warning.
 * @param {{sessionId: string, workspaceRoot: string, presented?: readonly any[], produced?: readonly any[], now?: () => number, logger?: {warn?: Function}}} options
 * @returns {Promise<{folder: {absolutePath: string, relativePath: string}, items: any[], updatedAt: number, warnings: string[]}>}
 */
export async function syncSessionArchive(options) {
  const { sessionId, presented, produced, logger } = options
  if (!isValidSessionId(sessionId)) throw new ArchiveError('invalid-session', 'Invalid Session id')
  if (typeof options.workspaceRoot !== 'string' || options.workspaceRoot.trim() === '') {
    throw new ArchiveError('no-workspace', 'The Session has no workspace directory', 409)
  }
  const workspaceRoot = path.resolve(options.workspaceRoot)
  const sessionDir = path.join(workspaceRoot, ARCHIVE_DIR, SESSION_FILES_DIR, sessionId)
  const folder = { absolutePath: sessionDir, relativePath: sessionFolderRelative(sessionId) }
  const existing = await readSessionManifest(sessionDir, sessionId)
  if (presented === undefined && produced === undefined) {
    return {
      folder,
      items: existing?.items ?? [],
      updatedAt: existing?.updatedAt ?? 0,
      warnings: [],
    }
  }

  const warnings = []
  await mkdir(path.join(sessionDir, FILES_DIR), { recursive: true })

  // Final declarations keep their newest-first order and metadata. Other
  // produced files fill the folder too, but never enter the sidebar list.
  const finalByKey = new Map()
  for (const declared of Array.isArray(presented) ? presented : []) {
    if (declared === null || typeof declared !== 'object' || typeof declared.originalPath !== 'string') continue
    const key = declared.key ?? originalKey(declared.originalPath)
    finalByKey.set(key, { ...declared, key, final: true })
  }
  const producedByKey = new Map()
  for (const item of Array.isArray(produced) ? produced : []) {
    const originalPath = typeof item === 'string' ? path.resolve(workspaceRoot, item) : item?.originalPath
    if (typeof originalPath !== 'string' || originalPath.trim() === '') continue
    const key = typeof item === 'object' && item !== null && typeof item.key === 'string' ? item.key : originalKey(originalPath)
    if (finalByKey.has(key) || producedByKey.has(key)) continue
    producedByKey.set(key, {
      key,
      originalPath: path.resolve(originalPath),
      final: false,
      ...(typeof item === 'object' && item !== null && Number.isSafeInteger(item.seq) ? { seq: item.seq } : {}),
      ...(typeof item === 'object' && item !== null && Number.isSafeInteger(item.turn) ? { turn: item.turn } : {}),
      ...(typeof item === 'object' && item !== null && Number.isFinite(item.producedAt) ? { producedAt: item.producedAt } : {}),
    })
  }
  const declarations = [
    ...finalByKey.values(),
    ...[...producedByKey.values()].sort((left, right) => left.originalPath.localeCompare(right.originalPath)),
  ]

  const items = []
  for (const declared of declarations) {
    const plan = planArchivePath(workspaceRoot, sessionDir, sessionId, declared.originalPath)
    const source = await statFile(declared.originalPath)
    let archived = await statFile(plan.archivePath)
    if (source !== undefined && !plan.inPlace && (archived === undefined
      || archived.size !== source.size || Math.abs(archived.mtimeMs - source.mtimeMs) > 1)) {
      const temporary = plan.archivePath + '.' + process.pid + '.' + randomUUID() + '.tmp'
      try {
        await mkdir(path.dirname(plan.archivePath), { recursive: true })
        // Write beside the destination and replace it atomically, so a failed
        // or interrupted copy can never be mistaken for a valid archived file.
        await copyFile(declared.originalPath, temporary)
        await utimes(temporary, source.atime, source.mtime)
        await rename(temporary, plan.archivePath)
        archived = await statFile(plan.archivePath)
      } catch (error) {
        try { await rm(temporary, { force: true }) } catch { /* best-effort temp cleanup */ }
        const warning = `session-files: could not archive ${JSON.stringify(declared.originalPath)}: ${String(error)}`
        warnings.push(warning)
        try { logger?.warn?.(warning) } catch { /* logging must not break the list */ }
        archived = await statFile(plan.archivePath)
      }
    }
    if (archived === undefined) {
      if (declared.final === true) {
        const warning = `session-files: no archived copy is available for ${JSON.stringify(declared.originalPath)}`
        warnings.push(warning)
        try { logger?.warn?.(warning) } catch { /* logging must not break the list */ }
      }
      continue
    }
    const insideWorkspace = isInside(workspaceRoot, declared.originalPath)
    const item = {
      key: declared.key,
      name: path.basename(declared.originalPath),
      ...(declared.description === undefined ? {} : { description: declared.description }),
      originalPath: declared.originalPath,
      ...(insideWorkspace ? { originalRelative: toPosixPath(path.relative(workspaceRoot, declared.originalPath)) } : {}),
      archivePath: plan.archivePath,
      archiveRelative: plan.archiveRelative,
      size: archived.size,
      mtimeMs: archived.mtimeMs,
      final: declared.final === true,
    }
    if (declared.final === true) {
      item.presentedAt = declared.presentedAt
      if (declared.turn !== undefined) item.turn = declared.turn
      item.seq = declared.seq
      item.index = declared.index
    } else {
      if (declared.turn !== undefined) item.turn = declared.turn
      if (declared.seq !== undefined) item.seq = declared.seq
      if (declared.producedAt !== undefined) item.producedAt = declared.producedAt
    }
    items.push(item)
  }

  const previousComparable = existing === undefined ? undefined : JSON.stringify({ ...existing, updatedAt: 0 })
  const stamp = existing?.updatedAt ?? options.now?.() ?? Date.now()
  const candidate = {
    version: MANIFEST_VERSION,
    sessionId,
    workspaceRoot,
    folder: folder.relativePath,
    updatedAt: stamp,
    items,
  }
  if (previousComparable !== JSON.stringify({ ...candidate, updatedAt: 0 }) || existing === undefined) {
    candidate.updatedAt = options.now?.() ?? Date.now()
    await writeManifest(sessionDir, candidate)
  }
  return { folder, items, updatedAt: candidate.updatedAt, warnings }
}
