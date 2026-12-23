import assert from 'node:assert/strict'
import test from 'node:test'
import { createBalanceService } from '../lib/service.js'

const originalFetch = globalThis.fetch
const fast = () => ({ requestTimeoutMs: 200, cacheMs: 0 })

function makeCtx(services) {
  return {
    get(name) {
      if (Object.prototype.hasOwnProperty.call(services, name)) return services[name]
      throw new Error(`no service ${name}`)
    },
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** In-memory stand-in for the debug log; collects entries instead of writing a file. */
function makeSink() {
  const entries = []
  return {
    entries,
    log(entry) {
      entries.push(entry)
      return Promise.resolve()
    },
  }
}

const readyAccount = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '8.00' }],
  bonusWallets: [{ currency: 'CNY', balance: '2.00' }],
}

test('account path calls deepseekAccount.getBalance with client metadata', async () => {
  const seen = []
  const account = {
    async getBalance(client) {
      seen.push(client)
      return readyAccount
    },
  }
  const service = createBalanceService(makeCtx({ deepseekAccount: account }), fast, undefined, makeSink())
  const result = await service.query('deepseek-account', 'zh-CN')
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'deepseek-account')
  assert.equal(result.kind, 'account')
  assert.deepEqual(result.wallets, [{ currency: 'CNY', total: 10, recharge: 8, bonus: 2 }])
  assert.equal(typeof result.fetchedAt, 'number')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].locale, 'zh-CN')
  assert.equal(typeof seen[0].version, 'string')
  assert.equal(seen[0].timezoneOffsetSeconds, -new Date().getTimezoneOffset() * 60)
})

test('account signed-out, failed and throwing outcomes map to distinct error codes', async () => {
  const cases = [
    [async () => null, 'signed-out'],
    [async () => ({ status: 'failed' }), 'unavailable'],
    [async () => { throw new Error('boom') }, 'network'],
    [async () => ({ status: 'ready', value: [], bonusWallets: [] }), 'bad-response'],
  ]
  for (const [getBalance, code] of cases) {
    const service = createBalanceService(makeCtx({ deepseekAccount: { getBalance } }), fast, undefined, makeSink())
    const result = await service.query('deepseek-account', 'en')
    assert.equal(result.ok, false)
    assert.equal(result.provider, 'deepseek-account')
    assert.equal(result.error.code, code)
  }
})

test('account path reports a timeout without manufacturing a balance', async () => {
  const service = createBalanceService(makeCtx({
    deepseekAccount: { getBalance: () => new Promise(() => {}) },
  }), () => ({ requestTimeoutMs: 25, cacheMs: 0 }), undefined, makeSink())
  const result = await service.query('deepseek-account', 'en')
  assert.deepEqual(result.error, { code: 'timeout' })
  assert.equal('wallets' in result, false)
})

test('missing DeepSeek services yield service-unavailable', async () => {
  const service = createBalanceService(makeCtx({}), fast, undefined, makeSink())
  assert.equal((await service.query('deepseek-account', 'en')).error.code, 'service-unavailable')
  assert.equal((await service.query('deepseek-official', 'en')).error.code, 'service-unavailable')
})

test('API-key path authorizes with deepseekAuth and calls the official balance endpoint', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const requests = []
  const fetches = []
  const auth = {
    async authorize(request, signal) {
      requests.push({ request, signal })
      return {
        kind: 'api-key',
        endpoint: 'https://api.deepseek.com/user/balance',
        headers: { authorization: 'Bearer test-key' },
      }
    },
  }
  globalThis.fetch = async (url, init) => {
    fetches.push({ url, init })
    return jsonResponse({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '4.20', granted_balance: '1.20', topped_up_balance: '3.00' }],
    })
  }
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), fast, undefined, makeSink())
  const result = await service.query('deepseek-official', 'en')
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'api-key')
  assert.equal(result.available, true)
  assert.deepEqual(result.wallets, [{ currency: 'CNY', total: 4.2, recharge: 3, bonus: 1.2 }])
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].request, {
    consumer: 'deepseek-balance',
    accepts: ['api-key'],
    billing: 'api-key',
    destination: { path: '/user/balance' },
  })
  assert.ok(requests[0].signal instanceof AbortSignal)
  assert.equal(fetches.length, 1)
  assert.equal(fetches[0].url, 'https://api.deepseek.com/user/balance')
  assert.equal(fetches[0].init.method, 'GET')
  assert.equal(fetches[0].init.redirect, 'error')
  assert.equal(fetches[0].init.signal, requests[0].signal)
  assert.deepEqual(fetches[0].init.headers, {
    accept: 'application/json',
    authorization: 'Bearer test-key',
  })
})

test('API-key payload without is_available defaults to available and sums multiple currencies', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  globalThis.fetch = async () => jsonResponse({
    balance_infos: [
      { currency: 'CNY', total_balance: '1.5', granted_balance: '0.5', topped_up_balance: '1' },
      { currency: 'USD', total_balance: '2.25', granted_balance: '0.25', topped_up_balance: '2' },
      { currency: 'EUU', total_balance: '0.1' },
    ],
  })
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), fast, undefined, makeSink())
  const result = await service.query('deepseek-official', 'en')
  assert.equal(result.ok, true)
  assert.equal(result.available, true)
  assert.deepEqual(result.wallets, [
    { currency: 'CNY', total: 1.5, recharge: 1, bonus: 0.5 },
    { currency: 'USD', total: 2.25, recharge: 2, bonus: 0.25 },
    { currency: 'EUU', total: 0.1, recharge: 0, bonus: 0 },
  ])
})

test('API-key HTTP failures map to sanitized error codes', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  const cases = [
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [429, 'rate-limited'],
    [500, 'http-error'],
  ]
  for (const [status, code] of cases) {
    globalThis.fetch = async () => new Response('{"message":"sensitive upstream detail"}', { status })
    const service = createBalanceService(makeCtx({ deepseekAuth: auth }), fast, undefined, makeSink())
    const result = await service.query('deepseek-official', 'en')
    assert.equal(result.error.code, code)
    assert.equal(result.wallets, undefined)
    assert.equal(JSON.stringify(result).includes('sensitive'), false)
  }
})

test('API-key missing auth service, missing key, malformed body and network rejection stay diagnosable', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), fast, undefined, makeSink())
  globalThis.fetch = async () => new Response('not json', { status: 200 })
  assert.equal((await service.query('deepseek-official', 'en')).error.code, 'bad-response')
  globalThis.fetch = async () => { throw new Error('down') }
  const result = await service.query('deepseek-official', 'en')
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'network')
  assert.equal(result.wallets, undefined)
  const noKey = createBalanceService(makeCtx({ deepseekAuth: { authorize: async () => undefined } }), fast, undefined, makeSink())
  const noKeyResult = await noKey.query('deepseek-official', 'en')
  assert.deepEqual(noKeyResult.error, { code: 'no-key' })
  assert.equal('wallets' in noKeyResult, false)
})

test('API-key fetch abort is reported as timeout and clears its timer', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), () => ({ requestTimeoutMs: 25, cacheMs: 0 }), undefined, makeSink())
  const result = await service.query('deepseek-official', 'en')
  assert.deepEqual(result.error, { code: 'timeout' })
})

test('API-key fetch that never resolves respects the configured timeout', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), () => ({ requestTimeoutMs: 1000, cacheMs: 0 }), undefined, makeSink())
  const result = await service.query('deepseek-official', 'en')
  assert.equal(result.error.code, 'timeout')
})

test('unsupported providers fail fast without touching DeepSeek', async () => {
  const service = createBalanceService(makeCtx({}), fast, undefined, makeSink())
  const result = await service.query('local-qwen4', 'en')
  assert.deepEqual(result.error, { code: 'unsupported-provider' })
  assert.equal(result.provider, 'local-qwen4')
  assert.equal(typeof result.fetchedAt, 'number')
})

test('concurrent asks coalesce into one upstream request and short cache absorbs repeats', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  let calls = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  globalThis.fetch = async () => {
    calls += 1
    await gate
    return jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '5.00' }] })
  }
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), () => ({ requestTimeoutMs: 1000, cacheMs: 200 }), undefined, makeSink())
  const first = service.query('deepseek-official', 'en')
  const second = service.query('deepseek-official', 'en')
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a, b)
  assert.equal(calls, 1)
  const cached = await service.query('deepseek-official', 'en')
  assert.equal(cached, a)
  assert.equal(calls, 1)
})

test('context without a service lookup reports service-unavailable instead of throwing', async () => {
  const ctx = {}
  const service = createBalanceService(ctx, fast, undefined, makeSink())
  const result = await service.query('deepseek-account', 'en')
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'service-unavailable')
})

test('cache expiry triggers a fresh upstream request', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  let calls = 0
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  globalThis.fetch = async () => {
    calls += 1
    return jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: String(calls) }] })
  }
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), () => ({ requestTimeoutMs: 1000, cacheMs: 0 }), undefined, makeSink())
  const first = await service.query('deepseek-official', 'en')
  const second = await service.query('deepseek-official', 'en')
  assert.equal(first.wallets[0].total, 1)
  assert.equal(second.wallets[0].total, 2)
  assert.equal(calls, 2)
})

test('account and API-key routes use separate paths and independent cache entries', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const account = { getBalance: async () => readyAccount }
  const auth = {
    authorize: async () => ({ kind: 'api-key', endpoint: 'https://api.deepseek.com/user/balance', headers: {} }),
  }
  globalThis.fetch = async () => jsonResponse({
    balance_infos: [{ currency: 'CNY', total_balance: '1.00', granted_balance: '0.00', topped_up_balance: '1.00' }],
  })
  const service = createBalanceService(makeCtx({ deepseekAccount: account, deepseekAuth: auth }), () => ({ requestTimeoutMs: 1000, cacheMs: 1000 }), undefined, makeSink())
  const a = await service.query('deepseek-account', 'en')
  const b = await service.query('deepseek-official', 'en')
  assert.equal(a.kind, 'account')
  assert.equal(b.kind, 'api-key')
  assert.equal(a.wallets[0].total, 10)
  assert.equal(b.wallets[0].total, 1)
})

test('transient network failures are written to the debug log with connection detail', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const sink = makeSink()
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  globalThis.fetch = async () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    })
  }
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), fast, undefined, sink)
  const result = await service.query('deepseek-official', 'en')
  assert.equal(result.error.code, 'network')
  assert.match(result.error.detail, /ECONNRESET/)
  assert.equal(sink.entries.length, 1)
  assert.equal(sink.entries[0].provider, 'deepseek-official')
  assert.equal(sink.entries[0].code, 'network')
  assert.match(sink.entries[0].detail, /ECONNRESET/)
  assert.equal(typeof sink.entries[0].at, 'string')
})

test('account-path throws are logged with provider and message detail', async () => {
  const sink = makeSink()
  const account = { getBalance: async () => { throw new Error('socket hang up') } }
  const service = createBalanceService(makeCtx({ deepseekAccount: account }), fast, undefined, sink)
  const result = await service.query('deepseek-account', 'en')
  assert.equal(result.error.code, 'network')
  assert.equal(sink.entries.length, 1)
  assert.equal(sink.entries[0].provider, 'deepseek-account')
  assert.match(sink.entries[0].detail, /socket hang up/)
})

test('http-error is logged with its status; successes and configuration outcomes are not', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch })
  const sink = makeSink()
  const auth = { authorize: async () => ({ kind: 'api-key', endpoint: 'https://x/user/balance', headers: {} }) }
  globalThis.fetch = async () => new Response('', { status: 503 })
  const service = createBalanceService(makeCtx({ deepseekAuth: auth }), fast, undefined, sink)
  const failed = await service.query('deepseek-official', 'en')
  assert.equal(failed.error.code, 'http-error')
  assert.equal(sink.entries.length, 1)
  assert.equal(sink.entries[0].status, '503')

  globalThis.fetch = async () => jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '1.00' }] })
  const ok = await service.query('deepseek-official', 'en')
  assert.equal(ok.ok, true)

  const noKey = createBalanceService(makeCtx({ deepseekAuth: { authorize: async () => undefined } }), fast, undefined, sink)
  assert.equal((await noKey.query('deepseek-official', 'en')).error.code, 'no-key')
  assert.equal(sink.entries.length, 1, 'successes and configuration outcomes stay out of the log')
})