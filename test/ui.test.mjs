import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const ALLOWED_TOKENS = [
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-brand-primary',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-idle-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-specific-sidebar-fill',
]

function flatten(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, output)
  } else if (value !== null && value !== undefined && value !== false && value !== true) {
    output.push(value)
  }
  return output
}

function createReact() {
  const hooks = { states: [], effects: [], pending: [], index: 0 }
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: flatten(children) }
    },
    useState(initial) {
      const index = hooks.index++
      if (!(index in hooks.states)) {
        hooks.states[index] = typeof initial === 'function' ? initial() : initial
      }
      return [hooks.states[index], (next) => {
        const value = typeof next === 'function' ? next(hooks.states[index]) : next
        if (!Object.is(value, hooks.states[index])) {
          hooks.states[index] = value
          hooks.dirty = true
        }
      }]
    },
    useEffect(fn, deps) {
      const index = hooks.index++
      const previous = hooks.effects[index]
      const changed = previous === undefined || deps === undefined
        || deps.some((dep, at) => !Object.is(dep, previous.deps ? previous.deps[at] : undefined))
      if (changed) hooks.pending.push({ index, fn, deps })
    },
  }
  return { React, hooks }
}

function createHarness(api) {
  const { React, hooks } = createReact()
  let definition
  const timers = new Map()
  let nextTimer = 1
  const errors = []
  const dictionaries = {}
  const registrations = []
  const tabTypes = []
  const styles = []
  const sidebarCalls = []
  const sidebarState = { expanded: false, active: undefined }
  const sidebarRight = {
    openResource(address, options) { sidebarCalls.push(['openResource', address, options]) },
    openTab(kind, options) { sidebarCalls.push(['openTab', kind, options]) },
    active() { return sidebarState.active },
    isExpanded() { return sidebarState.expanded },
    toggleExpanded() { sidebarState.expanded = !sidebarState.expanded; sidebarCalls.push(['toggleExpanded', sidebarState.expanded]) },
  }
  const windowObject = {
    __ModuleLoader__: { load(value) { definition = value } },
    setTimeout(fn, delay) { const id = nextTimer++; timers.set(id, { fn, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
  }
  const sandbox = {
    window: windowObject,
    console: { error: (...args) => errors.push(args), warn() {}, log() {} },
    document: undefined,
    fetch: (...args) => globalThis.fetch(...args),
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  const plugin = definition.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module: ${name}`)
  })
  const ctx = {
    locale: {
      register(namespace, value) { dictionaries[namespace] = value; return () => {} },
      bind(namespace) {
        return (key, vars) => {
          let value = dictionaries[namespace] && dictionaries[namespace].zh[key]
          if (typeof value !== 'string') value = key
          if (vars) for (const [name, replacement] of Object.entries(vars)) value = value.replaceAll('{' + name + '}', String(replacement))
          return value
        }
      },
    },
    slots: {
      inject(name, callback) { callback(); return () => {} },
      register(options, component) { registrations.push({ options, component }); return () => {} },
    },
    sidebarRightTabs: {
      register(value) { tabTypes.push(value); return () => {} },
    },
    sidebarRight,
    effect(fn) { fn() },
    get() { return undefined },
  }
  sandbox.document = {
    createElement() { return { setAttribute() {}, textContent: '', remove() {} } },
    head: { appendChild(element) { styles.push(element) } },
  }
  plugin.apply(ctx)
  const t = (key, vars) => {
    let value = dictionaries.sessionFiles.zh[key]
    if (typeof value !== 'string') value = key
    if (vars) for (const [name, replacement] of Object.entries(vars)) value = value.replaceAll('{' + name + '}', String(replacement))
    return value
  }
  const registration = (name) => registrations.find((entry) => entry.options.name === name)
  const componentProps = (name, extra = {}) => {
    const entry = registration(name)
    assert.ok(entry, `${name} registered`)
    const injected = entry.options.inject()
    return { ...injected, ...(api === undefined ? {} : { api }), ...extra }
  }

  function build(node) {
    if (node === null || node === undefined || node === false) return null
    if (Array.isArray(node)) return node.map(build).filter(Boolean)
    if (typeof node === 'string' || typeof node === 'number') return { type: '#text', text: String(node) }
    if (node.type === '#text') return node
    if (typeof node.type === 'function') return build(node.type(node.props))
    return {
      type: node.type,
      props: node.props,
      children: flatten(node.children).map(build).filter(Boolean),
    }
  }

  let tree = null
  let currentElement = null
  function render() {
    hooks.index = 0
    hooks.pending = []
    tree = build(currentElement)
    for (const pending of hooks.pending) {
      const previous = hooks.effects[pending.index]
      if (previous && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = pending.fn()
      hooks.effects[pending.index] = { deps: pending.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
    }
    hooks.dirty = false
  }

  async function settle() {
    for (let index = 0; index < 20; index++) {
      if (hooks.dirty) render()
      await Promise.resolve()
      await new Promise((resolve) => setImmediate(resolve))
    }
    if (hooks.dirty) render()
    return tree
  }

  function mount(element) {
    currentElement = element
    hooks.dirty = true
    render()
  }

  function rerender() {
    if (hooks.dirty) render()
  }

  function unmount() {
    for (const effect of [...hooks.effects].reverse()) {
      if (effect && typeof effect.cleanup === 'function') effect.cleanup()
    }
  }

  return {
    t,
    dictionaries,
    registrations,
    tabTypes,
    styles,
    sidebarCalls,
    sidebarState,
    errors,
    timers,
    registration,
    componentProps,
    mount,
    settle,
    rerender,
    unmount,
    get tree() { return tree },
  }
}

function allNodes(node, output = []) {
  if (node === null || node === undefined) return output
  output.push(node)
  if (node.children) for (const child of node.children) allNodes(child, output)
  return output
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (node.type === '#text') return node.text
  return (node.children || []).map(textOf).join('')
}

function byAria(tree, label) {
  return allNodes(tree).find((node) => node.type === 'button' && node.props && node.props['aria-label'] === label)
}

function buttonByText(tree, text) {
  const normalized = text.replace(/\s+/g, '')
  return allNodes(tree).find((node) => node.type === 'button' && textOf(node).replace(/\s+/g, '') === normalized)
}

function fileRow(tree, name) {
  return allNodes(tree).find((node) => node.type === 'button' && node.props
    && node.props.className === 'dshsf-row' && typeof node.props['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('打开 ' + name))
}

function click(node) {
  assert.ok(node, 'button exists')
  node.props.onClick()
}

function sampleData(items, warnings = [], archiveCount = items.length) {
  return {
    ok: true,
    sessionId: 'session-abc',
    workspaceRoot: 'D:\\Codes\\draft',
    folder: {
      absolutePath: 'D:\\Codes\\draft\\.dsh\\session-files\\session-abc',
      relativePath: '.dsh/session-files/session-abc',
    },
    updatedAt: 1000,
    items,
    archiveCount,
    warnings,
  }
}

const reportItem = {
  key: 'd:\\codes\\draft\\output\\报告.docx',
  name: '报告.docx',
  description: '最终报告',
  originalPath: 'D:\\Codes\\draft\\output\\报告.docx',
  originalRelative: 'output/报告.docx',
  archivePath: 'D:\\Codes\\draft\\.dsh\\session-files\\session-abc\\files\\output\\报告.docx',
  archiveRelative: '.dsh/session-files/session-abc/files/output/报告.docx',
  size: 2048,
  mtimeMs: 5000,
  presentedAt: 1766200000000,
  turn: 2,
  seq: 10,
  index: 0,
}
const sheetItem = {
  key: 'd:\\codes\\draft\\output\\数据.xlsx',
  name: '数据.xlsx',
  originalPath: 'D:\\Codes\\draft\\output\\数据.xlsx',
  originalRelative: 'output/数据.xlsx',
  archivePath: 'D:\\Codes\\draft\\.dsh\\session-files\\session-abc\\files\\output\\数据.xlsx',
  archiveRelative: '.dsh/session-files/session-abc/files/output/数据.xlsx',
  size: 1024 * 30,
  mtimeMs: 5000,
  presentedAt: 1766190000000,
  turn: 1,
  seq: 5,
  index: 1,
}

test('the client registers the sidebar tab, guide entry, header entry, locale, and token-only styles', () => {
  const harness = createHarness()
  assert.equal(harness.tabTypes.length, 1)
  const tab = harness.tabTypes[0]
  assert.equal(tab.id, '@local/session-files')
  assert.equal(tab.kind, 'session-files')
  assert.equal(tab.priority, 'extension')
  assert.equal(tab.title(), '会话文件')
  assert.equal(tab.guide.length, 1)
  assert.equal(tab.guide[0].title(), '会话文件')
  assert.equal(typeof tab.guide[0].icon, 'function')

  const header = harness.registration('conversation.session.header.utilities')
  assert.ok(header)
  assert.equal(header.options.id, 'session-files')
  assert.equal(header.options.order, 20)
  assert.equal(header.options.label(), '会话文件')
  const headerInjected = header.options.inject()
  assert.equal(typeof headerInjected.api.load, 'function')
  assert.equal(typeof headerInjected.openSidebar, 'function')

  const body = harness.registration('sidebar.right.pane.tab')
  assert.ok(body)
  assert.equal(body.options.key, '@local/session-files')
  const bodyInjected = body.options.inject()
  assert.equal(typeof bodyInjected.api.load, 'function')
  assert.equal(typeof bodyInjected.openFile, 'function')
  assert.equal(typeof bodyInjected.openFolder, 'function')

  const dictionaries = harness.dictionaries.sessionFiles
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
  assert.equal(dictionaries.zh.title, '会话文件')
  assert.equal(dictionaries.en.title, 'Session files')
  const keys = new Set()
  for (const match of source.matchAll(/\bt\('([A-Za-z0-9]+)'/g)) keys.add(match[1])
  assert.ok(keys.size > 15)
  for (const key of keys) {
    assert.equal(typeof dictionaries.zh[key], 'string', `zh missing ${key}`)
    assert.equal(typeof dictionaries.en[key], 'string', `en missing ${key}`)
  }

  assert.equal(harness.styles.length, 1)
  const css = harness.styles[0].textContent
  const tokens = [...new Set([...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((match) => match[1]))].sort()
  for (const token of tokens) assert.ok(ALLOWED_TOKENS.includes(token), `unexpected token ${token}`)
  assert.ok(tokens.includes('--dsw-alias-label-primary'))
  assert.equal(/#[0-9a-f]{3,8}\b|\brgba?\(/i.test(css), false)
})

test('the header trigger opens the session files sidebar tab', async () => {
  const harness = createHarness()
  const entry = harness.registration('conversation.session.header.utilities')
  const props = harness.componentProps('conversation.session.header.utilities', { sessionId: 'session-abc', t: harness.t })
  harness.mount({ type: entry.component, props, children: [] })
  let tree = await harness.settle()
  const trigger = allNodes(tree).find((node) => node.type === 'button' && node.props['data-session-files-trigger'] === '')
  assert.ok(trigger)
  assert.equal(trigger.props['aria-label'], '会话文件')
  assert.equal(textOf(trigger), '会话文件')
  click(trigger)
  assert.deepEqual(harness.sidebarCalls.at(-1), ['openTab', 'session-files', undefined])
  harness.sidebarState.expanded = true
  harness.sidebarState.active = { kind: 'session-files' }
  click(trigger)
  assert.deepEqual(harness.sidebarCalls.at(-1), ['openTab', 'session-files', undefined])
  harness.unmount()
})

test('the sidebar tab lists only final deliverables, opens archived copies, and browses the session folder', async () => {
  const api = { load: async () => sampleData([reportItem, sheetItem], [], 5) }
  const harness = createHarness(api)
  const props = harness.componentProps('sidebar.right.pane.tab', { sessionId: 'session-abc', t: harness.t })
  harness.mount({ type: harness.registration('sidebar.right.pane.tab').component, props, children: [] })
  const tree = await harness.settle()
  const text = textOf(tree)
  assert.match(text, /会话文件/)
  assert.match(text, /最终交付物/)
  assert.match(text, /报告\.docx/)
  assert.match(text, /最终报告/)
  assert.match(text, /数据\.xlsx/)
  const countPill = allNodes(tree).find((node) => node.props && node.props.className === 'dshsf-count-pill')
  assert.equal(countPill.props['aria-label'], '最终交付物 2 个')
  assert.equal(textOf(countPill), '2')
  assert.match(text, /\.dsh\/session-files\/session-abc/)
  assert.match(text, /已归档本对话产生的 5 个文件；下方只列出最终交付物/)
  assert.equal(allNodes(tree).filter((node) => node.type === 'button' && node.props?.className === 'dshsf-row').length, 2)
  assert.doesNotMatch(text, /还没有最终交付物/)

  const reportButton = fileRow(tree, '报告.docx')
  assert.ok(reportButton)
  click(reportButton)
  const expectedPath = '.dsh/session-files/session-abc/files/output/报告.docx'
    .split('/').map((part) => encodeURIComponent(part)).join('/')
  assert.deepEqual(harness.sidebarCalls.at(-1), ['openResource', 'dsh-resource://file/session/session-abc/' + expectedPath, undefined])

  click(buttonByText(tree, '浏览文件夹'))
  const folderCall = harness.sidebarCalls.at(-1)
  assert.equal(folderCall[0], 'openTab')
  assert.equal(folderCall[1], 'files')
  assert.equal(folderCall[2].params.path, 'D:\\Codes\\draft\\.dsh\\session-files\\session-abc')

  click(byAria(tree, '刷新会话文件'))
  await harness.settle()
  assert.ok(fileRow(harness.tree, '报告.docx'))
  harness.unmount()
})

test('the tab shows the empty state with the session folder, and errors can be retried', async () => {
  let calls = 0
  let fail = false
  const api = {
    load: async () => {
      calls++
      if (fail) throw Object.assign(new Error('not found'), { code: 'session-not-found' })
      return sampleData([])
    },
  }
  const harness = createHarness(api)
  const props = harness.componentProps('sidebar.right.pane.tab', { sessionId: 'session-abc', t: harness.t })
  harness.mount({ type: harness.registration('sidebar.right.pane.tab').component, props, children: [] })
  let tree = await harness.settle()
  assert.match(textOf(tree), /还没有最终交付物/)
  assert.match(textOf(tree), /\.dsh\/session-files\/session-abc/)
  assert.equal(allNodes(tree).filter((node) => node.type === 'button' && /^打开 /.test(node.props['aria-label'] || '')).length, 0)
  harness.unmount()

  fail = true
  const failingHarness = createHarness(api)
  const failingProps = failingHarness.componentProps('sidebar.right.pane.tab', { sessionId: 'session-abc', t: failingHarness.t })
  failingHarness.mount({ type: failingHarness.registration('sidebar.right.pane.tab').component, props: failingProps, children: [] })
  tree = await failingHarness.settle()
  assert.match(textOf(tree), /当前对话的工作目录尚不可用/)
  assert.ok(buttonByText(tree, '重试'))
  fail = false
  click(buttonByText(tree, '重试'))
  tree = await failingHarness.settle()
  assert.match(textOf(tree), /还没有最终交付物/)
  assert.ok(calls >= 3)
  failingHarness.unmount()
})

test('a refresh failure keeps the previously loaded deliverables visible', async () => {
  let calls = 0
  const api = {
    load: async () => {
      calls++
      if (calls === 1) return sampleData([reportItem])
      throw Object.assign(new Error('offline'), { code: 'network' })
    },
  }
  const harness = createHarness(api)
  const props = harness.componentProps('sidebar.right.pane.tab', { sessionId: 'session-abc', t: harness.t })
  harness.mount({ type: harness.registration('sidebar.right.pane.tab').component, props, children: [] })
  let tree = await harness.settle()
  assert.ok(fileRow(tree, '报告.docx'))
  click(byAria(tree, '刷新会话文件'))
  tree = await harness.settle()
  assert.ok(fileRow(tree, '报告.docx'))
  assert.match(textOf(tree), /刷新失败/)
  harness.unmount()
})

test('partial archive failures surface as an inline warning while valid items stay visible', async () => {
  const api = { load: async () => sampleData([reportItem], ['session-files: could not archive missing.txt']) }
  const harness = createHarness(api)
  const props = harness.componentProps('sidebar.right.pane.tab', { sessionId: 'session-abc', t: harness.t })
  harness.mount({ type: harness.registration('sidebar.right.pane.tab').component, props, children: [] })
  const tree = await harness.settle()
  assert.ok(fileRow(tree, '报告.docx'))
  assert.match(textOf(tree), /有 1 项文件未能读取或归档/)
  const reportButton = fileRow(tree, '报告.docx')
  assert.match(reportButton.props['aria-label'], /最终报告/)
  assert.match(reportButton.props['aria-label'], /2\.0 KB/)
  harness.unmount()
})
