import assert from 'node:assert/strict'
import test from 'node:test'
import { createBalanceHttpHandler, sendJson } from '../lib/http.js'

const OWNER = { principal: { kind: 'owner' } }
const GUEST = { principal: { kind: 'viewer' } }

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    ended: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    end(chunk) { if (chunk !== undefined) this.body += String(chunk); this.ended = true },
  }
}

function makeReq(method, url) {
  return { method, url }
}

test('owner GET for an eligible provider returns a no-store JSON snapshot', async () => {
  const seen = []
  const service = {
    async query(provider, locale) {
      seen.push([provider, locale])
      return { ok: true, provider, kind: 'account', wallets: [{ currency: 'CNY', total: 12, recharge: 10, bonus: 2 }], fetchedAt: 123 }
    },
  }
  const res = makeRes()
  await createBalanceHttpHandler(service)(makeReq('GET', '/dsh-deepseek-balance/query?provider=deepseek-account&locale=zh-CN'), res, OWNER)
  assert.equal(res.statusCode, 200)
  assert.equal(res.ended, true)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.headers['x-content-type-options'], 'nosniff')
  assert.deepEqual(seen, [['deepseek-account', 'zh-CN']])
  assert.deepEqual(JSON.parse(res.body), {
    ok: true,
    provider: 'deepseek-account',
    kind: 'account',
    wallets: [{ currency: 'CNY', total: 12, recharge: 10, bonus: 2 }],
    fetchedAt: 123,
    todayUsed: null,
    sessionCost: null,
  })
})

test('todayUsed from the usage service rides along in the snapshot', async () => {
  const service = {
    async query() {
      return { ok: true, provider: 'deepseek-account', kind: 'account', wallets: [], fetchedAt: 1 }
    },
  }
  const usageService = {
    async query() {
      return { ok: true, cost: 7, currency: 'CNY', window: { start: 100, end: 200 }, fetchedAt: 2 }
    },
  }
  const res = makeRes()
  await createBalanceHttpHandler(service, usageService)(makeReq('GET', '/dsh-deepseek-balance/query?provider=deepseek-account'), res, OWNER)
  assert.equal(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, true)
  assert.deepEqual(body.todayUsed, { ok: true, cost: 7, currency: 'CNY', window: { start: 100, end: 200 }, fetchedAt: 2 })
})

test('sessionId rides to the session-cost service and its fold rides back', async () => {
  const service = {
    async query() {
      return { ok: true, provider: 'deepseek-account', kind: 'account', wallets: [], fetchedAt: 1 }
    },
  }
  let seenSessionId = null
  const sessionCostService = {
    async query(sessionId) {
      seenSessionId = sessionId
      return { ok: true, total: 0.25, turns: [], cloudCount: 1, currency: 'CNY' }
    },
  }
  const res = makeRes()
  await createBalanceHttpHandler(service, null, sessionCostService)(
    makeReq('GET', '/dsh-deepseek-balance/query?provider=deepseek-account&sessionId=sid-9'),
    res,
    OWNER,
  )
  assert.equal(res.statusCode, 200)
  assert.equal(seenSessionId, 'sid-9')
  const body = JSON.parse(res.body)
  assert.deepEqual(body.sessionCost, { ok: true, total: 0.25, turns: [], cloudCount: 1, currency: 'CNY' })
})

test('non-owner and missing peers are refused before any lookup', async () => {
  let called = 0
  const service = { async query() { called += 1; return { ok: true } } }
  const handler = createBalanceHttpHandler(service)
  for (const peer of [GUEST, undefined, { principal: { kind: 'admin' } }]) {
    const res = makeRes()
    await handler(makeReq('GET', '/dsh-deepseek-balance/query?provider=deepseek-account'), res, peer)
    assert.equal(res.statusCode, 403)
    assert.equal(JSON.parse(res.body).error.code, 'forbidden')
  }
  assert.equal(called, 0)
})

test('non-GET methods are rejected with Allow: GET', async () => {
  let called = 0
  const handler = createBalanceHttpHandler({ async query() { called += 1; return { ok: true } } })
  const res = makeRes()
  await handler(makeReq('POST', '/dsh-deepseek-balance/query?provider=deepseek-account'), res, OWNER)
  assert.equal(res.statusCode, 405)
  assert.equal(res.headers.allow, 'GET')
  assert.equal(res.ended, true)
  assert.equal(called, 0)
})

test('unknown providers keep the route alive with a failed balance arm', async () => {
  let called = 0
  const handler = createBalanceHttpHandler({ async query() { called += 1; return { ok: true } } })
  for (const url of [
    '/dsh-deepseek-balance/query',
    '/dsh-deepseek-balance/query?provider=local-qwen4',
    '/dsh-deepseek-balance/query?provider=deepseek-account-extra',
  ]) {
    const res = makeRes()
    await handler(makeReq('GET', url), res, OWNER)
    // The session-cost arm is provider-agnostic: an unsupported provider still
    // gets a 200 with sessionCost, only the balance wallet arm fails.
    assert.equal(res.statusCode, 200)
    assert.equal(JSON.parse(res.body).error.code, 'unsupported-provider')
  }
  assert.equal(called, 0)
})

test('a throwing service is turned into an internal-error envelope', async () => {
  const handler = createBalanceHttpHandler({ async query() { throw new Error('secret internal stack') } })
  const res = makeRes()
  await handler(makeReq('GET', '/dsh-deepseek-balance/query?provider=deepseek-official'), res, OWNER)
  assert.equal(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, false)
  assert.equal(body.error.code, 'internal-error')
  assert.equal(res.body.includes('secret'), false)
})

test('locale is bounded before it reaches the service', async () => {
  let seen
  const handler = createBalanceHttpHandler({ async query(_provider, locale) { seen = locale; return { ok: true } } })
  const long = 'x'.repeat(200)
  const res = makeRes()
  await handler(makeReq('GET', `/dsh-deepseek-balance/query?provider=deepseek-account&locale=${long}`), res, OWNER)
  assert.equal(seen.length, 35)
})

test('sendJson always marks responses uncached and JSON', () => {
  const res = makeRes()
  sendJson(res, 418, { ok: false, error: { code: 'teapot' } })
  assert.equal(res.statusCode, 418)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: { code: 'teapot' } })
})

test('sessionOnly never touches balance or usage services and tells sessionCost to skip usage fetch', async () => {
  let balanceCalls = 0
  let usageCalls = 0
  let seenOptions = null
  const service = { async query() { balanceCalls += 1; return { ok: true } } }
  const usageService = { async query() { usageCalls += 1; return { ok: true, cost: 9, currency: 'CNY' } } }
  const sessionCostService = {
    async query(sessionId, options) { seenOptions = options; return { ok: true, total: 0.1, cloudCount: 1, turns: [], allTurns: [] } },
  }
  const handler = createBalanceHttpHandler(service, usageService, sessionCostService)
  for (const provider of ['deepseek-account', 'local-qwen4']) {
    const res = makeRes()
    await handler(makeReq('GET', `/dsh-deepseek-balance/query?provider=${provider}&sessionId=sid-1&sessionOnly=1`), res, OWNER)
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['cache-control'], 'no-store')
    const body = JSON.parse(res.body)
    assert.equal(body.ok, true)
    assert.equal(body.sessionOnly, true)
    assert.equal(body.todayUsed, null)
    assert.equal(body.sessionCost.total, 0.1)
  }
  // Give any accidentally-started promise a macrotask to run its body.
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(balanceCalls, 0)
  assert.equal(usageCalls, 0)
  assert.deepEqual(seenOptions, { allowUsageFetch: false })
})

test('full snapshot strips per-token export rows from todayUsed before sending it to the browser', async () => {
  const service = { async query() { return { ok: true, provider: 'deepseek-account', wallets: [], fetchedAt: 1 } } }
  const usageService = {
    async query() {
      return { ok: true, cost: 7, currency: 'CNY', window: { start: 1, end: 2 }, fetchedAt: 3, rows: [{ type: 'output_tokens', amount: 1, price: 1 }] }
    },
  }
  const res = makeRes()
  await createBalanceHttpHandler(service, usageService)(makeReq('GET', '/dsh-deepseek-balance/query?provider=deepseek-account'), res, OWNER)
  const body = JSON.parse(res.body)
  assert.deepEqual(body.todayUsed, { ok: true, cost: 7, currency: 'CNY', window: { start: 1, end: 2 }, fetchedAt: 3 })
  assert.equal('rows' in body.todayUsed, false)
})
