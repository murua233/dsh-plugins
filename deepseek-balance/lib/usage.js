/**
 * Host-side "used today" lookup for the DeepSeek balance pill.
 *
 * Uses the platform session token from `ctx.deepseekAccount.getPlatformSession()`
 * to fetch the official usage export (`/api/v0/usage/export`), a ZIP of
 * per-API-key CSVs, and sums the token charges for the current Beijing-time
 * billing day (DeepSeek bills in Beijing time). The grant is presented with
 * the same `x-dsh-auth-token` header the official account plugin uses; the
 * platform does not accept it as `Authorization: Bearer` and answers with a
 * JSON `code: 40003` envelope instead of the ZIP. The credential never leaves
 * the Host and the client only ever sees an aggregated number.
 */
import { inflateRawSync } from 'node:zlib'

const TIMEOUT = Symbol('timeout')
const DEFAULT_TIMEOUT_MS = 15_000
const USAGE_CACHE_MS = 60_000
const USAGE_FAILURE_CACHE_MS = 10_000
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const PLATFORM_ORIGIN = 'https://platform.deepseek.com'
const USAGE_EXPORT_PATH = '/api/v0/usage/export'
const USAGE_PAGE_REFERER = 'https://platform.deepseek.com/usage'
const EXPORT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const MAX_EXPORT_BYTES = 8 * 1024 * 1024
const MAX_ZIP_ENTRIES = 32
const MAX_ZIP_OUTPUT_BYTES = 8 * 1024 * 1024
const TOKEN_TYPES = new Set(['output_tokens', 'input_cache_hit_tokens', 'input_cache_miss_tokens'])

function failure(code, extra) {
  return { ok: false, error: { code, ...extra } }
}

function timeoutAfter(promise, ms) {
  let timer = null
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), ms)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

/**
 * The current Beijing-time billing day as a `[start, end)` Unix-seconds
 * window. The export endpoint accepts hour-aligned boundaries, so `end` is
 * the next hour boundary from now (at least one hour wide).
 */
export function beijingTodayWindow(nowMs) {
  const dayStartUtcMs = Math.floor((nowMs + BEIJING_OFFSET_MS) / 86_400_000) * 86_400_000 - BEIJING_OFFSET_MS
  const start = Math.floor(dayStartUtcMs / 1000)
  const end = Math.max(Math.ceil(nowMs / 3_600_000) * 3600, start + 3600)
  return { start, end }
}

function splitCsvLine(line) {
  const fields = []
  let field = ''
  let quoted = false
  for (let index = 0; index < line.length; index++) {
    const ch = line[index]
    if (quoted) {
      if (ch === '"') {
        if (line[index + 1] === '"') {
          field += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      fields.push(field)
      field = ''
    } else {
      field += ch
    }
  }
  fields.push(field)
  return fields
}

/**
 * Parse the usage CSV into `{ type, amount, price }` rows, or `null` when the
 * header does not carry the columns this module needs.
 */
export function parseUsageCsv(text) {
  const lines = String(text).split(/\r?\n/)
  let headerIndex = -1
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].trim() !== '') {
      headerIndex = index
      break
    }
  }
  if (headerIndex === -1) return null
  const header = splitCsvLine(lines[headerIndex]).map(value => value.trim())
  const typeIndex = header.indexOf('type')
  const amountIndex = header.indexOf('amount')
  const priceIndex = header.indexOf('price')
  if (typeIndex < 0 || amountIndex < 0 || priceIndex < 0) return null
  const rows = []
  for (let index = headerIndex + 1; index < lines.length; index++) {
    const line = lines[index]
    if (line.trim() === '') continue
    const fields = splitCsvLine(line)
    const type = typeof fields[typeIndex] === 'string' ? fields[typeIndex].trim() : ''
    const amount = Number(fields[amountIndex])
    const price = Number(fields[priceIndex])
    if (type === '' || !Number.isFinite(amount) || !Number.isFinite(price)) continue
    rows.push({ type, amount, price })
  }
  return rows
}

/** Sum `price × amount` over the token usage types only. */
export function sumTokenCost(rows) {
  let cost = 0
  for (const row of rows) {
    if (!TOKEN_TYPES.has(row.type)) continue
    cost += row.price * row.amount
  }
  return Math.round(cost * 1e6) / 1e6
}

function findEocd(buffer) {
  const min = Math.max(0, buffer.length - 65_557)
  for (let index = buffer.length - 22; index >= min; index--) {
    if (buffer.readUInt32LE(index) === 0x06054b50) return index
  }
  return -1
}

/**
 * Extract the first CSV entry whose name passes `nameTest` from a ZIP buffer.
 * Supports stored (0) and deflate (8) entries; returns `null` when nothing
 * matches or the archive is malformed or over budget.
 */
export function extractFirstCsvEntry(buffer, nameTest) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return null
  const eocd = findEocd(buffer)
  if (eocd === -1) return null
  const entryCount = buffer.readUInt16LE(eocd + 10)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  if (directoryOffset + 46 > buffer.length) return null
  const entries = []
  let offset = directoryOffset
  for (let index = 0; index < entryCount && entries.length < MAX_ZIP_ENTRIES; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break
    entries.push({
      name: buffer.toString('utf8', offset + 46, offset + 46 + buffer.readUInt16LE(offset + 28)),
      method: buffer.readUInt16LE(offset + 10),
      compressedSize: buffer.readUInt32LE(offset + 20),
      uncompressedSize: buffer.readUInt32LE(offset + 24),
      localHeaderOffset: buffer.readUInt32LE(offset + 42),
    })
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32)
  }
  const entry = entries.find(candidate => candidate.name.toLowerCase().endsWith('.csv') && nameTest(candidate.name))
  if (entry === undefined) return null
  if (entry.uncompressedSize > MAX_ZIP_OUTPUT_BYTES || entry.compressedSize > MAX_EXPORT_BYTES) return null
  const local = entry.localHeaderOffset
  if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) return null
  const dataStart = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
  const data = buffer.subarray(dataStart, dataStart + entry.compressedSize)
  if (data.length !== entry.compressedSize) return null
  if (entry.method === 0) return data
  if (entry.method === 8) {
    try {
      return inflateRawSync(data, { maxOutputLength: MAX_ZIP_OUTPUT_BYTES + 1 })
    } catch {
      return null
    }
  }
  return null
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {() => { requestTimeoutMs?: unknown }} getOptions
 * @param {typeof globalThis.fetch} [fetchImpl] test seam
 */
export function createUsageService(ctx, getOptions, fetchImpl) {
  let cached = null
  let inflight = null

  function optionalService(name) {
    try {
      return ctx.get(name)
    } catch {
      return null
    }
  }

  const options = () => {
    const value = getOptions ? getOptions() : {}
    const timeout = Number(value.requestTimeoutMs)
    return {
      requestTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 120_000) : DEFAULT_TIMEOUT_MS,
    }
  }

  async function execute() {
    const account = optionalService('deepseekAccount')
    if (account === null || account === undefined || typeof account.getPlatformSession !== 'function') {
      return failure('service-unavailable')
    }
    const doFetch = fetchImpl ?? globalThis.fetch
    if (typeof doFetch !== 'function') return failure('service-unavailable')
    const { requestTimeoutMs } = options()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs)
    try {
      const session = await timeoutAfter(account.getPlatformSession(), requestTimeoutMs)
      if (session === TIMEOUT) return failure('timeout')
      if (session === null || session === undefined) return failure('signed-out')
      const token = typeof session.token === 'string' ? session.token : ''
      if (token === '') return failure('no-key')
      const { start, end } = beijingTodayWindow(Date.now())
      const url = `${PLATFORM_ORIGIN}${USAGE_EXPORT_PATH}?start=${start}&end=${end}&tz=0`
      const response = await timeoutAfter(doFetch(url, {
        method: 'GET',
        headers: {
          accept: 'application/octet-stream',
          'x-dsh-auth-token': token,
          'user-agent': EXPORT_USER_AGENT,
          referer: USAGE_PAGE_REFERER,
        },
        redirect: 'error',
        signal: controller.signal,
      }), requestTimeoutMs)
      if (response === TIMEOUT) return failure('timeout')
      if (response.status === 401 || response.status === 403) return failure('unauthorized')
      if (response.status === 429) return failure('rate-limited')
      if (response.ok !== true) return failure('http-error', { status: response.status })
      const contentLength = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : NaN)
      if (Number.isFinite(contentLength) && contentLength > MAX_EXPORT_BYTES) return failure('bad-response')
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.byteLength > MAX_EXPORT_BYTES) return failure('bad-response')
      // A rejected grant answers HTTP 200 with a small JSON envelope
      // (`{"code":40003,...}`) instead of the ZIP; report that as an auth
      // failure so the pill can say the credential is invalid or expired.
      if (buffer.length >= 4 && buffer.readUInt32LE(0) !== 0x04034b50 && buffer.length <= 4096) {
        try {
          const payload = JSON.parse(buffer.toString('utf8'))
          if (payload !== null && typeof payload === 'object' && payload.code === 40003) {
            return failure('unauthorized')
          }
        } catch {
          // Not JSON; fall through to the ZIP check below.
        }
      }
      const csv = extractFirstCsvEntry(buffer, name => name.toLowerCase().includes('amount'))
      if (csv === null) return failure('bad-response')
      const rows = parseUsageCsv(csv.toString('utf8'))
      if (rows === null) return failure('bad-response')
      // `rows` lets the session-cost fold reuse the official per-token prices
      // from the same export (and doubles as the price-cache signature).
      return { ok: true, cost: sumTokenCost(rows), currency: 'CNY', window: { start, end }, rows }
    } catch (error) {
      if (error === TIMEOUT) return failure('timeout')
      return failure(controller.signal.aborted ? 'timeout' : 'network')
    } finally {
      clearTimeout(timer)
    }
  }

  async function query() {
    const now = Date.now()
    if (cached !== null && cached.expiresAt > now) return cached.value
    if (inflight !== null) return inflight
    const task = execute()
      .catch(() => failure('internal-error'))
      .then((result) => {
        const value = { ...result, fetchedAt: Date.now() }
        cached = { value, expiresAt: Date.now() + (result.ok === true ? USAGE_CACHE_MS : USAGE_FAILURE_CACHE_MS) }
        return value
      })
      .finally(() => {
        inflight = null
      })
    inflight = task
    return task
  }

  /** Last fetched value, if any, without starting a network request. */
  function peek() {
    return cached === null ? null : cached.value
  }

  return { query, peek }
}
