/**
 * Append-only debug log for transient balance-lookup failures.
 *
 * The desktop host does not persist plugin console output somewhere users can
 * inspect it, so failed lookups are appended to a plain-text file next to the
 * plugin package: timestamp, provider, error code, HTTP status and the
 * connection-level detail (errno, cause code, message). The file is capped
 * and rotated once; logging must never break a balance lookup.
 */
import { appendFile, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_BYTES = 256 * 1024

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Default log location: the plugin package directory, e.g. `D:\DSH\dsh-deepseek-balance\debug.log`. */
export const DEFAULT_LOG_FILE = path.join(PLUGIN_DIR, 'debug.log')

function clean(value) {
  return value.replace(/\s+/g, ' ').trim().slice(0, 300)
}

/**
 * Extract a short, credential-free description of a thrown value: an
 * errno-style code, the nested cause's code/errno/message, then the plain
 * message. Whitespace is collapsed and the result capped at 300 chars.
 * @param {unknown} error
 * @returns {string}
 */
export function formatErrorDetail(error) {
  if (error === null || error === undefined) return ''
  if (typeof error !== 'object') return clean(String(error))
  const parts = []
  const push = (value) => {
    if (typeof value === 'string' && value !== '' && !parts.includes(value)) parts.push(value)
  }
  push(typeof error.code === 'string' ? error.code : null)
  const cause = error.cause
  if (cause !== null && typeof cause === 'object') {
    push(typeof cause.code === 'string' ? cause.code : null)
    if (typeof cause.errno === 'number') push(`errno=${cause.errno}`)
    push(typeof cause.message === 'string' ? cause.message : null)
  }
  push(typeof error.message === 'string' ? error.message : null)
  return clean(parts.join(' '))
}

function formatLine(entry) {
  const fields = [`at=${entry.at}`, `provider=${entry.provider}`, `code=${entry.code}`]
  if (entry.status) fields.push(`status=${entry.status}`)
  if (entry.detail) fields.push(`detail="${entry.detail}"`)
  return fields.join(' ')
}

/**
 * Create the rotating file logger. `log` never throws: a broken or unwritable
 * log file must stay invisible to the wallet UI.
 * @param {string} [filePath] defaults to DEFAULT_LOG_FILE (plugin directory)
 * @param {{ maxBytes?: number }} [options] test seam for the rotation cap
 */
export function createDebugLogger(filePath = DEFAULT_LOG_FILE, options = {}) {
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_BYTES
  return {
    path: filePath,
    async log(entry) {
      if (entry === null || typeof entry !== 'object') return
      const line = formatLine(entry) + '\n'
      try {
        const size = await stat(filePath).then((st) => st.size).catch(() => 0)
        if (size > 0 && size + line.length > maxBytes) {
          await unlink(filePath + '.1').catch(() => {})
          await rename(filePath, filePath + '.1')
        }
        await appendFile(filePath, line, 'utf8')
      } catch {
        // Swallowed on purpose; see module header.
      }
    },
  }
}