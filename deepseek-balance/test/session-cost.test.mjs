import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeSessionCost,
  eventUsage,
  pricesFromRows,
  resolvePrices,
  defaultPricesPerToken,
  messageModelText,
  isCloudProvider,
  modelLabel,
  createSessionCostService,
} from '../lib/session-cost.js'

// Real log shape per the dsh-session contract: assistant/message events carry
// data.message.source {provider, model} and data.usage TokenUsage.
const cloudEvent = (turn, provider, model, usage) => ({
  type: 'assistant/message',
  seq: turn,
  turn,
  data: {
    turn,
    step: 1,
    message: { role: 'assistant', source: { kind: 'model', provider, model } },
    usage,
  },
})

const events = [
  { type: 'user/message', seq: 1, data: { role: 'user' } },
  cloudEvent(1, 'deepseek-account', 'deepseek-v4.1-flash', { inputTokens: 1000000, outputTokens: 1000000, cacheReadTokens: 0 }),
  cloudEvent(2, 'local', 'local-qwen4', { inputTokens: 999, outputTokens: 999 }),
  cloudEvent(3, 'deepseek-official', 'deepseek-chat', { inputTokens: 10 }),
  {
    type: 'assistant/message',
    seq: 4,
    turn: 4,
    data: { turn: 4, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-chat' } }, stream: [] },
  },
]

test('computeSessionCost folds only cloud assistant/message events with usage', () => {
  const cost = computeSessionCost(events, defaultPricesPerToken())
  assert.equal(cost.cloudCount, 2)
  // turn 1: 1M cache-miss input at ¥1/M + 1M output at ¥4/M = ¥5; turn 3: 10 miss input = ¥0.00001.
  // (Timestamp-less events fall back to the built-in default table.)
  assert.ok(Math.abs(cost.total - 5.00001) < 1e-9, String(cost.total))
  assert.equal(cost.turns.length, 2)
  assert.equal(cost.turns[0].turn, 1)
  assert.equal(cost.turns[0].modelLabel, 'deepseek-v4.1-flash')
  assert.equal(cost.turns[1].miss, 10)
})

test('computeSessionCost tolerates missing or empty event lists', () => {
  assert.equal(computeSessionCost(null, defaultPricesPerToken()).cloudCount, 0)
  assert.equal(computeSessionCost([], defaultPricesPerToken()).total, 0)
  assert.deepEqual(computeSessionCost([], defaultPricesPerToken()).turns, [])
})

test('footer entries carry the whole-turn total across every step, not just the last call', () => {
  const step = (turn, stepNo, usage) => ({
    type: 'assistant/message',
    seq: turn * 100 + stepNo,
    data: {
      turn,
      step: stepNo,
      message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' } },
      usage,
    },
  })
  const events = [
    step(1, 1, { inputTokens: 1_000_000, outputTokens: 0 }),
    step(1, 2, { inputTokens: 0, outputTokens: 1_000_000 }),
    step(2, 1, { inputTokens: 10_000, outputTokens: 0 }),
  ]
  const cost = computeSessionCost(events, defaultPricesPerToken())
  assert.equal(cost.turns.length, 3) // per-call rows remain available for step detail
  assert.equal(cost.allTurns.length, 3) // one timing anchor per assistant message
  // Turn 1: ¥1 input + ¥4 output = ¥5 across its two calls.
  assert.ok(Math.abs(cost.allTurns[0].cost - 5) < 1e-12, String(cost.allTurns[0].cost))
  assert.equal(cost.allTurns[0].steps, 2)
  assert.ok(Math.abs(cost.allTurns[1].cost - 5) < 1e-12, String(cost.allTurns[1].cost))
  assert.equal(cost.allTurns[1].steps, 2)
  // Turn 2: ¥0.01 input, one call.
  assert.ok(Math.abs(cost.allTurns[2].cost - 0.01) < 1e-12, String(cost.allTurns[2].cost))
  assert.equal(cost.allTurns[2].steps, 1)
  // Sum of the whole-turn aggregates equals the session total: no step is lost or double counted.
  assert.ok(Math.abs(cost.allTurns[0].cost + cost.allTurns[2].cost - cost.total) < 1e-12)
  assert.ok(Math.abs(cost.allTurns[0].hitCost + cost.allTurns[0].missCost + cost.allTurns[0].outCost - cost.allTurns[0].cost) < 1e-12)
})

test('eventUsage splits cache hit from miss and rejects usage-less payloads', () => {
  assert.deepEqual(
    eventUsage({ usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 30 } }),
    { input: 100, output: 50, hit: 30, write: 0, miss: 100 },
  )
  assert.deepEqual(eventUsage({ usage: { outputTokens: 7 } }), { input: 0, output: 7, hit: 0, write: 0, miss: 0 })
  assert.equal(eventUsage({ role: 'user' }), null)
  assert.equal(eventUsage(null), null)
})

test('eventUsage follows the DSH TokenUsage contract: inputTokens is uncached input only', () => {
  // Real assistant/message usage shape from a DeepSeek session: 2488 uncached
  // input tokens + 23680 cache-read tokens + 49 output = 26217 total. The old
  // `input - cacheRead` formula clamped the whole miss charge to zero.
  const usage = eventUsage({
    usage: { inputTokens: 2488, outputTokens: 49, cacheReadTokens: 23680, cacheWriteTokens: 0, totalTokens: 26217 },
  })
  assert.deepEqual(usage, { input: 2488, output: 49, hit: 23680, write: 0, miss: 2488 })
  // Counts are disjoint, so billed input is input + cacheRead + cacheWrite.
  assert.equal(usage.miss + usage.hit + usage.write, 26168)
  // A cache write with no separate tariff is charged on the miss side.
  assert.equal(eventUsage({ usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 5, cacheWriteTokens: 7 } }).miss, 17)
})

test('computeSessionCost charges real cache-miss input instead of zeroing it', () => {
  const real = [{
    type: 'assistant/message',
    seq: 1,
    time: Date.UTC(2026, 11, 23, 16, 1, 0), // 00:01 Beijing, off-peak
    data: {
      turn: 1,
      message: { source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' } },
      usage: { inputTokens: 138067, outputTokens: 53910, cacheReadTokens: 7872512, cacheWriteTokens: 0 },
    },
  }]
  const cost = computeSessionCost(real, defaultPricesPerToken())
  // 138067 × ¥1/M (miss) + 7872512 × ¥0.02/M (hit) + 53910 × ¥4/M (out)
  const expected = 0.138067 + 0.15745024 + 0.21564
  assert.ok(Math.abs(cost.total - expected) < 1e-9, String(cost.total))
  assert.equal(cost.turns[0].miss, 138067)
  assert.equal(cost.turns[0].hit, 7872512)
  assert.ok(cost.turns[0].missCost > 0)
})

test('a third-party route whose model name contains deepseek is not charged as official cloud', () => {
  const thirdParty = [{
    type: 'assistant/message',
    seq: 1,
    time: Date.UTC(2026, 11, 23, 16, 1, 0),
    data: {
      turn: 1,
      message: { source: { kind: 'model', provider: 'openrouter', model: 'deepseek/deepseek-chat' } },
      usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 },
    },
  }]
  const cost = computeSessionCost(thirdParty, defaultPricesPerToken())
  assert.equal(cost.cloudCount, 0)
  assert.equal(cost.total, 0)
  assert.equal(cost.turns.length, 0)
  // It is still a real assistant message for the provider-agnostic duration chip.
  assert.equal(cost.allTurns.length, 1)
  assert.equal(cost.allTurns[0].cloud, false)
})

test('prices prefer official export rows and fall back to the default table', () => {
  const rows = [
    { type: 'input_cache_miss_tokens', amount: 1000, price: 0.000002 },
    { type: 'input_cache_hit_tokens', amount: 500, price: 0.0000002 },
    { type: 'output_tokens', amount: 200, price: 0.000003 },
  ]
  assert.deepEqual(pricesFromRows(rows), { miss: 0.000002, hit: 0.0000002, out: 0.000003 })
  assert.equal(pricesFromRows(null), null)
  assert.equal(pricesFromRows([{ type: 'input_tokens', amount: 1, price: 0.0000025 }]).miss, 0.0000025)
  const fallback = defaultPricesPerToken()
  assert.ok(Math.abs(fallback.miss - 1e-6) < 1e-15)
  assert.ok(Math.abs(fallback.hit - 2e-8) < 1e-15)
  assert.ok(Math.abs(fallback.out - 4e-6) < 1e-15)
  assert.deepEqual(resolvePrices(null), fallback)
  assert.deepEqual(resolvePrices(rows), { miss: 0.000002, hit: 0.0000002, out: 0.000003 })
})

test('pricesFromRows collapses multiple export rows per token type by amount weight', () => {
  const rows = [
    { type: 'input_cache_miss_tokens', amount: 1000, price: 0.000002 },
    { type: 'input_cache_miss_tokens', amount: 3000, price: 0.000004 },
    { type: 'input_tokens', amount: 9999, price: 0.5 }, // ignored: an explicit miss row exists
    { type: 'input_cache_hit_tokens', amount: 100, price: 0.0000002 },
    { type: 'output_tokens', amount: 0, price: 0.000004 },
  ]
  const prices = pricesFromRows(rows)
  assert.ok(Math.abs(prices.miss - (1000 * 0.000002 + 3000 * 0.000004) / 4000) < 1e-15)
  assert.equal(prices.hit, 0.0000002)
  assert.equal(prices.out, 0.000004)
})

test('cloud gate and model-label helpers', () => {
  assert.equal(isCloudProvider('deepseek-account'), true)
  assert.equal(isCloudProvider('deepseek-official'), true)
  assert.equal(isCloudProvider('local-qwen4'), false)
  assert.equal(isCloudProvider('openrouter-deepseek'), false)
  assert.equal(isCloudProvider(''), false)
  assert.ok(messageModelText({ provider: 'DeepSeek-Account', model: 'X' }).includes('deepseek-account'))
  assert.equal(messageModelText(null), '')
  assert.equal(modelLabel('deepseek-account deepseek-v4.1-flash'), 'deepseek-account')
  assert.equal(modelLabel('plainmodel rest'), 'plainmodel')
})

test('createSessionCostService folds the stored log and prices it', async () => {
  const rows = [{ type: 'output_tokens', amount: 1, price: 0.000003 }]
  const ctx = { sessionData: { open: async () => ({ snapshotEvents: () => events }) } }
  const service = createSessionCostService(ctx, { query: async () => ({ ok: true, rows }) })
  const result = await service.query('sid-1')
  assert.equal(result.ok, true)
  assert.equal(result.cloudCount, 2)
  assert.equal(result.currency, 'CNY')
  assert.equal((await service.query('')).ok, false)
  const broken = createSessionCostService({ sessionData: { open: async () => { throw new Error('nope') } } })
  assert.equal((await broken.query('sid')).ok, false)
})

test('sessionOnly fold never starts a usage fetch and uses only cached rows', async () => {
  let usageQueries = 0
  let peeked = 0
  const ctx = { sessionData: { open: async () => ({ snapshotEvents: () => events }) } }
  const service = createSessionCostService(ctx, {
    async query() { usageQueries += 1; return { ok: true, rows: [] } },
    peek() { peeked += 1; return null },
  })
  const result = await service.query('sid-cached-only', { allowUsageFetch: false })
  assert.equal(result.ok, true)
  assert.equal(usageQueries, 0)
  assert.ok(peeked > 0)
  // The default fold path (allowed to fetch) still asks the usage service.
  const full = await service.query('sid-full', { allowUsageFetch: true })
  assert.equal(full.ok, true)
  assert.ok(usageQueries > 0)
})
