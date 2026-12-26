/**
 * Single Source of Truth for dsh-memory-lancedb-pro configuration.
 *
 * Replaces the 3-way duplicated definitions previously split across:
 *   - lib/config.js (DEFAULT_* + normalize*)
 *   - lib/settings-bridge.js (DEFAULTS + SCHEMA)
 *   - client.js (SECTIONS)
 *
 * Also fixes the live default drift where lib/config.js kept embedding.model = ''
 * (so domestic presets are not shadowed) while lib/settings-bridge.js had
 * 'text-embedding-3-small'.
 */

export type ScalarFieldType = 'string' | 'secret' | 'boolean' | 'number' | 'int' | 'string[]'

export interface FieldSpec<T = unknown> {
  readonly type: ScalarFieldType | 'enum'
  readonly default: T
  readonly values?: readonly string[]
  readonly min?: number
  readonly max?: number
  readonly ui?: {
    readonly section: string
    readonly label: string
    readonly secretOf?: 'embedding' | 'llm' | 'rerank'
  }
}

export interface ObjectSpec {
  readonly type: 'object'
  readonly fields: Record<string, FieldSpec>
}

export type SchemaNode = FieldSpec | ObjectSpec

export const CONFIG_SCHEMA = {
  dbPath: {
    type: 'string',
    default: '~/.dsh/memory-lancedb-pro',
    ui: { section: 'basic', label: '数据目录 dbPath' },
  },
  scope: {
    type: 'string',
    default: 'global',
    ui: { section: 'basic', label: '默认作用域 scope' },
  },
  scopeMode: {
    type: 'enum',
    values: ['global', 'agent'] as const,
    default: 'global' as 'global' | 'agent',
    ui: { section: 'basic', label: '作用域模式 scopeMode' },
  },
  allowedScopes: {
    type: 'string[]',
    default: [] as string[],
    ui: { section: 'basic', label: '额外允许的作用域（每行一个）' },
  },
  autoCapture: {
    type: 'boolean',
    default: true,
    ui: { section: 'basic', label: '自动捕获 autoCapture' },
  },
  autoRecall: {
    type: 'boolean',
    default: true,
    ui: { section: 'basic', label: '自动召回 autoRecall' },
  },
  smartExtraction: {
    type: 'boolean',
    default: true,
    ui: { section: 'basic', label: '智能提取 smartExtraction（用 LLM）' },
  },
  enableManagementTools: {
    type: 'boolean',
    default: true,
    ui: { section: 'basic', label: '管理工具 memory_stats/list' },
  },
  tierMaintenance: {
    type: 'boolean',
    default: true,
    ui: { section: 'basic', label: '手召后维护 tier' },
  },
  tierMaintenanceOnAutoRecall: {
    type: 'boolean',
    default: false,
    ui: { section: 'basic', label: '自动召回也更新访问计数/tier' },
  },
  noisePrototypes: {
    type: 'boolean',
    default: true,
    ui: { section: 'basic', label: '噪声原型库 noisePrototypes' },
  },
  manualEchoGuard: {
    type: 'boolean',
    default: true,
    ui: { section: 'basic', label: '回声防护 manualEchoGuard' },
  },
  extractMinMessages: {
    type: 'int',
    default: 2,
    min: 1,
    max: 40,
    ui: { section: 'basic', label: '抽取触发消息数 extractMinMessages' },
  },
  extractMaxChars: {
    type: 'int',
    default: 8000,
    min: 200,
    ui: { section: 'basic', label: '抽取文本上限 extractMaxChars' },
  },
  captureAssistant: {
    type: 'boolean',
    default: false,
  },
  captureMaxChars: {
    type: 'int',
    default: 4000,
    min: 200,
  },
  autoRecallMaxItems: {
    type: 'int',
    default: 3,
    min: 1,
    max: 20,
    ui: { section: 'basic', label: '自动召回条数上限' },
  },
  autoRecallMaxChars: {
    type: 'int',
    default: 2000,
    min: 200,
    ui: { section: 'basic', label: '自动召回字符预算' },
  },
  autoRecallPerItemMaxChars: {
    type: 'int',
    default: 500,
    min: 50,
  },
  autoRecallTimeoutMs: {
    type: 'int',
    default: 5000,
    min: 100,
    ui: { section: 'basic', label: '自动召回超时 ms' },
  },
  autoRecallMinLength: {
    type: 'int',
    default: 0,
    min: 0,
  },
  defaultImportance: {
    type: 'number',
    default: 0.6,
    min: 0,
    max: 1,
  },
  embedding: {
    type: 'object',
    fields: {
      provider: { type: 'string', default: 'auto' },
      mode: {
        type: 'enum',
        values: ['auto', 'openai-compatible', 'local'] as const,
        default: 'auto' as 'auto' | 'openai-compatible' | 'local',
      },
      baseURL: { type: 'string', default: '' },
      // Empty string avoids shadowing domestic preset models
      model: { type: 'string', default: '' },
      dimensions: { type: 'int', default: 0, min: 0 },
      requestDimensions: { type: 'int', default: 0, min: 0 },
      apiKeyEnv: { type: 'string', default: '' },
      apiKey: { type: 'secret', default: '' },
      taskQuery: { type: 'string', default: '' },
      taskPassage: { type: 'string', default: '' },
      maxInputChars: { type: 'int', default: 0, min: 0 },
      omitDimensions: { type: 'boolean', default: false },
      chunking: { type: 'boolean', default: true },
      clientTimeoutMs: { type: 'int', default: 30000, min: 1000 },
    },
  },
  llm: {
    type: 'object',
    fields: {
      mode: {
        type: 'enum',
        values: ['dsh', 'openai'] as const,
        default: 'dsh' as 'dsh' | 'openai',
      },
      provider: { type: 'string', default: '' },
      model: { type: 'string', default: '' },
      reasoningEffort: { type: 'string', default: '' },
      temperature: { type: 'number', default: 0.2, min: 0, max: 2 },
      maxOutputTokens: { type: 'int', default: 2000, min: 100 },
      timeoutMs: { type: 'int', default: 60000, min: 1000 },
      baseURL: { type: 'string', default: '' },
      apiKeyEnv: { type: 'string', default: '' },
      apiKey: { type: 'secret', default: '' },
    },
  },
  retrieval: {
    type: 'object',
    fields: {
      mode: {
        type: 'enum',
        values: ['hybrid', 'vector'] as const,
        default: 'hybrid' as 'hybrid' | 'vector',
      },
      rerank: {
        type: 'enum',
        values: ['lightweight', 'cross-encoder', 'none'] as const,
        default: 'lightweight' as 'lightweight' | 'cross-encoder' | 'none',
      },
      rerankProvider: { type: 'string', default: '' },
      rerankEndpoint: { type: 'string', default: '' },
      rerankModel: { type: 'string', default: '' },
      rerankApiKeyEnv: { type: 'string', default: '' },
      rerankApiKey: { type: 'secret', default: '' },
      vectorWeight: { type: 'number', default: 0.7, min: 0, max: 1 },
      bm25Weight: { type: 'number', default: 0.3, min: 0, max: 1 },
      minScore: { type: 'number', default: 0.3, min: 0, max: 1 },
      hardMinScore: { type: 'number', default: 0.35, min: 0, max: 1 },
      candidatePoolSize: { type: 'int', default: 20, min: 1 },
      recencyWeight: { type: 'number', default: 0.1, min: 0, max: 1 },
      timeDecayHalfLifeDays: { type: 'number', default: 60, min: 1 },
    },
  },
  admissionControl: {
    type: 'object',
    fields: {
      enabled: { type: 'boolean', default: false },
      preset: {
        type: 'enum',
        values: ['conservative', 'balanced', 'aggressive'] as const,
        default: 'balanced' as 'conservative' | 'balanced' | 'aggressive',
      },
      utilityMode: {
        type: 'enum',
        values: ['standalone', 'off', 'batch'] as const,
        default: 'standalone' as 'standalone' | 'off' | 'batch',
      },
      persistRejectedAudits: { type: 'boolean', default: false },
      rejectThreshold: { type: 'number', default: 0.35, min: 0, max: 1 },
      admitThreshold: { type: 'number', default: 0.65, min: 0, max: 1 },
      utilityVetoThreshold: { type: 'number', default: 0.25, min: 0, max: 1 },
    },
  },
  extractionThrottle: {
    type: 'object',
    fields: {
      maxExtractionsPerHour: {
        type: 'int',
        default: 30,
        min: 0,
        ui: { section: 'basic', label: '每小时抽取上限' },
      },
    },
  },
  canonicalCorpus: {
    type: 'object',
    fields: {
      enabled: { type: 'boolean', default: false },
      workspaces: { type: 'string[]', default: [] as string[] },
      syncIntervalMs: { type: 'int', default: 60000, min: 1000 },
      syncOnSearch: { type: 'boolean', default: true },
      includeMemoryDir: { type: 'boolean', default: true },
      includeSessionTranscripts: { type: 'boolean', default: false },
      includeDreamingArtifacts: { type: 'boolean', default: false },
    },
  },
  sessionMemory: {
    type: 'object',
    fields: {
      enabled: { type: 'boolean', default: false },
    },
  },
  memoryReflection: {
    type: 'object',
    fields: {
      enabled: { type: 'boolean', default: false },
      onSessionEnd: { type: 'boolean', default: true },
      maxInputChars: { type: 'int', default: 8000, min: 500 },
    },
  },
  dreaming: {
    type: 'object',
    fields: {
      enabled: { type: 'boolean', default: false },
      autoIntervalMinutes: { type: 'int', default: 0, min: 0 },
    },
  },
  selfImprovement: {
    type: 'object',
    fields: {
      enabled: { type: 'boolean', default: true },
      maxEntries: { type: 'int', default: 500, min: 10 },
    },
  },
} as const satisfies Record<string, SchemaNode>

/** Derive the strongly-typed settings object directly from CONFIG_SCHEMA. */
type InferNode<N> = N extends { type: 'object'; fields: infer F }
  ? { -readonly [K in keyof F]: InferNode<F[K]> }
  : N extends { default: infer D }
    ? D
    : never

export type MemorySettings = {
  -readonly [K in keyof typeof CONFIG_SCHEMA]: InferNode<(typeof CONFIG_SCHEMA)[K]>
}

/** Build a fresh defaults object from CONFIG_SCHEMA (replaces DEFAULTS in both config.js & settings-bridge.js). */
export function buildDefaultSettings(): MemorySettings {
  const out: Record<string, unknown> = {}
  for (const [key, node] of Object.entries(CONFIG_SCHEMA)) {
    if (node.type === 'object') {
      const child: Record<string, unknown> = {}
      for (const [subKey, subSpec] of Object.entries(node.fields)) {
        child[subKey] = Array.isArray(subSpec.default) ? [...subSpec.default] : subSpec.default
      }
      out[key] = child
    } else {
      out[key] = Array.isArray(node.default) ? [...node.default] : node.default
    }
  }
  return out as MemorySettings
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateScalar(value: unknown, spec: FieldSpec, path: string): string | null {
  switch (spec.type) {
    case 'string':
    case 'secret':
      return typeof value === 'string' ? null : `${path} must be a string`
    case 'boolean':
      return typeof value === 'boolean' ? null : `${path} must be true or false`
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${path} must be a finite number`
      if (spec.min !== undefined && value < spec.min) return `${path} must be >= ${spec.min}`
      if (spec.max !== undefined && value > spec.max) return `${path} must be <= ${spec.max}`
      return null
    case 'int':
      if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
        return `${path} must be a non-negative integer`
      }
      if (spec.min !== undefined && value < spec.min) return `${path} must be >= ${spec.min}`
      if (spec.max !== undefined && value > spec.max) return `${path} must be <= ${spec.max}`
      return null
    case 'enum':
      return typeof value === 'string' && spec.values?.includes(value)
        ? null
        : `${path} must be one of: ${spec.values?.join(', ') ?? ''}`
    case 'string[]':
      return Array.isArray(value) && value.every((item) => typeof item === 'string')
        ? null
        : `${path} must be an array of strings`
  }
}

/** Strict patch validator for settings-bridge.ts (rejects unknown keys instead of silently dropping). */
export function validateConfigPatch(
  patch: unknown,
): { ok: true } | { ok: false; error: string } {
  if (!isPlainObject(patch)) return { ok: false, error: 'config patch must be a plain object' }
  for (const [key, value] of Object.entries(patch)) {
    const node = (CONFIG_SCHEMA as Record<string, SchemaNode>)[key]
    if (!node) return { ok: false, error: `unknown config field: ${key}` }
    if (value === undefined) continue
    if (node.type === 'object') {
      if (!isPlainObject(value)) return { ok: false, error: `${key} must be an object` }
      for (const [subKey, subVal] of Object.entries(value)) {
        const subSpec = node.fields[subKey]
        if (!subSpec) return { ok: false, error: `unknown config field: ${key}.${subKey}` }
        if (subVal === undefined) continue
        const err = validateScalar(subVal, subSpec, `${key}.${subKey}`)
        if (err) return { ok: false, error: err }
      }
    } else {
      const err = validateScalar(value, node, key)
      if (err) return { ok: false, error: err }
    }
  }
  return { ok: true }
}