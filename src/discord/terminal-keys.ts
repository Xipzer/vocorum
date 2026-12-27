// What a person's agents have from the Terminal their Kimaki was started in: keys their own scripts and MCP servers
// read, a speech server of theirs. A service has none of it, so it comes along into the two Kimakis' own files
// (0600), which are read at their start. The values go there and nowhere else: only names are ever shown.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { envLine, envValue } from '../config.ts'
import { readJson } from '../whole-file.ts'

const run = promisify(execFile)
export type Keys = Record<string, string>

// Voice notes: also when they were only typed into that one Terminal.
const VOICE = new Set(['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'GEMINI_API_KEY', 'KIMAKI_WHISPER_URL', 'KIMAKI_WHISPER_API_KEY', 'KIMAKI_WHISPER_MODEL', 'KIMAKI_WHISPER_TIMEOUT'])
// The service has its own of these, or they belong to one Terminal.
const NOT = /^(?:_|PATH|PWD|OLDPWD|SHLVL|HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LANGUAGE|MAIL|HOSTNAME|DISPLAY|COLORTERM|NODE_ENV|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|(?:LC|TERM|SSH|XPC|XDG|DBUS|NVM|FNM|ZSH|BASH|LESS|VOCORUM|KIMAKI)_.*|TERM|ZSH|LESS|P(?:S|ROMPT)\d?|npm_.*)$/
const NAME = /^[A-Z_][A-Z0-9_]*$/
const writable = (value: string) => value !== '' && !/[\r\n\0]/.test(value)

const pairs = (text: string): Keys => Object.fromEntries(text.split('\0').flatMap((line) => { const at = line.indexOf('='); return at > 0 ? [[line.slice(0, at), line.slice(at + 1)]] : [] }))

/** Whether a running program has this very value. A Mac shows them in one line, with nothing between two but a space. */
async function given(pid: number): Promise<{ has: (name: string, value: string) => boolean; get: (name: string) => string | undefined }> {
  if (process.platform === 'linux') {
    const env = pairs((() => { try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8') } catch { return '' } })())
    return { has: (name, value) => env[name] === value, get: (name) => env[name] }
  }
  const line = `${await run('ps', ['-Eww', '-o', 'command=', '-p', String(pid)], { maxBuffer: 1 << 24 }).then((r) => r.stdout.trimEnd(), () => '')} `
  return { has: (name, value) => line.includes(` ${name}=${value} `), get: (name) => new RegExp(` ${name}=(\\S+) `).exec(line)?.[1] }
}

// What the person's shell sets by itself in a new Terminal, without what it was given.
async function shellSets(): Promise<Keys> {
  const shell = process.env['SHELL'] || os.userInfo().shell
  if (!shell || !/\/(?:zsh|bash)$/.test(shell)) return {}
  const mark = '\0==\0'
  const env = { HOME: os.homedir(), USER: os.userInfo().username, LOGNAME: os.userInfo().username, SHELL: shell, TERM: 'dumb', PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' }
  const said = run(shell, ['-ilc', `printf '\\0==\\0'; "$0" -e 'process.stdout.write(Object.entries(process.env).map((e)=>e.join("=")).join("\\0"))'`, process.execPath], { env, timeout: 10_000, maxBuffer: 1 << 24 })
  // It must not wait for somebody at a Terminal.
  said.child.stdin?.end()
  return said.then((r) => pairs(r.stdout.slice(r.stdout.indexOf(mark) + mark.length)), () => ({}))
}

const opencodePid = () => {
  const state = process.env['XDG_STATE_HOME'] || path.join(os.homedir(), '.local/state')
  const pid = readJson<{ pid?: unknown }>(path.join(state, 'opencode/service.json'), {}).pid
  return typeof pid === 'number' ? pid : null
}

/** What comes along from the running Kimaki and its OpenCode. `leftOut` hears the names of what no settings file can hold. */
export async function terminalKeys(kimaki: number, leftOut: (name: string) => void = () => {}): Promise<Keys> {
  if (process.platform === 'win32') return {}
  const pid = opencodePid(), programs = [await given(kimaki), ...(pid ? [await given(pid)] : [])]
  const keys: Keys = {}
  const take = (name: string, value: string) => {
    if (writable(value)) keys[name] ??= value
    else if (value) leftOut(name)
  }
  for (const name of VOICE) for (const p of programs) take(name, p.get(name) ?? '')
  for (const [name, value] of Object.entries(await shellSets())) if (NAME.test(name) && !NOT.test(name) && programs.some((p) => p.has(name, value))) take(name, value)
  return keys
}

/** The names worth a word: keys and addresses, not which editor somebody likes. */
export const keyNames = (keys: Keys) => Object.keys(keys).filter((name) => /KEY|TOKEN|SECRET|PASS|CREDENTIAL|URL|HOST/.test(name)).sort()

const FROM = '# From your Terminal'
/** The settings with these at their end, instead of the ones that came along before. */
export function withKeys(settings: string, keys: Keys): string {
  const own = settings.split(`${FROM}\n`)[0]!.replace(/\n*$/, '\n'), has = new Set([...own.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]))
  const lines = Object.entries(keys).filter(([name]) => !has.has(name)).map(([name, value]) => `${envLine(name, value)}\n`)
  return lines.length ? `${own}${FROM}\n${lines.join('')}` : own
}
export const keysIn = (settings: string): Keys => Object.fromEntries([...(settings.split(`${FROM}\n`)[1] ?? '').matchAll(/^([A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1]!, envValue(m[2]!)]))
