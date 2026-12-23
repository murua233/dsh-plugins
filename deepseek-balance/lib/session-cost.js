/**
 * Session cloud-spend estimation, Host side.
 *
 * The composer-dock pill asks the balance route for the current conversation's
 * spend; this module folds the stored session log (`assistant/message` events
 * carrying `usage`) into per-turn and total cloud cost. Only DeepSeek routes
 * bill the DeepSeek wallet, so local and third-party turns are skipped. Unit
 * prices prefer DeepSeek's official usage export rows (the same price*amount
 * basis lib/usage.js sums); a built-in default table in CNY per million tokens
 * is the fallback and is indicative only.
 */

export const DEFAULT_PRICES_PER_MILLION = Object.freeze({ inputMiss: 2, inputHit: 0.2, output: 3 })

export function toFiniteNumber(value) {
  const parsed = typeof value === 'string' ? Number(value) : value
  return Number.isFinite(parsed) ? parsed : null
}

/** Per-token prices from official usage export rows (null when unusable). */
export function pricesFromRows(rows) {
  if (!Array.isArray(rows)) return null
  let miss = null
  let hit = null
  let out = null
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const price = toFiniteNumber(row.price)
    if (price === null || price < 0) continue
    const type = typeof row.type === 'string' ? row.type : ''
    if (type === 'input_cache_miss_tokens' && miss === null) miss = price
    else if (type === 'input_cache_hit_tokens' && hit === null) hit = price
    else if (type === 'output_tokens' && out === null) out = price
    else if (type === 'input_tokens' && miss === null) miss = price
  }
  if (miss === null && hit === null && out === null) return null
  return { miss: miss ?? 0, hit: hit ?? 0, out: out ?? 0 }
}

export function defaultPricesPerToken() {
  return {
    miss: DEFAULT_PRICES_PER_MILLION.inputMiss / 1e6,
    hit: DEFAULT_PRICES_PER_MILLION.inputHit / 1e6,
    out: DEFAULT_PRICES_PER_MILLION.output / 1e6,
  }
}

export function resolvePrices(rows) {
  return pricesFromRows(rows) ?? defaultPricesPerToken()
}

/** Only DeepSeek cloud routes bill the DeepSeek wallet; local/third-party stay out. */
export function isCloudModelText(text) {
  return typeof text === 'string' && text.includes('deepseek')
}

/** Lowercase haystack of a message source's provider/model strings. */
export function messageModelText(source) {
  if (!source || typeof source !== 'object') return ''
  const parts = []
  const push = value => { if (typeof value === 'string' && value !== '') parts.push(value) }
  push(source.provider)
  push(source.model)
  push(source.id)
  push(source.name)
  return parts.join(' ').toLowerCase()
}

/** Compact deepseek-* name for labels (first match, else first word). */
export function modelLabel(text) {
  const match = /deepseek[-/][a-z0-9._-]+/i.exec(String(text))
  if (match !== null) return match[0]
  const first = String(text).split(/\s+/)[0]
  return first === undefined ? '' : first
}

/**
 * Usage of one `assistant/message` event payload, or null when the event
 * carries none. DeepSeek bills input as cache-hit plus cache-miss; the log's
 * TokenUsage exposes the hit side as cacheReadTokens, so miss = input - hit.
 */
export function eventUsage(data) {
  if (!data || typeof data !== 'object') return null
  const usage = data.usage
  if (!usage || typeof usage !== 'object') return null
  const rawInput = toFiniteNumber(usage.inputTokens)
  const rawOutput = toFiniteNumber(usage.outputTokens)
  if (rawInput === null && rawOutput === null) return null
  const input = rawInput ?? 0
  const hit = toFiniteNumber(usage.cacheReadTokens) ?? 0
  return { input, output: rawOutput ?? 0, hit, miss: Math.max(0, input - hit) }
}

/**
 * Fold session events into per-turn cloud spend. Only `assistant/message`
 * events with usage on a DeepSeek provider/model count; everything else is
 * skipped, so a local-only session yields cloudCount 0.
 */
export function computeSessionCost(events, prices) {
  const turns = []
  let total = 0
  let cloudCount = 0
  if (!Array.isArray(events)) return { total: 0, turns, cloudCount }
  for (const event of events) {
    if (!event || typeof event !== 'object' || event.type !== 'assistant/message') continue
    const data = event.data
    const usage = eventUsage(data)
    if (usage === null) continue
    const source = data && typeof data.message === 'object' ? data.message.source : null
    const text = messageModelText(source)
    if (!isCloudModelText(text)) continue
    cloudCount++
    const cost = usage.miss * prices.miss + usage.hit * prices.hit + usage.output * prices.out
    total += cost
    // Label prefers the model field (deepseek-v4.1-flash) over the provider
    // route (deepseek-account); the haystack only as a last resort.
    const sourceModel = source !== null && typeof source.model === 'string' && source.model !== '' ? source.model : text
    turns.push({
      turn: toFiniteNumber(data.turn) ?? cloudCount,
      model: text,
      modelLabel: modelLabel(sourceModel),
      input: usage.input,
      output: usage.output,
      hit: usage.hit,
      miss: usage.miss,
      cost,
      // Cache-split billing so the transcript card can break the turn cost
      // down the way the native usage card does (hit vs miss vs output).
      hitCost: usage.hit * prices.hit,
      missCost: usage.miss * prices.miss,
      outCost: usage.output * prices.out,
    })
  }
  return { total: Math.round(total * 1e12) / 1e12, turns, cloudCount }
}

/**
 * Session-cost service for the balance route: opens the stored session
 * read-only, folds its log, and prices it with the official usage export when
 * that is available. Never throws; failures come back as { ok: false }.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ query?: () => Promise<unknown> }} [usageService]
 */
export function createSessionCostService(ctx, usageService) {
  return {
    async query(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return { ok: false, error: { code: 'bad-request' } }
      try {
        const data = await ctx.sessionData.open(sessionId, { mode: 'read' })
        const events = data.snapshotEvents()
        let rows = []
        try {
          const usage = usageService && typeof usageService.query === 'function' ? await usageService.query() : null
          if (usage && typeof usage === 'object' && usage.ok === true && Array.isArray(usage.rows)) rows = usage.rows
        } catch { /* default prices cover a failed export */ }
        return { ok: true, ...computeSessionCost(events, resolvePrices(rows)), currency: 'CNY' }
      } catch {
        return { ok: false, error: { code: 'unavailable' } }
      }
    },
  }
}
