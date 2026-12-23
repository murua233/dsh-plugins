import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeSessionCost,
  eventUsage,
  pricesFromRows,
  resolvePrices,
  defaultPricesPerToken,
  messageModelText,
  isCloudModelText,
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

test('eventUsage splits cache hit from miss and rejects usage-less payloads', () => {
  assert.deepEqual(
    eventUsage({ usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 30 } }),
    { input: 100, output: 50, hit: 30, miss: 70 },
  )
  assert.deepEqual(eventUsage({ usage: { outputTokens: 7 } }), { input: 0, output: 7, hit: 0, miss: 0 })
  assert.equal(eventUsage({ role: 'user' }), null)
  assert.equal(eventUsage(null), null)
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

test('cloud gate and model-label helpers', () => {
  assert.equal(isCloudModelText('deepseek-account deepseek-v4.1-flash'), true)
  assert.equal(isCloudModelText('local-qwen4'), false)
  assert.equal(isCloudModelText(''), false)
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
