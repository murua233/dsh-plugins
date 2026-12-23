import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BALANCE_ROUTE,
  PROVIDER_KINDS,
  normalizeAccountBalance,
  normalizeApiKeyBalance,
  toAmount,
} from '../lib/balance.js'

test('only the two official DeepSeek routes are recognized', () => {
  assert.equal(BALANCE_ROUTE, '/dsh-deepseek-balance/query')
  assert.deepEqual(PROVIDER_KINDS, {
    'deepseek-account': 'account',
    'deepseek-official': 'api-key',
  })
  assert.equal(PROVIDER_KINDS['local-qwen4'], undefined)
  assert.equal(PROVIDER_KINDS['openrouter'], undefined)
})

test('parses decimal strings including scientific notation, rejects junk', () => {
  assert.equal(toAmount('12.50'), 12.5)
  assert.equal(toAmount('0E-16'), 0)
  assert.equal(toAmount('-0.01'), -0.01)
  assert.equal(toAmount(7), 7)
  assert.equal(toAmount('1e2'), 100)
  assert.equal(toAmount(''), null)
  assert.equal(toAmount('abc'), null)
  assert.equal(toAmount(null), null)
  assert.equal(toAmount(undefined), null)
  assert.equal(toAmount(Number.NaN), null)
  assert.equal(toAmount(Number.POSITIVE_INFINITY), null)
})

test('account balance is the sum of normal and bonus wallets per currency', () => {
  const wallets = normalizeAccountBalance({
    status: 'ready',
    value: [{ currency: 'CNY', balance: '10.00' }],
    bonusWallets: [{ currency: 'CNY', balance: '2.50' }],
  })
  assert.deepEqual(wallets, [{ currency: 'CNY', total: 12.5, recharge: 10, bonus: 2.5 }])
})

test('account wallets aggregate repeated currencies and sort CNY then USD', () => {
  const wallets = normalizeAccountBalance({
    status: 'ready',
    value: [
      { currency: 'USD', balance: '1.25' },
      { currency: 'CNY', balance: '0.10' },
      { currency: 'cny', balance: '0.20' },
    ],
    bonusWallets: [
      { currency: 'CNY', balance: '0.30' },
      { currency: 'USD', balance: '2.00' },
    ],
  })
  assert.deepEqual(wallets, [
    { currency: 'CNY', total: 0.6, recharge: 0.3, bonus: 0.3 },
    { currency: 'USD', total: 3.25, recharge: 1.25, bonus: 2 },
  ])
})

test('account balance skips malformed entries and reports null when nothing is usable', () => {
  const wallets = normalizeAccountBalance({
    status: 'ready',
    value: [
      { currency: 'CNY', balance: '3.00' },
      { currency: 'CNY', balance: 'oops' },
      { currency: '', balance: '1.00' },
      null,
      { currency: 'CNY' },
    ],
    bonusWallets: 'not-an-array',
  })
  assert.deepEqual(wallets, [{ currency: 'CNY', total: 3, recharge: 3, bonus: 0 }])
  assert.equal(normalizeAccountBalance({ status: 'ready', value: [], bonusWallets: [] }), null)
  assert.equal(normalizeAccountBalance({ status: 'failed' }), null)
  assert.equal(normalizeAccountBalance(null), null)
  assert.equal(normalizeAccountBalance(undefined), null)
})

test('API-key balance uses total_balance and keeps its breakdown', () => {
  const wallets = normalizeApiKeyBalance({
    is_available: true,
    balance_infos: [{
      currency: 'CNY',
      total_balance: '110.00',
      granted_balance: '10.00',
      topped_up_balance: '100.00',
    }],
  })
  assert.deepEqual(wallets, [{ currency: 'CNY', total: 110, recharge: 100, bonus: 10 }])
})

test('API-key balance derives a missing total and supports several currencies', () => {
  const wallets = normalizeApiKeyBalance({
    balance_infos: [
      { currency: 'USD', topped_up_balance: '1.50', granted_balance: '0.25' },
      { currency: 'CNY', total_balance: '0.00', topped_up_balance: '0.00', granted_balance: '0.00' },
    ],
  })
  assert.deepEqual(wallets, [
    { currency: 'CNY', total: 0, recharge: 0, bonus: 0 },
    { currency: 'USD', total: 1.75, recharge: 1.5, bonus: 0.25 },
  ])
})

test('API-key balance rejects missing or unusable payloads', () => {
  assert.equal(normalizeApiKeyBalance(null), null)
  assert.equal(normalizeApiKeyBalance({}), null)
  assert.equal(normalizeApiKeyBalance({ balance_infos: 'nope' }), null)
  assert.equal(normalizeApiKeyBalance({ balance_infos: [] }), null)
  assert.equal(normalizeApiKeyBalance({ balance_infos: [{ currency: 'CNY' }] }), null)
  assert.equal(normalizeApiKeyBalance({ balance_infos: [{ currency: 'bad!', total_balance: '1' }] }), null)
})
