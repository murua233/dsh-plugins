import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
  assert.equal(typeof plugin.internals.clockKeyOf, 'function')
  return plugin.internals
}

const { clockKeyOf } = loadInternals()

test('bare same-day clock keys by HH:mm', () => {
  assert.equal(clockKeyOf('22:53'), '22:53')
  assert.equal(clockKeyOf('9:05'), '09:05')
})

test('date-prefixed clocks key by the trailing HH:mm', () => {
  assert.equal(clockKeyOf('12月25日 22:53'), '22:53')
  assert.equal(clockKeyOf('2025年12月25日 22:53'), '22:53')
  assert.equal(clockKeyOf('Dec 25, 2025 22:53'), '22:53')
  assert.equal(clockKeyOf('  22:53  '), '22:53')
})

test('non-clock leaf text is rejected', () => {
  assert.equal(clockKeyOf('用量 438K tok'), null)
  assert.equal(clockKeyOf('已完成，用时 6 分 42 秒'), null)
  assert.equal(clockKeyOf('25:61'), null)
  assert.equal(clockKeyOf(''), null)
  assert.equal(clockKeyOf(null), null)
})
