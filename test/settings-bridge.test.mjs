import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { resolveSettings } from '../dist/lib/config.js'
import {
  validateConfigPatch,
  mergeConfig,
  buildSettingsRoutes,
  describeSettings,
} from '../dist/lib/settings-bridge.js'

const silentLog = { info() {}, warn() {}, debug() {} }

function fakeRes() {
  const state = { status: 0, body: null }
  return {
    state,
    writeHead(status) { state.status = status },
    end(payload) { state.body = payload ? JSON.parse(payload) : null },
  }
}

function fakeReq({ method = 'POST', body = undefined, headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  const payload = Buffer.from(body === undefined ? '' : JSON.stringify(body))
  return {
    method,
    headers: { host: '127.0.0.1:7105', origin: 'http://127.0.0.1:7105', ...headers },
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() {
      if (payload.length > 0) yield payload
    },
  }
}

// A class-style admit(): it reads `this`, so an unbound call throws. This
// mirrors DSH's Connection service and catches a regression to the bug where
// the settings page showed "host admission check failed".
function makeConnection() {
  return {
    state: 'ok',
    admit(_request) {
      if (this.state !== 'ok') throw new Error('admit called with a wrong this')
      return { peer: { id: 'peer' } }
    },
  }
}

function fakeCtx({ writableEditor = true, connection = makeConnection() } = {}) {
  const editor = writableEditor
    ? { edit: async (entry, change) => { editor.calls.push({ entry, change }); editor.pending = change(editor.current); return editor.pending } }
    : undefined
  if (editor) { editor.calls = []; editor.current = { autoCapture: true, embedding: { mode: 'auto', model: 'text-embedding-3-small' }, extra_existing: 'keep-me' } }
  return {
    editor,
    get(name) {
      if (name === 'configEditor') return editor
      if (name === 'connection') return connection
      return undefined
    },
  }
}

const fakeService = {
  store: {},
  stats: async () => ({
    dbPath: 'C:\\Users\\Admin\\.dsh\\memory-lancedb-pro',
    embedding: 'local-hash',
    embeddingModel: 'local-hash',
    vectorDim: 512,
    totalCount: 2,
    liveCount: 2,
    scopeCounts: { global: 2 },
    fts: { available: true },
    smartExtraction: true,
    commandRegistered: true,
    tierMaintenance: true,
    tierMaintenanceOnAutoRecall: false,
    lastRecall: null,
    version: '0.5.0',
  }),
}

test('validateConfigPatch accepts known fields and rejects unknown or ill-typed values', () => {
  assert.deepEqual(validateConfigPatch({ autoCapture: false, embedding: { mode: 'openai-compatible', dimensions: 1024 } }), { ok: true })
  assert.equal(validateConfigPatch({ bogusField: 1 }).ok, false)
  assert.match(validateConfigPatch({ nope: 1 }).error, /unknown config field: nope/)
  assert.equal(validateConfigPatch({ embedding: { unknownKey: 'x' } }).ok, false)
  assert.match(validateConfigPatch({ embedding: { mode: 'bad' } }).error, /must be one of/)
  assert.match(validateConfigPatch({ autoCapture: 'yes' }).error, /must be true or false/)
  assert.match(validateConfigPatch({ extractMinMessages: 1.5 }).error, /non-negative integer/)
  assert.equal(validateConfigPatch({ allowedScopes: ['project:a'] }).ok, true)
  assert.equal(validateConfigPatch({ allowedScopes: ['project:a', 2] }).ok, false)
  assert.equal(validateConfigPatch({ embedding: { apiKey: '' } }).ok, true)
  assert.equal(validateConfigPatch('not-an-object').ok, false)
})

test('mergeConfig merges nested objects, replaces arrays and keeps unrelated keys; empty secret is ignored', () => {
  const current = {
    autoCapture: true,
    extra_existing: 'keep-me',
    embedding: { mode: 'auto', model: 'old-model' },
    retrieval: { rerank: 'lightweight', vectorWeight: 0.3 },
    llm: { mode: 'dsh', apiKey: 'keep-secret' },
  }
  const merged = mergeConfig(current, {
    autoCapture: false,
    embedding: { mode: 'openai-compatible', apiKey: '' },
    retrieval: { rerank: 'cross-encoder' },
    allowedScopes: ['project:a', 'global'],
    llm: { apiKey: '' },
  })
  assert.equal(merged.autoCapture, false)
  assert.equal(merged.extra_existing, 'keep-me')
  assert.equal(merged.embedding.mode, 'openai-compatible')
  assert.equal(merged.embedding.model, 'old-model', 'unspecified nested keys survive')
  assert.equal(merged.llm.apiKey, 'keep-secret', 'empty secret leaves the stored secret untouched')
  assert.equal(merged.retrieval.rerank, 'cross-encoder')
  assert.equal(merged.retrieval.vectorWeight, 0.3)
  assert.deepEqual(merged.allowedScopes, ['project:a', 'global'])
  // original object is not mutated
  assert.equal(current.autoCapture, true)
})

test('describeSettings redacts secrets and carries runtime status', async () => {
  const settings = resolveSettings({ embedding: { mode: 'auto', apiKey: 'sk-secret' }, llm: { mode: 'dsh' } })
  const value = await describeSettings({ service: fakeService, settings, writable: true, writableReason: '' })
  assert.equal(value.writable, true)
  assert.equal(value.config.embedding.apiKey, '')
  assert.equal(value.config.embedding.apiKeySet, true)
  assert.ok(value.status)
  assert.equal(value.status.embedding, 'local-hash')
  assert.equal(value.status.liveCount, 2)
  assert.equal(value.config.autoCapture, true)
})

test('routes: describe returns ok for an authenticated POST; save validates, merges via configEditor.edit and reports failure reasons', async () => {
  const ctx = fakeCtx()
  const settings = resolveSettings({ embedding: { mode: 'auto', apiKey: 'sk-secret' } })
  const entry = { id: 'dsh-memory-lancedb-pro' }
  const routes = buildSettingsRoutes({ ctx, service: fakeService, settings, entry, log: silentLog })
  assert.equal(routes.length, 2)
  assert.equal(routes[0].path, '/api/memory-lancedb-pro-settings/describe')
  assert.equal(routes[1].path, '/api/memory-lancedb-pro-settings/save')

  // describe
  let res = fakeRes()
  await routes[0].handler(fakeReq({ body: {} }), res)
  assert.equal(res.state.status, 200)
  assert.equal(res.state.body.ok, true)
  assert.equal(res.state.body.value.writable, true)
  assert.equal(res.state.body.value.config.embedding.apiKey, '')
  assert.equal(res.state.body.value.config.embedding.apiKeySet, true)

  // save (valid)
  res = fakeRes()
  await routes[1].handler(fakeReq({ body: { config: { autoCapture: false, embedding: { mode: 'local', dimensions: 512 } } } }), res)
  assert.equal(res.state.status, 200)
  assert.equal(res.state.body.ok, true)
  assert.equal(ctx.editor.calls.length, 1)
  assert.equal(ctx.editor.pending.autoCapture, false)
  assert.equal(ctx.editor.pending.embedding.mode, 'local')
  assert.equal(ctx.editor.pending.embedding.dimensions, 512)
  assert.equal(ctx.editor.pending.extra_existing, 'keep-me')
  assert.equal(ctx.editor.pending.embedding.model, 'text-embedding-3-small')

  // save (invalid field) -> 400, editor not called again
  res = fakeRes()
  await routes[1].handler(fakeReq({ body: { config: { nope: true } } }), res)
  assert.equal(res.state.status, 400)
  assert.equal(res.state.body.ok, false)
  assert.match(res.state.body.error, /unknown config field/)
  assert.equal(ctx.editor.calls.length, 1)

  // malformed JSON body
  res = fakeRes()
  const rawReq = fakeReq({ headers: { 'content-type': 'application/json' } })
  rawReq[Symbol.asyncIterator] = async function* () { yield Buffer.from('{not json') }
  await routes[1].handler(rawReq, res)
  assert.equal(res.state.status, 400)
  assert.equal(res.state.body.ok, false)

  // save failure from editor is surfaced
  ctx.editor.edit = async () => { throw new Error('rejected by higher layer') }
  res = fakeRes()
  await routes[1].handler(fakeReq({ body: { config: { autoCapture: true } } }), res)
  assert.equal(res.state.status, 500)
  assert.equal(res.state.body.ok, false)
  assert.equal(res.state.body.code, 'save-failed')
  assert.match(res.state.body.error, /rejected by higher layer/)
})

test('routes: guard rejects wrong method, cross-site and mismatched origin; no editor means describe is read-only', async () => {
  const ctx = fakeCtx()
  const settings = resolveSettings({})
  const entry = { id: 'dsh-memory-lancedb-pro' }
  const routes = buildSettingsRoutes({ ctx, service: fakeService, settings, entry, log: silentLog })

  let res = fakeRes()
  await routes[0].handler(fakeReq({ method: 'GET' }), res)
  assert.equal(res.state.status, 405)

  res = fakeRes()
  await routes[0].handler(fakeReq({ headers: { 'sec-fetch-site': 'cross-site' } }), res)
  assert.equal(res.state.status, 403)

  res = fakeRes()
  await routes[0].handler(fakeReq({ headers: { origin: 'http://evil.example' } }), res)
  assert.equal(res.state.status, 403)

  res = fakeRes()
  await routes[0].handler(fakeReq({ remoteAddress: '10.0.0.5' }), res)
  assert.equal(res.state.status, 403)

  // connection rejection
  const rejecting = buildSettingsRoutes({
    ctx: fakeCtx({ connection: { admit: () => ({ rejection: 401 }) } }),
    service: fakeService, settings, entry, log: silentLog,
  })
  res = fakeRes()
  await rejecting[0].handler(fakeReq({ body: {} }), res)
  assert.equal(res.state.status, 401)

  // no configEditor -> read-only describe, save returns 409
  const readonly = buildSettingsRoutes({ ctx: fakeCtx({ writableEditor: false }), service: fakeService, settings, entry, log: silentLog })
  res = fakeRes()
  await readonly[0].handler(fakeReq({ body: {} }), res)
  assert.equal(res.state.status, 200)
  assert.equal(res.state.body.value.writable, false)
  res = fakeRes()
  await readonly[1].handler(fakeReq({ body: { config: { autoCapture: false } } }), res)
  assert.equal(res.state.status, 409)
})

test('client module registers the sidebar entry, main page and plugins.bundle.config slot for dsh-memory-lancedb-pro', async () => {
  const clientPath = fileURLToPath(new URL('../dist/client.js', import.meta.url))
  const source = readFileSync(clientPath, 'utf8')
  assert.ok(source.includes("id: 'dsh-memory-lancedb-pro'"))
  assert.match(source, /id:\s*['"]memory-lancedb-pro['"]/)
  assert.ok(source.includes('长期记忆'))

  // Load the real client module under a fake module loader and exercise its apply().
  let loaded = null
  globalThis.window = {
    __ModuleLoader__: {
      load(definition) { loaded = definition },
    },
  }
  await import(`../dist/client.js?t=${Date.now()}`)
  assert.ok(loaded, 'module loader received the definition')
  assert.equal(loaded.id, 'dsh-memory-lancedb-pro')
  const fakeReact = {
    createElement: (...args) => ({ type: args[0], props: args[1] || {}, children: args.slice(2) }),
    useState: (v) => [v, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useCallback: (fn) => fn,
  }
  const plugin = loaded.factory((name) => {
    if (name === 'react') return fakeReact
    throw new Error(`unexpected require: ${name}`)
  })
  assert.ok(plugin && typeof plugin.apply === 'function')
  assert.deepEqual(plugin.inject, ['slots'])

  const registrations = []
  const ctx = {
    slots: {
      inject(slotName, callback) {
        const disposer = callback()
        registrations.push({ slotName, disposer })
        return disposer
      },
      register(options, component) {
        registrations.push({ register: options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  const reg = registrations.filter((r) => r.register).map((r) => r.register)
  assert.ok(reg.some((r) => r.name === 'sidebar.panellist' && r.id === 'memory-lancedb-pro'))
  assert.ok(reg.some((r) => r.name === 'main' && r.key === 'memory-lancedb-pro'))
  assert.ok(reg.some((r) => r.name === 'plugins.bundle.config' && r.key === 'dsh-memory-lancedb-pro'))
  const sidebar = reg.find((r) => r.name === 'sidebar.panellist')
  assert.equal(sidebar.label(), '长期记忆')

  delete globalThis.window
})

test('index.apply registers the bridge routes via ctx.inject(webServer) and the describe/save handlers work over a fake HTTP pair', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { apply } = await import('../dist/index.js')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-ui-apply-'))
  const routes = []
  const injectCalls = []
  const editor = {
    calls: [],
    current: { autoCapture: true },
    edit: async (entry, change) => { editor.calls.push({ entry, change }); return change(editor.current) },
  }
  const ctx = {
    fiber: { entry: { id: 'dsh-memory-lancedb-pro' } },
    logger: { info() {}, warn() {}, debug() {} },
    tools: { register() { return () => {} } },
    on() { return () => {} },
    get(name) {
      if (name === 'webServer') return { register(route) { routes.push(route); return () => {} } }
      if (name === 'configEditor') return editor
      if (name === 'connection') return makeConnection()
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'ark', model: 'deepseek-v4.1-flash' }) }
      return undefined
    },
    inject(deps, callback) {
      injectCalls.push(deps)
      const sctx = {
        get: (name) => ctx.get(name),
        effect(factory) { const dispose = factory(); return () => { if (typeof dispose === 'function') dispose() } },
      }
      callback(sctx)
      return () => {}
    },
  }
  let dispose
  try {
    dispose = apply(ctx, {
      dbPath: dir, embedding: { mode: 'local' }, smartExtraction: false, autoCapture: false, autoRecall: false,
    })
    assert.equal(routes.length, 2, 'both bridge routes registered')
    assert.ok(
      injectCalls.some((deps) => deps.includes('connection.authentication')),
      'bridge injects connection.authentication so connection.admit() may read the nested service',
    )
    assert.deepEqual(routes.map((r) => r.path), ['/api/memory-lancedb-pro-settings/describe', '/api/memory-lancedb-pro-settings/save'])
    assert.ok(routes.every((r) => r.kind === 'exact' && typeof r.handler === 'function'))

    // Give the warm-up init a moment, then call describe over the registered route.
    await new Promise((resolve) => setTimeout(resolve, 50))
    let res = fakeRes()
    await routes[0].handler(fakeReq({ body: {} }), res)
    assert.equal(res.state.status, 200, `describe route should answer 200, got ${JSON.stringify(res.state)}`)
    assert.equal(res.state.body.ok, true)
    assert.equal(res.state.body.value.writable, true)
    assert.equal(res.state.body.value.status.embedding, 'local-hash')

    res = fakeRes()
    await routes[1].handler(fakeReq({ body: { config: { autoCapture: false } } }), res)
    assert.equal(res.state.status, 200)
    assert.equal(editor.calls.length, 1)

    dispose()
    dispose = undefined
  } finally {
    try { if (dispose) dispose() } catch {}
    await new Promise((resolve) => setTimeout(resolve, 30))
    rmSync(dir, { recursive: true, force: true })
  }
})
