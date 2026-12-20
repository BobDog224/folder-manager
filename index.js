/**
 * Session files Host half. Each conversation gets its own real folder directly
 * under its workspace, and that folder becomes the conversation's working
 * directory, so everything it produces is written there. The browser half only
 * lists the final files declared through `present`.
 */
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { API_PATH, createSessionFilesHandler, createSessionFilesService } from './src/api.js'
import { isValidSessionId, resolveConversationFolder } from './src/session-folder.js'

/** Cordis plugin name. */
export const name = 'session-files'

/** Services required for the route, live Sessions, and working-directory moves. */
export const inject = ['webServer', 'sessions', 'workingDirectory']

/**
 * Create the conversation folder when needed and return its absolute path.
 * @param {any} session - Session or agent.session.
 * @param {string | undefined} currentCwd - current working directory when known.
 * @param {{warn?: Function}} logger
 */
async function ensureConversationFolder(session, currentCwd, logger) {
  if (session === null || session === undefined || session.header === null || session.header === undefined) return undefined
  if (!isValidSessionId(session.id) || Number(session.header.delegationDepth) > 0) return undefined
  const folder = resolveConversationFolder(session.header.cwd, currentCwd, session.id, session.header.createdAt)
  if (folder === undefined) return undefined
  try {
    await mkdir(folder, { recursive: true })
    return folder
  } catch (error) {
    try { logger?.warn?.('session-files: could not create the conversation folder', error) } catch { /* ignore */ }
    return undefined
  }
}

/**
 * Register the Session folder lifecycle and the final-deliverables API.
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

  // Create the folder as soon as a new root conversation exists. The working
  // directory itself is switched in agent/created, before the first turn runs.
  ctx.on('session/created', (session) => {
    void ensureConversationFolder(session, undefined, logger)
  })

  // Every root Agent (fresh or resumed) works inside its own conversation
  // folder. A resumed Agent already in its folder keeps it (set is a no-op).
  ctx.on('agent/created', async ({ agent, signal }) => {
    try {
      const session = agent.session
      let currentCwd
      try { currentCwd = ctx.workingDirectory.get(session) } catch { currentCwd = undefined }
      const folder = await ensureConversationFolder(session, currentCwd, logger)
      if (folder === undefined) return
      if (typeof currentCwd === 'string' && path.resolve(currentCwd).toLowerCase() === path.resolve(folder).toLowerCase()) return
      await ctx.workingDirectory.set(agent, folder, signal)
    } catch (error) {
      // A folder problem must not prevent the conversation from being created.
      try { logger?.warn?.('session-files: could not assign the conversation working folder', error) } catch { /* ignore */ }
    }
  })

  // Existing conversations get their own (initially empty) folders too. No
  // existing workspace files are moved: they stay exactly where the user put
  // them. A conversation switched into its folder on its next resume.
  void (async () => {
    try {
      const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
      let records
      if (query && typeof query.listSessions === 'function') {
        try { records = await query.listSessions() } catch (error) {
          try { logger?.warn?.('session-files: could not list Sessions for folder setup', error) } catch { /* ignore */ }
        }
      }
      if (Array.isArray(records)) {
        for (const record of records) {
          const header = record && record.header
          if (!header || !isValidSessionId(header.id) || Number(header.delegationDepth) > 0) continue
          let live
          try { live = ctx.sessions.get(header.id) } catch { live = undefined }
          let currentCwd
          if (live !== undefined) {
            try { currentCwd = ctx.workingDirectory.get(live) } catch { currentCwd = undefined }
          }
          const folder = resolveConversationFolder(header.cwd, currentCwd, header.id, header.createdAt)
          if (folder !== undefined) await mkdir(folder, { recursive: true }).catch(() => undefined)
          // A live Agent is moved on its next resume/restart; the current
          // active conversation is never interrupted mid-turn.
        }
      } else {
        for (const session of ctx.sessions.list()) {
          let currentCwd
          try { currentCwd = ctx.workingDirectory.get(session) } catch { currentCwd = undefined }
          await ensureConversationFolder(session, currentCwd, logger)
        }
      }
    } catch (error) {
      try { logger?.warn?.('session-files: could not prepare conversation folders', error) } catch { /* ignore */ }
    }
  })()
}
