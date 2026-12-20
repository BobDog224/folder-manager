/**
 * Session files browser half: a right-sidebar tab listing the final
 * deliverables of the current conversation, and a compact header entry that
 * opens it. Files are archived by the Host from `present` declarations.
 */
window.__ModuleLoader__.load({
  id: '@local/session-files',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const NS = 'sessionFiles'
    const API_PATH = '/session-files/api'
    const KIND = 'session-files'
    const TYPE_ID = '@local/session-files'
    const READ_INTERVAL_MS = 2500

    const zh = {
      title: '会话文件',
      guide: '每个对话产生的文件都归档在专属会话文件夹；侧边栏只列出最终交付物。',
      trigger: '会话文件',
      refresh: '刷新会话文件',
      loading: '正在读取会话文件…',
      heading: '最终交付物',
      subtitle: '只列出本对话通过 present 声明的最终交付物；其他产出和过程文件保存在会话文件夹，不在这里列出。',
      folderLabel: '会话文件夹',
      openFolder: '浏览文件夹',
      folderHint: '本对话产生的全部文件都会归档到这里；下方只列出最终交付物。',
      folderHintCount: '已归档本对话产生的 {count} 个文件；下方只列出最终交付物。',
      emptyTitle: '还没有最终交付物',
      emptyDesc: '把文件声明为最终交付物后会列在这里；会话产生的其他文件仍会保存在上面的会话文件夹。',
      note: '点击文件可在右侧面板中打开；归档副本位于会话文件夹的 files 目录。',
      count: '{count} 个',
      countAria: '最终交付物 {count} 个',
      openFile: '打开 {name}',
      openFileHint: '打开归档副本',
      error: '无法读取会话文件。',
      errorSession: '当前对话的工作目录尚不可用，暂时无法管理会话文件。',
      errorRefresh: '刷新失败；显示的是上次读取的结果。',
      warningPartial: '有 {count} 项文件未能读取或归档；列表可能不完整。',
      retry: '重试',
    }

    const en = {
      title: 'Session files',
      guide: "Every file a conversation produces is archived in its own folder; the right sidebar lists only final deliverables.",
      trigger: 'Session files',
      refresh: 'Refresh session files',
      loading: 'Reading session files…',
      heading: 'Final deliverables',
      subtitle: 'Only final deliverables declared with present are listed here; other outputs and work files stay in the session folder.',
      folderLabel: 'Session folder',
      openFolder: 'Browse folder',
      folderHint: 'Every file this conversation produces is archived here; only final deliverables are listed below.',
      folderHintCount: 'Archived {count} file(s) produced by this conversation; only final deliverables are listed below.',
      emptyTitle: 'No final deliverables yet',
      emptyDesc: 'Once a file is declared as a final deliverable it is listed here; other files the conversation produces still stay in the session folder above.',
      note: 'Click a file to open its archived copy in the right panel. Copies live under the files directory of the session folder.',
      count: '{count}',
      countAria: 'Final deliverables: {count}',
      openFile: 'Open {name}',
      openFileHint: 'Open archived copy',
      error: 'Session files could not be loaded.',
      errorSession: 'This conversation has no available workspace directory yet, so its files cannot be managed.',
      errorRefresh: 'Refresh failed; showing the last loaded results.',
      warningPartial: '{count} file(s) could not be read or archived; the list may be incomplete.',
      retry: 'Retry',
    }

    const CSS = [
      '.dshsf-trigger{display:inline-flex;align-items:center;gap:5px;flex:none;height:28px;padding:0 8px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;transition:background-color .12s ease,border-color .12s ease,color .12s ease;}',
      '.dshsf-trigger:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
      '.dshsf-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}',
      '.dshsf-trigger svg{flex:none;}',
      '.dshsf-pane{display:flex;flex-direction:column;gap:14px;box-sizing:border-box;width:100%;height:100%;min-width:0;overflow-y:auto;padding:14px 16px 24px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;}',
      '.dshsf-pane *,.dshsf-pane *::before,.dshsf-pane *::after{box-sizing:border-box;}',
      '.dshsf-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;min-width:0;}',
      '.dshsf-head-copy{display:flex;flex-direction:column;gap:3px;min-width:0;}',
      '.dshsf-title{margin:0;font-size:15px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dshsf-sub{margin:0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);}',
      '.dshsf-icon-button{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background-color .12s ease,border-color .12s ease,color .12s ease;}',
      '.dshsf-icon-button:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
      '.dshsf-icon-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}',
      '.dshsf-icon-button:disabled{opacity:.45;cursor:default;}',
      '.dshsf-folder{display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);}',
      '.dshsf-folder-top{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;min-width:0;}',
      '.dshsf-folder-mark{display:inline-flex;align-items:center;justify-content:center;flex:none;width:26px;height:26px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);}',
      '.dshsf-folder-copy{display:flex;flex-direction:column;gap:1px;flex:1;min-width:0;}',
      '.dshsf-folder-label{margin:0;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dshsf-folder-path{margin:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;user-select:text;}',
      '.dshsf-small-button{display:inline-flex;align-items:center;justify-content:center;flex:none;min-height:26px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;transition:border-color .12s ease,background-color .12s ease;}',
      '.dshsf-small-button:hover:not(:disabled){border-color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);}',
      '.dshsf-small-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}',
      '.dshsf-folder-hint{margin:0;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);}',
      '.dshsf-section{display:flex;flex-direction:column;gap:9px;min-width:0;}',
      '.dshsf-section-head{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0;}',
      '.dshsf-section-title{margin:0;font-size:13px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dshsf-count-pill{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:20px;padding:0 7px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums;line-height:1;}',
      '.dshsf-list{display:flex;flex-direction:column;gap:7px;margin:0;padding:0;list-style:none;min-width:0;}',
      '.dshsf-list-item{min-width:0;}',
      '.dshsf-row{display:flex;align-items:flex-start;gap:9px;width:100%;min-width:0;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;transition:border-color .12s ease,background-color .12s ease;}',
      '.dshsf-row:hover{border-color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);}',
      '.dshsf-row:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}',
      '.dshsf-file-badge{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:9px;font-weight:700;letter-spacing:.02em;line-height:1;overflow:hidden;}',
      '.dshsf-row-main{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;}',
      '.dshsf-file-name{display:block;margin:0;font-size:12.5px;line-height:1.45;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;}',
      '.dshsf-row-desc{display:block;margin:0;font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;}',
      '.dshsf-row-meta{display:block;margin:1px 0 0;font-size:10.5px;line-height:1.45;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dshsf-empty{display:flex;flex-direction:column;gap:3px;padding:13px 14px;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);}',
      '.dshsf-empty-title{margin:0;font-size:12.5px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dshsf-empty-desc{margin:0;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);}',
      '.dshsf-note{margin:0;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary);}',
      '.dshsf-state{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:12px 0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);}',
      '.dshsf-state[data-error="true"]{color:var(--dsw-alias-label-primary);}',
      '.dshsf-inline-error{margin:0;padding:8px 10px;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:8px;background:var(--dsw-alias-bg-layer-2);font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-primary);}',
      '.dshsf-button{display:inline-flex;align-items:center;justify-content:center;min-height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;}',
      '.dshsf-button:hover{border-color:var(--dsw-alias-label-secondary);}',
      '.dshsf-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}',
    ].join('\n')

    /* ---------- helpers ---------- */

    function insertStyles() {
      const style = document.createElement('style')
      style.setAttribute('data-dsh-session-files', '')
      style.textContent = CSS
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    function makeError(code, message) {
      const error = new Error(message || code || 'Request failed')
      error.code = code
      return error
    }

    async function loadSessionFiles(sessionId) {
      let response
      try {
        response = await fetch(API_PATH + '?sessionId=' + encodeURIComponent(sessionId), {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        })
      } catch (error) {
        throw makeError('network', error instanceof Error ? error.message : 'Network request failed')
      }
      let data = null
      try { data = await response.json() } catch { data = null }
      if (!response.ok || data === null || data.ok !== true) {
        throw makeError(data && data.error && data.error.code ? data.error.code : 'http-' + response.status,
          data && data.error && data.error.message ? data.error.message : 'Request failed')
      }
      if (!Array.isArray(data.items) || data.folder === null || typeof data.folder !== 'object'
        || typeof data.folder.absolutePath !== 'string' || typeof data.folder.relativePath !== 'string') {
        throw makeError('invalid-response', 'Unexpected session files response')
      }
      return data
    }

    const defaultApi = { load: loadSessionFiles }

    function errorText(error, t) {
      const code = error && error.code
      if (code === 'session-not-found' || code === 'no-workspace' || code === 'invalid-session') return t('errorSession')
      return t('error')
    }

    function translatorOf(props) {
      if (props && typeof props.t === 'function') return props.t
      return (key, vars) => {
        let value = Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key
        if (vars) {
          for (const [name, replacement] of Object.entries(vars)) value = value.replaceAll('{' + name + '}', String(replacement))
        }
        return value
      }
    }

    function formatSize(bytes) {
      if (!Number.isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return bytes + ' B'
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB'
      if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
      return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB'
    }

    function formatTime(milliseconds) {
      if (!Number.isFinite(milliseconds) || milliseconds <= 0) return ''
      try {
        return new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
          .format(new Date(milliseconds))
      } catch {
        return ''
      }
    }

    function extensionOf(name) {
      const value = String(name)
      const dot = value.lastIndexOf('.')
      if (dot <= 0 || dot === value.length - 1) return 'FILE'
      const extension = value.slice(dot + 1).replace(/[^A-Za-z0-9]/g, '').toUpperCase()
      return extension.length >= 1 && extension.length <= 4 ? extension : 'FILE'
    }

    function encodeAddressSegment(segment) {
      return encodeURIComponent(segment).replace(/%3A/gi, ':')
    }

    /** Build a session-scoped DSH file address for one archived copy. */
    function sessionFileAddress(sessionId, relativePath) {
      const normalized = String(relativePath).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      return 'dsh-resource://file/session/' + encodeURIComponent(sessionId) + '/'
        + normalized.split('/').map(encodeAddressSegment).join('/')
    }

    /* ---------- hooks ---------- */

    function useSessionFiles(api, sessionId, intervalMs = READ_INTERVAL_MS) {
      const [state, setState] = useState({ status: 'loading', data: null, error: null })
      const [generation, setGeneration] = useState(0)
      const load = api && typeof api.load === 'function' ? api.load : defaultApi.load

      useEffect(() => {
        let cancelled = false
        let timer = null
        const tick = async () => {
          try {
            const data = await load(sessionId)
            if (!cancelled) setState({ status: 'ready', data, error: null })
          } catch (error) {
            if (!cancelled) {
              setState((previous) => ({
                status: previous.data === null ? 'error' : 'ready',
                data: previous.data,
                error,
              }))
            }
          } finally {
            if (!cancelled && intervalMs > 0) timer = window.setTimeout(() => { void tick() }, intervalMs)
          }
        }
        void tick()
        return () => {
          cancelled = true
          if (timer !== null) window.clearTimeout(timer)
        }
      }, [load, sessionId, intervalMs, generation])

      return {
        ...state,
        reload: () => { setGeneration((value) => value + 1) },
      }
    }

    /* ---------- icons ---------- */

    function ArchiveGlyph(props) {
      const size = props && Number.isFinite(props.size) ? props.size : 16
      return h('svg', {
        viewBox: '0 0 20 20', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M2.7 6.4c0-.9.7-1.6 1.6-1.6h3.6l1.4 1.7h6.4c.9 0 1.6.7 1.6 1.6v6.5c0 .9-.7 1.6-1.6 1.6H4.3c-.9 0-1.6-.7-1.6-1.6V6.4Z' }),
        h('path', { d: 'm7.2 11.2 1.7 1.7 3.4-3.5' }))
    }

    function RefreshGlyph(props) {
      const size = props && Number.isFinite(props.size) ? props.size : 15
      return h('svg', {
        viewBox: '0 0 20 20', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M16.2 10a6.2 6.2 0 1 1-1.8-4.4' }),
        h('path', { d: 'M16.4 3.5v3.4h-3.4' }))
    }

    /* ---------- components ---------- */

    function HeaderTrigger(props) {
      const t = translatorOf(props)
      return h('button', {
        type: 'button',
        className: 'dshsf-trigger',
        title: t('trigger'),
        'aria-label': t('trigger'),
        'data-session-files-trigger': '',
        onClick: () => { props.openSidebar() },
      },
        h(ArchiveGlyph, { size: 16 }),
        h('span', { className: 'dshsf-trigger-label' }, t('trigger')))
    }

    function FileRow(props) {
      const t = props.t
      const item = props.item
      const meta = []
      const size = formatSize(item.size)
      if (size !== '') meta.push(size)
      const time = formatTime(item.presentedAt)
      if (time !== '') meta.push(time)
      if (typeof item.originalRelative === 'string' && item.originalRelative !== '') meta.push(item.originalRelative)
      const rowLabel = [
        t('openFile', { name: item.name }),
        typeof item.description === 'string' && item.description !== '' ? item.description : '',
        meta.length > 0 ? meta.join(', ') : '',
      ].filter(Boolean).join(' — ')
      return h('li', { className: 'dshsf-list-item' },
        h('button', {
          type: 'button',
          className: 'dshsf-row',
          title: item.archivePath,
          'aria-label': rowLabel,
          onClick: () => { props.onOpen(item) },
        },
          h('span', { className: 'dshsf-file-badge', 'aria-hidden': 'true' }, extensionOf(item.name)),
          h('span', { className: 'dshsf-row-main' },
            h('span', { className: 'dshsf-file-name' }, item.name),
            typeof item.description === 'string' && item.description !== ''
              ? h('span', { className: 'dshsf-row-desc' }, item.description)
              : null,
            meta.length > 0 ? h('span', { className: 'dshsf-row-meta' }, meta.join(' · ')) : null)))
    }

    function SessionFilesTab(props) {
      const t = translatorOf(props)
      const sessionId = props.sessionId
      const { status, data, error, reload } = useSessionFiles(props.api, sessionId, READ_INTERVAL_MS)
      const titleId = 'dshsf-title-' + sessionId
      const deliverablesId = 'dshsf-deliverables-' + sessionId

      if (data === null) {
        return h('div', { className: 'dshsf-pane', 'data-session-files-pane': '' },
          h('header', { className: 'dshsf-head' },
            h('div', { className: 'dshsf-head-copy' },
              h('h2', { id: titleId, className: 'dshsf-title' }, t('title')),
              h('p', { className: 'dshsf-sub' }, t('subtitle')))),
          status === 'error'
            ? h('div', { className: 'dshsf-state', 'data-error': 'true', role: 'alert' },
              h('span', null, errorText(error, t)),
              h('button', { type: 'button', className: 'dshsf-button', onClick: reload }, t('retry')))
            : h('div', { className: 'dshsf-state', role: 'status' }, t('loading')))
      }

      const items = data.items
      const folder = data.folder
      const warnings = Array.isArray(data.warnings) ? data.warnings : []
      const archiveCount = Number.isFinite(data.archiveCount) ? data.archiveCount : null
      return h('div', { className: 'dshsf-pane', 'data-session-files-pane': '' },
        h('header', { className: 'dshsf-head' },
          h('div', { className: 'dshsf-head-copy' },
            h('h2', { id: titleId, className: 'dshsf-title' }, t('title')),
            h('p', { className: 'dshsf-sub' }, t('subtitle'))),
          h('button', {
            type: 'button', className: 'dshsf-icon-button', title: t('refresh'), 'aria-label': t('refresh'),
            onClick: reload,
          }, h(RefreshGlyph))),
        error !== null && error !== undefined
          ? h('p', { className: 'dshsf-inline-error', role: 'status' }, t('errorRefresh'))
          : null,
        warnings.length > 0
          ? h('p', { className: 'dshsf-inline-error', role: 'status' }, t('warningPartial', { count: warnings.length }))
          : null,
        h('section', { className: 'dshsf-folder', 'aria-label': t('folderLabel') },
          h('div', { className: 'dshsf-folder-top' },
            h('span', { className: 'dshsf-folder-mark', 'aria-hidden': 'true' }, h(ArchiveGlyph, { size: 16 })),
            h('div', { className: 'dshsf-folder-copy' },
              h('span', { className: 'dshsf-folder-label' }, t('folderLabel')),
              h('code', { className: 'dshsf-folder-path', title: folder.absolutePath }, folder.relativePath)),
            h('button', {
              type: 'button', className: 'dshsf-small-button', title: folder.absolutePath,
              onClick: () => { props.openFolder(folder.absolutePath) },
            }, t('openFolder'))),
          h('p', { className: 'dshsf-folder-hint' },
            archiveCount !== null && archiveCount > 0 ? t('folderHintCount', { count: archiveCount }) : t('folderHint'))),
        h('section', { className: 'dshsf-section', 'aria-labelledby': deliverablesId },
          h('div', { className: 'dshsf-section-head' },
            h('h3', { id: deliverablesId, className: 'dshsf-section-title' }, t('heading')),
            h('span', {
              className: 'dshsf-count-pill',
              'aria-label': t('countAria', { count: items.length }),
            }, items.length)),
          items.length === 0
            ? h('div', { className: 'dshsf-empty' },
              h('p', { className: 'dshsf-empty-title' }, t('emptyTitle')),
              h('p', { className: 'dshsf-empty-desc' }, t('emptyDesc')))
            : h('ul', { className: 'dshsf-list' }, items.map((item) => h(FileRow, {
              key: item.key,
              t: t,
              item: item,
              onOpen: (entry) => { props.openFile(sessionFileAddress(sessionId, entry.archiveRelative)) },
            }))),
          h('p', { className: 'dshsf-note' }, t('note'))))
    }

    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-files: dictionaries')
        ctx.effect(() => insertStyles(), 'session-files: styles')

        const openFile = (address) => {
          try { ctx.sidebarRight.openResource(address) } catch (error) { console.error('session-files: could not open archived file', error) }
        }
        const openFolder = (absolutePath) => {
          try { ctx.sidebarRight.openTab('files', { params: { path: absolutePath } }) } catch (error) { console.error('session-files: could not open the session folder', error) }
        }
        const openSidebar = () => {
          try {
            ctx.sidebarRight.openTab(KIND)
          } catch (error) {
            console.error('session-files: could not open the session files tab', error)
          }
        }

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: KIND,
          priority: 'extension',
          title: () => t('title'),
          guide: [{
            id: 'open',
            order: 50,
            title: () => t('title'),
            description: () => t('guide'),
            icon: ArchiveGlyph,
          }],
        }), 'session-files: sidebar tab type')

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'session-files',
          order: 20,
          label: () => t('title'),
          locale: NS,
          inject: () => ({ api: defaultApi, openSidebar: openSidebar }),
        }, HeaderTrigger))

        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TYPE_ID,
          locale: NS,
          inject: () => ({ api: defaultApi, openFile: openFile, openFolder: openFolder }),
        }, SessionFilesTab))
      },
    }
  },
})
