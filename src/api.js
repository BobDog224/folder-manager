/**
 * Owner-only JSON API for the Session files panel. The handler is mounted on
 * the existing DSH Web server so the browser uses its authenticated origin.
 */
import path from 'node:path'
import { readdir } from 'node:fs/promises'
import {
  ARCHIVE_DIR,
  ArchiveError,
  MANIFEST_VERSION,
  SESSION_FILES_DIR,
  extractPresentedFiles,
  extractProducedFiles,
  isValidSessionId,
  readSessionManifest,
  syncSessionArchive,
} from './archive.js'

/** Route path registered on the Host web server. */
export const API_PATH = '/session-files/api'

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

/** Map each root Session id to its direct subagent children from a record list. */
function buildChildMap(records) {
  const children = new Map()
  for (const record of Array.isArray(records) ? records : []) {
    const header = record && record.header
    if (!header || !isValidSessionId(header.id) || Number(header.delegationDepth) <= 0) continue
    if (!isValidSessionId(header.parentSession)) continue
    const list = children.get(header.parentSession) ?? []
    list.push(header.id)
    children.set(header.parentSession, list)
  }
  return children
}

/** All descendants of one root Session, breadth-first in record order. */
function descendantsOf(children, rootId) {
  const result = []
  const seen = new Set([rootId])
  const queue = [...(children.get(rootId) ?? [])]
  while (queue.length > 0) {
    const id = queue.shift()
    if (seen.has(id)) continue
    seen.add(id)
    result.push(id)
    queue.push(...(children.get(id) ?? []))
  }
  return result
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
  return []
}

/** Count every archived file under the Session's files/ directory. */
async function countArchivedFiles(sessionDir) {
  let total = 0
  const stack = [path.join(sessionDir, 'files')]
  while (stack.length > 0) {
    const directory = stack.pop()
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory()) stack.push(path.join(directory, entry.name))
      else if (entry.isFile()) total++
    }
  }
  return total
}

/**
 * Collect produced files from the root Session and all of its subagent
 * Sessions. Produced files define what fills the Session folder; only the
 * root's `presented` declarations become final deliverables.
 */
async function collectProducedFiles({
  rootEvents, rootId, workspaceRoot, getSession, query, records, logger, warnings,
}) {
  const byKey = new Map()
  for (const item of extractProducedFiles(rootEvents, workspaceRoot)) byKey.set(item.key, item)
  if (!query || typeof query.listSessions !== 'function' || typeof query.readSession !== 'function') {
    return [...byKey.values()]
  }
  let allRecords = records
  if (allRecords === undefined) {
    try {
      allRecords = await query.listSessions()
    } catch (error) {
      warnings.push('Subagent Sessions could not be listed; some produced files may be missing.')
      try { logger?.warn?.('session-files: could not list subagent Sessions for produced files', error) } catch { /* ignore */ }
      return [...byKey.values()]
    }
  }
  const children = buildChildMap(allRecords)
  for (const childId of descendantsOf(children, rootId)) {
    try {
      let childLive
      try { childLive = typeof getSession === 'function' ? getSession(childId) : undefined } catch { childLive = undefined }
      const childEvents = await readOwnEvents(childId, childLive, query)
      for (const item of extractProducedFiles(childEvents, workspaceRoot)) {
        if (!byKey.has(item.key)) byKey.set(item.key, item)
      }
    } catch (error) {
      warnings.push(`Subagent Session ${childId} could not be read; some produced files may be missing.`)
      try { logger?.warn?.('session-files: could not read a subagent Session for produced files', error) } catch { /* ignore */ }
    }
  }
  return [...byKey.values()]
}

/**
 * Read the Session log and reconcile its folder. A live Session is read from
 * its committed event log (plus its subagent logs); a stored Session that is
 * not live reads its manifest, if any. Returns only final deliverables in
 * `items`; `archiveCount` counts every file in the folder.
 */
export async function listSessionFiles({
  sessionId, getSession, getWorkingDirectory, getSessionPersistence, getSessionQuery, now, logger,
}) {
  if (!isValidSessionId(sessionId)) throw new ArchiveError('invalid-session', 'Invalid Session id')
  let live
  try {
    live = getSession(sessionId)
  } catch (error) {
    try { logger?.warn?.('session-files: could not look up the live Session', error) } catch { /* ignore */ }
    live = undefined
  }

  const query = typeof getSessionQuery === 'function' ? getSessionQuery() : undefined
  let workspaceRoot
  let events
  const warnings = []
  if (live !== undefined) {
    try {
      const current = typeof getWorkingDirectory === 'function' ? getWorkingDirectory(live) : undefined
      workspaceRoot = typeof current === 'string' && current.trim() !== '' ? current : live.header?.cwd
    } catch (error) {
      try { logger?.warn?.('session-files: could not resolve the Session workspace', error) } catch { /* ignore */ }
      workspaceRoot = live.header?.cwd
    }
    if (typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '') {
      try {
        const from = Number.isSafeInteger(live.inheritedEventCount) ? live.inheritedEventCount : 0
        if (typeof live.readEvents === 'function') events = await live.readEvents(from)
      } catch (error) {
        try { logger?.warn?.('session-files: could not read the Session events', error) } catch { /* ignore */ }
        warnings.push('The Session event log could not be read; showing archived entries only.')
        events = undefined
      }
    }
  }

  if ((typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') && typeof getSessionPersistence === 'function') {
    try {
      const persistence = getSessionPersistence()
      const stored = persistence && typeof persistence.stat === 'function' ? await persistence.stat(sessionId) : undefined
      if (stored && stored.header && typeof stored.header.cwd === 'string') workspaceRoot = stored.header.cwd
    } catch (error) {
      try { logger?.warn?.('session-files: could not read the stored Session header', error) } catch { /* ignore */ }
    }
  }

  if (typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') {
    throw new ArchiveError('session-not-found', 'Session workspace is unavailable', 404)
  }

  let presented
  let produced
  if (live !== undefined && events !== undefined) {
    presented = extractPresentedFiles(events, workspaceRoot)
    produced = await collectProducedFiles({
      rootEvents: events,
      rootId: sessionId,
      workspaceRoot,
      getSession,
      query,
      logger,
      warnings,
    })
  }
  const result = await syncSessionArchive({
    sessionId,
    workspaceRoot,
    presented,
    produced,
    now,
    logger,
  })
  warnings.push(...(Array.isArray(result.warnings) ? result.warnings : []))
  const items = result.items.filter((item) => item.final !== false)
  const archiveCount = await countArchivedFiles(result.folder.absolutePath)
  return {
    sessionId,
    workspaceRoot,
    folder: result.folder,
    items,
    archiveCount,
    updatedAt: result.updatedAt,
    warnings,
  }
}

/**
 * Serialize archive work per Session and expose the plugin entry points: the
 * API list, live event archiving (root or subagent event), and the one-time
 * historical backfill. Serializing prevents a poll, a subagent turn-end, and
 * a present from copying or writing the same manifest at once.
 * @param {{getSession: Function, getWorkingDirectory: Function, getSessionPersistence?: Function, getSessionQuery?: Function, now?: () => number, logger?: any}} options - collaborators.
 * @returns {{list: (sessionId: string) => Promise<any>, archiveLive: (session: any) => Promise<void>, backfillAll: () => Promise<any>}} the shared service.
 */
export function createSessionFilesService(options) {
  const queues = new Map()
  const serialize = (sessionId, task) => {
    const previous = queues.get(sessionId) ?? Promise.resolve()
    const result = previous.catch(() => {}).then(task)
    const tail = result.catch(() => {})
    queues.set(sessionId, tail)
    tail.finally(() => { if (queues.get(sessionId) === tail) queues.delete(sessionId) })
    return result
  }
  const list = (sessionId) => serialize(sessionId, () => listSessionFiles({
    sessionId,
    getSession: options.getSession,
    getWorkingDirectory: options.getWorkingDirectory,
    getSessionPersistence: options.getSessionPersistence,
    getSessionQuery: options.getSessionQuery,
    now: options.now,
    logger: options.logger,
  }))
  const archiveLive = async (session) => {
    if (session === null || session === undefined || !isValidSessionId(session.id)) return
    let rootId = session.id
    try {
      if (Number(session.header?.delegationDepth) > 0) {
        let current = session
        const seen = new Set()
        while (current?.header?.parentSession && !seen.has(current.id)) {
          seen.add(current.id)
          const parentId = current.header.parentSession
          let parent = typeof options.getSession === 'function' ? options.getSession(parentId) : undefined
          if (!parent) {
            const query = typeof options.getSessionQuery === 'function' ? options.getSessionQuery() : undefined
            if (query && typeof query.listSessions === 'function') {
              const records = await query.listSessions()
              const record = (Array.isArray(records) ? records : []).find((item) => item?.header?.id === parentId)
              if (record && record.header) parent = { id: record.header.id, header: record.header }
            }
          }
          if (!parent) break
          current = parent
        }
        if (Number(current?.header?.delegationDepth ?? 1) === 0) rootId = current.id
        else return // a subagent whose root cannot be resolved must not get its own folder
      }
    } catch (error) {
      try { options.logger?.warn?.('session-files: could not resolve the root Session for archiving', error) } catch { /* ignore */ }
      if (Number(session.header?.delegationDepth) > 0) return
    }
    await serialize(rootId, () => listSessionFiles({
      sessionId: rootId,
      getSession: options.getSession,
      getWorkingDirectory: options.getWorkingDirectory,
      getSessionPersistence: options.getSessionPersistence,
      getSessionQuery: options.getSessionQuery,
      now: options.now,
      logger: options.logger,
    })).then(() => undefined, (error) => {
      try { options.logger?.warn?.('session-files: could not archive Session output', error) } catch { /* ignore */ }
    })
  }
  /**
   * Reconcile every stored conversation once, so older Sessions get their own
   * folder without being opened first. Every root Session gets a folder, even
   * one with no recorded outputs yet; subagent Sessions are rolled into their
   * root. Non-live Sessions with a current manifest are skipped on later runs;
   * older final-only manifests are upgraded.
   */
  const backfillAll = async () => {
    const summary = { supported: false, scanned: 0, archived: 0, skipped: 0, failed: 0, warnings: [] }
    const query = typeof options.getSessionQuery === 'function' ? options.getSessionQuery() : undefined
    if (!query || typeof query.listSessions !== 'function' || typeof query.readSession !== 'function') return summary
    summary.supported = true
    let records
    try {
      records = await query.listSessions()
    } catch (error) {
      summary.failed++
      summary.warnings.push(`listing stored Sessions failed: ${String(error)}`)
      try { options.logger?.warn?.('session-files: could not list stored Sessions for backfill', error) } catch { /* ignore */ }
      return summary
    }
    const children = buildChildMap(records)
    for (const record of Array.isArray(records) ? records : []) {
      const header = record && record.header
      const id = header && header.id
      if (!isValidSessionId(id)) continue
      if (Number(header.delegationDepth) > 0) { summary.skipped++; continue }
      summary.scanned++
      try {
        let live
        try { live = options.getSession(id) } catch { live = undefined }
        let root = live === undefined ? header.cwd : undefined
        if (live !== undefined && typeof options.getWorkingDirectory === 'function') {
          try {
            const current = options.getWorkingDirectory(live)
            if (typeof current === 'string' && current.trim() !== '') root = current
          } catch { /* fall back to the header directory */ }
          if (typeof root !== 'string' || root.trim() === '') root = live.header?.cwd
        }
        if (typeof root !== 'string' || root.trim() === '') { summary.skipped++; continue }
        if (live === undefined) {
          const existing = await readSessionManifest(
            path.join(path.resolve(root), ARCHIVE_DIR, SESSION_FILES_DIR, id), id,
          )
          if (existing !== undefined && existing.version === MANIFEST_VERSION) { summary.skipped++; continue }
        }

        let rootEvents
        if (live !== undefined && typeof live.readEvents === 'function') {
          const from = Number.isSafeInteger(live.inheritedEventCount) ? live.inheritedEventCount : 0
          rootEvents = await live.readEvents(from)
        } else {
          const snapshot = await query.readSession(id)
          const inherited = Number.isSafeInteger(snapshot?.inheritedEventCount) ? snapshot.inheritedEventCount : 0
          rootEvents = Array.isArray(snapshot?.events) ? snapshot.events.slice(inherited) : []
          if (typeof root !== 'string' || root.trim() === '') root = snapshot?.session?.cwd
        }
        if (typeof root !== 'string' || root.trim() === '') { summary.skipped++; continue }

        const presented = extractPresentedFiles(rootEvents, root)
        const produced = await collectProducedFiles({
          rootEvents,
          rootId: id,
          workspaceRoot: root,
          getSession: options.getSession,
          query,
          records,
          logger: options.logger,
          warnings: summary.warnings,
        })
        const result = await serialize(id, () => syncSessionArchive({
          sessionId: id,
          workspaceRoot: root,
          presented,
          produced,
          now: options.now,
          logger: options.logger,
        }))
        if (result.items.length > 0) summary.archived++
        if (Array.isArray(result.warnings)) summary.warnings.push(...result.warnings)
      } catch (error) {
        summary.failed++
        summary.warnings.push(`archiving Session ${id} failed: ${String(error)}`)
        try { options.logger?.warn?.(`session-files: backfill failed for ${id}`, error) } catch { /* ignore */ }
      }
    }
    return summary
  }
  return { list, archiveLive, backfillAll }
}

/**
 * Build the HTTP handler registered for {@link API_PATH}.
 * @param {{
 *   service?: ReturnType<typeof createSessionFilesService>,
 *   getSession?: (id: string) => any,
 *   getWorkingDirectory?: (session: any) => string,
 *   getSessionPersistence?: () => any,
 *   getSessionQuery?: () => any,
 *   now?: () => number,
 *   isReady?: () => boolean,
 *   logger?: {warn?: Function, error?: Function},
 * }} options - handler collaborators.
 */
export function createSessionFilesHandler(options) {
  const logger = options.logger
  const isReady = options.isReady ?? (() => true)
  const service = options.service ?? createSessionFilesService(options)
  const logFailure = (error) => {
    if (error instanceof ArchiveError) return
    try {
      if (typeof logger?.warn === 'function') logger.warn('session-files API request failed', error)
      else if (typeof logger?.error === 'function') logger.error('session-files API request failed', error)
    } catch {
      /* logging must not change the response */
    }
  }
  const rejection = (res, error) => {
    if (error instanceof ArchiveError) {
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
        throw new ArchiveError('invalid-request', 'Invalid request URL')
      }
      const sessionId = url.searchParams.get('sessionId')
      if (!isValidSessionId(sessionId)) {
        throw new ArchiveError('invalid-session', 'A valid sessionId query parameter is required')
      }
      const data = await service.list(sessionId)
      sendJson(res, 200, { ok: true, ...data })
    } catch (error) {
      rejection(res, error)
    }
  }
}
