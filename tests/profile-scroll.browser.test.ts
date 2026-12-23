// His recording of 23 Dec (R167), his own profile on the iPad. Scrolled, his round picture and "Set a custom status"
// stood still over the tabs and the rows that went by under them: both were placed by the sheet, not by the box in it
// that scrolls. And held, his name opened a small menu loose over the chat, where Discord's is a sheet from the foot.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { longProfile, ready, startFold, type Fold } from './fold-kit.ts'
import { liftOff, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const SIZES = [
  { name: 'an iPhone', width: 440, height: 956 },
  { name: 'an iPad on its side', width: 1376, height: 1032 },
  { name: 'an iPad upright', width: 1032, height: 1376 },
]
const open = async (width: number, height: number) => {
  const p = await f.page({ width, height }, { theme: 'dark' }, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const list = p.getByRole('button', { name: 'Channels' }).first()
  if (width < 768) await list.tap()
  await p.locator('.user-panel-me').waitFor()
  return p
}
const still = (p: Page) => p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)))

for (const { name, width, height } of SIZES) {
  test.skipIf(!ready)(`${name}: in every frame of a scroll his picture and status keep their place in his profile`, async () => {
    const p = await open(width, height)
    try {
      await p.locator('.user-panel-me').tap()
      await p.locator('.self-sheet .profile-bubble').waitFor()
      await still(p)
      const frames = await p.locator('.self-sheet').evaluate(async (sheet) => {
        const box = sheet.querySelector<HTMLElement>('.sheet-scroll')!
        // Room to scroll whatever his rows are.
        sheet.querySelector<HTMLElement>('.profile-body')!.style.minHeight = `${box.clientHeight + 300}px`
        const top = (s: string) => sheet.querySelector(s)!.getBoundingClientRect().top
        const out: Array<{ at: number; name: number; picture: number; bubble: number; grab: number; round: string }> = []
        for (let y = 0; y <= 280; y += 20) {
          box.scrollTop = y
          await new Promise((r) => requestAnimationFrame(r))
          const banner = top('.profile-banner')
          out.push({ at: Math.round(box.scrollTop), name: top('.profile-name') - banner, picture: top('.profile-avatar') - banner, bubble: top('.profile-bubble') - banner,
            grab: Math.round(sheet.getBoundingClientRect().top - banner), round: getComputedStyle(sheet.querySelector('.profile-avatar .avatar')!).borderRadius })
        }
        return out
      })
      expect(frames.at(-1)!.at).toBe(280)
      const { name, picture, bubble } = frames[0]!
      for (const frame of frames) expect(frame).toEqual({ at: frame.at, name, picture, bubble, grab: frame.at, round: '50%' })
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${name}: his name held opens Change Online Status from the foot, over a dimmed page`, async () => {
    const p = await open(width, height)
    try {
      const at = (await p.locator('.user-panel-me .user-panel-name').boundingBox())!
      const me = p.locator('.user-panel-me')
      const touch = { pointerType: 'touch', isPrimary: true, pointerId: 7, button: 0, clientX: at.x + 20, clientY: at.y + at.height / 2, bubbles: true }
      await me.dispatchEvent('pointerdown', { ...touch, buttons: 1 })
      await p.locator('.sheet-layer .sheet', { hasText: 'Do Not Disturb' }).waitFor()
      await me.dispatchEvent('pointerup', touch)
      await still(p)
      const got = await p.locator('.sheet-layer .sheet').evaluate((el) => {
        const r = el.getBoundingClientRect(), dot = (s: string) => { const i = el.querySelector(`.status-icon.${s}`)!; return [i.getBoundingClientRect().width, getComputedStyle(i).backgroundColor] }
        return {
          middle: Math.round(r.left + r.width / 2), foot: Math.round(r.bottom), width: Math.round(r.width),
          dim: getComputedStyle(el.closest('.sheet-layer')!, '::before').backgroundColor !== 'rgba(0, 0, 0, 0)',
          title: el.querySelector('.sheet-title')!.textContent, heading: el.querySelector('.sheet-heading')!.textContent,
          rows: [...el.querySelectorAll('.sheet-item')].map((row) => row.textContent), dots: ['online', 'idle', 'dnd', 'invisible'].map((s) => dot(s)[0]),
          colours: new Set(['online', 'idle', 'dnd', 'invisible'].map((s) => dot(s)[1])).size,
        }
      })
      expect(got).toEqual({ middle: width / 2, foot: height, width: Math.min(width, 500), dim: true, title: 'Change Online Status', heading: 'Online Status',
        rows: ['Online', 'Idle', 'Do Not Disturb', 'Invisible', 'Set a custom status'], dots: [16, 16, 16, 16], colours: 4 })
      await p.getByRole('menuitemradio', { name: 'Idle' }).tap()
      await expect.poll(() => p.locator('.user-panel-name small').innerText()).toBe('Idle')
    } finally { await p.context().close() }
  }, 60_000)
}

// Another's card, a person's or a bot's, is the scroller itself; its picture goes with it all the same.
for (const who of ['a person', 'a bot']) test.skipIf(!ready)(`an iPhone: the picture of ${who} goes with the card it is in`, async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .chat-title').tap()
    const panel = p.locator('.sheet-layer.phone .sheet.panel-sheet')
    await panel.getByRole('tab', { name: 'Members' }).tap()
    const rows = panel.locator('.member-card button.member')
    await rows.first().waitFor()
    await rows.filter(who === 'a bot' ? { has: p.locator('.bot-tag') } : { hasNot: p.locator('.bot-tag') }).first().tap()
    const card = p.locator('.sheet.profile-sheet:not(.self-sheet)')
    await card.locator('.tab-pages').waitFor()
    await still(p)
    const [before, after] = await card.evaluate((el) => {
      const at = () => ['.profile-avatar', '.profile-name', '.profile-banner'].map((s) => el.querySelector(s)!.getBoundingClientRect().top)
      el.querySelector<HTMLElement>('.profile-body')!.style.minHeight = '1400px'
      const before = at()
      el.scrollTop = 200
      return [before, at()]
    })
    expect(after).toEqual(before!.map((y) => y - 200))
  } finally { await p.context().close() }
}, 60_000)

for (const { name, width, height } of SIZES.slice(0, 2)) {
  test.skipIf(!ready)(`${name}: Main and Activity follow the finger, and the line under them; let go they turn or go back`, async () => {
    const p = await open(width, height)
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await p.locator('.user-panel-me').tap()
      const card = p.locator('.self-sheet')
      await card.locator('.tab-pages').waitFor()
      await still(p)
      const wide = await card.evaluate((el) => el.clientWidth), y = await card.locator('.tab-pages').evaluate((el) => el.getBoundingClientRect().top + 120)
      const from = (x: number) => ({ x: Math.round((width - wide) / 2 + wide * x), y })
      const look = () => card.evaluate((el) => {
        const left = el.getBoundingClientRect().left, strip = el.querySelector<HTMLElement>('.panel-tabs')!, tabs = strip.querySelectorAll<HTMLElement>('.tab')
        const x = parseFloat(strip.style.getPropertyValue('--beam-x'))
        return { pages: [...el.querySelectorAll('.tab-page')].map((n) => Math.round(n.getBoundingClientRect().left - left)), line: Math.round(((x - tabs[0]!.offsetLeft) / (tabs[1]!.offsetLeft - tabs[0]!.offsetLeft)) * 100) / 100,
          on: strip.querySelector('[aria-selected=true]')!.textContent, inert: el.querySelectorAll('.tab-page[inert]').length, wide: el.querySelector('.sheet-scroll')!.scrollWidth > el.clientWidth }
      })
      const slow = (d: number) => [[d / 4, 200], [d / 2, 400], [d, 800], [d, 1400]] as const
      expect(await look()).toEqual({ pages: [0], line: 0, on: 'Main', inert: 0, wide: false })
      // Held a quarter of the way: both pages stand where the finger has them.
      const quarter = Math.round(wide / 4)
      await stroke(p, from(0.8), 'left', slow(quarter), true)
      expect(await look()).toEqual({ pages: [-quarter, wide - quarter], line: 0.25, on: 'Main', inert: 1, wide: false })
      await liftOff(p)
      await expect.poll(look).toEqual({ pages: [0], line: 0, on: 'Main', inert: 0, wide: false })
      // Past the middle it turns, and the other way back again; from the last page there is nowhere on.
      await stroke(p, from(0.9), 'left', slow(wide * 0.6))
      await expect.poll(look).toEqual({ pages: [0], line: 1, on: 'Activity', inert: 0, wide: false })
      await stroke(p, from(0.9), 'left', slow(wide * 0.6))
      expect(await look()).toEqual({ pages: [0], line: 1, on: 'Activity', inert: 0, wide: false })
      // A throw is enough.
      await stroke(p, from(0.2), 'right', [[20, 16], [50, 32], [90, 48]])
      await expect.poll(look).toEqual({ pages: [0], line: 0, on: 'Main', inert: 0, wide: false })
      // Up and down it is the card's scroll.
      await stroke(p, from(0.5), 'up', [[20, 16], [60, 32], [90, 48]], true)
      expect((await look()).pages).toEqual([0])
      await liftOff(p)
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('his card scrolled to its tabs stays there when a shorter page is turned to', async () => {
  await longProfile(f.hub)
  const p = await open(440, 956)
  try {
    await p.locator('.user-panel-me').tap()
    const box = p.locator('.self-sheet > .sheet-scroll')
    await box.locator('.profile-bio').waitFor()
    await still(p)
    const at = await box.evaluate((el) => (el.scrollTop = 150, el.scrollTop))
    expect(at).toBe(150)
    await box.getByRole('tab', { name: 'Activity' }).tap()
    await box.getByText('No current activity').or(box.locator('.profile-chips')).first().waitFor()
    expect(await box.evaluate((el) => el.scrollTop)).toBe(150)
  } finally { await p.context().close() }
}, 60_000)

// In the recording his picture came up square and larger for a second: iOS lifts any picture a finger rests on, to be
// dragged elsewhere. Faces and servers' marks are parts of the app, not pictures to take out of it.
test.skipIf(!ready)('no face or mark can be picked up out of the app', async () => {
  const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    await p.route('**/client/avatars/**', (r) => r.fulfill({ body: png, contentType: 'image/png' }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel-me').tap()
    await p.locator('.self-sheet .profile-avatar img').waitFor()
    const faces = await p.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('img.avatar, .rail img')].map((i) => getComputedStyle(i).getPropertyValue('-webkit-user-drag')))
    expect(faces.length).toBeGreaterThan(1)
    expect(new Set(faces)).toEqual(new Set(['none']))
  } finally { await p.context().close() }
}, 60_000)
