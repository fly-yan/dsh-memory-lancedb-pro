/**
 * P5: Embedding provider presets, 国产优先.
 *
 * Each preset fills baseURL / model / dimensions / apiKeyEnv so a user can get
 * semantic recall with one line of config:
 *
 *   embedding:
 *     provider: 'dashscope'      # + DASHSCOPE_API_KEY available to DSH
 *
 * Explicit user fields (baseURL/model/dimensions/apiKeyEnv/apiKey) always win
 * over the preset. The provider values are OpenAI-compatible endpoints; all
 * presets go through upstream's openai-compatible Embedder.
 *
 * `dimensionsParam: true` means the provider accepts an OpenAI-style
 * `dimensions` request field; for those, the service sends
 * requestDimensions = dimensions when the user did not set requestDimensions.
 */

export const DEFAULT_GENERIC_EMBEDDING_MODEL = 'text-embedding-3-small'

export const EMBEDDING_PRESETS = [
  {
    id: 'dashscope',
    label: '阿里云百炼 DashScope',
    labelEn: 'Alibaba Cloud Bailian (DashScope)',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'text-embedding-v4',
    dimensions: 1024,
    dimensionsParam: true,
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    needsKey: true,
    note: 'text-embedding-v4 默认 1024 维，可选 2048/1536/1024/768/512/256/128/64；也可改用 {WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1 专属域名。',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    labelEn: 'SiliconFlow',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'BAAI/bge-m3',
    dimensions: 1024,
    dimensionsParam: false,
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    needsKey: true,
    note: '默认 BAAI/bge-m3 1024 维；换 Qwen/Qwen3-Embedding-8B 需把 dimensions 设为 4096，换 Qwen/Qwen3-Embedding-0.6B 设为 1024。',
  },
  {
    id: 'zhipu',
    label: '智谱 BigModel',
    labelEn: 'Zhipu BigModel',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'embedding-3',
    dimensions: 1024,
    dimensionsParam: true,
    apiKeyEnv: 'ZHIPU_API_KEY',
    needsKey: true,
    note: 'embedding-3 支持 256–2048 维（默认 2048）；预设收窄到 1024 维以节省空间，按需改 dimensions。',
  },
  {
    id: 'ark',
    label: '火山方舟 Ark',
    labelEn: 'Volcengine Ark',
    baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-embedding-large-text-250515',
    dimensions: 2048,
    dimensionsParam: false,
    apiKeyEnv: 'ARK_API_KEY',
    needsKey: true,
    note: 'Ark 的 model 可填 Model ID 或推理接入点 ID（ep-...）；模型可用性与维度以控制台为准，不可用时请覆盖 model/dimensions。',
  },
  {
    id: 'hunyuan',
    label: '腾讯混元 Hunyuan',
    labelEn: 'Tencent Hunyuan',
    baseURL: 'https://api.hunyuan.cloud.tencent.com/v1',
    model: 'hunyuan-embedding',
    dimensions: 1024,
    dimensionsParam: false,
    apiKeyEnv: 'HUNYUAN_API_KEY',
    needsKey: true,
    note: 'hunyuan-embedding 输出 1024 维；OpenAI 兼容端点。',
  },
  {
    id: 'modelscope',
    label: '魔搭 ModelScope',
    labelEn: 'ModelScope',
    baseURL: 'https://api-inference.modelscope.cn/v1',
    model: 'Qwen/Qwen3-Embedding-8B',
    dimensions: 4096,
    dimensionsParam: false,
    apiKeyEnv: 'MODELSCOPE_API_KEY',
    needsKey: true,
    note: '默认 Qwen/Qwen3-Embedding-8B 4096 维；也可换 BAAI/bge-m3（1024 维）等魔搭推理模型。',
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    labelEn: 'Local Ollama',
    baseURL: 'http://127.0.0.1:11434/v1',
    model: 'bge-m3',
    dimensions: 1024,
    dimensionsParam: false,
    apiKeyEnv: '',
    needsKey: false,
    local: true,
    note: '本地 Ollama 需已 pull 对应模型（如 ollama pull bge-m3）；无需 API Key。',
  },
  {
    id: 'xinference',
    label: '本地 Xinference',
    labelEn: 'Local Xinference',
    baseURL: 'http://127.0.0.1:9997/v1',
    model: 'bge-m3',
    dimensions: 1024,
    dimensionsParam: false,
    apiKeyEnv: '',
    needsKey: false,
    local: true,
    note: '本地 Xinference 需已启动对应 embedding 模型（模型名以 Xinference 里注册的为准）；无需 API Key。',
  },
]

const BY_ID = new Map(EMBEDDING_PRESETS.map((preset) => [preset.id, preset]))

export function getEmbeddingPreset(provider) {
  const id = typeof provider === 'string' ? provider.trim().toLowerCase() : ''
  if (id === '' || id === 'auto' || id === 'openai-compatible') return null
  return BY_ID.get(id) || null
}

export function isKnownEmbeddingProvider(provider) {
  const id = typeof provider === 'string' ? provider.trim().toLowerCase() : ''
  return id === '' || id === 'auto' || id === 'openai-compatible' || BY_ID.has(id)
}

export function listEmbeddingPresets() {
  return EMBEDDING_PRESETS.map((preset) => ({
    id: preset.id,
    label: preset.label,
    labelEn: preset.labelEn,
    baseURL: preset.baseURL,
    model: preset.model,
    dimensions: preset.dimensions,
    apiKeyEnv: preset.apiKeyEnv,
    needsKey: preset.needsKey !== false,
    local: preset.local === true,
    note: preset.note,
  }))
}

/**
 * Fill an embedding config (normalized by normalizeEmbedding) with preset
 * defaults. User-provided non-empty fields always take precedence.
 */
export function applyEmbeddingPreset(embedding) {
  const source = embedding && typeof embedding === 'object' ? embedding : {}
  const preset = getEmbeddingPreset(source.provider)
  const model = source.model || preset?.model || DEFAULT_GENERIC_EMBEDDING_MODEL
  const dimensions = Number(source.dimensions) > 0 ? Number(source.dimensions) : (preset?.dimensions || 0)
  let requestDimensions = Number(source.requestDimensions) > 0 ? Number(source.requestDimensions) : 0
  if (requestDimensions === 0 && preset?.dimensionsParam === true && dimensions > 0) {
    requestDimensions = dimensions
  }
  return {
    embedding: {
      ...source,
      provider: preset?.id || source.provider || 'auto',
      baseURL: source.baseURL || preset?.baseURL || '',
      model,
      dimensions,
      requestDimensions,
      apiKeyEnv: source.apiKeyEnv || preset?.apiKeyEnv || '',
    },
    preset,
  }
}

/** Describe a preset for docs / UI tooltips. */
export function presetSummaryLines() {
  return EMBEDDING_PRESETS.map(
    (preset) =>
      `${preset.id}: ${preset.label} — ${preset.baseURL} · ${preset.model} · ${preset.dimensions} dims · env ${preset.apiKeyEnv || '(none)'}`,
  )
}