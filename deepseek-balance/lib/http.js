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

/**
 * @param {ReturnType<import('./service.js').createBalanceService>} service
 * @param {{ query: () => Promise<unknown> } | null | undefined} [usageService]
 * @param {{ query: (sessionId: string) => Promise<unknown> } | null | undefined} [sessionCostService]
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
    if (!Object.prototype.hasOwnProperty.call(PROVIDER_KINDS, provider)) {
      sendJson(res, 400, { ok: false, provider, error: { code: 'unsupported-provider' } })
      return
    }
    const locale = String(url.searchParams.get('locale') ?? 'en').slice(0, 35)
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const sessionCostTask = sessionId !== '' && sessionCostService && typeof sessionCostService.query === 'function'
      ? sessionCostService.query(sessionId)
      : Promise.resolve(null)
    const usageTask = usageService && typeof usageService.query === 'function'
      ? usageService.query()
      : Promise.resolve(null)
    const [balance, usage, sessionCost] = await Promise.allSettled([service.query(provider, locale), usageTask, sessionCostTask])
    const result = balance.status === 'fulfilled'
      ? balance.value
      : { ok: false, provider, fetchedAt: Date.now(), error: { code: 'internal-error' } }
    const todayUsed = usage.status === 'fulfilled' ? usage.value : null
    sendJson(res, 200, { ...result, todayUsed, sessionCost: sessionCost.status === 'fulfilled' ? sessionCost.value : null })
  }
}
