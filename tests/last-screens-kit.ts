// What the tests of the last screens share (last-screens.ts): what of them is on the device, a page whose line can be lost, and threads.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import type { Fold } from './fold-kit.ts'

type Kept = Record<string, string[]>
/** What is on the device, by chat. Null: the store is gone. */
export const kept = (p: Page) => p.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-screens')) return null
  return new Promise<Record<string, string[]>>((done, fail) => {
    const open = indexedDB.open('vocorum-screens')
    open.onerror = () => fail(open.error)
    open.onsuccess = () => {
      const all = open.result.transaction('screens').objectStore('screens').getAll()
      all.onsuccess = () => { open.result.close(); done(Object.fromEntries(all.result.map((s) => [s.channelId, s.messages.map((m: { content: string }) => m.content)]))) }
    }
  })
}) as Promise<Kept | null>
export const hidden = (p: Page) => p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
export const putAway = (p: Page) => p.evaluate(() => {
  const now = performance.now.bind(performance)
  performance.now = () => now() + 120_000
  window.dispatchEvent(new Event('pagehide'))
})
export async function opened(f: Fold, size: 'desktop' | 'phone', hours = 0) {
  const p = await f.page(size), lines = new Set<{ close: () => unknown }>()
  let away = false
  await p.routeWebSocket('**/client/events', (line) => { if (away) return void line.close(); line.connectToServer(); lines.add(line) })
  await p.addInitScript((ms) => { const now = Date.now; Date.now = () => now() + ms }, hours * 3_600_000)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  return { p, lose: async () => { away = true; await p.route('**/client/**', (r) => r.abort()); for (const line of lines) await line.close() }, back: async () => { away = false; await p.unroute('**/client/**') } }
}
/** Threads for one case: more of them each time would have every later case wait for all that came before it. */
export function threads(f: () => Fold) {
  const made: ThreadChannel[] = []
  return {
    thread: async (name: string, ...lines: string[]) => {
      const t = await f().demo.kimaki.threads.create({ name }) as ThreadChannel
      made.push(t)
      const sent = []
      for (const line of lines) sent.push(await t.send(line))
      return { t, sent }
    },
    /** One a case took away itself is gone already. */
    clear: () => Promise.all(made.splice(0).map((t) => t.delete().catch(() => {}))),
  }
}
