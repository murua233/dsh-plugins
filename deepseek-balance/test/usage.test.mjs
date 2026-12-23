import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import {
  beijingTodayWindow,
  parseUsageCsv,
  sumTokenCost,
  extractFirstCsvEntry,
  createUsageService,
} from '../lib/usage.js'

const CSV = [
  'api_key_name,type,amount,price,utc_date,model',
  'default,output_tokens,1500,0.002,2026-12-18,deepseek-chat',
  'default,input_cache_hit_tokens,20000,0.0002,2026-12-18,deepseek-chat',
  'default,request_count,3,0,2026-12-18,',
].join('\r\n')

function buildZip(name, data, method = 0) {
  const nameBuf = Buffer.from(name, 'utf8')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  const localPart = Buffer.concat([local, nameBuf, data])
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(method, 10)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(nameBuf.length, 28)
  central.writeUInt32LE(0, 42) // the local file header sits at offset 0 of the archive
  const centralPart = Buffer.concat([central, nameBuf])
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(centralPart.length, 12)
  eocd.writeUInt32LE(localPart.length, 16)
  return Buffer.concat([localPart, centralPart, eocd])
}

function fakeResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  }
}

function fakeCtx(session) {
  return {
    get: name => name === 'deepseekAccount'
      ? { getPlatformSession: async () => session }
      : undefined,
  }
}

test('beijingTodayWindow anchors on Beijing midnight and ends on an hour boundary', () => {
  // 2026-12-18 10:30 Beijing = 02:30 UTC; the end ceil's to the next hour
  // boundary (11:00 Beijing), so the window spans 11 hours.
  const midMorning = Date.UTC(2026, 11, 18, 2, 30, 0)
  const mid = beijingTodayWindow(midMorning)
  assert.equal(mid.start, Date.UTC(2026, 11, 17, 16, 0, 0) / 1000)
  assert.equal(mid.end - mid.start, 11 * 3600)
  // Exactly Beijing midnight: at least one hour wide.
  const midnight = Date.UTC(2026, 11, 17, 16, 0, 0)
  const start = beijingTodayWindow(midnight)
  assert.equal(start.start, midnight / 1000)
  assert.equal(start.end, midnight / 1000 + 3600)
  // 23:59:59 Beijing on the 18th: the day is nearly over, one second left.
  const late = Date.UTC(2026, 11, 18, 15, 59, 59)
  const endOfDay = beijingTodayWindow(late)
  assert.equal(endOfDay.end - endOfDay.start, 24 * 3600 - 1 + 1) // ceil to next hour
})

test('parseUsageCsv reads token rows and ignores non-token rows in the sum', () => {
  const rows = parseUsageCsv(CSV)
  assert.ok(Array.isArray(rows))
  assert.equal(rows.length, 3)
  assert.equal(sumTokenCost(rows), 7)
  const quoted = parseUsageCsv('api_key_name,type,amount,price,utc_date,model\n"key, with ""quotes""",output_tokens,100,0.01,2026-12-18,deepseek-chat\n')
  assert.equal(sumTokenCost(quoted), 1)
  assert.equal(parseUsageCsv('no,header\n1,2\n'), null)
  assert.equal(parseUsageCsv(''), null)
})

test('extractFirstCsvEntry handles stored and deflated archives', () => {
  const stored = extractFirstCsvEntry(buildZip('key-amount.csv', Buffer.from(CSV)), name => name.includes('amount'))
  assert.equal(stored.toString('utf8'), CSV)
  const compressed = Buffer.from(CSV)
  const deflated = extractFirstCsvEntry(buildZip('export/key-amount.csv', deflateRawSync(compressed), 8), name => name.includes('amount'))
  assert.equal(deflated.toString('utf8'), CSV)
  assert.equal(extractFirstCsvEntry(buildZip('other.csv', Buffer.from(CSV)), name => name.includes('amount')), null)
  assert.equal(extractFirstCsvEntry(Buffer.from('not a zip'), () => true), null)
  assert.equal(extractFirstCsvEntry(null, () => true), null)
})

test('usage service reports the Beijing-day cost through the fetch seam', async () => {
  const zip = buildZip('key-amount.csv', Buffer.from(CSV))
  const calls = []
  const service = createUsageService(fakeCtx({ token: 'tok', origin: 'https://platform.deepseek.com' }), () => ({}), async (url, init) => {
    calls.push({ url, init })
    return fakeResponse(200, zip)
  })
  const result = await service.query()
  assert.equal(result.ok, true)
  assert.equal(result.cost, 7)
  assert.equal(result.currency, 'CNY')
  assert.deepEqual(result.rows, [
    { type: 'output_tokens', amount: 1500, price: 0.002 },
    { type: 'input_cache_hit_tokens', amount: 20000, price: 0.0002 },
    { type: 'request_count', amount: 3, price: 0 },
  ])
  assert.equal(service.peek().cost, 7)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /^https:\/\/platform\.deepseek\.com\/api\/v0\/usage\/export\?start=\d+&end=\d+&tz=0$/)
  assert.equal(calls[0].init.headers['x-dsh-auth-token'], 'tok')
  assert.equal(calls[0].init.headers.authorization, undefined)
  assert.equal(calls[0].init.headers.accept, 'application/octet-stream')
  const window = beijingTodayWindow(Date.now())
  assert.ok(Math.abs(result.window.start - window.start) <= 1)
})

test('usage service caches and coalesces concurrent queries', async () => {
  const zip = buildZip('key-amount.csv', Buffer.from(CSV))
  let fetches = 0
  const service = createUsageService(fakeCtx({ token: 'tok' }), () => ({}), async () => {
    fetches++
    return fakeResponse(200, zip)
  })
  assert.equal(service.peek(), null)
  const [first, second] = await Promise.all([service.query(), service.query()])
  assert.equal(fetches, 1)
  assert.equal(first.cost, 7)
  assert.equal(second.cost, 7)
  assert.equal(service.peek().rows.length, 3)
  await service.query()
  assert.equal(fetches, 1)
})

test('usage service maps failures without leaking credentials', async () => {
  const zip = buildZip('key-amount.csv', Buffer.from(CSV))
  const signedOut = await createUsageService(fakeCtx(null), () => ({}), async () => fakeResponse(200, zip)).query()
  assert.deepEqual(signedOut, { ok: false, error: { code: 'signed-out' }, fetchedAt: signedOut.fetchedAt })
  const unauthorized = await createUsageService(fakeCtx({ token: 'tok' }), () => ({}), async () => fakeResponse(401, zip)).query()
  assert.equal(unauthorized.ok, false)
  assert.equal(unauthorized.error.code, 'unauthorized')
  const garbage = await createUsageService(fakeCtx({ token: 'tok' }), () => ({}), async () => fakeResponse(200, Buffer.from('nope'))).query()
  assert.equal(garbage.ok, false)
  assert.equal(garbage.error.code, 'bad-response')
  // The export endpoint answers HTTP 200 with a JSON `code: 40003` envelope
  // when the grant is rejected; that must surface as an auth failure.
  const envelope = await createUsageService(fakeCtx({ token: 'tok' }), () => ({}), async () =>
    fakeResponse(200, Buffer.from('{"code":40003,"msg":"Authorization Failed","data":null}'))).query()
  assert.equal(envelope.ok, false)
  assert.equal(envelope.error.code, 'unauthorized')
  assert.equal(JSON.stringify(envelope).includes('tok'), false)
  const missing = await createUsageService({ get: () => undefined }, () => ({}), async () => fakeResponse(200, zip)).query()
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'service-unavailable')
  assert.equal(JSON.stringify(unauthorized).includes('tok'), false)
})
