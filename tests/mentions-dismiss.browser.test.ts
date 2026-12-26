// Dismissing mentions on the Mentions page: a line, a chat's lines, or everything that does not
// need him leave the page for good, with Undo on a toast; the chats' counts follow; the columns
// every line keeps stay where they are. On a phone a line's Dismiss follows its Jump, under the
// chat's own beside Mark read. Dismiss all asks first when it would take more than 20. A hub that
// does not keep dismissals shows none of it.
// FOLD_SHOTS=before|after takes the stills for the pair (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { TextChannel } from 'discord.js'
import { behaviour, engine, ready, stage, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { rewriteState, shownText, NO_CHAT } from './helpers.ts'

let f: Fold
const DAY = 86_400_000
const EPOCH = 1420070400000n
let bump = 0n
const snowflake = (ms: number) => (((BigInt(ms) - EPOCH) << 22n) | (bump++ & 0xfffn)).toString()

async function past(channelId: string, userId: string, content: string, ago: number) {
  const at = Date.now() - ago
  const id = snowflake(at)
  await f.hub.twin.simulateUserMessage({ id, channelId, userId, content })
  await f.hub.twin.prisma.message.update({ where: { id }, data: { timestamp: new Date(at) } })
  f.hub.search.queueIndex(id)
  return id
}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const bot = f.demo.bot.user!.id
  const me = `<@${f.owner}>`
  const kimaki = f.demo.kimaki as TextChannel
  const board = await kimaki.threads.create({ name: 'Tide board (auto-updated)' })
  const watch = await kimaki.threads.create({ name: 'Build box watcher' })
  const release = await kimaki.threads.create({ name: 'Release notes' })
  // A device's first window reads everything there is: what is seeded after it is unread.
  for (const size of ['desktop', 'phone'] as const) {
    const first = await f.page(size)
    await f.go(first, NO_CHAT)
    await first.context().close()
  }
  // The same alert on four days, a watcher's two lines, and a question: all unread.
  for (let d = 4; d >= 1; d--) await past(board.id, bot, `${me} Tide board health: the tide tables are ${d} days old, so "low water" alerts may be off.`, d * DAY)
  await past(board.id, bot, `${me} Listed: a small rowing boat with oars and a cover`, 6 * 3_600_000)
  await past(watch.id, bot, `${me} Watcher alert: no heartbeat from the build box for 12 min`, 3 * DAY)
  await past(watch.id, bot, `${me} The build box is back`, 2 * DAY)
  await past(release.id, bot, `${me} Shall I rerun the flaky test before tagging?`, 3_600_000)
  await f.demo.website.send(`${me} the deploy finished`)
  await f.hub.search.flush()
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// The Mentions page. `sent` gathers what the page told the hub; `feature: false` is a hub from
// before it kept dismissals (its state without the feature's name).
async function open(size: Size = 'desktop', { feature = true }: { feature?: boolean } = {}) {
  const p = await f.page(size, { mentionsDensity: 'all' })
  const sent: Array<{ what: string; ids: string[] }> = []
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [] } }))
  if (!feature) await rewriteState(p, state => ({ ...state, features: state.features.filter(x => x !== 'mentions-dismiss') }))
  p.on('request', (r) => {
    const what = /\/client\/mentions\/(dismiss|restore)$/.exec(new URL(r.url()).pathname)?.[1]
    if (what) sent.push({ what, ids: (r.postDataJSON() as { message_ids: string[] }).message_ids })
  })
  await f.go(p, '#/inbox')
  await p.locator('.mentions-page .cm-row').first().waitFor()
  return { p, sent }
}
// What the hub lists for him now, and putting back what a case dismissed, for the cases after it.
const listed = (p: Page) => p.evaluate(() => fetch('/client/inbox').then((r) => r.json()).then((d: { mentions: unknown[] }) => d.mentions.length))
const putBack = (p: Page, sent: Array<{ what: string; ids: string[] }>) =>
  p.evaluate((ids) => fetch('/client/mentions/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message_ids: ids }) }).then((r) => r.status), sent.filter((x) => x.what === 'dismiss').flatMap((x) => x.ids))
const rows = (p: Page) => p.locator('.mentions-page .cm-row')
const row = (p: Page, text: string | RegExp) => rows(p).filter({ hasText: text })
const group = (p: Page, text: string) => p.locator('.cm-group', { has: p.locator('.cm-row', { hasText: text }) })
const edges = (p: Page, sel: string, side: 'left' | 'right') => p.locator(sel).evaluateAll((els, side) => [...new Set(els.filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect()[side as 'left' | 'right'])))], side)
const badge = (p: Page) => p.getByRole('tab', { name: 'Mentions' }).locator('span').getAttribute('title')

test.skipIf(!behaviour)('a dismissal the hub refuses is said, and stays said while the list comes again', async () => {
  const { p } = await open()
  try {
    const n = await rows(p).count()
    await p.route('**/client/mentions/dismiss', (r) => r.fulfill({ status: 500, json: { error: 'disk' } }))
    const again = p.waitForResponse((r) => r.url().includes('/client/inbox') && r.request().method() === 'GET')
    await row(p, 'The build box is back').hover()
    await row(p, 'The build box is back').getByRole('button', { name: 'Dismiss' }).click()
    await again
    await expect.poll(() => rows(p).count()).toBe(n)
    await p.waitForTimeout(300)
    expect(await p.getByRole('alert').filter({ hasText: 'The mentions were not dismissed.' }).isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a line, a chat and everything else are dismissed for good, with Undo; the counts follow and no column moves', async () => {
  const { p, sent } = await open()
  expect(await rows(p).count()).toBe(6)
  await expect.poll(() => badge(p)).toBe('9 unread mentions')
  // Every line ends on the same edge, the time as the actions that come over it; the chat's own
  // Mark read and Dismiss end there too.
  const boxes = await p.locator('.mentions-page .cm-actions').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.left)}-${Math.round(r.right)}` }))
  expect(new Set(boxes).size).toBe(1)
  const right = Number(boxes[0]!.split('-')[1]) - 8
  expect(await edges(p, '.cm-time', 'right')).toEqual([right])
  expect(await edges(p, '.cm-group-head .cm-read', 'right')).toEqual([right])
  // Beside a Mark read the chat's Dismiss stands before it.
  expect(await edges(p, '.cm-group-head:has(.cm-read) .cm-dismiss-group', 'right')).toEqual([right - 40])
  await row(p, 'The build box is back').hover()
  expect(await edges(p, '.cm-row:hover .cm-dismiss', 'right')).toEqual([right])
  expect(await edges(p, '.cm-row:hover .cm-act:not(.cm-dismiss)', 'right')).toEqual([(await edges(p, '.cm-row:hover .cm-jump', 'left'))[0]! - 4])
  // Dismiss all ends on that edge too.
  expect(await edges(p, '.cm-dismiss-all', 'right')).toEqual([right + 6])

  // One line: gone at once, the hub told, the count one less; Undo brings it back where it was.
  const said = () => p.locator('.mentions-page .cm-row .cm-main').allInnerTexts()
  const before = await said()
  await row(p, 'The build box is back').getByRole('button', { name: 'Dismiss' }).click()
  await expect.poll(() => rows(p).count()).toBe(5)
  expect(sent).toHaveLength(1)
  await expect.poll(() => [sent[0]?.what, sent[0]?.ids.length]).toEqual(['dismiss', 1])
  await expect.poll(() => badge(p)).toBe('8 unread mentions')
  await expect.poll(() => listed(p)).toBe(8)
  const toast = p.locator('.cm-toast')
  expect(await shownText(toast)).toMatch(/^Dismissed 1 mention\s+Undo$/)
  // It has room of its own: the list ends above it, and it is whole on the page.
  expect(await toast.evaluate(async (el) => { await Promise.all(el.getAnimations().map((a) => a.finished)); const r = el.getBoundingClientRect(), list = el.previousElementSibling!.getBoundingClientRect(); return [list.bottom <= r.top, r.bottom <= innerHeight, Math.abs((r.left + r.right) - (list.left + list.right)) <= 2] })).toEqual([true, true, true])
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(said).toEqual(before)
  // The line is back before the hub has been told.
  await expect.poll(() => [sent[1]?.what, sent[1]?.ids]).toEqual(['restore', sent[0]!.ids])
  await expect.poll(() => badge(p)).toBe('9 unread mentions')
  await expect.poll(() => listed(p)).toBe(9)
  expect(await toast.count()).toBe(0)

  // A folded line takes its repeats with it.
  await row(p, 'Tide board health').hover()
  await row(p, 'Tide board health').getByRole('button', { name: 'Dismiss' }).click()
  await expect.poll(() => rows(p).count()).toBe(5)
  await expect.poll(() => sent[2]?.ids.length).toBe(4)
  expect(await shownText(toast)).toMatch(/^Dismissed 4 mentions/)
  await expect.poll(() => badge(p)).toBe('5 unread mentions')
  // A chat: all its lines.
  await group(p, 'Watcher alert').hover()
  await group(p, 'Watcher alert').getByRole('button', { name: 'Dismiss all here' }).click()
  await expect.poll(() => rows(p).count()).toBe(3)
  await expect.poll(() => sent[3]?.ids.length).toBe(2)
  // What was done is said at the foot, however short the list has become.
  const foot = () => toast.evaluate(async (el) => { await Promise.all(el.getAnimations().map((a) => a.finished)); return Math.round(el.parentElement!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom) })
  expect(await foot()).toBeLessThanOrEqual(14)
  // Everything else: what asks him something stays.
  await p.getByRole('button', { name: 'Dismiss all', exact: true }).click()
  await expect.poll(said).toEqual([expect.stringContaining('Shall I rerun the flaky test before tagging?')])
  await expect.poll(() => sent[4]?.ids.length).toBe(2)
  expect(await foot()).toBeLessThanOrEqual(14)
  await expect.poll(() => badge(p)).toBe('1 unread mention')
  // The hub has them gone for good: a fresh window of his lists the question alone.
  expect(await listed(p)).toBe(1)
  const again = await open()
  await expect.poll(() => again.p.locator('.mentions-page .cm-row').count()).toBe(1)
  await expect.poll(() => badge(again.p)).toBe('1 unread mention')
  // Taken back on one device, they return on the other.
  expect(await putBack(p, sent)).toBe(200)
  await expect.poll(() => again.p.locator('.mentions-page .cm-row').count()).toBe(6)
  await expect.poll(() => badge(again.p)).toBe('9 unread mentions')
  await again.p.context().close()
  await p.context().close()
}, 90_000)

// A phone has no Mentions page now (Discord Notifications): a row has no actions on it, its hold has
// Remove Notification (and no Undo, as Discord's). Nothing leaves on the hold; the choice takes that one away.
test.skipIf(!behaviour)('a phone: reveal a mention’s actions without dismissing it, then dismiss it', async () => {
  const p = await f.page('phone', { mentionsDensity: 'all' })
  const sent: Array<{ what: string; ids: string[] }> = []
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [] } }))
  p.on('request', (r) => {
    const what = /\/client\/mentions\/(dismiss|restore)$/.exec(new URL(r.url()).pathname)?.[1]
    if (what) sent.push({ what, ids: (r.postDataJSON() as { message_ids: string[] }).message_ids })
  })
  await f.go(p, '#/inbox')
  const line = p.locator('.inbox-panel .notif', { hasText: 'The build box is back' })
  await line.waitFor()
  // Drawn on the row: nothing. Its hidden Actions is a keyboard's and VoiceOver's way to the hold's menu (HoldRow).
  expect(await line.locator('button:not(.hold-row-a11y)').count()).toBe(0)
  const face = line.locator('.notif-open')
  const hold = async () => {
    await face.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await p.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)))
    const b = (await face.boundingBox())!
    if (engine !== 'chromium') return face.dispatchEvent('contextmenu')
    const c = await p.context().newCDPSession(p)
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 20 }] })
    await p.waitForTimeout(700)
    await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await c.detach()
  }
  await hold()
  const remove = p.locator('.sheet-layer .sheet-item', { hasText: 'Remove Notification' })
  await remove.waitFor()
  expect(sent).toHaveLength(0)
  await p.keyboard.press('Escape')
  await remove.waitFor({ state: 'detached' })
  expect([sent.length, await line.count()]).toEqual([0, 1])
  await hold()
  await remove.tap()
  await expect.poll(() => line.count()).toBe(0)
  await expect.poll(() => sent.length).toBe(1)
  expect([sent[0]!.what, sent[0]!.ids.length]).toEqual(['dismiss', 1])
  expect(await p.locator('.inbox-panel .notif').count()).toBeGreaterThan(0)
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  // A slip is undone where agents' alerts are (Discord has none):
  // the Undo line puts the row back in its place and tells the hub.
  const status = p.locator('.inbox-panel .cm-toast')
  await expect.poll(async () => (await status.innerText()).trim()).toMatch(/^Notification removed\s*Undo$/)
  await status.getByRole('button', { name: 'Undo' }).tap()
  await expect.poll(() => line.count()).toBe(1)
  await expect.poll(() => sent.length).toBe(2)
  // The line is back before the hub has been told.
  await expect.poll(() => [sent[1]?.what, sent[1]?.ids]).toEqual(['restore', sent[0]!.ids])
  expect(await status.count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a hub that does not keep dismissals shows the page as it was', async () => {
  const { p } = await open('desktop', { feature: false })
  expect(await p.locator('.cm-dismiss, .cm-dismiss-all').count()).toBe(0)
  const boxes = await p.locator('.mentions-page .cm-actions').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)))
  expect(new Set(boxes).size).toBe(1)
  await p.context().close()
}, 60_000)

// A busy fortnight: more than 20 that do not need him.
async function many() {
  const nightly = await (f.demo.kimaki as TextChannel).threads.create({ name: 'Nightly checks' })
  const jobs = ['backup', 'links', 'certificates', 'disk space', 'dependencies', 'uptime', 'spelling']
  for (let i = 0; i < 21; i++) await past(nightly.id, f.demo.bot.user!.id, `<@${f.owner}> Nightly ${jobs[i % 7]} check passed (${['Mon', 'Tue', 'Wed'][Math.floor(i / 7)]})`, 2 * DAY + i * 3_600_000)
  await f.hub.events.flush()
}

// Last of the cases: it leaves 21 more mentions on the hub.
test.skipIf(!behaviour)('Dismiss all asks first when it would take more than 20, and takes none when he says no', async () => {
  const first = await open()
  // Eight that do not need him: gone at the click, as before.
  await first.p.getByRole('button', { name: 'Dismiss all', exact: true }).click()
  await expect.poll(() => first.sent.length).toBe(1)
  expect(await first.p.locator('.sheet-layer').count()).toBe(0)
  expect(await putBack(first.p, first.sent)).toBe(200)
  await first.p.context().close()
  await many()
  const { p, sent } = await open()
  const were = await listed(p)
  await p.getByRole('button', { name: 'Dismiss all', exact: true }).click()
  const title = await shownText(p.locator('.sheet-title'))
  expect(title).toMatch(/^Dismiss \d+ mentions\?$/)
  const n = Number(/\d+/.exec(title)![0])
  expect(n).toBe(were - 1)
  expect(await shownText(p.locator('.sheet-sub'))).toBe('They leave Mentions for good. The messages stay.')
  // No: nothing is told to the hub and every line is still there.
  await p.keyboard.press('Escape')
  await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  expect([sent.length, await listed(p)]).toEqual([0, were])
  // Yes: all of them, in one request, with Undo as for any other.
  await p.getByRole('button', { name: 'Dismiss all', exact: true }).click()
  await p.locator('.sheet-item', { hasText: 'Dismiss all' }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect([sent[0]!.what, sent[0]!.ids.length]).toEqual(['dismiss', n])
  await expect.poll(() => listed(p)).toBe(1)
  await p.locator('.cm-toast').getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => listed(p)).toBe(were)
  await p.context().close()
}, 90_000)

// A phone's Inbox is Discord's Notifications page (Notifications.tsx), where a hold's Remove
// Notification dismisses (phone-notifications): the pair is a computer's Mentions page.
for (const [name, size] of [['1440', 'desktop']] as const) {
  test.skipIf(!stills)(`stills: dismiss at ${name}`, async () => {
    const { p } = await open(size)
    await still(p, `dismiss-${name}`)
    // The build before has no Dismiss: its page as it is, and a line under the pointer.
    if (stage === 'before') {
      const box = (await row(p, 'The build box is back').boundingBox())!
      const at = { x: box.x + box.width - 30, y: box.y + box.height / 2 }
      await p.mouse.move(at.x, at.y)
      await still(p, `dismiss-${name}-hover`, undefined, { pointer: at })
      await p.context().close()
      return
    }
    const line = row(p, 'The build box is back')
    const box = (await line.boundingBox())!
    const at = { x: box.x + box.width - 30, y: box.y + box.height / 2 }
    await p.mouse.move(at.x, at.y)
    await still(p, `dismiss-${name}-hover`, undefined, { pointer: at })
    await line.getByRole('button', { name: 'Dismiss' }).click()
    await p.locator('.cm-toast').waitFor()
    await still(p, `dismiss-${name}-toast`)
    await p.locator('.cm-toast').getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => row(p, 'The build box is back').count()).toBe(1)
    await p.context().close()
  }, 90_000)
}

// After the pairs: the question Dismiss all asks over 20.
test.skipIf(!stills || stage === 'before')('stills: Dismiss all asks first', async () => {
  await many()
  // A computer's: a phone's Notifications page has no Dismiss all.
  for (const [name, size] of [['1440', 'desktop']] as const) {
    const { p } = await open(size)
    await p.getByRole('button', { name: 'Dismiss all', exact: true }).click()
    await p.locator('.sheet-title').waitFor()
    await still(p, `dismiss-${name}-asks`)
    await p.context().close()
  }
}, 90_000)
