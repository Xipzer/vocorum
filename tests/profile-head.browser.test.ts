// The head of a profile on a phone, in the measures of Discord's own (iOS, 440 wide): the picture's middle on the banner's
// foot, his status as a thought beside it, the tabs' line from margin to margin, headings as large as other small words.
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(() => f?.stop())

const phone = async (kept: Record<string, string> = {}) => { const p = await f.page('phone', kept, { ios: true }); await p.setViewportSize({ width: 440, height: 956 }); return p }
const boxes = (p: Page, parts: string[]) => p.locator('.profile-sheet').first().evaluate((sheet, parts) => {
  const top = sheet.querySelector('.profile-banner')!.getBoundingClientRect().top
  return Object.fromEntries(parts.map((q) => { const r = sheet.querySelector(`.profile-${q}`)!.getBoundingClientRect(); return [q, [r.x, r.y - top, r.width, r.height]] }))
}, parts)
const HEAD = { banner: [0, 0, 440, 127], avatar: [10, 81, 92, 92], 'avatar .avatar': [16, 87, 80, 80], 'avatar .presence': [80, 151, 16, 16] }
const line = (p: Page) => p.locator('.profile-sheet .panel-tabs').evaluate((strip) => {
  const s = strip.getBoundingClientRect(), beam = strip.querySelector('.panel-tab-beam')!.getBoundingClientRect(), on = strip.querySelector('.tab.on')!.getBoundingClientRect()
  return { strip: [s.x, innerWidth - s.right], under: Math.round(s.bottom - beam.bottom), begins: Math.round(beam.x - s.x), asWide: Math.abs(beam.width - on.width) < 1, half: beam.width < s.width / 2 }
})
const LINE = { strip: [16, 16], under: 1, begins: 16, asWide: true, half: true }

test.skipIf(!behaviour)('his own: the picture, the bubble over the banner’s foot, Edit Profile in the accent, the line of the tabs', async () => {
  const p = await phone()
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.self-sheet .profile-bubble').waitFor()
    await expect.poll(() => line(p)).toEqual(LINE)
    const { bubble, ...head } = await boxes(p, [...Object.keys(HEAD), 'bubble'])
    expect(head).toEqual(HEAD)
    expect([bubble![0], bubble![1], bubble![3]]).toEqual([106, 119, 42])
    const paint = await p.locator('.self-sheet').evaluate((el) => {
      const of = (q: string) => getComputedStyle(el.querySelector(q)!), probe = el.appendChild(document.createElement('i'))
      probe.style.color = 'var(--accent)'
      const accent = getComputedStyle(probe).color
      probe.remove()
      return { edit: of('.profile-actions .button').backgroundColor === accent, name: of('.profile-name').font.split(' ').slice(0, 2), heading: [of('.profile-heading').fontWeight, of('.profile-heading').fontSize], since: of('.profile-since time').fontSize }
    })
    expect(paint).toEqual({ edit: true, name: ['600', '24px'], heading: ['500', '14px'], since: '16px' })
    // The other tab: the line goes there, no wider than its tab.
    await p.getByRole('tab', { name: 'Activity' }).tap()
    await expect.poll(async () => { const { begins, ...rest } = await line(p); return [begins > 200, rest.asWide, rest.under] }).toEqual([true, true, 1])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an agent’s: the same head and line', async () => {
  const p = await phone()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.message .author-avatar .avatar').first().tap()
    await p.locator('.profile-sheet .profile-name').waitFor()
    await expect.poll(() => line(p)).toEqual(LINE)
    expect(await boxes(p, Object.keys(HEAD))).toEqual(HEAD)
  } finally { await p.context().close() }
}, 60_000)

/** What Discord's iPhone app paints there, read off a recording of it: his page lies on the frame's own ground, Settings on a sheet's. */
const DRAWN = {
  dark: { page: '#121214', bar: '#1c1c1f', thought: '#242428', disc: '#242428', sheet: '#242428', field: '#1f1f24', card: '#2d2d32', rule: '#39393e' },
  onyx: { page: '#000000', bar: '#0c0c0d', thought: '#0a0a0c', disc: '#0a0a0c', sheet: '#0a0a0c', field: '#09090b', card: '#151517', rule: '#2f2e32' },
}
for (const [theme, drawn] of Object.entries(DRAWN)) test.skipIf(!behaviour)(`${theme}: his page and Settings behind it have the steps of the theme, and the discs over his thought are seen`, async () => {
  const p = await phone({ theme })
  const at = async (spots: Record<string, [x: number, y: number]>) => {
    const { data, info } = await sharp(await p.screenshot({ animations: 'disabled' })).removeAlpha().raw().toBuffer({ resolveWithObject: true }), k = info.width / 440
    return Object.fromEntries(Object.entries(spots).map(([name, [x, y]]) => { const i = (Math.floor(y * k) * info.width + Math.floor(x * k)) * 3; return [name, [...data.subarray(i, i + 3)]] }))
  }
  const near = (got: Record<string, number[]>) => {
    for (const [name, rgb] of Object.entries(got)) for (const [i, v] of rgb.entries()) expect(Math.abs(v - parseInt(drawn[name as keyof typeof drawn].slice(1 + i * 2, 3 + i * 2), 16)), `${name}: ${rgb.join(' ')}`).toBeLessThanOrEqual(2)
  }
  const box = async (q: string, n = 0) => (await p.locator(q).nth(n).boundingBox())!
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.self-sheet .profile-bubble').waitFor()
    await atRest(p, '.app, [role="dialog"]')
    const thought = await box('.self-sheet .profile-bubble'), bar = await box('.self-sheet .profile-dock')
    near(await at({ page: [420, 520], thought: [thought.x + 30, thought.y + 5], disc: [thought.x + 6, thought.y - 10], bar: [bar.x + 5, bar.y + bar.height / 2] }))
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-group').first().waitFor()
    await atRest(p, '.app, [role="dialog"]')
    const field = await box('.settings-phone-list > .settings-search'), card = await box('.settings-phone-group'), row = await box('.settings-phone-group .settings-phone-row', 1)
    near(await at({ sheet: [6, card.y], field: [field.x + 200, field.y + 5], card: [card.x + card.width / 2, card.y + 5], rule: [card.x + card.width - 60, row.y + 0.5] }))
  } finally { await p.context().close() }
}, 60_000)
