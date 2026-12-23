/**
 * DeepSeek balance bundle — Host half.
 *
 * Registers one owner-only route used by the composer-dock pill. The route
 * reports the DeepSeek account wallet or the official API key's balance; it
 * never returns credentials or upstream error bodies.
 */
import z from '@deepseek-ai/schemastery'
import { BALANCE_ROUTE } from './lib/balance.js'
import { createBalanceService } from './lib/service.js'
import { createUsageService } from './lib/usage.js'
import { createBalanceHttpHandler } from './lib/http.js'
import { createSessionCostService } from './lib/session-cost.js'

export const name = 'deepseek-balance'
/** The route carrier and the session log are the hard dependencies; DeepSeek services are read lazily. */
export const inject = ['webServer', 'sessionData']

export const Config = z.object({
  /** Upper bound for one wallet lookup, in milliseconds. */
  requestTimeoutMs: z.natural().min(1000).max(60000).default(15000),
})

function readField(field, fallback) {
  try {
    if (field !== null && typeof field === 'object' && typeof field.get === 'function') {
      const value = field.get()
      return value === undefined ? fallback : value
    }
    return field === undefined ? fallback : field
  } catch {
    return fallback
  }
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ requestTimeoutMs?: unknown }} config
 */
export function apply(ctx, config) {
  const requestTimeoutMs = boundedInt(readField(config?.requestTimeoutMs, 15000), 15000, 1000, 60000)
  const service = createBalanceService(ctx, () => ({
    requestTimeoutMs,
    cacheMs: 1500,
  }))
  const usage = createUsageService(ctx, () => ({ requestTimeoutMs }))
  const sessionCost = createSessionCostService(ctx, usage)
  const handler = createBalanceHttpHandler(service, usage, sessionCost)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: BALANCE_ROUTE,
    auth: 'required',
    handler,
  }), 'deepseek-balance: GET ' + BALANCE_ROUTE)
}
