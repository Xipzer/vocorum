// What comes and goes in the chat while it holds the keyboard: the focus goes to the place around it
// that stays (live-rows.ts): the footer for an attachment, the reply, a snackbar; a message for its
// reactions and bar; the chat for a message. With nothing around it left (a banner over the app, the
// threads' selection bar) it goes back where the keyboard came from, a field only once the key is up.
// Never the composer under a held key, never the page.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { goneBy, where } from './gone-focus-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const desktop = () => f.page({ width: 1440, height: 900 }, { theme: 'dark' })
const attach = async (p: Page, names: string[]) => {
  for (const name of names) await p.locator('.footer .composer input[type=file]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(`${name} bytes`) })
}

test.skipIf(!ready)('the composer: the last attachment removed by the keyboard gives the focus to the footer', async () => {
  const p = await desktop()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await attach(p, ['alpha.txt'])
    const tiles = p.locator('.upload-tiles > li')
    await expect.poll(() => tiles.count()).toBe(1)
    expect(await goneBy(p, tiles.first().getByRole('button', { name: 'Remove Attachment' }), tiles, 0)).toBe('list footer')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the composer on a phone: the last thumbnail removed by the keyboard gives the focus to the footer', async () => {
  const p = await f.page('phone', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await attach(p, ['alpha.txt'])
    const thumbs = p.locator('.upload-row > li:not(.leaving)')
    await expect.poll(() => thumbs.count()).toBe(1)
    expect(await goneBy(p, p.getByRole('button', { name: 'Remove alpha.txt' }), thumbs, 0)).toBe('list footer')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the composer: Cancel reply pressed by the keyboard gives the focus to the footer', async () => {
  const p = await desktop()
  try {
    const m = await f.demo.website.send('Reply to this line')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${m.id}`)
    await row.focus()
    await row.press('r')
    const cancel = p.getByRole('button', { name: 'Cancel reply' })
    const bars = p.locator('.footer-line', { has: cancel })
    await cancel.waitFor()
    expect(await goneBy(p, cancel, bars, 0)).toBe('list footer')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a snackbar dismissed by the keyboard gives the focus to the footer', async () => {
  const p = await desktop()
  try {
    const m = await f.demo.website.send('Bookmark this line')
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await p.evaluate(async ([c, id]) => (await fetch(`/client/bookmarks/${c}/${id}`, { method: 'PUT' })).status, [f.demo.website.id, m.id])).toBeLessThan(300)
    await p.route('**/client/bookmarks/**', (r) => r.request().method() === 'DELETE' ? r.fulfill({ status: 500, json: { message: 'The bookmark stays.' } }) : r.fallback())
    const row = p.locator(`#m-${m.id}`)
    await row.hover()
    await row.getByRole('button', { name: 'Remove bookmark' }).click()
    const bars = p.locator('.footer .snackbar')
    await bars.waitFor()
    expect(await goneBy(p, bars.getByRole('button', { name: 'Dismiss' }), bars, 0)).toBe('list footer')
  } finally { await p.context().close() }
}, 60_000)

// A message is the home of what comes and goes on it (its reactions, its bookmark), the chat of its messages.

test.skipIf(!ready)('a message: its last reaction taken off by the keyboard gives the focus to the message', async () => {
  const p = await desktop()
  try {
    const m = await f.demo.website.send('React to this line')
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await p.evaluate(async ([c, id]) => (await fetch(`/client/channels/${c}/messages/${id}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT' })).status, [f.demo.website.id, m.id])).toBeLessThan(300)
    // Read again: the reaction is the hub's then, whether or not its event came before the page listened.
    await p.reload()
    await p.locator(`#m-${m.id}`).waitFor()
    const pills = p.locator(`#m-${m.id} .reaction:not(.add)`)
    await expect.poll(() => pills.count()).toBe(1)
    expect(await goneBy(p, pills.first(), pills, 0)).toBe('list message')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a message: Remove bookmark on its bar pressed by the keyboard gives the focus to the message', async () => {
  const p = await desktop()
  try {
    const m = await f.demo.website.send('Keep this line')
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await p.evaluate(async ([c, id]) => (await fetch(`/client/bookmarks/${c}/${id}`, { method: 'PUT' })).status, [f.demo.website.id, m.id])).toBeLessThan(300)
    const row = p.locator(`#m-${m.id}`)
    await row.hover()
    const remove = row.getByRole('button', { name: 'Remove bookmark' })
    expect(await goneBy(p, remove, remove, 0)).toBe('list message')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the chat: a message deleted by the keyboard gives the focus to the messages', async () => {
  const p = await desktop()
  try {
    const m = await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.owner, content: 'Delete this line' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${m.id}`)
    await row.waitFor()
    await row.focus()
    await p.keyboard.press('Delete')
    const sure = p.locator('.sheet').getByRole('menuitem', { name: 'Delete', exact: true })
    expect(await goneBy(p, sure, row, 0)).toBe('list messages')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a banner dismissed by the keyboard gives the focus back where it came from: a message, or the composer once the key is up', async () => {
  const p = await desktop()
  try {
    const m = await f.demo.kimaki.send('Stay on this line')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator(`#m-${m.id}`)
    await row.focus()
    await f.demo.website.send(`<@${f.owner}> the alpha build is up`)
    const banner = p.locator('.notice', { hasText: 'the alpha build is up' })
    expect(await goneBy(p, banner.getByRole('button', { name: 'Dismiss' }), banner, 0)).toBe('list message')
    expect(await row.evaluate((el) => el === document.activeElement)).toBe(true)
    const box = p.locator('.footer .composer textarea').first()
    await box.focus()
    await f.demo.website.send(`<@${f.owner}> the beta build is up`)
    const next = p.locator('.notice', { hasText: 'the beta build is up' })
    await next.waitFor()
    await next.getByRole('button', { name: 'Dismiss' }).focus()
    await p.keyboard.down('Enter')
    await expect.poll(() => next.count()).toBe(0)
    // Not while Enter is down: its repeats would type, or send, there.
    expect(await where(p)).toBe('page')
    await p.keyboard.up('Enter')
    await expect.poll(() => box.evaluate((el) => el === document.activeElement)).toBe(true)
    expect(await box.inputValue()).toBe('')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the threads list: Clear selection pressed by the keyboard gives the focus back to the thread it came from', async () => {
  const p = await desktop()
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const thread = p.locator(`.channel-list [data-nav="${f.demo.thread.id}"]`)
    await thread.click({ modifiers: ['Control'] })
    const bar = p.locator('.bulk-bar')
    await bar.waitFor()
    await thread.focus()
    expect(await goneBy(p, bar.getByRole('button', { name: 'Clear selection (Esc)' }), bar, 0)).not.toBe('page')
    expect(await thread.evaluate((el) => el === document.activeElement)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// The same items gone by the MOUSE (his 20:04, 20 Dec: "the whole chat history sometimes gets the
// accent ring"): a click is no keyboard's place to keep, so nothing takes the focus to keep it and
// nothing shows a ring. The keyboard's cases above keep theirs.
const ring = (p: Page) => p.evaluate(() => {
  const a = document.activeElement as HTMLElement | null
  if (!a || a === document.body) return 'none'
  const s = getComputedStyle(a)
  return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? `${a.className.split(' ').slice(0, 2).join(' ')} ${s.outlineWidth}` : 'none'
})
const clickedAway = async (p: Page, control: Locator, items: Locator, left: number) => {
  await control.click()
  await expect.poll(() => items.count()).toBe(left)
  await p.waitForTimeout(150)
  return ring(p)
}

test.skipIf(!ready)('by the mouse: a message\'s last reaction clicked off shows no ring', async () => {
  const p = await desktop()
  try {
    const m = await f.demo.website.send('Click this reaction off')
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await p.evaluate(async ([c, id]) => (await fetch(`/client/channels/${c}/messages/${id}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT' })).status, [f.demo.website.id, m.id])).toBeLessThan(300)
    await p.reload()
    await p.locator(`#m-${m.id}`).waitFor()
    const pills = p.locator(`#m-${m.id} .reaction:not(.add)`)
    await expect.poll(() => pills.count()).toBe(1)
    expect(await clickedAway(p, pills.first(), pills, 0)).toBe('none')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('by the mouse: Remove bookmark clicked on the bar shows no ring', async () => {
  const p = await desktop()
  try {
    const m = await f.demo.website.send('Click this bookmark off')
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await p.evaluate(async ([c, id]) => (await fetch(`/client/bookmarks/${c}/${id}`, { method: 'PUT' })).status, [f.demo.website.id, m.id])).toBeLessThan(300)
    const row = p.locator(`#m-${m.id}`)
    await row.hover()
    const remove = row.getByRole('button', { name: 'Remove bookmark' })
    expect(await clickedAway(p, remove, remove, 0)).toBe('none')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('by the mouse: a message deleted from its menu shows no ring on the chat', async () => {
  const p = await desktop()
  try {
    const m = await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.owner, content: 'Click this line away' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${m.id}`)
    await row.waitFor()
    await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Delete Message' }).or(p.getByRole('menuitem', { name: 'Delete', exact: true })).first().click()
    const sure = p.locator('.sheet, [role=dialog]').getByRole('menuitem', { name: 'Delete', exact: true }).or(p.locator('[role=dialog]').getByRole('button', { name: 'Delete', exact: true }))
    await sure.first().waitFor()
    expect(await clickedAway(p, sure.first(), row, 0)).toBe('none')
  } finally { await p.context().close() }
}, 60_000)
