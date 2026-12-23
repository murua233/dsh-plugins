import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDebugLogger, formatErrorDetail } from '../lib/debug-log.js'

test('formatErrorDetail flattens codes, causes and messages without credentials', () => {
  assert.equal(formatErrorDetail(new Error('boom')), 'boom')
  assert.equal(formatErrorDetail(new Error('a\nb')), 'a b')
  assert.equal(
    formatErrorDetail(Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' })),
    'ENOTFOUND fetch failed',
  )
  assert.equal(formatErrorDetail('plain string'), 'plain string')
  assert.equal(formatErrorDetail(null), '')
  assert.equal(formatErrorDetail(undefined), '')
})

test('formatErrorDetail includes the nested cause code and errno, capped at 300 chars', () => {
  const detail = formatErrorDetail(Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -4077 }),
  }))
  assert.match(detail, /ECONNRESET/)
  assert.match(detail, /errno=-4077/)
  assert.match(detail, /fetch failed/)
  assert.ok(detail.length <= 300)
  assert.equal(formatErrorDetail(new Error('x'.repeat(500))).length, 300)
})

test('createDebugLogger appends readable lines and rotates once past the cap', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsb-log-'))
  const file = path.join(dir, 'debug.log')
  const logger = createDebugLogger(file, { maxBytes: 60 })
  await logger.log({ at: '2026-12-18T00:00:00.000Z', provider: 'deepseek-official', code: 'network', detail: 'ECONNRESET' })
  await logger.log({ at: '2026-12-18T00:00:01.000Z', provider: 'deepseek-account', code: 'timeout' })
  const rotated = await readFile(file + '.1', 'utf8').catch(() => '')
  const current = await readFile(file, 'utf8')
  assert.match(rotated, /provider=deepseek-official code=network detail="ECONNRESET"/)
  assert.match(current, /provider=deepseek-account code=timeout/)
  await rm(dir, { recursive: true, force: true })
})

test('createDebugLogger swallows write failures', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsb-log-'))
  const logger = createDebugLogger(path.join(dir, 'missing-subdir', 'debug.log'))
  await logger.log({ at: '2026-12-18T00:00:00.000Z', provider: 'x', code: 'network' })
  await rm(dir, { recursive: true, force: true })
})