// The rows shown while messages load (MSG-008). On a plain theme they are as quiet as Discord's (f-09,
// measured), over a picture they stand off its every tone, and when the real messages take their place
// the row being read stays where it is. Both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let n = 0
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const line = (label: string) => `${label}\nThe second line of ${label}.\nAnd a third line, so a row is taller.`
const history = (p: Page) => p.locator('.app > .chat .chat-history')
const OLDER = /\/messages\?.*before=/
const LATE = 'Still loading earlier messages. Try again'

// A thread of `count` messages open on a phone as the app, at its end: its newest page alone is loaded.
async function open(count = 56, size: 'phone' | 'desktop' = 'phone') {
  const th = await f.demo.kimaki.threads.create({ name: `Outline ${++n}` })
  const sent = []
  for (let i = 0; i < count; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = size === 'phone' ? await f.page('phone', {}, { touch: true, ios: true }) : await f.page('desktop', { theme: 'dark' })
  await f.go(p, `#/c/${th.id}`)
  await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
  await p.waitForTimeout(600)
  return { th, sent, p }
}
// The button at the top asks for the older page from wherever the view is (it is not shown, but it is there).
const ask = (p: Page) => history(p).evaluate((el) => el.querySelector<HTMLButtonElement>('.history-edge button')?.click())
// The view put somewhere with no hand of his: a write of the offset, as a jump or a placement makes.
const put = (p: Page, y: number) => history(p).evaluate((el, y) => { el.scrollTop = y }, y)

// --- What is drawn, measured: the outline rows against what is behind them --------------------------------

type Look = { theme: string; gradient?: string; dim?: number }
// A theme as the app sets it (themes.ts), a colour theme over its own base, and a picture behind the chat with the
// chat's colour over it at `dim` percent (chat-wallpaper.ts). The picture runs from black to white and back every
// 96 px, so each outline row lies over every tone a picture can have.
const look = (p: Page, { theme, gradient, dim }: Look) => p.evaluate(({ theme, gradient, dim }) => {
  const root = document.documentElement
  if (gradient) root.dataset['themeGradient'] = gradient
  else delete root.dataset['themeGradient']
  const base = gradient ? getComputedStyle(root).getPropertyValue('--theme-base').trim() : theme
  if (!base) throw new Error(`No base for ${gradient}`)
  if (base === 'vocorum') delete root.dataset['theme']
  else root.dataset['theme'] = base
  if (dim) {
    root.dataset['wallpaper'] = 'on'
    root.style.setProperty('--chat-wallpaper', 'repeating-linear-gradient(90deg, #000 0, #fff 48px, #000 96px)')
    root.style.setProperty('--chat-wallpaper-dim', `${dim}%`)
  } else {
    delete root.dataset['wallpaper']
    root.style.removeProperty('--chat-wallpaper')
    root.style.removeProperty('--chat-wallpaper-dim')
  }
  return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
}, { theme, gradient, dim })

// Along every outline bar in view: a point on the bar, and the point 4 px over it, which is the backdrop at the
// same place across the picture.
const pairs = (p: Page) => history(p).evaluate((el) => {
  const view = el.getBoundingClientRect()
  const out: Array<{ x: number; on: number; off: number }> = []
  for (const bar of el.querySelectorAll<HTMLElement>('.history-skeleton .skeleton-bar')) {
    const r = bar.getBoundingClientRect()
    if (r.top < view.top + 80 || r.bottom > view.bottom - 120 || r.width < 60) continue
    for (let x = Math.ceil(r.left) + 8; x <= r.right - 8; x += 6) out.push({ x, on: Math.round(r.top + r.height / 2), off: Math.round(r.top - 4) })
  }
  return out
})
// The WCAG contrast ratio of the colours drawn at each pair of points, read from a picture of the page; the least.
async function contrast(p: Page, path?: string) {
  const at = await pairs(p)
  const png = (await p.screenshot({ type: 'png', path })).toString('base64')
  // The outline may have given way to its words while the picture was taken: then nothing was measured.
  if (!at.length || !(await history(p).locator('.history-skeleton').count())) return null
  return p.evaluate(async ({ png, at }) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = document.createElement('canvas')
    canvas.width = picture.width
    canvas.height = picture.height
    const g = canvas.getContext('2d', { willReadFrequently: true })!
    g.drawImage(picture, 0, 0)
    const k = picture.width / innerWidth
    const lum = (x: number, y: number) => {
      const [r, gr, b] = [...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * r! + 0.7152 * gr! + 0.0722 * b!
    }
    let least = Infinity
    for (const { x, on, off } of at) {
      const a = lum(x, on), b = lum(x, off)
      least = Math.min(least, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05))
    }
    return Math.round(least * 100) / 100
  }, { png, at })
}
// The outline at the top of the view, standing: its words, if they have taken its place, are pressed.
async function outline(p: Page) {
  const late = history(p).getByRole('button', { name: LATE })
  if (await late.count()) await late.evaluate((b) => (b as HTMLButtonElement).click())
  await history(p).locator('.history-skeleton').waitFor()
  await put(p, 0)
}
async function measured(p: Page, how: Look, trough = false) {
  for (let tries = 0; tries < 4; tries++) {
    await outline(p)
    await look(p, how)
    // The outline breathes where motion is allowed: at the low point of a breath it is nearest the backdrop.
    if (trough) await history(p).locator('.history-skeleton').evaluate((el) => {
      const breath = el.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === 'skeleton-breathe')
      if (!breath) throw new Error('Missing outline animation')
      breath.pause()
      breath.currentTime = Number(breath.effect!.getTiming().duration) / 2
    })
    const folder = process.env['OUTLINE_STILLS']
    const still = `${how.gradient || how.theme}-${how.dim ?? 'plain'}-${trough ? 'trough' : 'rest'}`
    const least = await contrast(p, folder && `${folder}/${still}.png`)
    if (least !== null) return least
  }
  throw new Error('the outline did not stand long enough to be measured')
}

const PLAIN = ['vocorum', 'dark', 'ash', 'onyx', 'light']
// One colour theme over a light base and one over a dark one.
const COLOUR = ['mint-apple', 'midnight-blurple']
const DIMS = [55, 85, 95]

test.skipIf(!behaviour)('a phone, as the app: the outline of a page on its way is a clear step off what is behind it, on every theme and over a picture', async () => {
  const { p } = await open()
  try {
    // The older page never answers here: the outline stands.
    await p.route(OLDER, () => {})
    await ask(p)
    await history(p).locator('.history-skeleton').waitFor()
    const plain: Record<string, number> = {}, picture: Record<string, number> = {}, breath: Record<string, number> = {}
    for (const theme of PLAIN) plain[theme] = await measured(p, { theme })
    for (const gradient of COLOUR) plain[gradient] = await measured(p, { theme: 'vocorum', gradient })
    for (const theme of PLAIN) for (const dim of DIMS) picture[`${theme} ${dim}`] = await measured(p, { theme, dim })
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    for (const theme of PLAIN) breath[theme] = await measured(p, { theme }, true)
    for (const theme of PLAIN) for (const dim of DIMS) breath[`${theme} ${dim}`] = await measured(p, { theme, dim }, true)
    console.log(`OUTLINE contrast, at rest, plain and colour themes: ${JSON.stringify(plain)}`)
    console.log(`OUTLINE contrast, at rest, over a picture (theme, dim): ${JSON.stringify(picture)}`)
    console.log(`OUTLINE contrast, at the low point of a breath: ${JSON.stringify(breath)}`)
    const out = (all: Record<string, number>, low: number, high = Infinity) => Object.entries(all).filter(([, v]) => v < low || v > high).map(([k, v]) => `${k} ${v}`)
    expect(out(plain, 1.06, 1.2), 'at rest on a plain or a colour theme: seen, and quieter than a message').toEqual([])
    expect(out(picture, 1.35), 'at rest over a picture: 1.35 to 1 at least').toEqual([])
    expect(out(Object.fromEntries(Object.entries(breath).filter(([k]) => k.includes(' '))), 1.2), 'at the low point of a breath over a picture: 1.2 to 1 at least').toEqual([])
  } finally { await p.context().close() }
}, 300_000)

test.skipIf(!behaviour)('a computer, Dark: the loading rows have the tones measured on Discord (f-09), and say what they are', async () => {
  const { p } = await open(56, 'desktop')
  try {
    await p.route(OLDER, () => {})
    await ask(p)
    await outline(p)
    const spots = await history(p).evaluate((el) => {
      const mid = (s: string) => { const r = el.querySelector(`.history-skeleton ${s}`)!.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } }
      const text = el.querySelector('.history-skeleton .skeleton-bar:not(.name)')!.getBoundingClientRect()
      return { back: { x: Math.round(text.left + 20), y: Math.round(text.top - 3) }, name: mid('.skeleton-bar.name'), avatar: mid('.skeleton-avatar'), text: mid('.skeleton-bar:not(.name)'), picture: mid('.skeleton-block') }
    })
    const folder = process.env['OUTLINE_STILLS']
    const png = (await p.screenshot({ type: 'png', path: folder && `${folder}/desktop-dark-rest.png` })).toString('base64')
    const tones = await p.evaluate(async ({ png, spots }) => {
      const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }))
      const canvas = document.createElement('canvas')
      canvas.width = picture.width
      canvas.height = picture.height
      const g = canvas.getContext('2d')!, k = picture.width / innerWidth
      g.drawImage(picture, 0, 0)
      return Object.fromEntries(Object.entries(spots).map(([name, { x, y }]) => [name, g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data[0]!]))
    }, { png, spots })
    console.log(`OUTLINE tones, Dark: ${JSON.stringify(tones)}`)
    for (const [name, red] of Object.entries({ back: 26, name: 57, avatar: 43, text: 38, picture: 32 })) expect.soft(Math.abs(tones[name]! - red), `${name}: ${tones[name]}, Discord's ${red}`).toBeLessThanOrEqual(1)
    expect((await history(p).getByRole('status', { name: 'Loading earlier messages' }).textContent())!.trim()).toBe('Loading earlier messages')
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: the row being read stays where it is as the loading rows come and as the messages take their place`, async () => {
  const { p, sent } = await open(170, size)
  try {
    const gate = Promise.withResolvers<void>()
    await p.route(OLDER, async (route) => { await gate.promise; await route.fallback() })
    const row = await history(p).evaluate((el) => { el.scrollTop = 0; return el.querySelector('[id^="m-"]')!.id })
    await p.waitForTimeout(300)
    // Where its words stand in every frame drawn while `run` goes on. (Its top is its name's line, which it
    // gives up when the messages before it turn out to be the same person's.)
    const watched = async (run: () => Promise<unknown>) => {
      await p.evaluate((id) => {
        const w = window as unknown as { rows: number[]; on: boolean }
        w.rows = []
        w.on = true
        const look = () => {
          if (!w.on) return
          w.rows.push(Math.round((document.getElementById(id)?.querySelector('.markdown')?.getBoundingClientRect().top ?? NaN) * 10) / 10)
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }, row)
      await run()
      return p.evaluate(() => { const w = window as unknown as { rows: number[]; on: boolean }; w.on = false; return w.rows })
    }
    const come = await watched(async () => {
      await ask(p)
      await history(p).locator('.history-skeleton').waitFor()
      await p.waitForTimeout(400)
    })
    // He scrolls on, up into the loading rows, with the row he had reached still in view.
    await history(p).evaluate((el) => { el.scrollTop -= Math.round(el.clientHeight / 2) })
    await p.waitForTimeout(400)
    const seen = await history(p).evaluate((el) => { const o = el.querySelector('.history-skeleton')!.getBoundingClientRect(), v = el.getBoundingClientRect(); return Math.min(o.bottom, v.bottom) - Math.max(o.top, v.top) })
    expect(seen, 'how much of the loading rows is in view').toBeGreaterThan(300)
    const gone = await watched(async () => {
      gate.resolve()
      await expect.poll(() => history(p).locator('.history-skeleton').count()).toBe(0)
      await p.waitForTimeout(600)
    })
    console.log(`OUTLINE hold, ${size}: come ${JSON.stringify([...new Set(come)])}, gone ${JSON.stringify([...new Set(gone)])}, ${gone.length} frames, ${sent.length} sent`)
    for (const [when, rows] of [['as the loading rows come', come], ['as the messages take their place', gone]] as const) expect.soft(Math.max(...rows) - Math.min(...rows), `how far the row moved ${when}`).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 90_000)
