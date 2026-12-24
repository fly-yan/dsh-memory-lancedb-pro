/**
 * Minimal shell-like argument tokenizer and flag parser for the
 * `/memory-pro` command. Supports quoted values and `--flag=value`.
 */

export class UsageError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UsageError'
  }
}

/** Split a raw command input into tokens, honouring single/double quotes. */
export function tokenize(rawInput) {
  const text = String(rawInput ?? '')
  const tokens = []
  let current = ''
  let quote = null
  let started = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote !== null) {
      if (char === quote) {
        quote = null
      } else if (
        quote === '"' &&
        char === '\\' &&
        index + 1 < text.length &&
        (text[index + 1] === '"' || text[index + 1] === '\\')
      ) {
        // Only \" and \\ are escapes; other backslashes stay literal so
        // Windows paths inside double quotes survive unchanged.
        index += 1
        current += text[index]
      } else {
        current += char
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started || current !== '') {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
  }
  if (quote !== null) throw new UsageError(`unterminated quote (${quote})`)
  if (started || current !== '') tokens.push(current)
  return tokens
}

/**
 * @param {string} rawInput
 * @param {{ boolean?: string[], value?: string[] }} spec
 * @returns {{ positionals: string[], flags: Record<string, string | boolean> }}
 */
export function parseTokens(tokens, spec = {}) {
  const booleanFlags = new Set(spec.boolean || [])
  const valueFlags = new Set(spec.value || [])
  const positionals = []
  /** @type {Record<string, string | boolean>} */
  const flags = {}

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token.startsWith('--') || token === '--') {
      positionals.push(token)
      continue
    }
    const body = token.slice(2)
    const equals = body.indexOf('=')
    const name = equals >= 0 ? body.slice(0, equals) : body
    const inline = equals >= 0 ? body.slice(equals + 1) : undefined
    if (name === '') throw new UsageError(`invalid option: ${token}`)
    if (booleanFlags.has(name)) {
      if (inline !== undefined) {
        if (inline !== 'true' && inline !== 'false') throw new UsageError(`--${name} does not take a value`)
        flags[name] = inline === 'true'
      } else {
        flags[name] = true
      }
      continue
    }
    if (valueFlags.has(name)) {
      if (inline !== undefined) {
        if (inline === '') throw new UsageError(`--${name} requires a value`)
        flags[name] = inline
      } else {
        const value = tokens[index + 1]
        if (value === undefined) throw new UsageError(`--${name} requires a value`)
        index += 1
        flags[name] = value
      }
      continue
    }
    throw new UsageError(`unknown option --${name}`)
  }
  return { positionals, flags }
}

export function parseArgs(rawInput, spec = {}) {
  return parseTokens(tokenize(rawInput), spec)
}

/** Return a flag's string value or undefined. */
export function flagValue(flags, name) {
  const value = flags[name]
  return typeof value === 'string' ? value : undefined
}

/** Return a flag's boolean value (default false). */
export function flagBool(flags, name) {
  return flags[name] === true
}

/** Parse a positive integer option with bounds. */
export function intOption(flags, name, { min = 1, max = 100000, fallback } = {}) {
  const raw = flagValue(flags, name)
  if (raw === undefined) return fallback
  if (!/^\d+$/.test(raw)) throw new UsageError(`--${name} must be a positive integer`)
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new UsageError(`--${name} must be between ${min} and ${max}`)
  }
  return Math.trunc(value)
}
