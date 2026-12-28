// The colours of an agent at work and of what waits for him: pink and the amber of the message that asks, unless he
// picks another pair in Appearance; a pick holds in every theme, under any accent and over a reload.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const drawn = (p: Page) => p.evaluate(() => {
  const all = ['busy', 'waiting'].map((state) => {
    const dot = document.createElement('i')
    dot.className = `st ${state}`
    document.body.append(dot)
    const canvas = document.createElement('canvas').getContext('2d')!
    canvas.fillStyle = getComputedStyle(dot).backgroundColor
    canvas.fillRect(0, 0, 1, 1)
    dot.remove()
    return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3)
  })
  return all as [number[], number[]]
})
const PINK = [255, 46, 136], CYAN = [0, 210, 255], BLURPLE = [88, 101, 242], AMBER = [234, 152, 0], OURS = [229, 165, 10]
const near = (got: number[], want: number[]) => { for (const i of [0, 1, 2]) expect(Math.abs(got[i]! - want[i]!), `${got} for ${want}`).toBeLessThanOrEqual(2) }

test.skipIf(!behaviour)('each pair is drawn in every theme and under a pink accent', async () => {
  for (const [theme, accentColour, activityColours, busy, waiting] of [
    ['dark', '', '', PINK, AMBER], ['vocorum', '', '', PINK, OURS], ['dark', 'pink', '', CYAN, AMBER],
    ['dark', '', 'pink-blurple', PINK, BLURPLE], ['dark', 'pink', 'pink-blurple', PINK, BLURPLE], ['vocorum', '', 'pink-blurple', PINK, BLURPLE],
    ['dark', '', 'blurple-pink', BLURPLE, PINK], ['dark', 'pink', 'blurple-pink', BLURPLE, PINK], ['vocorum', '', 'blurple-pink', BLURPLE, PINK],
    ['dark', '', 'pink-cyan', PINK, CYAN], ['dark', 'pink', 'pink-cyan', PINK, CYAN],
  ] as const) {
    const p = await f.page('desktop', { theme, ...(accentColour && { accentColour }), ...(activityColours && { activityColours }) })
    try {
      await f.go(p, NO_CHAT)
      const [b, w] = await drawn(p)
      near(b, busy)
      near(w, waiting)
    } finally { await p.context().close() }
  }
}, 120_000)

test.skipIf(!behaviour)('a pair is picked in Appearance, and the default again', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
    await p.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: /Appearance/ }).first().click()
    const pairs = p.getByRole('radiogroup', { name: 'Activity colours' })
    const on = () => pairs.locator('[aria-checked=true]').innerText()
    const shown = () => pairs.locator('.activity-pair i').evaluateAll((all) => all.map((i) => getComputedStyle(i).backgroundColor))
    const before = await shown()
    expect(await on()).toBe('Default')
    await pairs.getByRole('radio', { name: 'Blurple and pink' }).click()
    expect(await on()).toBe('Blurple and pink')
    near((await drawn(p))[0], BLURPLE)
    near((await drawn(p))[1], PINK)
    expect(await p.evaluate(() => localStorage.getItem('activityColours'))).toBe('blurple-pink')
    // Every choice still shows its own colours.
    expect(await shown()).toEqual(before)
    const shot = process.env['ACTIVITY_SHOT']
    if (shot) { await pairs.scrollIntoViewIfNeeded(); await p.waitForTimeout(400); await p.screenshot({ path: shot }) }
    await pairs.getByRole('radio', { name: 'Default' }).click()
    near((await drawn(p))[0], PINK)
    near((await drawn(p))[1], AMBER)
    expect(await p.evaluate(() => localStorage.getItem('activityColours'))).toBeNull()
  } finally { await p.context().close() }
}, 90_000)

// The list said it in the accent while the chat said it in amber: two colours for one thing.
test.skipIf(!behaviour)('what waits for him is one colour: the message that asks, its light, its row in the list, a card, the words and the page of what needs him', async () => {
  for (const theme of ['dark', 'onyx', 'ash', 'light', 'vocorum']) for (const activityColours of ['', 'pink-blurple', 'pink-cyan']) {
    const p = await f.page('desktop', { theme, ...(activityColours && { activityColours }) })
    try {
      await f.go(p, NO_CHAT)
      const marks = await p.evaluate(() => {
        const box = document.createElement('div')
        box.innerHTML = '<div class="message needs"><i class="needs-light"></i></div><button class="channel" data-thread-row data-thread-activity="waiting"></button><div class="approval" data-edge="waiting"></div><i class="st waiting"></i><span class="link-chip" data-needs="waiting"></span><div class="cm-section needs"><div class="cm-section-head"></div><div class="cm-group"></div></div>'
        document.body.append(box)
        const probe = document.createElement('i'); box.append(probe)
        const colour = (value: string) => { probe.style.color = value; return getComputedStyle(probe).color }
        const at = (s: string, pseudo?: string) => getComputedStyle(box.querySelector(s)!, pseudo)
        const waiting = colour('var(--waiting)'), words = colour('var(--waiting-text)'), light = colour('color-mix(in srgb, var(--waiting) 24%, transparent)')
        const got = {
          bar: at('.message').boxShadow.startsWith(waiting), light: at('.needs-light').backgroundColor === light, row: at('.channel', '::after').backgroundColor === waiting,
          card: at('.approval', '::before').backgroundImage.includes(waiting), dot: at('.st').backgroundColor === waiting, page: at('.cm-group', '::before').backgroundColor === waiting,
          head: at('.cm-section-head').color === words, chip: at('.link-chip').color === words,
        }
        box.remove()
        return got
      })
      expect(marks, `${theme} ${activityColours}`).toEqual({ bar: true, light: true, row: true, card: true, dot: true, page: true, head: true, chip: true })
    } finally { await p.context().close() }
  }
}, 120_000)
