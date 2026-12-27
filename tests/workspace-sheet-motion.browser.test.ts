// A phone's Workspace is a sheet from the foot of the screen, and comes and goes as the app's other sheets do: it slides
// up as it opens, and down from where the finger or the press left it. The chat is his from the moment it goes. With
// motion reduced it is there, and gone, at once. The card in the chat that opens it says its version on one line.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const date = new Date().toISOString()
const versions = [1, 2].map((v) => ({ v, at: date, filename: 'shots.md', size: 900, content_type: 'text/markdown', url: `/attachments/${100 + v}/shots.md` }))
const item = { id: 'shots', title: 'Shots', v: 2, kind: 'doc', machine: 'kimaki', updated_at: date, seen_v: 2, versions }

async function phone(motion: true | 'reduced') {
  const thread = await f.demo.kimaki.threads.create({ name: 'Sheet motion' })
  await thread.send('Published')
  const p = await f.page('phone', {}, { ios: true, motion })
  await p.route(`**/client/threads/${thread.id}/workspace`, (r) => r.fulfill({ json: { items: [item], thread_id: thread.id } }))
  await p.route('**/client/threads/*/workspace/**', (r) => r.fulfill({ json: {} }))
  await p.route('**/attachments/*/shots.md', (r) => r.fulfill({ contentType: 'text/markdown', body: '# Shots' }))
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.chat-history').first().waitFor()
  // Each frame's top edge of the sheet, from before it opens until after it is gone.
  await p.evaluate(() => {
    const seen: Array<{ top: number; height: number }> = (window as any).seen = []
    const look = () => { const el = document.querySelector('.workspace-pop'); if (el) { const b = el.getBoundingClientRect(); seen.push({ top: Math.round(b.top), height: Math.round(b.height) }) } requestAnimationFrame(look) }
    look()
  })
  const open = async () => { await p.evaluate((id) => { location.hash = `#/c/${id}?w=shots@2` }, thread.id); await p.locator('.workspace-pop').waitFor(); await rest(p) }
  const seen = () => p.evaluate(() => (window as any).seen.splice(0) as Array<{ top: number; height: number }>)
  return { p, open, seen, screen: p.viewportSize()!.height, sheet: p.locator('.workspace-pop') }
}
const rest = (p: Page) => p.locator('.workspace-pop').evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))))

test.skipIf(!behaviour)('it slides up from the foot of the screen, and down again, at its own height', async () => {
  const { p, open, seen, screen, sheet } = await phone(true)
  try {
    await open()
    const up = await seen(), at = up.at(-1)!
    expect(up[0]!.top, JSON.stringify(up)).toBeGreaterThan(at.top + at.height / 2)
    expect(at.top + at.height).toBe(screen)
    expect(up.filter((x, i) => i && x.top > up[i - 1]!.top), 'it never goes back down').toEqual([])
    // Long enough that a busy computer draws some of it.
    await p.evaluate(() => document.documentElement.style.setProperty('--popsheet-out', '800ms'))
    await sheet.focus()
    await p.keyboard.press('Escape')
    // The chat has the keyboard while the sheet is still on its way, and takes nothing more itself.
    expect(await p.evaluate(() => Boolean(document.activeElement?.closest('.chat')))).toBe(true)
    await sheet.waitFor({ state: 'detached' })
    const down = await seen()
    expect(down.at(-1)!.top, JSON.stringify(down)).toBeGreaterThan(at.top + 40)
    expect(new Set(down.map((x) => x.height))).toEqual(new Set([at.height]))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Back takes it down the same way, as it was; opened again on that way, it comes up again and stays', async () => {
  const { p, open, seen, sheet } = await phone(true)
  try {
    await open()
    const at = (await seen()).at(-1)!
    const back = async (ms: number) => {
      await p.evaluate((ms) => { document.documentElement.style.setProperty('--popsheet-out', `${ms}ms`); history.back() }, ms)
    }
    await back(800)
    await p.locator('.workspace-pop[data-leaving]').waitFor()
    expect(await sheet.innerText()).toContain('Shots')
    expect(await p.evaluate(() => Boolean(document.activeElement?.closest('.chat')))).toBe(true)
    await sheet.waitFor({ state: 'detached' })
    const down = await seen()
    expect(down.at(-1)!.top, JSON.stringify(down)).toBeGreaterThan(at.top + 40)
    expect(down.filter((x, i) => i && x.top < down[i - 1]!.top), 'it never comes back up').toEqual([])
    expect(await p.evaluate(() => location.hash)).not.toContain('w=')
    await open()
    await back(3000)
    await p.locator('.workspace-pop[data-leaving]').waitFor()
    await p.evaluate(() => history.forward())
    await p.locator('.workspace-pop:not([data-leaving])').waitFor()
    await rest(p)
    await p.waitForTimeout(3300)
    expect((await seen()).at(-1)).toEqual(at)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('pulled down, it goes on from where the finger left it', async () => {
  const { p, open, seen, sheet } = await phone(true)
  try {
    await open()
    await seen()
    await sheet.locator('.wsp-grab-area').evaluate(async (head) => {
      const r = head.getBoundingClientRect(), x = r.left + r.width / 2, y0 = r.top + 10
      const old = (() => { try { new Touch({ identifier: 1, target: head, clientX: 0, clientY: 0 }); return false } catch { return true } })(), doc = document as any
      const touch = (y: number) => (old ? doc.createTouch(window, head, 1, x, y, x, y) : new Touch({ identifier: 1, target: head, clientX: x, clientY: y }))
      const list = (t: Touch[]) => (old ? doc.createTouchList(...t) : t)
      const fire = (type: string, on: Touch[], at: Touch) => head.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(on), targetTouches: list(on), changedTouches: list([at]) }))
      fire('touchstart', [touch(y0)], touch(y0))
      for (let i = 1; i <= 8; i++) { await new Promise((done) => setTimeout(done, 16)); const t = touch(y0 + 25 * i); fire('touchmove', [t], t) }
      fire('touchend', [], touch(y0 + 200))
    })
    await sheet.waitFor({ state: 'detached' })
    const down = await seen()
    expect(down.filter((x, i) => i && x.top < down[i - 1]!.top - 1), JSON.stringify(down)).toEqual([])
    expect(down.at(-1)!.height).toBeLessThan(down[0]!.height - 100)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with motion reduced it is there, and gone, at once', async () => {
  const { p, open, seen, sheet } = await phone('reduced')
  try {
    await open()
    await sheet.focus()
    await p.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    expect(new Set((await seen()).map((x) => x.top)).size).toBe(1)
    await open()
    await p.evaluate(() => history.back())
    await sheet.waitFor({ state: 'detached' })
    expect(new Set((await seen()).map((x) => x.top)).size).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
