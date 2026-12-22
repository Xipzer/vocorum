// The newest lines of a service's own log, for its page in the app (docs/services.md): journalctl's JSON made into
// lines, with what looks like a secret hidden before any of it leaves this file.

import { maskSecrets, PEM, REDACTED } from './mask-secrets.ts'
import type { LogLine } from './machine-live.ts'

export const SERVICE_LOG_FEATURE = 'service-log'
export const SERVICE_LOG_LINES = 300
const READ = 8192, SHOWN = 2000
// The words a program marks a failure with: systemd files all it prints under one level.
const ERROR = /^(?:\S{1,40}\s+){0,3}[[(]?(?:ERROR|FATAL|FAIL(?:ED)?|CRITICAL|Traceback|\w*Error|panicked|panic:|error:)(?![\w-])/
const WARNING = /^(?:\S{1,40}\s+){0,3}[[(]?(?:WARN(?:ING)?|warning:)(?![\w-])/
// A flag with its value after a space. A program's start line can hold its whole command, which the other rules, made
// for text, read only with "=" or ":".
const FLAG = /((?:^|\s)--?[a-z0-9-]{0,40}(?:token|secret|password|passwd|passphrase|mnemonic|seed|api-?key|private-?key|access-?key|auth)[a-z0-9-]{0,40}\s+)(?!-)("[^"\n]*"|'[^'\n]*'|\S+)/gi
const FOOT = /-----END [A-Z0-9 ]*PRIVATE KEY-----/

/** A key block is a line for each of its own: hidden whole over them, also when the log begins inside one. */
function withoutKeys(texts: string[]): string[] {
  const all = texts.join('\n'), foot = FOOT.exec(all)
  const headless = foot && !/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(all.slice(0, foot.index)) ? foot.index + foot[0].length : 0
  const blank = (block: string) => REDACTED + '\n'.repeat(block.split('\n').length - 1)
  return ((headless ? blank(all.slice(0, headless)) : '') + all.slice(headless).replace(PEM, blank)).split('\n')
}

const words = (message: unknown) =>
  typeof message === 'string' ? message : Array.isArray(message) && message.every((b) => typeof b === 'number') ? Buffer.from(message).toString('utf8') : ''

export function serviceLog(json: string, most = SERVICE_LOG_LINES): LogLine[] {
  const lines: LogLine[] = []
  for (const row of json.split('\n')) {
    let o: Record<string, unknown>
    try { o = JSON.parse(row) } catch { continue }
    const at = Math.floor(Number(o['__REALTIME_TIMESTAMP']) / 1000) || 0, level = Number(o['PRIORITY'] ?? 6)
    for (const part of words(o['MESSAGE']).split(/\r?\n|\r/)) {
      const text = part.slice(0, READ).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trimEnd()
      if (text) lines.push({ at, text, level: level <= 3 || ERROR.test(text) ? 'error' : level === 4 || WARNING.test(text) ? 'warn' : 'info' })
    }
  }
  const safe = withoutKeys(lines.map((l) => l.text))
  return lines.flatMap((l, i) => (safe[i] ? [{ ...l, text: maskSecrets(safe[i]!).replace(FLAG, `$1${REDACTED}`).slice(0, SHOWN) }] : [])).slice(-most)
}
