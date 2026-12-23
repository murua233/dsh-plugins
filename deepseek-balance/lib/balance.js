/**
 * Pure balance-shape helpers shared by the Host service and its tests.
 * No DSH imports: the numbers and provider ids are the whole contract.
 */

/** Route the Web client calls for one balance snapshot. */
export const BALANCE_ROUTE = '/dsh-deepseek-balance/query'

/** The two official DeepSeek model routes this plugin understands. */
export const PROVIDER_KINDS = Object.freeze({
  'deepseek-account': 'account',
  'deepseek-official': 'api-key',
})

const AMOUNT_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const CURRENCY_ORDER = Object.freeze({ CNY: 0, USD: 1 })

/**
 * Parse a balance amount. The Platform wallet endpoint uses decimal strings
 * (including scientific notation); the API endpoint may send numbers too.
 * @param {unknown} value
 * @returns {number | null} finite amount, or null when unusable
 */
export function toAmount(value) {
  let amount
  if (typeof value === 'number') amount = value
  else if (typeof value === 'string' && AMOUNT_RE.test(value.trim())) amount = Number(value)
  else return null
  return Number.isFinite(amount) ? amount : null
}

function round(value) {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000
}

function currencyOf(value) {
  if (typeof value !== 'string') return null
  const currency = value.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(currency) ? currency : null
}

function sortedWallets(map) {
  const wallets = []
  for (const [currency, wallet] of map) {
    wallets.push({
      currency,
      total: round(wallet.total),
      recharge: round(wallet.recharge),
      bonus: round(wallet.bonus),
    })
  }
  wallets.sort((a, b) => {
    const aRank = CURRENCY_ORDER[a.currency] ?? 9
    const bRank = CURRENCY_ORDER[b.currency] ?? 9
    return aRank === bRank ? a.currency.localeCompare(b.currency) : aRank - bRank
  })
  return wallets.length === 0 ? null : wallets
}

/**
 * Turn the account service's ready outcome into display wallets. The available
 * total is the sum of the normal (recharge) and bonus wallets for a currency.
 * @param {{ value?: Array<{currency?: unknown, balance?: unknown}>, bonusWallets?: Array<{currency?: unknown, balance?: unknown}> } | null | undefined} outcome
 *   an `AccountDetails['balance']` value with status `ready`
 * @returns {Array<{currency: string, total: number, recharge: number, bonus: number}> | null}
 */
export function normalizeAccountBalance(outcome) {
  if (outcome === null || typeof outcome !== 'object' || outcome.status !== 'ready') return null
  const map = new Map()
  const add = (wallets, field) => {
    if (!Array.isArray(wallets)) return
    for (const wallet of wallets) {
      if (wallet === null || typeof wallet !== 'object') continue
      const currency = currencyOf(wallet.currency)
      const amount = toAmount(wallet.balance)
      if (currency === null || amount === null) continue
      const entry = map.get(currency) ?? { total: 0, recharge: 0, bonus: 0 }
      entry[field] += amount
      entry.total += amount
      map.set(currency, entry)
    }
  }
  add(outcome.value, 'recharge')
  add(outcome.bonusWallets, 'bonus')
  return sortedWallets(map)
}

/**
 * Turn an official DeepSeek `GET /user/balance` payload into display wallets.
 * `total_balance` is the API's own available total; the components are kept
 * for the hover breakdown.
 * @param {unknown} payload parsed JSON body
 * @returns {Array<{currency: string, total: number, recharge: number, bonus: number}> | null}
 */
export function normalizeApiKeyBalance(payload) {
  if (payload === null || typeof payload !== 'object') return null
  const infos = payload.balance_infos
  if (!Array.isArray(infos)) return null
  const map = new Map()
  for (const info of infos) {
    if (info === null || typeof info !== 'object') continue
    const currency = currencyOf(info.currency)
    if (currency === null) continue
    const rawTotal = toAmount(info.total_balance)
    const rawRecharge = toAmount(info.topped_up_balance)
    const rawBonus = toAmount(info.granted_balance)
    // At least one numeric field must be present; an empty entry is malformed.
    if (rawTotal === null && rawRecharge === null && rawBonus === null) continue
    const recharge = rawRecharge ?? 0
    const bonus = rawBonus ?? 0
    const total = rawTotal ?? recharge + bonus
    const entry = map.get(currency) ?? { total: 0, recharge: 0, bonus: 0 }
    entry.total += total
    entry.recharge += recharge
    entry.bonus += bonus
    map.set(currency, entry)
  }
  return sortedWallets(map)
}
