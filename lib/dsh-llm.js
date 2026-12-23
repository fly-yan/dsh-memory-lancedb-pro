/**
 * LlmClient adapter that lets upstream SmartExtractor use the DSH default
 * model through `ctx.llm.stream()` instead of a separate API key.
 *
 * Implements the three methods upstream's SmartExtractor calls:
 *   completeJson(prompt, label?, systemPrompt?, temperature?)
 *   completeText(prompt, label?, systemPrompt?, temperature?)
 *   getLastError()
 */

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Remove reasoning traces and code fences, then locate the first JSON value. */
export function extractJsonFromText(raw) {
  if (typeof raw !== 'string') return undefined
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  // Strip a leading reasoning paragraph only when it clearly ends with a brace.
  const fence = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/i)
  if (fence) text = fence[1].trim()

  const tryParse = (candidate) => {
    try {
      return JSON.parse(candidate)
    } catch {
      return undefined
    }
  }

  const direct = tryParse(text)
  if (direct !== undefined) return direct

  for (const open of ['{', '[']) {
    const start = text.indexOf(open)
    if (start === -1) continue
    const close = open === '{' ? '}' : ']'
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < text.length; index += 1) {
      const char = text[index]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') inString = true
      else if (char === open) depth += 1
      else if (char === close) {
        depth -= 1
        if (depth === 0) {
          const parsed = tryParse(text.slice(start, index + 1))
          if (parsed !== undefined) return parsed
          break
        }
      }
    }
  }
  return undefined
}

export class DshLlmClient {
  constructor({ ctx, config, log }) {
    this.ctx = ctx
    this.config = config
    this.log = log || (() => {})
    this.lastError = null
  }

  _service(name) {
    try {
      if (typeof this.ctx?.get === 'function') return this.ctx.get(name)
    } catch {
      /* fall through to direct property access */
    }
    return this.ctx?.[name]
  }

  _selection() {
    if (this.config?.provider && this.config?.model) {
      return { provider: this.config.provider, model: this.config.model }
    }
    const defaultModel = this._service('agentDefaultModel')
    try {
      const selection = defaultModel?.currentSelection?.()
      if (selection?.provider && selection?.model) {
        return { provider: selection.provider, model: selection.model }
      }
    } catch (error) {
      this.lastError = `cannot read default model: ${errorMessage(error)}`
    }
    return null
  }

  async completeText(prompt, label, systemPrompt, temperature) {
    this.lastError = null
    const llm = this._service('llm')
    if (!llm || typeof llm.stream !== 'function') {
      this.lastError = 'DSH llm service is unavailable'
      return null
    }
    const selection = this._selection()
    if (!selection) {
      this.lastError = this.lastError || 'no DSH model selection is available'
      return null
    }
    const options = {
      provider: selection.provider,
      model: selection.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: String(prompt ?? '') }] }],
      maxTokens: this.config.maxOutputTokens,
      temperature: Number.isFinite(temperature) ? temperature : this.config.temperature,
      purpose: 'memory-lancedb-pro',
      signal: AbortSignal.timeout(this.config.timeoutMs),
    }
    if (systemPrompt) options.system = systemPrompt
    if (this.config.reasoningEffort) options.reasoningEffort = this.config.reasoningEffort

    try {
      let text = ''
      let deltaSeen = false
      let failure = null
      for await (const chunk of llm.stream(options)) {
        if (!chunk) continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text
          deltaSeen = true
        } else if (chunk.type === 'block-end' && onlyTextBlock(chunk.block) && !deltaSeen) {
          text += chunk.block.text
        } else if (chunk.type === 'finish') {
          const kind = chunk.reason?.kind
          if (kind === 'error' || kind === 'aborted') {
            failure = chunk.reason?.failure?.message || kind
          }
        }
      }
      text = text.trim()
      if (failure) {
        this.lastError = `DSH model call failed (${label || 'memory'}): ${String(failure).slice(0, 300)}`
        return null
      }
      if (text === '') {
        this.lastError = `empty model response (${label || 'memory'})`
        return null
      }
      return text
    } catch (error) {
      this.lastError = `${label || 'memory'}: ${errorMessage(error)}`.slice(0, 500)
      this.log(`memory-lancedb-pro: DSH model call failed: ${this.lastError}`)
      return null
    }
  }

  async completeJson(prompt, label, systemPrompt, temperature) {
    const text = await this.completeText(prompt, label, systemPrompt, temperature)
    if (text === null) return null
    const parsed = extractJsonFromText(text)
    if (parsed === undefined) {
      this.lastError = `model response was not valid JSON (${label || 'memory'})`
      return null
    }
    return parsed
  }

  getLastError() {
    return this.lastError
  }
}

function onlyTextBlock(block) {
  return block && block.type === 'text' && typeof block.text === 'string' && block.text !== ''
}
