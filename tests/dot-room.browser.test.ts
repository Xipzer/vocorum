// A working dot wears a ring that breathes to 5 px past the dot. It stands at the start of a line in many places,
// and a line that cuts what is too long for it cut the ring too, straight off (on an iPhone, the cards of a
// channel's threads). No box round a dot may cut its ring; long names still end in dots.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

const LONG = 'Sort the photos of the whole summer by beach, by day and by who is in them, then print the best'
let f: Fold, id = '', other = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const start = async (name: string) => {
    const thread = await (await f.demo.website.send(`About ${name.slice(0, 12)}`)).startThread({ name })
    await thread.send('I am at it.')
    await waitFor(() => Boolean(f.hub.sessions.summaryOf(thread.id)))
    return thread.id
  }
  id = await start(LONG)
  other = await start('Print the covers')
  const feed = f.hub.sessions.activity
  feed.report('workstation', { epoch: feed.hello('workstation'), seq: 1, threads: [id, other].map((id) => ({ id, running: true, workers: false, waiting: false })) })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

/** The working dots in view: how many, and which boxes cut into the room of a ring at its widest. */
const rings = (p: Page) => p.evaluate(() => {
  const cuts: string[] = []
  let seen = 0
  for (const dot of document.querySelectorAll<HTMLElement>('.st.busy, .busy-dot')) {
    if (!dot.checkVisibility({ visibilityProperty: true })) continue
    const r = dot.getBoundingClientRect(), reach = 5
    if (!r.width || r.bottom < 0 || r.top > innerHeight) continue
    seen++
    for (let box = dot.parentElement; box && box !== document.body; box = box.parentElement) {
      const s = getComputedStyle(box), b = box.getBoundingClientRect(), path = s.clipPath !== 'none' || /paint|strict|content/.test(s.contain)
      const x = path || s.overflowX !== 'visible', y = path || s.overflowY !== 'visible'
      const over = [x && b.left + box.clientLeft - (r.left - reach), x && r.right + reach - b.right, y && b.top + box.clientTop - (r.top - reach), y && r.bottom + reach - b.bottom].map((v) => Math.round(Number(v) * 10) / 10)
      // A list that scrolls cuts what is scrolled away: only its sides count.
      const scrolls = /auto|scroll/.test(s.overflowY)
      if (over[0]! > 0.5 || over[1]! > 0.5 || (!scrolls && (over[2]! > 0.5 || over[3]! > 0.5))) cuts.push(`.${box.className} cuts ${over.join(' ')} of a dot in .${dot.parentElement!.className}`)
    }
  }
  return { seen, cuts: [...new Set(cuts)] }
})

for (const mode of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: no box cuts the ring of a working dot, and long names still end in dots`, async () => {
  const touch = mode !== 'desktop'
  const p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, { theme: 'dark' }, { touch, ios: touch })
  const whole = async (where: string, least = 1) => {
    await expect.poll(async () => (await rings(p)).seen, { message: where }).toBeGreaterThanOrEqual(least)
    if (stage) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: `${shots}/${stage}-${mode}-${where}.png` }); console.log(mode, where, JSON.stringify(await rings(p))) }
    else expect(await rings(p), where).toMatchObject({ cuts: [] })
  }
  const press = (l: ReturnType<Page['locator']>) => (touch ? l.first().tap() : l.first().click())
  try {
    await p.route(`**/channels/${id}/links`, (r) => r.fulfill({ json: { links: [{ id: other, kind: 'liaison' }] } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.thread-card').nth(1).waitFor()
    await whole('cards', 2)
    const name = p.locator('.thread-card-name', { hasText: 'whole summer' }).first()
    // Too long for the card: it ends in dots, and the count beside it stays whole and inside.
    if (mode === 'phone') expect(await name.locator('> span').first().evaluate((el) => [el.scrollWidth > el.clientWidth, getComputedStyle(el).textOverflow])).toEqual([true, 'ellipsis'])
    expect(await name.evaluate((el) => el.querySelector('.thread-card-count')!.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5)).toBe(true)
    if (mode === 'desktop') {
      await p.keyboard.press('Control+k')
      await p.locator('.switcher input').fill('Print the covers')
      await p.locator('.switcher .st.busy').first().waitFor()
      await whole('switcher')
      await p.keyboard.press('Escape')
    }
    if (mode === 'phone') await press(p.getByRole('button', { name: 'Channels' }))
    await press(p.getByRole('button', { name: /^Agents/ }))
    await press(p.getByRole('tab', { name: /^Running/ }))
    await p.locator('.agents-panel .run-row').first().waitFor()
    await whole('agents', 2)
    // The sessions it works with, in their drawer.
    await p.evaluate((to) => { location.hash = to }, `#/c/${id}`)
    if (mode === 'desktop') {
      await press(p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }))
      await press(p.getByRole('menuitem', { name: /^Linked sessions \([1-9]/ }))
    }
    else {
      await press(p.locator('.chat-header .chat-title'))
      await press(p.getByRole('button', { name: 'More options' }))
      await press(p.locator('.sheet-item', { hasText: 'Linked sessions' }))
    }
    await p.locator('.link-item .st.busy').first().waitFor()
    await whole('linked')
  } finally { await p.context().close() }
})
