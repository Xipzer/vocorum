// Where a message goes: Forward and Share to ask it with the same rows. Forward takes several places, Share to a single one.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

const LONG = 'Harbour timetables, tide tables and every ferry between the islands in the summer and in the winter'
let f: Fold, message = '', long = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  message = (await f.demo.thread.send('The new palette is ready')).id
  long = (await f.demo.kimaki.threads.create({ name: LONG })).id
}, 120_000)
afterAll(async () => { await f?.stop() })

type Size = 'phone' | 'desktop'
const page = (size: Size) => size === 'phone' ? f.page({ width: 402, height: 874 }, {}, { touch: true, ios: true }) : f.page('desktop')
const forward = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator(`#m-${message}`).dispatchEvent('contextmenu', { clientX: 300, clientY: 300 })
  await p.getByRole('menuitem', { name: 'Forward' }).click()
  const dialog = p.getByRole('dialog', { name: 'Forward To' })
  await dialog.getByRole('option').first().waitFor()
  await p.waitForTimeout(400)
  return dialog
}
const shareTo = async (p: Page) => {
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.evaluate(async () => { await (await caches.open('vocorum-share')).put('/share/meta', Response.json({ id: 'one', text: 'Look at this', files: 0 })); location.hash = '#/share' })
  const dialog = p.getByRole('dialog', { name: 'Share to' })
  await dialog.getByRole('radio').first().waitFor()
  await p.waitForTimeout(400)
  return dialog
}
const search = (dialog: Locator) => dialog.getByRole('textbox', { name: 'Search' })
/** A row as he sees it: its parts, their looks and their places from its own corner. */
const rows = (dialog: Locator) => dialog.locator('.forward-item').evaluateAll((all) => all.map((row) => {
  const at = row.getBoundingClientRect()
  return { height: at.height, words: (row as HTMLElement).innerText, parts: [...row.children].map((el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return [el.classList.value, Math.round(r.left - at.left), Math.round(r.top - at.top), Math.round(at.right - r.right), Math.round(r.height), s.font, s.color].join(' | ')
  }) }
}))

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: Share to has the rows of Forward, and a long name leaves the box its room`, async () => {
  const a = await page(size), b = await page(size)
  try {
    const one = await forward(a), two = await shareTo(b)
    // Its whole width goes to the row in both; the cards themselves are equally wide.
    const [theirs, ours] = [await rows(one), await rows(two)]
    const wide = (r: typeof ours) => r.map((row) => ({ ...row, parts: row.parts.filter((part) => !part.startsWith('forward-label') && !part.startsWith('forward-sub')) }))
    expect(ours.length).toBeGreaterThan(3)
    expect(wide(ours)).toEqual(wide(theirs))
    expect(ours).toEqual(theirs)
    if (size === 'phone') for (const row of ours) expect(row.height, row.words).toBeGreaterThanOrEqual(44)
    for (const dialog of [one, two]) {
      const row = dialog.locator('.forward-item', { hasText: LONG })
      const { cut, box, over } = await row.evaluate((el) => {
        const label = el.querySelector('.forward-label')!, mark = el.querySelector('.forward-check')!.getBoundingClientRect(), r = el.getBoundingClientRect()
        return { cut: label.scrollWidth > label.clientWidth, box: mark.width, over: mark.left < label.getBoundingClientRect().right || mark.right > r.right || el.scrollWidth > el.clientWidth }
      })
      expect({ cut: size === 'phone' ? cut : true, box, over }).toEqual({ cut: true, box: size === 'phone' ? 24 : 20, over: false })
    }
  } finally { await a.context().close(); await b.context().close() }
}, 90_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: Share to goes to a single place, and says so`, async () => {
  const p = await page(size), sent: string[] = []
  try {
    await p.route('**/client/channels/*/messages', (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      sent.push(new URL(r.request().url()).pathname.split('/')[3]!)
      return r.fulfill({ json: { id: '1234' } })
    })
    const dialog = await shareTo(p)
    const press = (l: Locator) => size === 'phone' ? l.tap() : l.click()
    await dialog.getByRole('radiogroup', { name: 'Destinations' }).waitFor()
    expect(await dialog.getByRole('radio', { checked: true }).count()).toBe(0)
    expect(await dialog.getByRole('button', { name: 'Send', exact: true }).isDisabled()).toBe(true)
    await press(dialog.getByRole('radio').nth(1))
    await press(dialog.getByRole('radio', { name: LONG }))
    expect(await dialog.getByRole('radio', { checked: true }).allInnerTexts()).toEqual([expect.stringContaining(LONG)])
    expect(await dialog.locator('.forward-check svg').count()).toBe(1)
    // Nothing found: said in words, and what was chosen is still chosen.
    await search(dialog).fill('zzzz')
    await dialog.getByText('Nothing matches.').waitFor()
    expect(await dialog.getByRole('radio').count()).toBe(0)
    await search(dialog).fill('')
    expect(await dialog.getByRole('radio', { checked: true }).count()).toBe(1)
    await press(dialog.getByRole('button', { name: 'Send', exact: true }))
    await dialog.waitFor({ state: 'detached' })
    expect(sent).toEqual([long])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('by keyboard: Down from the search, Up back to it, and one stop of Tab for the list', async () => {
  for (const [open, role] of [[forward, 'option'], [shareTo, 'radio']] as const) {
    const p = await page('desktop')
    try {
      const dialog = await open(p), row = (n: number) => dialog.getByRole(role).nth(n)
      const on = (l: Locator) => l.evaluate((el) => el === document.activeElement), chosen = () => dialog.locator('.forward-item.on').count()
      await search(dialog).focus()
      await p.keyboard.press('ArrowDown')
      expect(await on(row(0)), role).toBe(true)
      expect(await chosen()).toBe(0)
      await p.keyboard.press('ArrowDown')
      expect(await on(row(1))).toBe(true)
      // A single choice goes along with the keys; of several, each is chosen by itself.
      expect(await chosen()).toBe(role === 'radio' ? 1 : 0)
      await p.keyboard.press('Space')
      await expect.poll(() => row(1).getAttribute(role === 'radio' ? 'aria-checked' : 'aria-selected')).toBe('true')
      await p.keyboard.press('End')
      expect(await on(dialog.getByRole(role).last())).toBe(true)
      await p.keyboard.press('Tab')
      expect(await p.evaluate(() => document.activeElement!.closest('.forward-list'))).toBe(null)
      await p.keyboard.press('Shift+Tab')
      expect(await on(dialog.getByRole(role).last())).toBe(true)
      await p.keyboard.press('Home')
      await p.keyboard.press('ArrowUp')
      expect(await on(search(dialog))).toBe(true)
      // Enter in the search takes the best match.
      const other = /website/.test(await row(1).innerText()) ? 'general' : 'website'
      await search(dialog).fill(other)
      await p.keyboard.press('Enter')
      await expect.poll(() => dialog.locator('.forward-item.on').allInnerTexts()).toEqual([expect.stringContaining(other)])
    } finally { await p.context().close() }
  }
}, 90_000)

// A guest is not offered Forward.
test.skipIf(!behaviour)('Share to gives a guest the threads shared with him and no other place', async () => {
  const p = await page('phone')
  try {
    const may = String((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 38n)), kimaki = f.demo.kimaki
    await rewriteState(p, (s: any) => ({ ...s, guest: true, channels: [], features: ['guests-v1'], frames: [{ id: kimaki.id, guild_id: kimaki.guildId, type: 0, name: 'kimaki' }],
      threads: s.threads.filter((t: any) => [f.demo.thread.id, long].includes(t.id)).map((t: any) => ({ ...t, permissions: may })), guilds: s.guilds.map((g: any) => ({ ...g, permissions: '0' })) }))
    const all = await rows(await shareTo(p))
    expect(all.map((r) => r.words.split('\n')[0]).sort()).toEqual(['Fix footer on short turns', LONG].sort())
    // Where it is stands in the room its name leaves.
    expect(all.find((r) => r.words.startsWith('Fix footer'))!.words).toContain('kimaki')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a picked place that is deleted is no longer picked, and Forward goes to the others', async () => {
  const shed = await f.hub.twin.simulateChannelCreate({ guildId: f.hub.options.config.guildId, name: 'shed' }), p = await page('desktop'), q = await page('desktop')
  try {
    const dialog = await forward(p), send = dialog.getByRole('button', { name: 'Send' })
    await dialog.getByRole('option', { name: /^shed/ }).click()
    await f.go(q, `#/c/${f.demo.thread.id}`)
    const to = await shareTo(q)
    await to.getByRole('radio', { name: /^shed/ }).click()
    await expect.poll(() => send.isEnabled()).toBe(true)
    await f.hub.twin.simulateChannelDelete({ channelId: shed.id })
    await expect.poll(() => send.isEnabled()).toBe(false)
    await expect.poll(() => to.getByRole('button', { name: 'Send' }).isEnabled()).toBe(false)
    await dialog.getByRole('option', { name: /^website/ }).click()
    await send.click()
    await p.getByText('Message forwarded').waitFor()
  } finally { await p.context().close(); await q.context().close() }
}, 60_000)
