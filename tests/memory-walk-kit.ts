// A walk through chats, there and back, with a bound on what stays in the memory of the page's process: on an iPhone an app
// that only grows is put away by the system, and he comes back to one that has to start again. WebKit kept every
// chat that had slid in (web/src/let-go.ts): these 60 openings then took 890 to 1,100 MB more, and take under 200 since.
// Read from /proc, so on Linux only. Run in Chromium by memory-walk.browser.test.ts, in WebKit by memory-walk-webkit.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

const run = behaviour && process.platform === 'linux'
const MARK = `VOCORUM_WALK=${process.pid}-${Date.now()}`
let f: Fold
const ids: string[] = []

// Many small things: what is kept of a chat shows in its elements, not in its words.
const list = (n: number) => Array.from({ length: 120 }, (_, i) => `- *${n}* ${i}`).join('\n')

export function memoryWalk() {
  beforeAll(async () => {
    if (!ready || !run) return
    const [key, value] = MARK.split('=') as [string, string]
    process.env[key] = value
    f = await startFold()
    for (let c = 0; c < 5; c++) {
      const t = await f.demo.kimaki.threads.create({ name: `Walk ${c}` })
      for (let i = 0; i < 45; i++) await t.send(list(c * 100 + i))
      ids.push(t.id)
    }
  }, 120_000)
  afterAll(async () => { await f?.stop() })

  /** MB the page's process has for itself: the largest of this file's browser. */
  function held() {
    const procs = new Map<string, { parent: string; page: boolean; ours: boolean }>()
    for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) try {
      const line = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'), stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      let ours = false
      try { ours = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`${MARK}\0`) } catch { /* another's */ }
      procs.set(pid, { parent: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]!, page: /WebProcess|--type=renderer/.test(line), ours })
    } catch { /* gone meanwhile */ }
    // Chromium writes over the environment of its page's process: known by what started it.
    const mine = (pid: string): boolean => {
      if (pid === String(process.pid)) return true
      const p = procs.get(pid)
      return Boolean(p && (p.ours || mine(p.parent)))
    }
    const own = [...procs].filter(([pid, p]) => p.page && mine(pid)).map(([pid]) => {
      // Pages in memory less those shared with others; smaps is closed to us for Chromium's.
      try { const [, all, shared] = fs.readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ').map(Number); return (all! - shared!) * 4096 / 1048576 } catch { return 0 }
    })
    return Math.round(Math.max(0, ...own))
  }
  const settled = async (p: Page) => { await p.requestGC(); await p.waitForTimeout(1000); return held() }

  test.skipIf(!run)('chats opened again and again do not pile up in memory', async () => {
    const p = await f.page('phone', { theme: 'vocorum' }, { motion: true })
    try {
      await f.go(p, `#/c/${ids[0]}`)
      const round = () => p.evaluate(async (ids) => {
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
        for (const id of ids) {
          (globalThis as unknown as { location: { hash: string } }).location.hash = `#/c/${id}`
          await wait(600)
        }
        await wait(1500)
      }, ids)
      const seen: number[] = []
      for (let i = 0; i < 12; i++) { await round(); if (i % 3 === 2) seen.push(await settled(p)) }
      console.log(`walk, MB after 3, 6, 9 and 12 rounds: ${seen.join(', ')}`)
      expect(seen[0]).toBeGreaterThan(20)
      expect(seen.at(-1)! - seen[0]!).toBeLessThan(400)
    } finally { await p.context().close() }
  }, 150_000)
}
