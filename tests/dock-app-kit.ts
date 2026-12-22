// The app's own side of Dock without a window (apps/desktop/src-tauri/src/dock/drive.rs): its code as it is, its
// requests and his presses answered here. It builds the app, so it is there only when asked: VOCORUM_DOCK_APP names a
// program that runs its arguments with the app's libraries at hand (`env` where they are installed).
import crypto from 'node:crypto'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { TestDevice } from './helpers.ts'

const shell = path.resolve(import.meta.dirname, '../apps/desktop/src-tauri')
const run = process.env['VOCORUM_DOCK_APP'] ?? ''
export let built = ''
if (run) {
  const dist = path.join(shell, '../dist')
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    fs.mkdirSync(dist, { recursive: true })
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>shell tests</title>')
  }
  const made = spawnSync(run, ['cargo', 'test', '--locked', '--features', 'dock', '--lib', '--no-run', '--message-format=json'], { cwd: shell, env: { ...process.env, CARGO_NET_OFFLINE: 'true' }, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 1_200_000 })
  if (made.status !== 0) throw new Error(`the app does not build: ${made.stderr.slice(-3000)}`)
  built = made.stdout.split('\n').filter((l) => l.includes('"executable":"')).map((l) => (JSON.parse(l) as { executable: string }).executable).at(-1) ?? ''
}
if (!built) console.warn('\nVOCORUM_DOCK_APP is not set: the Dock test of the app will skip.\n')

export type Dock = { id: string; own: boolean; state: string; compare: null | { step: string; emoji?: number[]; decimals?: number[] }; compared: boolean; devices: Array<Record<string, any>>; undelivered: string[]; behind: boolean; changing: boolean; fault: unknown }
export type List = { me: string; own: { compare: null | (NonNullable<Dock['compare']> & { device: string; starts: boolean }); job: null | { action: string; waits: boolean; why: string | null; left: string[] } }; docks: Dock[]; warnings: null | Record<string, { why: string; runs: number; dead: boolean }>; sameId: boolean; copied: boolean }

export class App {
  private proc: ChildProcessWithoutNullStreams
  private waits = new Map<number, (a: { ok?: any; error?: string; told?: unknown }) => void>()
  private n = 0
  private presses = new Map<string, unknown>()
  news: any[] = []
  onNews = (_: unknown) => {}
  asked: string[] = []
  away = false
  refuses = false
  // The hub's answer to this request is this one instead.
  instead: null | ((m: any) => number | undefined) = null
  hold: null | { what: (m: any) => boolean; until: Promise<void>; reached: () => void } = null
  constructor(readonly device: TestDevice, readonly dir: string, name: string) {
    this.proc = spawn(run, [built, '--exact', 'dock::drive::drive', '--ignored', '--nocapture'], { env: { ...process.env, DOCK_DRIVE: dir, DOCK_DRIVE_NAME: name }, stdio: 'pipe' })
    let rest = ''
    this.proc.stdout.on('data', (chunk: Buffer) => {
      rest += chunk.toString('utf8')
      for (let at; (at = rest.indexOf('\n')) >= 0; rest = rest.slice(at + 1)) {
        const from = rest.indexOf('@{')
        if (from >= 0 && from < at) void this.heard(JSON.parse(rest.slice(from + 1, at)))
      }
    })
    this.proc.stderr.on('data', (d: Buffer) => process.env['DOCK_DRIVE_LOUD'] && process.stderr.write(d))
  }
  private tell(v: unknown) {
    this.proc.stdin.write(`${JSON.stringify(v)}\n`)
  }
  private async heard(m: any) {
    if (m.news) return void (this.news.push(m.news), this.onNews(m.news))
    if (m.id !== undefined) return void this.waits.get(m.id)?.(m)
    if (m.sign !== undefined) {
      // His finger: the browser's passkey of this test device, over the challenge the hub gave.
      this.asked.push(m.reason)
      if (this.refuses) return this.tell({ answer: m.call })
      const { challengeId, options } = this.presses.get(m.sign) as any
      return this.tell({ answer: m.call, fields: { challengeId, response: this.device.authenticator.authenticate(options, this.device.origin) } })
    }
    if (this.hold?.what(m)) {
      this.hold.reached()
      await this.hold.until
    }
    if (this.away) return this.tell({ answer: m.call })
    const status = this.instead?.(m)
    if (status !== undefined) return this.tell({ answer: m.call, ...(status > 0 && { status, body: { error: 'not now' } }) })
    if (m.part !== undefined) {
      const r = await this.device.fetch(m.path, { method: m.method, ...(m.method === 'PUT' && { body: new Uint8Array(Buffer.from(m.part, 'base64')) }) })
      return this.tell({ answer: m.call, status: r.status, part: Buffer.from(await r.arrayBuffer()).toString('base64') })
    }
    const r = await this.device.fetch(m.path, { method: m.method, ...(m.body !== null && { json: m.body }) })
    let body = (await r.json().catch(() => null)) as any
    if (m.path === '/client/docks/passkey' && r.ok) {
      const challenge = crypto.randomUUID()
      this.presses.set(challenge, body)
      body = { ...body, challenge, purpose: 'dock-test' }
    }
    this.tell({ answer: m.call, status: r.status, body })
  }
  async do(what: string, args: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.n
    const answer = await new Promise<{ ok?: any; error?: string; told?: unknown }>((resolve) => {
      this.waits.set(id, resolve)
      this.tell({ id, do: what, ...args })
    })
    if (answer.error !== undefined) throw Object.assign(new Error(answer.error), { told: answer.told })
    return answer.ok
  }
  list = () => this.do('list') as Promise<List>
  dock = async (id: string) => (await this.list()).docks.find((d) => d.id === id)!
  texts = async (id: string) => ((await this.do('messages', { dock: id })).messages as Array<{ text: string }>).map((m) => m.text)
  close() {
    this.proc.kill()
  }
}
