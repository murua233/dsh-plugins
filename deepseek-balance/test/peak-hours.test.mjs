import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Loads client.js in a bare vm sandbox the same way manifest.test.mjs does and
 * returns the pure billing-phase helpers the plugin exposes for tests.
 */
function loadInternals() {
  const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
  const loaded = []
  const sandbox = {
    window: { __ModuleLoader__: { load(definition) { loaded.push(definition) } } },
    console,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.equal(loaded.length, 1)
  const fakeReact = {
    createElement() { return null },
    Fragment: Symbol('Fragment'),
    useEffect() {},
    useRef() {},
    useState() {},
  }
  const plugin = loaded[0].factory(() => fakeReact)
  assert.equal(typeof plugin.internals.billingPhaseAt, 'function')
  return plugin.internals
}

const internals = loadInternals()
const phase = instant => internals.billingPhaseAt(new Date(instant))

test('weekday peak windows are half-open Beijing-time ranges', () => {
  // 2026-12-18 is a Friday.
  assert.equal(phase('2026-12-18T00:00:00+08:00'), 'offpeak')
  assert.equal(phase('2026-12-18T08:59:59+08:00'), 'offpeak')
  assert.equal(phase('2026-12-18T09:00:00+08:00'), 'peak')
  assert.equal(phase('2026-12-18T11:59:59+08:00'), 'peak')
  assert.equal(phase('2026-12-18T12:00:00+08:00'), 'offpeak')
  assert.equal(phase('2026-12-18T13:59:59+08:00'), 'offpeak')
  assert.equal(phase('2026-12-18T14:00:00+08:00'), 'peak')
  assert.equal(phase('2026-12-18T17:59:59+08:00'), 'peak')
  assert.equal(phase('2026-12-18T18:00:00+08:00'), 'offpeak')
  assert.equal(phase('2026-12-18T23:59:59+08:00'), 'offpeak')
})

test('weekends are off-peak whatever the hour', () => {
  assert.equal(phase('2026-12-19T10:00:00+08:00'), 'offpeak') // Saturday
  assert.equal(phase('2026-12-20T15:00:00+08:00'), 'offpeak') // Sunday
})

test('Chinese public holidays are off-peak even on weekdays', () => {
  // 2026 notice: National Day (Thu), Spring Festival (Tue), Mid-Autumn (Fri).
  assert.equal(phase('2026-10-01T10:00:00+08:00'), 'offpeak')
  assert.equal(phase('2026-10-07T15:00:00+08:00'), 'offpeak')
  assert.equal(phase('2026-02-17T10:00:00+08:00'), 'offpeak')
  assert.equal(phase('2026-09-25T10:00:00+08:00'), 'offpeak')
  // 2027 notice: Spring Festival, Dragon Boat, Mid-Autumn.
  assert.equal(phase('2027-02-11T10:00:00+08:00'), 'offpeak')
  assert.equal(phase('2027-06-09T10:00:00+08:00'), 'offpeak')
  assert.equal(phase('2027-09-15T15:00:00+08:00'), 'offpeak')
  // Ordinary weekdays outside the holiday table still peak.
  assert.equal(phase('2026-12-21T10:00:00+08:00'), 'peak') // Monday
  assert.equal(phase('2027-12-15T10:00:00+08:00'), 'peak') // Wednesday
})

test('the instant is converted to Beijing time, not the host clock', () => {
  // 02:00Z on 2026-12-18 is 10:00 Friday in Beijing -> peak.
  assert.equal(phase('2026-12-18T02:00:00Z'), 'peak')
  // 02:00Z on 2026-12-19 is 10:00 Saturday in Beijing -> off-peak.
  assert.equal(phase('2026-12-19T02:00:00Z'), 'offpeak')
  // 16:30Z on 2027-02-10 is 00:30 Wednesday in Beijing, inside the 2027
  // Spring Festival holiday -> off-peak.
  assert.equal(phase('2027-02-10T16:30:00Z'), 'offpeak')
})

test('the holiday table covers the announced 2026 and 2027 windows', () => {
  assert.equal(internals.isCnHoliday(2026, '0101'), true)
  assert.equal(internals.isCnHoliday(2026, '0104'), false) // makeup workday, not a holiday
  assert.equal(internals.isCnHoliday(2026, '0223'), true)
  assert.equal(internals.isCnHoliday(2026, '0224'), false)
  assert.equal(internals.isCnHoliday(2027, '0205'), true)
  assert.equal(internals.isCnHoliday(2027, '0214'), false)
  assert.equal(internals.isCnHoliday(2025, '1001'), false) // unknown year falls back to weekday logic
})