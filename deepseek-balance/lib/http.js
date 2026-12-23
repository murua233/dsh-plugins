/**
 * Owner-only HTTP surface for the balance pill.
 *
 * The route answers same-origin page fetches that already passed the Host's
 * authenticated route admission. Balance is financial profile data, so the
 * handler additionally refuses every non-owner Peer (for example LiveShare
 * viewers) before reading a wallet.
 */
import { PROVIDER_KINDS } from './balance.js'

export function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(JSON.stringify(payload))
}

/** Keep the per-token export rows private to the Host; the browser only needs the totals. */
function publicUsage(value) {
  if (value === null || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, 'rows')) return value
  const { rows: _rows, ...rest } = value
  return rest
}

/**
 * @param {ReturnType<import('./service.js').createBalanceService>} service
 * @param {{ query: () => Promise<unknown> } | null | undefined} [usageService]
 * @param {{ query: (sessionId: string, options?: object) => Promise<unknown> } | null | undefined} [sessionCostService]
 */
export function createBalanceHttpHandler(service, usageService, sessionCostService) {
  return async (req, res, peer) => {
    if (peer?.principal?.kind !== 'owner') {
      sendJson(res, 403, { ok: false, error: { code: 'forbidden' } })
      return
    }
    if (req.method !== 'GET') {
      res.statusCode = 405
      res.setHeader('allow', 'GET')
      res.end()
      return
    }
    let url
    try {
      url = new URL(String(req.url ?? ''), 'http://localhost')
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'bad-request' } })
      return
    }
    const provider = url.searchParams.get('provider') ?? ''
    // The balance wallet lookup only serves known providers, but the session
    // cost (per-turn duration / cloud spend) is provider-agnostic: an
    // unsupported provider still gets its sessionCost back with a failed
    // balance arm instead of a hard 400.
    const providerSupported = Object.prototype.hasOwnProperty.call(PROVIDER_KINDS, provider)
    const locale = String(url.searchParams.get('locale') ?? 'en').slice(0, 35)
    const sessionId = url.searchParams.get('sessionId') ?? ''
    // sessionOnly=1: the duration-chip fetch needs only sessionCost; skipping
    // the wallet/usage arms keeps it from calling the official DeepSeek APIs.
    const sessionOnly = url.searchParams.get('sessionOnly') === '1'
    const sessionCostTask = sessionId !== '' && sessionCostService && typeof sessionCostService.query === 'function'
      ? sessionCostService.query(sessionId, { allowUsageFetch: !sessionOnly })
      : Promise.resolve(null)
    // Do not even START the usage export request for sessionOnly: its result
    // is discarded below and the export must not be hit for a local session.
    const usageTask = !sessionOnly && usageService && typeof usageService.query === 'function'
      ? usageService.query()
      : Promise.resolve(null)
    const [balance, usage, sessionCost] = await Promise.allSettled([
      sessionOnly
        ? null
        : providerSupported
          ? service.query(provider, locale)
          : Promise.resolve({ ok: false, provider, fetchedAt: Date.now(), error: { code: 'unsupported-provider' } }),
      sessionOnly ? null : usageTask,
      sessionCostTask,
    ])
    const result = balance.status === 'fulfilled' && balance.value !== null
      ? balance.value
      : sessionOnly
        ? { ok: true, provider, fetchedAt: Date.now(), sessionOnly: true }
        : { ok: false, provider, fetchedAt: Date.now(), error: { code: 'internal-error' } }
    const todayUsed = usage.status === 'fulfilled' ? publicUsage(usage.value) : null
    sendJson(res, 200, { ...result, todayUsed, sessionCost: sessionCost.status === 'fulfilled' ? sessionCost.value : null })
  }
}
