import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  EMBEDDING_PRESETS,
  DEFAULT_GENERIC_EMBEDDING_MODEL,
  applyEmbeddingPreset,
  getEmbeddingPreset,
  isKnownEmbeddingProvider,
  listEmbeddingPresets,
} from '../dist/lib/embedding-presets.js'
import { resolveSettings } from '../dist/lib/config.js'
import { validateConfigPatch } from '../dist/lib/settings-bridge.js'
import { MemoryService } from '../dist/lib/service.js'

const silentLog = { info() {}, warn() {}, debug() {} }

test('domestic embedding presets are all well-formed and listed in priority order', () => {
  const presets = listEmbeddingPresets()
  const ids = presets.map((preset) => preset.id)
  for (const expected of ['dashscope', 'siliconflow', 'zhipu', 'ark', 'hunyuan', 'modelscope', 'ollama', 'xinference']) {
    assert.ok(ids.includes(expected), `preset ${expected} exists`)
  }
  assert.equal(new Set(ids).size, ids.length)
  // 国产 first: DashScope, SiliconFlow, Zhipu come before local runtimes.
  assert.ok(ids.indexOf('dashscope') < ids.indexOf('ollama'))
  assert.ok(ids.indexOf('siliconflow') < ids.indexOf('ollama'))
  for (const preset of presets) {
    assert.ok(preset.baseURL.startsWith(preset.local ? 'http://' : 'https://'), `${preset.id} baseURL protocol`)
    assert.ok(preset.model.length > 0)
    assert.ok(Number.isInteger(preset.dimensions) && preset.dimensions > 0)
    assert.equal(typeof preset.needsKey, 'boolean')
    if (!preset.local) assert.ok(preset.apiKeyEnv.length > 0, `${preset.id} cloud preset has apiKeyEnv`)
    if (preset.local) assert.equal(preset.apiKeyEnv, '')
  }
  assert.ok(isKnownEmbeddingProvider('dashscope'))
  assert.ok(isKnownEmbeddingProvider('auto'))
  assert.ok(isKnownEmbeddingProvider('openai-compatible'))
  assert.equal(isKnownEmbeddingProvider('does-not-exist'), false)
})

test('applyEmbeddingPreset fills provider defaults and lets explicit user fields win', () => {
  // DashScope preset: auto baseURL/model/dims/env, and dimensions is requested from the API.
  const ds = applyEmbeddingPreset({ provider: 'dashscope', mode: 'auto', baseURL: '', model: '', dimensions: 0, requestDimensions: 0, apiKeyEnv: '' })
  assert.equal(ds.preset.id, 'dashscope')
  assert.equal(ds.embedding.baseURL, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  assert.equal(ds.embedding.model, 'text-embedding-v4')
  assert.equal(ds.embedding.dimensions, 1024)
  assert.equal(ds.embedding.requestDimensions, 1024)
  assert.equal(ds.embedding.apiKeyEnv, 'DASHSCOPE_API_KEY')

  // Explicit overrides: model/baseURL/dimensions/apiKeyEnv all win; requestDimensions follows dimensions for dimension-capable providers.
  const override = applyEmbeddingPreset({ provider: 'dashscope', mode: 'auto', baseURL: 'https://ws1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-text-embedding', dimensions: 2560, requestDimensions: 0, apiKeyEnv: 'CUSTOM_KEY' })
  assert.equal(override.embedding.baseURL, 'https://ws1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')
  assert.equal(override.embedding.model, 'qwen3.7-text-embedding')
  assert.equal(override.embedding.dimensions, 2560)
  assert.equal(override.embedding.requestDimensions, 2560)
  assert.equal(override.embedding.apiKeyEnv, 'CUSTOM_KEY')

  // Zhipu embedding-3 has configurable dims (default 2048) — preset chooses 1024 and requests it.
  const zp = applyEmbeddingPreset({ provider: 'zhipu', mode: 'auto', baseURL: '', model: '', dimensions: 0, requestDimensions: 0, apiKeyEnv: '' })
  assert.equal(zp.embedding.baseURL, 'https://open.bigmodel.cn/api/paas/v4')
  assert.equal(zp.embedding.model, 'embedding-3')
  assert.equal(zp.embedding.dimensions, 1024)
  assert.equal(zp.embedding.requestDimensions, 1024)

  // SiliconFlow fixed-dim model: no dimensions request field is added.
  const sf = applyEmbeddingPreset({ provider: 'siliconflow', mode: 'auto', baseURL: '', model: '', dimensions: 0, requestDimensions: 0, apiKeyEnv: '' })
  assert.equal(sf.embedding.model, 'BAAI/bge-m3')
  assert.equal(sf.embedding.dimensions, 1024)
  assert.equal(sf.embedding.requestDimensions, 0)

  // Local runtime: no key env, no key needed.
  const ol = applyEmbeddingPreset({ provider: 'ollama', mode: 'auto', baseURL: '', model: '', dimensions: 0, requestDimensions: 0, apiKeyEnv: '' })
  assert.equal(ol.preset.needsKey, false)
  assert.equal(ol.embedding.baseURL, 'http://127.0.0.1:11434/v1')
  assert.equal(ol.embedding.dimensions, 1024)
  assert.equal(ol.embedding.apiKeyEnv, '')

  // Generic / unknown provider falls back to the generic default model and has no preset.
  const generic = applyEmbeddingPreset({ provider: 'auto', mode: 'auto', baseURL: 'https://example.test/v1', model: '', dimensions: 0, requestDimensions: 0, apiKeyEnv: '' })
  assert.equal(generic.preset, null)
  assert.equal(generic.embedding.model, DEFAULT_GENERIC_EMBEDDING_MODEL)
  assert.equal(generic.embedding.baseURL, 'https://example.test/v1')
  assert.equal(getEmbeddingPreset('nope'), null)

  // Mutable inputs are not modified.
  const original = { provider: 'dashscope', model: '' }
  applyEmbeddingPreset(original)
  assert.equal(original.model, '')
  assert.ok(EMBEDDING_PRESETS.length >= 8)
})

test('normalizeEmbedding keeps provider lowercase and no longer shadows presets with a default model', () => {
  const defaults = resolveSettings({})
  assert.equal(defaults.embedding.provider, 'auto')
  assert.equal(defaults.embedding.model, '')
  const settings = resolveSettings({ embedding: { provider: 'DashScope' } })
  assert.equal(settings.embedding.provider, 'dashscope')
  assert.equal(settings.embedding.model, '')
})

test('config patch validation accepts embedding.provider and rejects no longer allowed fields elsewhere', () => {
  const ok = validateConfigPatch({ embedding: { provider: 'dashscope', apiKeyEnv: 'DASHSCOPE_API_KEY' } })
  assert.equal(ok.ok, true)
  const ok2 = validateConfigPatch({ embedding: { provider: 'siliconflow' } })
  assert.equal(ok2.ok, true)
  assert.equal(validateConfigPatch({ embedding: { provider: 42 } }).ok, false)
})

test('MemoryService with a domestic preset and a key builds a real openai-compatible embedder with the preset model and dims', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-preset-'))
  const settings = resolveSettings({
    dbPath: dir,
    embedding: { provider: 'dashscope', apiKey: 'sk-test-key', mode: 'auto' },
    smartExtraction: false, autoCapture: false, autoRecall: false, noisePrototypes: false,
  })
  const service = new MemoryService({ ctx: {}, settings, log: silentLog })
  try {
    await service.init()
    assert.equal(service.embeddingKind, 'openai-compatible')
    assert.equal(service.embeddingProvider, 'dashscope')
    assert.equal(service.embeddingModel, 'text-embedding-v4')
    assert.equal(service.vectorDim, 1024)
    assert.equal(service.settings.embedding.requestDimensions, 0, 'resolved settings keep the raw user config; requestDimensions is filled at init')

    const stats = await service.stats()
    assert.equal(stats.embedding, 'openai-compatible')
    assert.equal(stats.embeddingModel, 'text-embedding-v4')
    assert.equal(stats.embeddingProvider, 'dashscope')
    assert.equal(stats.vectorDim, 1024)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a keyless remote preset falls back to the local hash embedder (auto mode) with a warning; local presets need no key', async () => {
  const previous = process.env.DASHSCOPE_API_KEY
  delete process.env.DASHSCOPE_API_KEY
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-preset-nokey-'))
  const warnings = []
  const log = { info() {}, warn: (...args) => warnings.push(args.join(' ')), debug() {} }
  const service = new MemoryService({
    ctx: {},
    settings: resolveSettings({
      dbPath: dir,
      embedding: { provider: 'dashscope', mode: 'auto' },
      smartExtraction: false, autoCapture: false, autoRecall: false, noisePrototypes: false,
    }),
    log,
  })
  try {
    await service.init()
    assert.equal(service.embeddingKind, 'local-hash')
    assert.equal(service.embeddingProvider, 'local-hash')
    assert.equal(service.vectorDim, 512)
    assert.ok(warnings.some((line) => /dashscope/.test(line) && /no API key/.test(line)))

    // Keyless local runtime preset stays remote (no key required).
    const dir2 = mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-preset-ollama-'))
    const localService = new MemoryService({
      ctx: {},
      settings: resolveSettings({
        dbPath: dir2,
        embedding: { provider: 'ollama', mode: 'auto' },
        smartExtraction: false, autoCapture: false, autoRecall: false, noisePrototypes: false,
      }),
      log: silentLog,
    })
    try {
      await localService.init()
      assert.equal(localService.embeddingKind, 'openai-compatible')
      assert.equal(localService.embeddingProvider, 'ollama')
      assert.equal(localService.embeddingModel, 'bge-m3')
      assert.equal(localService.vectorDim, 1024)
    } finally {
      await localService.close()
      rmSync(dir2, { recursive: true, force: true })
    }
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
    if (previous !== undefined) process.env.DASHSCOPE_API_KEY = previous
  }
})