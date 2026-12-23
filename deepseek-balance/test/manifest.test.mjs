import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readJson = relative => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'))

const pkg = readJson('package.json')

test('bundle manifest exports its Host, client, locale and icon resources', () => {
  assert.equal(pkg.name, '@local/deepseek-balance')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.3')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-model-selection',
  ])
  for (const [key, value] of Object.entries(pkg.exports)) {
    if (key.includes('*')) continue
    assert.equal(fs.existsSync(path.join(root, value)), true, `${key} -> ${value}`)
  }
  for (const file of ['index.js', 'client.js', 'lib/balance.js', 'lib/service.js', 'lib/http.js', 'icon.svg', 'README.md', 'README.zh.md', 'LICENSE']) {
    assert.equal(fs.existsSync(path.join(root, file)), true, file)
  }
  assert.ok(pkg.files.includes('lib'))
  const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /id: deepseek-balance/)
  assert.match(patch, /name: '@local\/deepseek-balance'/)
})

test('locale metadata is complete in the two baseline languages and has no dangling detail', () => {
  const zh = readJson('locale/zh.json')
  const en = readJson('locale/en.json')
  assert.equal(typeof zh.meta.title, 'string')
  assert.equal(typeof en.meta.title, 'string')
  assert.ok(zh.meta.description.length > 100)
  assert.ok(en.meta.description.length > 100)
  assert.notEqual(zh.meta.title, en.meta.title)
  // Both chains declare their localized detail document so the plugin page
  // never falls back to the other language's README.
  assert.equal(zh.meta.detail, 'docs/DETAIL.zh.md')
  assert.ok(fs.existsSync(path.join(root, 'docs/DETAIL.zh.md')))
  assert.equal(en.meta.detail, 'docs/DETAIL.md')
  assert.ok(fs.existsSync(path.join(root, 'docs/DETAIL.md')))
  assert.equal(en.meta.title, 'DeepSeek balance')
  assert.equal(zh.meta.title, 'DeepSeek 余额')
})

test('icon is a self-contained 36px SVG under the size limit', () => {
  const svg = fs.readFileSync(path.join(root, 'icon.svg'), 'utf8')
  assert.ok(Buffer.byteLength(svg) < 256 * 1024)
  assert.match(svg, /<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/)
  for (const banned of ['<script', 'onload=', 'onclick=', '<style', '<image', '<foreignObject', 'href="http']) {
    assert.equal(svg.includes(banned), false, banned)
  }
  assert.match(svg, /<path[^>]*stroke="#FFF8E4"/)
})

function loadClient() {
  const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
  const loaded = []
  const sandbox = {
    window: { __ModuleLoader__: { load(definition) { loaded.push(definition) } } },
    console,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].id, '@local/deepseek-balance')
  const fakeReact = {
    createElement() { return null },
    Fragment: Symbol('Fragment'),
    useEffect() {},
    useRef() {},
    useState() {},
  }
  const plugin = loaded[0].factory(name => {
    assert.equal(name, 'react')
    return fakeReact
  })
  return plugin
}

function applyClient(plugin, config) {
  const captured = { dictionaries: null, registration: null, component: null, effects: [] }
  const store = {
    getSnapshot: () => ({ current: { provider: 'deepseek-account', model: 'deepseek-chat' } }),
    subscribe: () => () => {},
  }
  const ctx = {
    effect(fn, label) {
      const dispose = fn()
      captured.effects.push({ label, dispose })
      return () => {}
    },
    locale: {
      register(namespace, dictionaries) {
        captured.dictionaries = { namespace, ...dictionaries }
        return () => {}
      },
      getSnapshot() { return { active: 'zh-CN' } },
    },
    modelDirectories: {
      directoryFor(sessionId) {
        assert.equal(sessionId, 'session-1')
        return { store }
      },
    },
    slots: {
      inject(key, callback) {
        assert.equal(key, 'conversation.composer.dock')
        callback()
        return () => {}
      },
      register(options, component) {
        captured.registration = options
        captured.component = component
        return () => {}
      },
    },
  }
  plugin.apply(ctx, config)
  return { captured, store }
}

test('client plugin registers one new dock entry after usage with bilingual dictionaries', () => {
  const plugin = loadClient()
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'modelDirectories', 'uiSession.sessionStatus'])
  const { captured, store } = applyClient(plugin, {})
  const { registration, component, dictionaries } = captured
  assert.equal(registration.name, 'conversation.composer.dock')
  assert.equal(registration.id, 'deepseek-balance')
  assert.equal(registration.order, 2)
  assert.equal(registration.locale, 'deepseekBalance')
  assert.equal(typeof component, 'function')
  assert.equal(typeof registration.inject, 'function')
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
  assert.equal(captured.effects.length, 1)
  assert.match(captured.effects[0].label, /dictionaries/)
  assert.equal(typeof captured.effects[0].dispose, 'function')

  const injected = registration.inject('session-1')
  assert.equal(injected.hooks.balanceModel, store)
  assert.deepEqual(Object.keys(injected.hooks).sort(), ['balanceModel'])
  assert.equal(injected.getLocale(), 'zh-CN')
})

test('a stale refreshIntervalSec config field is ignored by the client', () => {
  for (const config of [undefined, {}, null, { refreshIntervalSec: 12 }, { refreshIntervalSec: {} }]) {
    const plugin = loadClient()
    const { captured } = applyClient(plugin, config)
    const injected = captured.registration.inject('session-1')
    assert.deepEqual(Object.keys(injected.hooks).sort(), ['balanceModel'])
  }
})

test('nextBoundaryMs wakes at the next peak-window flip', () => {
  const plugin = loadClient()
  const { nextBoundaryMs } = plugin.internals
  // The function returns milliseconds until the flip.
  // 2026-12-21T02:00Z is Monday 10:00 Beijing, inside the 09:00-12:00 peak
  // window; the phase next flips at 12:00 Beijing, two hours later.
  assert.equal(nextBoundaryMs(Date.UTC(2026, 11, 21, 2, 0)), 2 * 3600 * 1000)
  // 2026-12-21T12:00Z is Monday 20:00 Beijing (offpeak after the 18:00 edge);
  // the next flip is the following peak day's 09:00 Beijing = 13 hours later.
  assert.equal(nextBoundaryMs(Date.UTC(2026, 11, 21, 12, 0)), 13 * 3600 * 1000)
})

test('every Host error code has a localized reason in both dictionaries', () => {
  const plugin = loadClient()
  const { captured } = applyClient(plugin, {})
  const codes = [
    'signed-out', 'no-key', 'unauthorized', 'rate-limited', 'timeout', 'network', 'http-error',
    'bad-response', 'service-unavailable', 'forbidden', 'unavailable', 'unsupported-provider',
    'bad-request', 'internal-error', 'unknown',
  ]
  assert.deepEqual(Object.keys(captured.dictionaries.zh).sort(), Object.keys(captured.dictionaries.en).sort())
  for (const code of codes) {
    for (const language of ['zh', 'en']) {
      assert.equal(typeof captured.dictionaries[language][`reason.${code}`], 'string', `${language} reason.${code}`)
    }
  }
  for (const key of [
    'aria.stale', 'aria.insufficient', 'unavailable.aria.reason', 'insufficient.badge',
    'title.unavailable', 'title.insufficient', 'title.refreshing',
    'phase.peak', 'phase.offpeak', 'phase.name.peak', 'phase.name.offpeak',
    'aria.phase', 'title.phase.peak', 'title.phase.offpeak',
    'pop.title', 'pop.recharge', 'pop.bonus', 'pop.updated', 'pop.phase', 'pop.refresh',
  ]) {
    for (const language of ['zh', 'en']) assert.equal(typeof captured.dictionaries[language][key], 'string', `${language} ${key}`)
  }
})

test('the client source uses only theme tokens for its pill colours', () => {
  const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
  assert.equal(/\.dsb-[^{]*\{[^}]*#[0-9a-fA-F]{3,8}/.test(source), false)
  assert.match(source, /var\(--dsw-alias-label-tertiary, var\(--dsw-alias-label-secondary\)\)/)
  assert.match(source, /--dsw-focus-ring-color, var\(--dsw-alias-state-business-primary/)
  assert.match(source, /@media \(hover: hover\) \{ \.dsb-pill:hover/)
  assert.equal(source.includes('.dsb-pill-stale .dsb-label { opacity'), false)
  assert.match(source, /aria-live': 'polite'/)
  // The only literal colours belong to the coin artwork itself.
  assert.match(source, /fill: '#F0BE4D'/)
  assert.match(source, /color: var\(--dsh-content-font-size-secondary|var\(--dsh-content-font-size-secondary/)
  assert.equal(source.includes('@deepseek-ai/dsh-client-ui-primitives'), false)
})
