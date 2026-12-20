/**
 * Session files Host half: serves the owner-only list API that reconciles each
 * Session's delivery archive from its committed `deliverables/presented`
 * events. The browser half renders the right-sidebar list.
 */
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { API_PATH, createSessionFilesHandler, createSessionFilesService } from './src/api.js'
import { ARCHIVE_DIR, SESSION_FILES_DIR, isValidSessionId } from './src/archive.js'

/** Cordis plugin name. */
export const name = 'session-files'

/** Services required for the route, live Sessions, and workspace resolution. */
export const inject = ['webServer', 'sessions', 'workingDirectory']

function ensureConversationFolder(session, logger, getWorkingDirectory) {
  if (session === null || session === undefined || session.header === null || session.header === undefined) return
  if (!isValidSessionId(session.id)) return
  if (Number(session.header.delegationDepth) > 0) return
  let cwd = session.header.cwd
  try {
    const current = typeof getWorkingDirectory === 'function' ? getWorkingDirectory(session) : undefined
    if (typeof current === 'string' && current.trim() !== '') cwd = current
  } catch { /* fall back to the header directory */ }
  if (typeof cwd !== 'string' || cwd.trim() === '') return
  const folder = path.join(path.resolve(cwd), ARCHIVE_DIR, SESSION_FILES_DIR, session.id)
  void mkdir(folder, { recursive: true }).catch((error) => {
    try { logger?.warn?.('session-files: could not create the Session folder', error) } catch { /* ignore */ }
  })
}

/**
 * Register the Session files API. Archive reconciliation is pull-driven: the
 * header button and sidebar tab poll it, so reopening an old Session or
 * enabling the plugin later still picks up its existing `present` deliveries.
 * New conversations also get their (initially empty) folder as soon as they
 * are created, so every conversation has a dedicated place for its files.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 */
export function apply(ctx) {
  const logger = ctx.logger ?? console
  let closed = false
  ctx.effect(() => () => { closed = true }, 'session-files: lifecycle')

  const service = createSessionFilesService({
    getSession: (sessionId) => ctx.sessions.get(sessionId),
    getWorkingDirectory: (session) => ctx.workingDirectory.get(session),
    getSessionPersistence: () => (typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : undefined),
    getSessionQuery: () => (typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined),
    logger,
  })
  const handler = createSessionFilesHandler({
    service,
    logger,
    isReady: () => !closed,
  })
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: API_PATH,
    auth: 'required',
    handler,
  }), `session-files: API ${API_PATH}`)

  // Archive on every completed turn and on each `present`: the folder receives
  // all files the Session (and its subagents) produced, not just deliveries.
  ctx.on('session/event', (session, event) => {
    if (event !== null && event !== undefined && (event.type === 'deliverables/presented' || event.type === 'turn/end')) {
      void service.archiveLive(session)
    }
  })
  const getWorkingDirectory = (session) => ctx.workingDirectory.get(session)
  ctx.on('session/created', (session) => { ensureConversationFolder(session, logger, getWorkingDirectory) })
  try {
    for (const session of ctx.sessions.list()) ensureConversationFolder(session, logger, getWorkingDirectory)
  } catch (error) {
    try { logger.warn?.('session-files: could not inspect live Sessions', error) } catch { /* ignore */ }
  }

  // Older conversations are organized once in the background, so switching to
  // them shows their archived final deliverables without first opening the tab.
  void service.backfillAll().then((summary) => {
    if (summary.failed > 0 || summary.warnings.length > 0) {
      try { logger.warn?.('session-files: backfill completed with warnings', summary) } catch { /* ignore */ }
    }
  }).catch((error) => {
    try { logger.warn?.('session-files: backfill failed', error) } catch { /* ignore */ }
  })
}
