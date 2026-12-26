/**
 * Zero-dependency lexical embedder used when no OpenAI-compatible embedding
 * provider is configured.
 */

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function tokenize(text: unknown): string[] {
  const tokens: string[] = []
  const value = String(text ?? '').toLowerCase()
  const wordPattern = /[a-z0-9_]+/g
  let match: RegExpExecArray | null
  while ((match = wordPattern.exec(value)) !== null) {
    if (match[0].length >= 2) tokens.push(`w:${match[0]}`)
  }
  const cjkPattern = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g
  while ((match = cjkPattern.exec(value)) !== null) {
    const run = match[0]
    for (let index = 0; index < run.length; index += 1) {
      tokens.push(`c:${run[index]}`)
      if (index + 1 < run.length) tokens.push(`b:${run.slice(index, index + 2)}`)
    }
  }
  return tokens
}

export class LocalHashEmbedder {
  readonly dimensions: number
  readonly provider: string

  constructor(dimensions = 512) {
    this.dimensions = Number.isFinite(dimensions) && dimensions > 0 ? Math.trunc(dimensions) : 512
    this.provider = 'local-hash'
  }

  _vector(text: unknown): number[] {
    const vector = new Array<number>(this.dimensions).fill(0)
    const tokens = tokenize(text)
    for (const token of tokens) {
      const hash = fnv1a(token, 0x811c9dc5)
      const index = hash % this.dimensions
      const sign = (fnv1a(token, 0x9e3779b9) & 1) === 0 ? 1 : -1
      vector[index] += sign
    }
    let norm = 0
    for (const value of vector) norm += value * value
    if (norm === 0) {
      vector[0] = 1
      return vector
    }
    norm = Math.sqrt(norm)
    for (let index = 0; index < vector.length; index += 1) vector[index] /= norm
    return vector
  }

  async embed(text: string): Promise<number[]> {
    return this._vector(text)
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    return (Array.isArray(texts) ? texts : []).map((text) => this._vector(text))
  }

  async embedBatchPassage(texts: string[]): Promise<number[][]> {
    return this.embedBatch(texts)
  }

  async embedBatchQuery(texts: string[]): Promise<number[][]> {
    return this.embedBatch(texts)
  }

  async embedQuery(text: string): Promise<number[]> {
    return this._vector(text)
  }

  async embedPassage(text: string): Promise<number[]> {
    return this._vector(text)
  }

  async test(): Promise<{ success: true; dimensions: number }> {
    return { success: true, dimensions: this.dimensions }
  }
}

export function createLocalHashEmbedder(dimensions = 512): LocalHashEmbedder {
  return new LocalHashEmbedder(dimensions)
}
