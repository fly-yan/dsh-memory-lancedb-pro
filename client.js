/**
 * P4-UI: Client half of dsh-memory-lancedb-pro.
 *
 * Registers:
 *   sidebar.panellist  — a "长期记忆" entry in the left sidebar
 *   main               — the settings/status page for that entry
 *   plugins.bundle.config — the same page inside the Plugins bundle detail
 *
 * All data goes through the Host bridge (lib/settings-bridge.js) under
 * /api/memory-lancedb-pro-settings. Styling uses DSH theme tokens only.
 */
window.__ModuleLoader__.load({
  id: '@local/memory-lancedb-pro',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const BRIDGE_PATH = 'api/memory-lancedb-pro-settings'

    function bridgeUrl(endpoint) {
      try {
        return new URL(`${BRIDGE_PATH}/${endpoint}`, document.baseURI).toString()
      } catch {
        return `/${BRIDGE_PATH}/${endpoint}`
      }
    }

    async function postBridge(endpoint, body) {
      let response
      try {
        response = await fetch(bridgeUrl(endpoint), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(body ?? {}),
        })
      } catch (error) {
        return { ok: false, error: `无法连接本机 Host：${error?.message || error}` }
      }
      let json = null
      try {
        json = await response.json()
      } catch {
        return { ok: false, error: `Host 返回了非 JSON 响应（HTTP ${response.status}）` }
      }
      if (json && typeof json === 'object' && json.ok === false) {
        return { ok: false, error: json.error || `请求失败（HTTP ${response.status}）`, code: json.code }
      }
      if (!response.ok) return { ok: false, error: json?.error || `请求失败（HTTP ${response.status}）` }
      return json || { ok: false, error: '空响应' }
    }

    const SECTIONS = [
      {
        title: '运行状态',
        kind: 'status',
      },
      {
        title: '基础与开关',
        note: '改完保存后插件会重载；不需要重启整个应用。',
        fields: [
          { key: 'dbPath', label: '数据目录 dbPath', type: 'string' },
          { key: 'scope', label: '默认作用域 scope', type: 'string' },
          { key: 'scopeMode', label: '作用域模式 scopeMode', type: 'select', options: ['global', 'agent'] },
          { key: 'allowedScopes', label: '额外允许的作用域（每行一个）', type: 'list' },
          { key: 'autoCapture', label: '自动捕获 autoCapture', type: 'bool' },
          { key: 'autoRecall', label: '自动召回 autoRecall', type: 'bool' },
          { key: 'smartExtraction', label: '智能提取 smartExtraction（用 LLM）', type: 'bool' },
          { key: 'enableManagementTools', label: '管理工具 memory_stats/list', type: 'bool' },
          { key: 'tierMaintenance', label: '手召后维护 tier', type: 'bool' },
          { key: 'tierMaintenanceOnAutoRecall', label: '自动召回也更新访问计数/tier', type: 'bool' },
          { key: 'noisePrototypes', label: '噪声原型库 noisePrototypes', type: 'bool' },
          { key: 'manualEchoGuard', label: '回声防护 manualEchoGuard', type: 'bool' },
          { key: 'extractMinMessages', label: '抽取触发消息数 extractMinMessages', type: 'int' },
          { key: 'extractMaxChars', label: '抽取文本上限 extractMaxChars', type: 'int' },
          { key: 'autoRecallMaxItems', label: '自动召回条数上限', type: 'int' },
          { key: 'autoRecallMaxChars', label: '自动召回字符预算', type: 'int' },
          { key: 'autoRecallTimeoutMs', label: '自动召回超时 ms', type: 'int' },
          { key: 'extractionThrottle.maxExtractionsPerHour', label: '每小时抽取上限', type: 'int' },
        ],
      },
      {
        title: 'Embedding（向量模型）',
        note: '优先选国产服务商预设（provider）：baseURL / model / dimensions / apiKeyEnv 留空即使用预设默认值，也可以逐项覆盖。没有 API Key 时 mode=auto 会自动回退内置词法哈希向量（本地、零成本，检索偏 BM25）。',
        fields: [
          { key: 'embedding.provider', label: 'embedding.provider（国产服务商预设 / 自定义）', type: 'select', options: ['auto', 'openai-compatible'] },
          { key: 'embedding.mode', label: 'embedding.mode', type: 'select', options: ['auto', 'openai-compatible', 'local'] },
          { key: 'embedding.baseURL', label: 'baseURL（留空=预设默认；自定义端点时填）', type: 'string' },
          { key: 'embedding.model', label: '模型（留空=预设默认）', type: 'string' },
          { key: 'embedding.dimensions', label: '向量维度（留空=预设默认）', type: 'int' },
          { key: 'embedding.requestDimensions', label: '请求维度 requestDimensions（留空=自动）', type: 'int' },
          { key: 'embedding.apiKeyEnv', label: '凭据名 apiKeyEnv（留空=预设默认，如 DASHSCOPE_API_KEY）', type: 'string' },
          { key: 'embedding.apiKey', label: 'API Key（明文，可选，留空保持）', type: 'password', secretOf: 'embedding' },
          { key: 'embedding.taskQuery', label: 'taskQuery（可选）', type: 'string' },
          { key: 'embedding.taskPassage', label: 'taskPassage（可选）', type: 'string' },
        ],
      },
      {
        title: 'LLM（提取 / 反思）',
        note: 'mode=dsh 使用 DSH 当前默认模型，不需额外配置；mode=openai 直连 OpenAI 兼容端点。',
        fields: [
          { key: 'llm.mode', label: 'llm.mode', type: 'select', options: ['dsh', 'openai'] },
          { key: 'llm.provider', label: 'provider（dsh 模式可选覆盖）', type: 'string' },
          { key: 'llm.model', label: '模型', type: 'string' },
          { key: 'llm.reasoningEffort', label: 'reasoningEffort', type: 'string' },
          { key: 'llm.baseURL', label: 'baseURL（openai 模式）', type: 'string' },
          { key: 'llm.apiKeyEnv', label: '凭据名 apiKeyEnv', type: 'string' },
          { key: 'llm.apiKey', label: 'API Key（明文，可选，留空保持）', type: 'password', secretOf: 'llm' },
        ],
      },
      {
        title: '检索 retrieval',
        fields: [
          { key: 'retrieval.mode', label: 'mode', type: 'select', options: ['hybrid', 'vector'] },
          { key: 'retrieval.rerank', label: 'rerank', type: 'select', options: ['lightweight', 'cross-encoder', 'none'] },
          { key: 'retrieval.rerankProvider', label: 'rerankProvider', type: 'string' },
          { key: 'retrieval.rerankEndpoint', label: 'rerankEndpoint', type: 'string' },
          { key: 'retrieval.rerankModel', label: 'rerankModel', type: 'string' },
          { key: 'retrieval.rerankApiKeyEnv', label: 'rerankApiKeyEnv', type: 'string' },
          { key: 'retrieval.vectorWeight', label: 'vectorWeight', type: 'number' },
          { key: 'retrieval.bm25Weight', label: 'bm25Weight', type: 'number' },
          { key: 'retrieval.minScore', label: 'minScore', type: 'number' },
          { key: 'retrieval.hardMinScore', label: 'hardMinScore', type: 'number' },
          { key: 'retrieval.candidatePoolSize', label: 'candidatePoolSize', type: 'int' },
          { key: 'retrieval.recencyWeight', label: 'recencyWeight', type: 'number' },
          { key: 'retrieval.timeDecayHalfLifeDays', label: 'timeDecayHalfLifeDays', type: 'number' },
        ],
      },
      {
        title: 'P2 写入治理',
        fields: [
          { key: 'admissionControl.enabled', label: '准入控制 admissionControl.enabled', type: 'bool' },
          { key: 'admissionControl.preset', label: 'preset', type: 'select', options: ['conservative', 'balanced', 'aggressive'] },
          { key: 'admissionControl.utilityMode', label: 'utilityMode', type: 'select', options: ['standalone', 'off', 'batch'] },
          { key: 'admissionControl.persistRejectedAudits', label: '拒绝审计写 JSONL', type: 'bool' },
        ],
      },
      {
        title: 'P3 高级形态',
        note: '默认全部关闭。开启 corpus 需要填工作区目录；dreaming 执行前建议 /memory-pro export 备份。',
        fields: [
          { key: 'canonicalCorpus.enabled', label: 'canonical corpus 索引', type: 'bool' },
          { key: 'canonicalCorpus.workspaces', label: '语料工作区（每行一个绝对路径）', type: 'list' },
          { key: 'canonicalCorpus.syncIntervalMs', label: '同步节流 ms', type: 'int' },
          { key: 'sessionMemory.enabled', label: 'session memory（压缩摘要）', type: 'bool' },
          { key: 'memoryReflection.enabled', label: 'memoryReflection（会话结束反思）', type: 'bool' },
          { key: 'memoryReflection.maxInputChars', label: '反思输入上限字符', type: 'int' },
          { key: 'dreaming.enabled', label: 'dreaming 引擎', type: 'bool' },
          { key: 'dreaming.autoIntervalMinutes', label: 'dreaming 自动间隔分钟（0=关）', type: 'int' },
          { key: 'selfImprovement.enabled', label: 'self_improvement 工具', type: 'bool' },
          { key: 'selfImprovement.maxEntries', label: 'selfImprovement 条目上限', type: 'int' },
        ],
      },
    ]

    const ALL_FIELDS = SECTIONS.flatMap((section) => section.fields || [])

    function getPath(obj, path) {
      let current = obj
      for (const part of path.split('.')) {
        if (current === null || current === undefined) return undefined
        current = current[part]
      }
      return current
    }

    function setPath(obj, path, value) {
      const [head, ...rest] = path.split('.')
      const next = { ...obj }
      if (rest.length === 0) {
        next[head] = value
      } else {
        next[head] = setPath(obj?.[head] && typeof obj[head] === 'object' ? obj[head] : {}, rest.join('.'), value)
      }
      return next
    }

    function toFormValue(field, raw) {
      if (field.type === 'bool') return raw === true
      if (field.type === 'list') return Array.isArray(raw) ? raw.join('\n') : ''
      if (field.type === 'password') return ''
      if (raw === undefined || raw === null) {
        if (field.type === 'select') return field.options[0]
        return ''
      }
      if (field.type === 'int' || field.type === 'number') return String(raw)
      return String(raw)
    }

    function buildInitialForm(config) {
      let form = {}
      for (const field of ALL_FIELDS) {
        form = setPath(form, field.key, toFormValue(field, getPath(config, field.key)))
      }
      return form
    }

    function fieldValueForPatch(field, value) {
      if (field.type === 'bool') return { include: true, value: value === true }
      if (field.type === 'password') {
        if (typeof value !== 'string' || value === '') return { include: false }
        return { include: true, value }
      }
      if (field.type === 'list') {
        const items = String(value ?? '')
          .split(/[\n,]/)
          .map((item) => item.trim())
          .filter(Boolean)
        return { include: true, value: items }
      }
      if (field.type === 'int' || field.type === 'number') {
        if (value === '' || value === undefined || value === null) return { include: false }
        const number = Number(value)
        if (!Number.isFinite(number) || (field.type === 'int' && !Number.isInteger(number))) {
          return { include: false, error: `${field.label} 不是合法的${field.type === 'int' ? '整数' : '数字'}` }
        }
        return { include: true, value: number }
      }
      return { include: true, value: String(value ?? '') }
    }

    /** Build a minimal patch of changed fields. Returns { patch } or { error }. */
    function buildPatch(initialForm, form) {
      const patch = {}
      for (const field of ALL_FIELDS) {
        const now = getPath(form, field.key)
        if (field.type === 'password') {
          if (typeof now === 'string' && now !== '') setDeep(patch, field.key, now)
          continue
        }
        const before = getPath(initialForm, field.key)
        if (now === before) continue
        const converted = fieldValueForPatch(field, now)
        if (converted.error) return { error: converted.error }
        if (converted.include) setDeep(patch, field.key, converted.value)
      }
      return { patch }
    }

    function setDeep(target, path, value) {
      const [head, ...rest] = path.split('.')
      if (rest.length === 0) {
        target[head] = value
      } else {
        if (target[head] === null || typeof target[head] !== 'object') target[head] = {}
        setDeep(target[head], rest.join('.'), value)
      }
    }

    const CSS = `
.mlp-root { height:100%; overflow:auto; box-sizing:border-box; padding:24px 24px 0; background:var(--dsw-alias-bg-base, #f7f7f8); color:var(--dsw-alias-label-primary, #1f2328); font-family:inherit; }
.mlp-wrap { max-width:880px; margin:0 auto; display:flex; flex-direction:column; gap:14px; min-height:100%; }
.mlp-head { display:flex; align-items:flex-end; justify-content:space-between; gap:12px; flex-wrap:wrap; }
.mlp-head h1 { font-size:20px; margin:0; font-weight:650; }
.mlp-sub { color:var(--dsw-alias-label-secondary, #6b7280); font-size:12px; margin-top:4px; }
.mlp-card { border:1px solid var(--dsw-alias-border-l1, #e5e7eb); background:var(--dsw-alias-bg-layer-1, #ffffff); border-radius:12px; padding:14px 16px; }
.mlp-card h2 { font-size:13px; margin:0 0 10px; font-weight:650; letter-spacing:.01em; }
.mlp-note { font-size:12px; color:var(--dsw-alias-label-secondary, #6b7280); margin:0 0 10px; }
.mlp-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:10px 16px; }
.mlp-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.mlp-label { font-size:12px; color:var(--dsw-alias-label-secondary, #6b7280); }
.mlp-input { width:100%; box-sizing:border-box; padding:6px 8px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2, #d1d5db); background:var(--dsw-alias-bg-base, #fafafa); color:var(--dsw-alias-label-primary, #1f2328); font-size:13px; font-family:inherit; }
.mlp-input:focus { outline:2px solid var(--dsw-alias-brand-primary, #3b6ef5); outline-offset:-1px; }
.mlp-check { display:flex; align-items:center; gap:8px; font-size:13px; padding:5px 0; }
.mlp-check input { width:16px; height:16px; }
.mlp-statusgrid { display:grid; grid-template-columns:repeat(auto-fill, minmax(190px, 1fr)); gap:8px 16px; font-size:13px; }
.mlp-stat { display:flex; flex-direction:column; gap:2px; }
.mlp-stat .k { font-size:11px; color:var(--dsw-alias-label-secondary, #6b7280); }
.mlp-stat .v { font-weight:560; word-break:break-all; }
.mlp-badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; background:var(--dsw-alias-bg-layer-2, #eef0f4); color:var(--dsw-alias-label-secondary, #6b7280); }
.mlp-footer { position:sticky; bottom:0; display:flex; align-items:center; gap:10px; justify-content:flex-end; padding:10px 0 14px; background:linear-gradient(180deg, transparent, var(--dsw-alias-bg-base, #f7f7f8) 35%); }
.mlp-msg { font-size:12px; margin-right:auto; white-space:pre-wrap; }
.mlp-msg.ok { color:var(--dsw-alias-state-success-primary, #15803d); }
.mlp-msg.err { color:var(--dsw-alias-state-error-primary, #b91c1c); }
.mlp-btn { border:none; border-radius:8px; padding:7px 14px; font-size:13px; cursor:pointer; background:var(--dsw-alias-brand-primary, #3b6ef5); color:#fff; font-family:inherit; }
.mlp-btn.secondary { background:var(--dsw-alias-bg-layer-2, #eef0f4); color:var(--dsw-alias-label-primary, #1f2328); }
.mlp-btn[disabled] { opacity:.5; cursor:default; }
.mlp-error { color:var(--dsw-alias-state-error-primary, #b91c1c); font-size:13px; }
.mlp-loading { color:var(--dsw-alias-label-secondary, #6b7280); font-size:13px; padding:24px 0; }
`

    function MemoryIcon(props) {
      const size = typeof props === 'number' ? props : (props?.size ?? 18)
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('ellipse', { cx: 12, cy: 6, rx: 7, ry: 3 }),
        h('path', { d: 'M5 6v5.2c0 1.66 3.13 3 7 3s7-1.34 7-3V6' }),
        h('path', { d: 'M5 11.2v5.2c0 1.66 3.13 3 7 3 1.5 0 2.9-.2 4-.53' }),
        h('path', { d: 'M19 16.5v5M16.5 19h5' }),
      )
    }

    function Stat({ label, value }) {
      return h('div', { className: 'mlp-stat' },
        h('span', { className: 'k' }, label),
        h('span', { className: 'v' }, value))
    }

    function Field({ field, value, onChange, secretConfigured }) {
      if (field.type === 'bool') {
        return h('label', { className: 'mlp-check' },
          h('input', { type: 'checkbox', checked: value === true, onChange: (e) => onChange(e.target.checked) }),
          h('span', null, field.label))
      }
      if (field.type === 'select') {
        const selectOptions = (field.options || []).map((option) =>
          typeof option === 'string' ? { value: option, label: option } : option)
        return h('div', { className: 'mlp-field' },
          h('label', { className: 'mlp-label' }, field.label),
          h('select', {
            className: 'mlp-input', value: value ?? selectOptions[0]?.value,
            onChange: (e) => onChange(e.target.value),
          }, selectOptions.map((option) => h('option', { key: option.value, value: option.value }, option.label))))
      }
      if (field.type === 'list') {
        return h('div', { className: 'mlp-field' },
          h('label', { className: 'mlp-label' }, field.label),
          h('textarea', {
            className: 'mlp-input', rows: 3, value: value ?? '',
            onChange: (e) => onChange(e.target.value),
            style: { resize: 'vertical', fontFamily: 'inherit' },
          }))
      }
      if (field.type === 'password') {
        return h('div', { className: 'mlp-field' },
          h('label', { className: 'mlp-label' }, `${field.label}${secretConfigured ? ' · 已配置（留空保持）' : ' · 未配置'}`),
          h('input', {
            className: 'mlp-input', type: 'password', value: value ?? '', autoComplete: 'off',
            placeholder: secretConfigured ? '已配置，留空不修改' : '未配置',
            onChange: (e) => onChange(e.target.value),
          }))
      }
      const isNumber = field.type === 'int' || field.type === 'number'
      return h('div', { className: 'mlp-field' },
        h('label', { className: 'mlp-label' }, field.label),
        h('input', {
          className: 'mlp-input',
          type: isNumber ? 'number' : 'text',
          step: field.type === 'number' ? 'any' : undefined,
          value: value ?? '',
          onChange: (e) => onChange(e.target.value),
        }))
    }

    function MemoryPage() {
      const [phase, setPhase] = React.useState('loading')
      const [value, setValue] = React.useState(null)
      const [initialForm, setInitialForm] = React.useState({})
      const [form, setForm] = React.useState({})
      const [error, setError] = React.useState('')
      const [saving, setSaving] = React.useState(false)
      const [message, setMessage] = React.useState({ kind: '', text: '' })
      const aliveRef = React.useRef(true)
      const reloadTimerRef = React.useRef(null)

      const load = React.useCallback(async () => {
        setError('')
        const result = await postBridge('describe')
        if (!aliveRef.current) return
        if (!result.ok) {
          setError(result.error || '读取配置失败')
          setPhase('error')
          return
        }
        const nextValue = result.value
        const nextForm = buildInitialForm(nextValue.config || {})
        setValue(nextValue)
        setInitialForm(nextForm)
        setForm(nextForm)
        setPhase('ready')
      }, [])

      React.useEffect(() => {
        aliveRef.current = true
        void load()
        return () => {
          aliveRef.current = false
          if (reloadTimerRef.current !== null) { clearTimeout(reloadTimerRef.current); reloadTimerRef.current = null }
        }
      }, [load])

      const setField = (field, nextValue) => setForm((prev) => setPath(prev, field.key, nextValue))

      const onSave = async () => {
        const built = buildPatch(initialForm, form)
        if (built.error) {
          setMessage({ kind: 'err', text: built.error })
          return
        }
        if (Object.keys(built.patch).length === 0) {
          setMessage({ kind: '', text: '没有修改任何字段。' })
          return
        }
        setSaving(true)
        setMessage({ kind: '', text: '正在保存…' })
        const result = await postBridge('save', { config: built.patch })
        if (!aliveRef.current) return
        setSaving(false)
        if (!result.ok) {
          setMessage({ kind: 'err', text: result.error || '保存失败' })
          return
        }
        setMessage({ kind: 'ok', text: '已保存。插件正在重载，稍后自动刷新当前值…' })
        if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current)
        reloadTimerRef.current = setTimeout(() => {
          reloadTimerRef.current = null
          if (aliveRef.current) void load()
        }, 1500)
      }

      const onReset = () => {
        setForm(initialForm)
        setMessage({ kind: '', text: '' })
      }

      const status = value?.status || null
      const config = value?.config || {}
      const providerOptions = [
        { value: 'auto', label: 'auto（自动：有 Key 走远端，否则本地哈希）' },
        ...((value?.embeddingPresets || []).map((preset) => ({
          value: preset.id,
          label: `${preset.label}（${preset.model}，${preset.dimensions} 维${preset.apiKeyEnv ? `，${preset.apiKeyEnv}` : '，无需 Key'}）`,
        }))),
        { value: 'openai-compatible', label: 'openai-compatible（其它 OpenAI 兼容端点，自定义 baseURL/model）' },
      ]
      const currentProvider = getPath(form, 'embedding.provider')
      if (currentProvider && !providerOptions.some((option) => option.value === currentProvider)) {
        providerOptions.push({ value: currentProvider, label: `${currentProvider}（当前值）` })
      }

      return h('div', { className: 'mlp-root' },
        h('style', null, CSS),
        h('div', { className: 'mlp-wrap' },
          h('div', { className: 'mlp-head' },
            h('div', null,
              h('h1', null, '长期记忆 · LanceDB'),
              h('div', { className: 'mlp-sub' }, 'memory-lancedb-pro 设置与状态')),
            h('span', { className: 'mlp-badge' }, status?.version ? `v${status.version}` : 'memory-lancedb-pro')),
          phase === 'loading' ? h('div', { className: 'mlp-loading' }, '正在读取配置…') : null,
          phase === 'error'
            ? h('div', { className: 'mlp-card' }, h('div', { className: 'mlp-error' }, error || '读取失败'),
                h('div', { className: 'mlp-footer' }, h('button', { className: 'mlp-btn secondary', onClick: () => void load() }, '重试')))
            : null,
          phase === 'ready' ? SECTIONS.map((section) => {
            if (section.kind === 'status') {
              const st = status
              return h('div', { className: 'mlp-card', key: 'status' },
                h('h2', null, '运行状态'),
                st
                  ? h('div', { className: 'mlp-statusgrid' },
                      h(Stat, { label: 'embedding 引擎', value: `${st.embedding}${st.embeddingModel ? ` (${st.embeddingModel})` : ''} · ${st.vectorDim} 维` }),
                      h(Stat, { label: '记忆条数 (live / total)', value: `${st.liveCount} / ${st.totalCount}` }),
                      h(Stat, { label: 'FTS 全文索引', value: st.ftsAvailable ? '可用' : '不可用' }),
                      h(Stat, { label: '智能提取', value: st.smartExtraction ? '已启用' : '未启用' }),
                      h(Stat, { label: '命令 /memory-pro', value: st.commandRegistered ? '已注册' : '未注册' }),
                      h(Stat, { label: '数据库路径', value: st.dbPath || '—' }),
                      h(Stat, { label: '写入权限', value: value.writable ? '可保存' : `只读：${value.writableReason || '不可写'}` }),
                      st.lastRecall
                        ? h(Stat, { label: '上次召回', value: `${st.lastRecall.finalResultCount ?? '?'} 条 · ${st.lastRecall.elapsedMs ?? '?'} ms · ${st.lastRecall.source || ''}` })
                        : h(Stat, { label: '上次召回', value: '暂无' }),
                    )
                  : h('div', { className: 'mlp-note' }, 'Host 状态暂不可用（插件可能还在初始化）。'),
                value?.writable === false ? h('div', { className: 'mlp-note', style: { marginTop: '10px' } }, value.writableReason) : null,
              )
            }
            return h('div', { className: 'mlp-card', key: section.title },
              h('h2', null, section.title),
              section.note ? h('div', { className: 'mlp-note' }, section.note) : null,
              h('div', { className: 'mlp-grid' }, section.fields.map((field) => {
                const raw = getPath(form, field.key)
                const actualField = field.key === 'embedding.provider' ? { ...field, options: providerOptions } : field
                let secretConfigured = false
                if (field.type === 'password') {
                  if (field.secretOf === 'embedding') secretConfigured = config.embedding?.apiKeySet === true
                  else if (field.secretOf === 'llm') secretConfigured = config.llm?.apiKeySet === true
                }
                return h(Field, {
                  key: field.key,
                  field: actualField,
                  value: raw,
                  secretConfigured,
                  onChange: (next) => setField(field, next),
                })
              })),
            )
          }) : null,
          phase === 'ready' ? h('div', { className: 'mlp-footer' },
            h('span', { className: `mlp-msg ${message.kind}` }, message.text),
            h('button', { className: 'mlp-btn secondary', disabled: saving, onClick: onReset }, '重置'),
            h('button', { className: 'mlp-btn', disabled: saving || value?.writable === false, onClick: () => void onSave() }, saving ? '保存中…' : '保存并重载'),
          ) : null,
        ))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: 'memory-lancedb-pro', order: 31, label: () => '长期记忆' },
          MemoryIcon,
        ))
        ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: 'memory-lancedb-pro' },
          MemoryPage,
        ))
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
          { name: 'plugins.bundle.config', key: '@local/memory-lancedb-pro' },
          MemoryPage,
        ))
      },
    }
  },
})
