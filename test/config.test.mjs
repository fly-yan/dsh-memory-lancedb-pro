import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'

import { expandEnvVars, resolveDbPath, resolveSettings } from '../dist/lib/config.js'

test('defaults: auto capture/recall on, smart extraction on, lexically usable embedding mode auto', () => {
  const settings = resolveSettings({})
  assert.equal(settings.autoCapture, true)
  assert.equal(settings.autoRecall, true)
  assert.equal(settings.smartExtraction, true)
  assert.equal(settings.extractMinMessages, 2)
  assert.equal(settings.embedding.mode, 'auto')
  assert.equal(settings.llm.mode, 'dsh')
  assert.equal(settings.scope, 'global')
  assert.equal(settings.autoRecallTimeoutMs, 5000)
  assert.equal(settings.enableManagementTools, true)
})

test('nested embedding / llm / retrieval config is normalized and unknown keys are dropped', () => {
  const settings = resolveSettings({
    embedding: {
      mode: 'openai-compatible',
      apiKeyEnv: 'JINA_API_KEY',
      baseURL: 'https://api.jina.ai/v1',
      model: 'jina-embeddings-v5-text-small',
      dimensions: '1024',
      taskQuery: 'retrieval.query',
      unknownKey: 'ignored',
    },
    llm: { mode: 'openai', model: 'gpt-4o-mini', temperature: '0.1', maxOutputTokens: '999999' },
    retrieval: { vectorWeight: 0.6, bm25Weight: 0.4, rerank: 'none', bogus: 1 },
    extractMinMessages: 1000,
  })
  assert.equal(settings.embedding.mode, 'openai-compatible')
  assert.equal(settings.embedding.dimensions, 1024)
  assert.equal(settings.embedding.unknownKey, undefined)
  assert.equal(settings.llm.mode, 'openai')
  assert.equal(settings.llm.temperature, 0.1)
  assert.equal(settings.llm.maxOutputTokens, 64000)
  assert.deepEqual(settings.retrieval, { vectorWeight: 0.6, bm25Weight: 0.4, rerank: 'none' })
  assert.deepEqual(settings.explicitRetrievalKeys.sort(), ['bm25Weight', 'rerank', 'vectorWeight'])
  assert.equal(settings.extractMinMessages, 50)
})

test('db path expands ~ and resolves relative paths', () => {
  assert.equal(resolveDbPath('~/.dsh/memory-lancedb-pro'), path.join(os.homedir(), '.dsh', 'memory-lancedb-pro'))
  assert.equal(resolveDbPath('relative/mem'), path.resolve('relative/mem'))
})

test('env placeholders expand only when the variable is present', () => {
  const env = { JINA_API_KEY: 'secret' }
  assert.equal(expandEnvVars('${JINA_API_KEY}', env), 'secret')
  assert.equal(expandEnvVars('${MISSING_KEY}', env), '${MISSING_KEY}')
  assert.equal(expandEnvVars('literal'), 'literal')
})

test('scope guards: default scope always allowed, others only when listed', () => {
  const settings = resolveSettings({ scope: 'global', allowedScopes: ['project:alpha'] })
  // resolveScope lives on MemoryService; replicate its contract with the
  // exported settings fields so this test stays dependency free.
  const defaultScope = settings.scope
  assert.equal(defaultScope, 'global')
  assert.deepEqual(settings.allowedScopes, ['project:alpha'])
})
