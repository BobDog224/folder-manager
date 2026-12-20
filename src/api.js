/**
 * Owner-only JSON API for the Session files panel. It reports the real folder
 * owned by one conversation and the final deliverables declared through
 * `present`. No files are copied: outputs already live in the working folder.
 */
import path from 'node:path'
import { stat } from 'node:fs/promises'
import {
  extractPresentedFiles,
  isInside,
  isValidSessionId,
  resolveConversationFolder,
  toPosixPath,
} from './session-folder.js'

/** Route path registered on the Host web server. */
export const API_PATH = '/session-files/api'

class SessionFilesError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'SessionFilesError'
    this.code = code
    this.status = status
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(payload)
}

function sendMethodNotAllowed(res, allow) {
  res.setHeader('allow', allow)
  sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: `Use ${allow}` } })
}

/** Read the events owned by one Session (never its inherited fork prefix). */
async function readOwnEvents(sessionId, live, query) {
  if (live !== undefined && typeof live.readEvents === 'function') {
    const from = Number.isSafeInteger(live.inheritedEventCount) ? live.inheritedEventCount : 0
    return await live.readEvents(from)
  }
  if (query && typeof query.readSession === 'function') {
    const snapshot = await query.readSession(sessionId)
    const inherited = Number.isSafeInteger(snapshot?.inheritedEventCount) ? snapshot.inheritedEventCount : 0
    return Array.isArray(snapshot?.events) ? snapshot.events.slice(inherited) : []
  }
  return undefined
}

/**
 * Read one conversation's real folder and its final deliverables. The folder
 * is the conversation's working directory; only files declared through
 * `present` are returned in `items` (other produced files stay in the folder
 * without being listed).
 */
export async function listSessionFiles({
  sessionId, getSession, getWorkingDirectory, getSessionQuery, getSessionPersistence, now, logger,
}) {
  if (!isValidSessionId(sessionId)) throw new SessionFilesError('invalid-session', 'Invalid Session id')
  let live
  try {
    live = getSession(sessionId)
  } catch (error) {
    try { logger?.warn?.('session-files: could not look up the live Session', error) } catch { /* ignore */ }
    live = undefined
  }
  const query = typeof getSessionQuery === 'function' ? getSessionQuery() : undefined
  let workspaceRoot = live?.header?.cwd
  let createdAt = live?.header?.createdAt
  let currentCwd
  if (live !== undefined && typeof getWorkingDirectory === 'function') {
    try { currentCwd = getWorkingDirectory(live) } catch { currentCwd = undefined }
    if (typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') workspaceRoot = currentCwd
  }

  let events
  let snapshot
  if (live !== undefined) {
    try {
      events = await readOwnEvents(sessionId, live, query)
    } catch (error) {
      try { logger?.warn?.('session-files: could not read the Session events', error) } catch { /* ignore */ }
      events = undefined
    }
  } else if (query && typeof query.readSession === 'function') {
    try {
      snapshot = await query.readSession(sessionId)
      if (typeof snapshot?.session?.cwd === 'string') workspaceRoot = snapshot.session.cwd
      if (Number.isFinite(snapshot?.session?.createdAt)) createdAt = snapshot.session.createdAt
      events = await readOwnEvents(sessionId, undefined, query)
    } catch (error) {
      try { logger?.warn?.('session-files: could not read the stored Session', error) } catch { /* ignore */ }
      snapshot = undefined
      events = undefined
    }
  }

  if ((typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') && typeof getSessionPersistence === 'function') {
    try {
      const persistence = getSessionPersistence()
      const stored = persistence && typeof persistence.stat === 'function' ? await persistence.stat(sessionId) : undefined
      if (stored && stored.header && typeof stored.header.cwd === 'string') workspaceRoot = stored.header.cwd
      if (stored && stored.header && Number.isFinite(stored.header.createdAt) && createdAt === undefined) createdAt = stored.header.createdAt
    } catch (error) {
      try { logger?.warn?.('session-files: could not read the stored Session header', error) } catch { /* ignore */ }
    }
  }

  const folder = resolveConversationFolder(workspaceRoot, currentCwd, sessionId, createdAt)
  if (folder === undefined) throw new SessionFilesError('session-not-found', 'Session folder is unavailable', 404)

  const root = path.resolve(workspaceRoot)
  const presented = events === undefined ? [] : extractPresentedFiles(events, root)
  const items = []
  for (const declared of presented) {
    let info
    try {
      const value = await stat(declared.originalPath)
      if (value.isFile()) info = value
    } catch { /* keep the historical declaration even when the file is gone */ }
    items.push({
      key: declared.key,
      name: path.basename(declared.originalPath),
      ...(declared.description === undefined ? {} : { description: declared.description }),
      originalPath: declared.originalPath,
      ...(isInside(root, declared.originalPath) ? { originalRelative: toPosixPath(path.relative(root, declared.originalPath)) } : {}),
      ...(info === undefined ? {} : { size: info.size, mtimeMs: info.mtimeMs }),
      presentedAt: declared.presentedAt,
      ...(declared.turn === undefined ? {} : { turn: declared.turn }),
      seq: declared.seq,
      index: declared.index,
      final: true,
    })
  }
  return {
    sessionId,
    workspaceRoot: root,
    folder: { absolutePath: folder, relativePath: toPosixPath(isInside(root, folder) ? path.relative(root, folder) : folder) },
    items,
    updatedAt: typeof now === 'function' ? now() : Date.now(),
  }
}

/**
 * Minimal service facade around {@link listSessionFiles}; there is no archive
 * to reconcile anymore.
 * @param {{getSession: Function, getWorkingDirectory: Function, getSessionQuery?: Function, getSessionPersistence?: Function, now?: () => number, logger?: any}} options
 */
export function createSessionFilesService(options) {
  return {
    list: (sessionId) => listSessionFiles({
      sessionId,
      getSession: options.getSession,
      getWorkingDirectory: options.getWorkingDirectory,
      getSessionQuery: options.getSessionQuery,
      getSessionPersistence: options.getSessionPersistence,
      now: options.now,
      logger: options.logger,
    }),
  }
}

/**
 * Build the HTTP handler registered for {@link API_PATH}.
 * @param {{service?: ReturnType<typeof createSessionFilesService>, getSession?: Function, getWorkingDirectory?: Function, getSessionQuery?: Function, getSessionPersistence?: Function, now?: () => number, isReady?: () => boolean, logger?: {warn?: Function, error?: Function}}} options
 */
export function createSessionFilesHandler(options) {
  const logger = options.logger
  const isReady = options.isReady ?? (() => true)
  const service = options.service ?? createSessionFilesService(options)
  const logFailure = (error) => {
    if (error instanceof SessionFilesError) return
    try {
      if (typeof logger?.warn === 'function') logger.warn('session-files API request failed', error)
      else if (typeof logger?.error === 'function') logger.error('session-files API request failed', error)
    } catch {
      /* logging must not change the response */
    }
  }
  const rejection = (res, error) => {
    if (error instanceof SessionFilesError) {
      sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
      return
    }
    logFailure(error)
    sendJson(res, 500, { ok: false, error: { code: 'internal', message: 'Session files could not complete the request' } })
  }

  return async function sessionFilesApi(req, res, peer) {
    try {
      if (peer?.principal?.kind !== 'owner') {
        sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'Only an authenticated owner may read session files' } })
        return
      }
      if (!isReady()) {
        sendJson(res, 503, { ok: false, error: { code: 'not-ready', message: 'Session files is still starting or has stopped' } })
        return
      }
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      let url
      try {
        url = new URL(req.url ?? API_PATH, 'http://localhost')
      } catch {
        throw new SessionFilesError('invalid-request', 'Invalid request URL')
      }
      const sessionId = url.searchParams.get('sessionId')
      if (!isValidSessionId(sessionId)) {
        throw new SessionFilesError('invalid-session', 'A valid sessionId query parameter is required')
      }
      const data = await service.list(sessionId)
      sendJson(res, 200, { ok: true, ...data })
    } catch (error) {
      rejection(res, error)
    }
  }
}
