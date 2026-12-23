/**
 * Host-side balance lookups for the two official DeepSeek routes.
 *
 * - deepseek-account: the wallet the signed-in DeepSeek account already exposes
 *   through `ctx.deepseekAccount.getBalance` (recharge + bonus wallets).
 * - deepseek-official: the official API's `/user/balance` endpoint, authorized
 *   through `ctx.deepseekAuth` with the same API key the model route uses.
 *
 * Credentials never leave the Host: the client only receives normalized
 * currency amounts and an error code.
 */
import {
  PROVIDER_KINDS,
  normalizeAccountBalance,
  normalizeApiKeyBalance,
} from './balance.js'
import { createDebugLogger, formatErrorDetail } from './debug-log.js'

const TIMEOUT = Symbol('timeout')
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_CACHE_MS = 1_500

/** Transient outcomes worth keeping for post-mortem diagnosis. */
const LOG_CODES = new Set(['network', 'timeout', 'http-error', 'bad-response', 'internal-error'])

function failure(code, extra) {
  return { ok: false, error: { code, ...extra } }
}

/**
 * Append a transient failure to the debug log. Configuration outcomes
 * (signed-out, no-key, unauthorized, rate-limited, service-unavailable) are
 * skipped on purpose: they repeat on every refresh and would flood the file.
 * @param {{ log: (entry: object) => unknown }} debugLog
 * @param {object} result one balance snapshot outcome
 */
function logFailure(debugLog, result) {
  if (result === null || typeof result !== 'object' || result.ok !== false) return
  const error = typeof result.error === 'object' && result.error !== null ? result.error : {}
  const code = typeof error.code === 'string' ? error.code : 'unknown'
  if (!LOG_CODES.has(code)) return
  const entry = {
    at: new Date(Number(result.fetchedAt) || Date.now()).toISOString(),
    provider: typeof result.provider === 'string' ? result.provider : '',
    code,
  }
  if (error.status !== undefined && error.status !== null) entry.status = String(error.status)
  if (typeof error.detail === 'string' && error.detail !== '') entry.detail = error.detail
  void Promise.resolve(debugLog.log(entry)).catch(() => {})
}

function timeoutAfter(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(TIMEOUT), ms)
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer))
}

function cleanLocale(locale) {
  return typeof locale === 'string' && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(locale) && locale.length <= 35
    ? locale
    : 'en'
}

/**
 * Create the coalescing, short-lived-cached balance query service.
 * @param {import('@deepseek-ai/cordis').Context} ctx Host context; optional services are read with ctx.get
 * @param {() => { requestTimeoutMs?: number, cacheMs?: number }} getOptions
 * @param {typeof fetch} [fetchImpl] test seam; defaults to the current global fetch
 * @param {{ log: (entry: object) => unknown }} [debugLog] test seam; defaults to the rotating debug.log file logger
 */
export function createBalanceService(ctx, getOptions, fetchImpl, debugLog) {
  const log = debugLog !== null && typeof debugLog === 'object' && typeof debugLog.log === 'function'
    ? debugLog
    : createDebugLogger()
  const cache = new Map()
  const inflight = new Map()

  const options = () => {
    const value = getOptions?.() ?? {}
    const timeout = Number(value.requestTimeoutMs)
    const cacheMs = Number(value.cacheMs)
    return {
      requestTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 120_000) : DEFAULT_TIMEOUT_MS,
      cacheMs: Number.isFinite(cacheMs) && cacheMs >= 0 ? Math.min(cacheMs, 60_000) : DEFAULT_CACHE_MS,
    }
  }

  const optionalService = (name) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
    } catch {
      return undefined
    }
  }

  async function accountQuery(locale) {
    const account = optionalService('deepseekAccount')
    if (account === undefined || account === null || typeof account.getBalance !== 'function') {
      return failure('service-unavailable')
    }
    const { requestTimeoutMs } = options()
    const metadata = {
      version: '1.0.0',
      locale: cleanLocale(locale),
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    }
    let outcome
    try {
      outcome = await timeoutAfter(account.getBalance(metadata), requestTimeoutMs)
    } catch (error) {
      return error === TIMEOUT
        ? failure('timeout')
        : failure('network', { detail: formatErrorDetail(error) })
    }
    if (outcome === null) return failure('signed-out')
    if (outcome === undefined || typeof outcome !== 'object' || outcome.status !== 'ready') return failure('unavailable')
    const wallets = normalizeAccountBalance(outcome)
    return wallets === null ? failure('bad-response') : { ok: true, kind: 'account', wallets }
  }

  async function apiKeyQuery() {
    const auth = optionalService('deepseekAuth')
    if (auth === undefined || auth === null || typeof auth.authorize !== 'function') {
      return failure('service-unavailable')
    }
    const doFetch = fetchImpl ?? globalThis.fetch
    if (typeof doFetch !== 'function') return failure('service-unavailable')

    const { requestTimeoutMs } = options()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs)
    try {
      const authorization = await auth.authorize({
        consumer: 'deepseek-balance',
        accepts: ['api-key'],
        billing: 'api-key',
        destination: { path: '/user/balance' },
      }, controller.signal)
      if (authorization === undefined) return failure('no-key')

      const response = await doFetch(authorization.endpoint, {
        method: 'GET',
        headers: { accept: 'application/json', ...authorization.headers },
        redirect: 'error',
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) return failure('unauthorized')
      if (response.status === 429) return failure('rate-limited')
      if (!response.ok) return failure('http-error', { status: response.status })

      let payload
      try {
        payload = await response.json()
      } catch {
        return failure('bad-response')
      }
      const wallets = normalizeApiKeyBalance(payload)
      if (wallets === null) return failure('bad-response')
      // DeepSeek's `is_available` says whether the balance can still fund API
      // calls. Keep it so the pill can warn on insufficient balance without
      // hiding the amount. A payload without the flag is treated as available.
      return { ok: true, kind: 'api-key', wallets, available: payload.is_available !== false }
    } catch (error) {
      return controller.signal.aborted
        ? failure('timeout')
        : failure('network', { detail: formatErrorDetail(error) })
    } finally {
      clearTimeout(timer)
    }
  }

  async function execute(provider, locale) {
    const kind = PROVIDER_KINDS[provider]
    const outcome = kind === 'account' ? await accountQuery(locale) : await apiKeyQuery()
    return { ...outcome, provider, fetchedAt: Date.now() }
  }

  /**
   * Read the balance for one eligible provider. Concurrent asks share a
   * request and every outcome is cached for a very short interval, so several
   * mounted pills cannot multiply a platform call.
   * @param {string} provider model route id
   * @param {string} locale active UI language
   * @returns {Promise<object>} `{ ok: true, provider, kind, wallets, fetchedAt }` or `{ ok: false, provider, error, fetchedAt }`
   */
  async function query(provider, locale) {
    if (!Object.prototype.hasOwnProperty.call(PROVIDER_KINDS, provider)) {
      return { ...failure('unsupported-provider'), provider, fetchedAt: Date.now() }
    }
    const now = Date.now()
    const cached = cache.get(provider)
    if (cached !== undefined && cached.expiresAt > now) return cached.value
    const pending = inflight.get(provider)
    if (pending !== undefined) return pending

    const task = execute(provider, locale)
      .catch(() => ({ ...failure('internal-error'), provider, fetchedAt: Date.now() }))
      .then((result) => {
        logFailure(log, result)
        cache.set(provider, { value: result, expiresAt: Date.now() + options().cacheMs })
        return result
      })
      .finally(() => { inflight.delete(provider) })
    inflight.set(provider, task)
    return task
  }

  return { query }
}
