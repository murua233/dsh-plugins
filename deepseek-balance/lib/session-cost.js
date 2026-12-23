/**
 * Session cloud-spend estimation, Host side.
 *
 * The composer-dock pill asks the balance route for the current conversation's
 * spend; this module folds the stored session log (`assistant/message` events
 * carrying `usage`) into per-turn and total cloud cost. Only DeepSeek routes
 * bill the DeepSeek wallet, so local and third-party turns are skipped. Unit
 * prices follow DeepSeek's published two-model, two-phase table: a turn whose
 * model and Beijing-time billing phase are both resolvable is priced exactly
 * (official table × phase). Turns with an unresolvable model or phase fall back
 * to the official usage export rows (the same price*amount basis lib/usage.js
 * sums) and finally to a built-in indicative default table.
 */

/** Indicative fallback (CNY per million tokens), deepseek-flash off-peak per
 *  the 2026-12 official table; only used when the model AND phase are both
 *  unresolvable and the usage export is unavailable. */
export const DEFAULT_PRICES_PER_MILLION = Object.freeze({ inputMiss: 1, inputHit: 0.02, output: 4 })

/** Official two-model, two-phase prices (CNY per million tokens), per
 *  https://api-docs.deepseek.com/quick_start/pricing (2026-12). Off-peak is
 *  exactly half of peak; peak = Beijing weekdays 09:00-12:00 / 14:00-18:00
 *  excluding CN public holidays. */
export const OFFICIAL_PRICES_PER_MILLION = Object.freeze({
  flash: Object.freeze({
    miss: Object.freeze({ peak: 2, off: 1 }),
    hit: Object.freeze({ peak: 0.04, off: 0.02 }),
    out: Object.freeze({ peak: 8, off: 4 }),
  }),
  pro: Object.freeze({
    miss: Object.freeze({ peak: 9, off: 4.5 }),
    hit: Object.freeze({ peak: 0.3, off: 0.15 }),
    out: Object.freeze({ peak: 27, off: 13.5 }),
  }),
})

/** Pick the official price table by model text; null when unrecognised. */
export function modelPriceTable(text) {
  const lower = String(text ?? '').toLowerCase()
  if (/v4[-.]?pro/.test(lower)) return OFFICIAL_PRICES_PER_MILLION.pro
  if (/flash/.test(lower)) return OFFICIAL_PRICES_PER_MILLION.flash
  return null
}

// DeepSeek billing phase at one instant (Beijing time). Peak = Mon-Fri
// 09:00-12:00 / 14:00-18:00 excluding CN public holidays; half-open windows so
// 12:00/18:00 sharp are already off-peak. Mirrors the client pill logic.
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const PEAK_WINDOWS_MINUTES = Object.freeze([[9 * 60, 12 * 60], [14 * 60, 18 * 60]])
// Chinese public holiday dates as MMDD, per the State Council notices
// (2026: 国办发明电〔2025〕7号, 2027: 国办发明电〔2026〕10号). Makeup workdays
// need no entry: peak requires a Mon-Fri calendar day.
const CN_HOLIDAYS = Object.freeze({
  2026: '0101-0103,0215-0223,0404-0406,0501-0505,0619-0621,0925-0927,1001-1007',
  2027: '0101-0103,0205-0213,0403-0405,0501-0505,0609,0915,1001-1007',
})

function isCnHoliday(year, monthDay) {
  const spec = CN_HOLIDAYS[year]
  if (spec === undefined) return false
  for (const part of spec.split(',')) {
    const dash = part.indexOf('-')
    if (dash < 0) {
      if (part === monthDay) return true
      continue
    }
    const start = part.slice(0, dash)
    const end = part.slice(dash + 1)
    if (monthDay >= start && monthDay <= end) return true
  }
  return false
}

/** 'peak' | 'offpeak' | null (null when the timestamp is unusable). */
export function phaseAt(timestampMs) {
  if (timestampMs === null || timestampMs === undefined) return null
  const ms = Number(timestampMs)
  if (!Number.isFinite(ms)) return null
  const shifted = new Date(ms + BEIJING_OFFSET_MS)
  const year = shifted.getUTCFullYear()
  const monthDay = String(shifted.getUTCMonth() + 1).padStart(2, '0') + String(shifted.getUTCDate()).padStart(2, '0')
  if (isCnHoliday(year, monthDay)) return 'offpeak'
  const weekday = shifted.getUTCDay()
  if (weekday < 1 || weekday > 5) return 'offpeak'
  const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
  for (const [start, end] of PEAK_WINDOWS_MINUTES) {
    if (minutes >= start && minutes < end) return 'peak'
  }
  return 'offpeak'
}

/** Best-effort instant of a logged assistant/message event, or null. */
function eventTimeMs(data, event) {
  const candidates = [
    // Real session logs (session.v4.jsonl) carry the instant as top-level `time`.
    event && event.time,
    event && event.at,
    data && data.at,
    data && data.timestamp,
    data && data.message && data.message.createdAt,
    data && data.message && data.message.timestamp,
  ]
  for (const candidate of candidates) {
    const ms = Number(candidate)
    if (Number.isFinite(ms)) return ms
    if (typeof candidate === 'string') {
      const parsed = Date.parse(candidate)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return null
}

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
 *
 * `fallbackPrices` price turns whose model or phase is unresolvable; resolvable
 * turns use the official table × phase exactly.
 */
export function computeSessionCost(events, fallbackPrices) {
  const turns = []
  let total = 0
  let cloudCount = 0
  if (!Array.isArray(events)) return { total: 0, turns, cloudCount, allTurns: [] }
  // Turn boundaries from the log's turn lifecycle events, so each billed turn
  // can carry its wall-clock duration (turn/start -> turn/end).
  const turnStart = new Map()
  const turnEnd = new Map()
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (event.type !== 'turn/start' && event.type !== 'turn/end') continue
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    const boundaryTurn = toFiniteNumber(data.turn) ?? toFiniteNumber(event.turn)
    if (boundaryTurn === null) continue
    const ms = eventTimeMs(data, event)
    if (ms === null) continue
    if (event.type === 'turn/start') turnStart.set(boundaryTurn, ms)
    else turnEnd.set(boundaryTurn, ms)
  }
  // Generic per-turn durations for every assistant message (local and cloud
  // alike): the duration chip is a turn property, not a billing one. Aligned
  // with assistant-message order, which is the order the transcript renders
  // assistant footers in.
  const allTurns = []
  for (const event of events) {
    if (!event || typeof event !== 'object' || event.type !== 'assistant/message') continue
    const data = event.data
    const usage = eventUsage(data)
    if (usage === null) continue
    const allTurnNo = toFiniteNumber(data.turn) ?? (allTurns.length + 1)
    const allStart = turnStart.get(allTurnNo)
    const allEnd = turnEnd.get(allTurnNo)
    const entry = {
      turn: allTurnNo,
      durationMs: allStart !== undefined && allEnd !== undefined && allEnd > allStart ? allEnd - allStart : null,
      at: eventTimeMs(data, event),
      cloud: false,
    }
    allTurns.push(entry)
    const source = data && typeof data.message === 'object' ? data.message.source : null
    const text = messageModelText(source)
    if (!isCloudModelText(text)) continue
    cloudCount++
    const phase = phaseAt(eventTimeMs(data, event))
    const table = modelPriceTable(text)
    let prices = fallbackPrices
    let priceSource = 'fallback'
    if (table !== null && phase !== null) {
      const tier = phase === 'peak' ? 'peak' : 'off'
      prices = {
        miss: table.miss[tier] / 1e6,
        hit: table.hit[tier] / 1e6,
        out: table.out[tier] / 1e6,
      }
      priceSource = 'official'
    }
    const cost = usage.miss * prices.miss + usage.hit * prices.hit + usage.output * prices.out
    total += cost
    // Label prefers the model field (deepseek-v4.1-flash) over the provider
    // route (deepseek-account); the haystack only as a last resort.
    const sourceModel = source !== null && typeof source.model === 'string' && source.model !== '' ? source.model : text
    const turnNo = toFiniteNumber(data.turn) ?? cloudCount
    const startMs = turnStart.get(turnNo)
    const endMs = turnEnd.get(turnNo)
    const durationMs = startMs !== undefined && endMs !== undefined && endMs > startMs ? endMs - startMs : null
    // The per-message chip reads its own spend off the allTurns entry, so a
    // cloud message with tool steps carries its step-level cost inline.
    entry.cloud = true
    entry.modelLabel = modelLabel(sourceModel)
    entry.cost = cost
    entry.hitCost = usage.hit * prices.hit
    entry.missCost = usage.miss * prices.miss
    entry.outCost = usage.output * prices.out
    turns.push({
      turn: turnNo,
      model: text,
      modelLabel: modelLabel(sourceModel),
      input: usage.input,
      output: usage.output,
      hit: usage.hit,
      miss: usage.miss,
      cost,
      phase,
      priceSource,
      durationMs,
      // Cache-split billing so the transcript card can break the turn cost
      // down the way the native usage card does (hit vs miss vs output).
      hitCost: usage.hit * prices.hit,
      missCost: usage.miss * prices.miss,
      outCost: usage.output * prices.out,
    })
  }
  return { total: Math.round(total * 1e12) / 1e12, turns, cloudCount, allTurns }
}

/**
 * Session-cost service for the balance route: opens the stored session
 * read-only, folds its log, and prices it with the official usage export when
 * that is available. Never throws; failures come back as { ok: false }.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ query?: () => Promise<unknown> }} [usageService]
 */
export function createSessionCostService(ctx, usageService) {
  // Short-lived dedupe cache: bursty client triggers (step tick + self-heal +
  // visibility change) can fire together; folding the same session log twice
  // within a second is pure waste. 700ms keeps the window below any human-
  // visible turn latency so freshness never suffers.
  const recent = new Map()
  // Fold cache for long sessions: the log is append-only, so an unchanged
  // event count plus an unchanged price signature means the previous fold is
  // still exact. Without this every 120s backstop or self-heal on a
  // thousand-message session re-decompresses and re-folds the whole log.
  const folds = new Map()
  const priceSignature = (rows) => rows.map((row) => `${row.type}:${row.amount}:${row.price}`).join('|')
  return {
    async query(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return { ok: false, error: { code: 'bad-request' } }
      const hit = recent.get(sessionId)
      if (hit !== undefined && Date.now() - hit.at < 700) return hit.result
      try {
        const data = await ctx.sessionData.open(sessionId, { mode: 'read' })
        const events = data.snapshotEvents()
        let rows = []
        try {
          const usage = usageService && typeof usageService.query === 'function' ? await usageService.query() : null
          if (usage && typeof usage === 'object' && usage.ok === true && Array.isArray(usage.rows)) rows = usage.rows
        } catch { /* default prices cover a failed export */ }
        const signature = priceSignature(rows)
        const fold = folds.get(sessionId)
        if (fold !== undefined && fold.len === events.length && fold.sig === signature) {
          recent.set(sessionId, { at: Date.now(), result: fold.result })
          return fold.result
        }
        const result = { ok: true, ...computeSessionCost(events, resolvePrices(rows)), currency: 'CNY' }
        folds.set(sessionId, { len: events.length, sig: signature, result })
        while (folds.size > 50) folds.delete(folds.keys().next().value)
        recent.set(sessionId, { at: Date.now(), result })
        while (recent.size > 50) recent.delete(recent.keys().next().value)
        return result
      } catch {
        return { ok: false, error: { code: 'unavailable' } }
      }
    },
  }
}
