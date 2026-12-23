/**
 * Deterministic fallback capture used when smart LLM extraction is disabled,
 * unavailable, or produced no persisted memory. Only explicit remember /
 * preference / decision statements are kept, so noise is not written.
 */

const REMEMBER_HINTS = [
  /\bremember\b/i,
  /\bfrom now on\b/i,
  /\balways use\b/i,
  /\bnever use\b/i,
  /\bplease use\b/i,
  /\bi prefer\b/i,
  /\bwe decided\b/i,
  /\bdecision\s*:/i,
  /记住/,
  /记一下/,
  /牢记/,
  /别忘了/,
  /以后都/,
  /以后要/,
  /以后请/,
  /以后用/,
  /从今以后/,
  /今后都/,
  /我(?:更)?喜欢/,
  /我偏好/,
  /我习惯/,
  /我们决定/,
  /决定用/,
  /就采用/,
  /改用/,
  /别再用/,
  /不要再/,
]

const PREFIX = /^(?:请|麻烦)?(?:你)?(?:帮我)?(?:记住|记一下|记下来|牢记|别忘了|remember(?:\s+that|\s+this)?)\s*[:：,，]?\s*/i

const LOW_SIGNAL = /^(?:hi|hello|hey|ok|okay|thanks|thank you|你好|您好|谢谢|好的|嗯|哦)[\s!！。,.，]*$/i

export function looksLikeMemoryStatement(text) {
  const value = String(text ?? '').trim()
  if (value.length < 4 || value.length > 2000) return false
  if (LOW_SIGNAL.test(value)) return false
  return REMEMBER_HINTS.some((pattern) => pattern.test(value))
}

export function cleanMemoryStatement(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(PREFIX, '')
    .trim()
    .slice(0, 500)
}

function classify(text) {
  if (/prefer|喜欢|偏好|习惯|always|never|总是|不要|别用|please use/i.test(text)) return 'preference'
  if (/decided|decision|决定|采用|改用|就选|instead of|而不是/i.test(text)) return 'decision'
  return 'fact'
}

/**
 * @param {string} userText
 * @returns {Array<{ text: string, category: string, importance: number }>}
 */
export function fallbackMemoriesFromUserText(userText) {
  const raw = String(userText ?? '').trim()
  if (!looksLikeMemoryStatement(raw)) return []
  const text = cleanMemoryStatement(raw)
  if (text.length < 3) return []
  const category = classify(text)
  return [
    {
      text,
      category,
      importance: category === 'fact' ? 0.75 : 0.7,
    },
  ]
}
