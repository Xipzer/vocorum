// What he presses shows at once what he chose, before the hub has answered, and goes back when the hub refuses it; the
// controls around it keep their look and the focus. Here every change is held at the hub's door. An answer that got lost
// on its way is asked for once more, so the page never says something is off that the hub turned on.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Door = { writes: string[]; answer: (how: 'refuse' | 'let' | 'lose') => Promise<void> }
async function door(p: Page, path: string): Promise<Door> {
  const waiting: Array<(how: string) => void> = [], writes: string[] = []
  await p.route(path, async (r) => {
    if (r.request().method() === 'GET') return r.fallback()
    writes.push(`${r.request().method()} ${r.request().postData()}`)
    const how = await new Promise<string>((go) => waiting.push(go))
    if (how === 'refuse') return r.fulfill({ status: 403, json: { error: 'Refused here.' } })
    if (how === 'let') return r.fallback()
    await r.fetch()
    await r.abort()
  })
  return { writes, answer: async (how) => { await expect.poll(() => waiting.length).toBeGreaterThan(0); waiting.shift()!(how) } }
}
const serverSettings = async (p: Page, page: string) => {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').first().click()
  await p.getByRole('menuitem', { name: 'Server Settings' }).click()
  await p.locator('.settings-nav-item', { hasText: new RegExp(`^${page}$`) }).click()
}
const look = (l: Locator) => l.evaluate((e) => ({ on: e.getAttribute('aria-checked'), quiet: Number(getComputedStyle(e).opacity) < 1, disabled: (e as HTMLButtonElement).disabled }))

test.skipIf(!behaviour)('a switch of the hub: at once, one change however often he presses, back when refused, and right after a lost answer', async () => {
  const p = await f.page('desktop')
  try {
    const at = await door(p, '**/client/link-previews')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Privacy$/ }).click()
    const s = p.getByRole('switch', { name: 'Link previews' })
    await s.click()
    expect(await look(s)).toEqual({ on: 'false', quiet: false, disabled: false })
    await s.click({ force: true })
    await at.answer('refuse')
    await expect.poll(async () => (await look(s)).on).toBe('true')
    await p.locator('.settings-layer').getByRole('alert').filter({ hasText: 'Refused here.' }).waitFor()
    expect(at.writes).toHaveLength(1)
    await s.click()
    await at.answer('lose')
    await at.answer('let')
    await expect.poll(() => s.getAttribute('data-saving')).toBe(null)
    expect((await look(s)).on).toBe('false')
    expect(await p.locator('.settings-layer').getByRole('alert').count()).toBe(0)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a channel's permission: the pressed one is chosen at once, the others neither blink nor lose the focus", async () => {
  const p = await f.page('desktop')
  try {
    const at = await door(p, '**/client/channels/*/permissions/*')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .chat-title').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Edit Channel' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Permissions$/ }).click()
    const deny = p.getByRole('radio', { name: 'Deny Add reactions' }), beside = p.getByRole('radio', { name: 'Allow Attach files' })
    await deny.click()
    expect(await look(deny)).toEqual({ on: 'true', quiet: false, disabled: false })
    expect(await look(beside)).toEqual({ on: 'false', quiet: false, disabled: false })
    expect(await look(p.getByRole('switch', { name: 'Private channel' }))).toMatchObject({ quiet: false, disabled: false })
    expect(await deny.evaluate((e) => document.activeElement === e)).toBe(true)
    await expect.poll(async () => (await look(beside)).quiet).toBe(true)
    await at.answer('refuse')
    await expect.poll(() => look(deny)).toEqual({ on: 'false', quiet: false, disabled: false })
    await deny.click()
    await at.answer('let')
    await expect.poll(() => deny.getAttribute('aria-disabled')).toBe(null)
    expect((await look(deny)).on).toBe('true')
    // Who can see a channel: said only once it is so. The press is seen by the switch going quiet at once.
    const privacy = await door(p, '**/client/channels/*/private'), secret = p.getByRole('switch', { name: 'Private channel' })
    await secret.click()
    await expect.poll(async () => (await look(secret)).quiet, { timeout: 700 }).toBe(true)
    expect((await look(secret)).on).toBe('false')
    await privacy.answer('refuse')
    await expect.poll(() => look(secret)).toEqual({ on: 'false', quiet: false, disabled: false })
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a channel moved in the settings, and one dropped in the channel list: in its new place at once, and once', async () => {
  const guild = f.demo.kimaki.guild
  const parent = await guild.channels.create({ name: 'Places', type: 4 })
  const ids: string[] = []
  for (const name of ['aa-one', 'aa-two', 'aa-three']) ids.push((await guild.channels.create({ name, parent: parent.id })).id)
  const p = await f.page('desktop')
  try {
    const at = await door(p, '**/client/guilds/*/channels')
    await serverSettings(p, 'Channels')
    const rows = async () => (await p.locator('.settings-channel .settings-label').allTextContents()).filter((n) => n.startsWith('aa-'))
    const seen: string[] = []
    await expect.poll(rows).toEqual(['aa-one', 'aa-two', 'aa-three'])
    const down = p.getByRole('button', { name: 'Move aa-one down' })
    await down.click()
    expect(await rows()).toEqual(['aa-two', 'aa-one', 'aa-three'])
    await down.click()
    expect(await rows()).toEqual(['aa-two', 'aa-three', 'aa-one'])
    await p.exposeFunction('seen', (s: string) => { if (seen.at(-1) !== s) seen.push(s) })
    await p.evaluate(() => { const tick = () => { (window as any).seen([...document.querySelectorAll('.settings-channel .settings-label')].map((e) => e.textContent!).filter((n) => n.startsWith('aa-')).join()); requestAnimationFrame(tick) }; tick() })
    await at.answer('let'); await at.answer('let')
    await p.waitForTimeout(800)
    expect(seen).toEqual(['aa-two,aa-three,aa-one'])
    await down.waitFor()
    await p.getByRole('button', { name: 'Move aa-one up' }).click()
    expect(await rows()).toEqual(['aa-two', 'aa-one', 'aa-three'])
    await at.answer('refuse')
    await expect.poll(rows).toEqual(['aa-two', 'aa-three', 'aa-one'])
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    const listed = async () => (await p.locator('.sidebar .channel').allTextContents()).map((t) => /aa-\w+/.exec(t)?.[0]).filter(Boolean)
    await expect.poll(listed).toEqual(['aa-two', 'aa-three', 'aa-one'])
    const start = p.locator(`.sidebar [data-nav="${ids[0]}"]`), end = p.locator(`.sidebar [data-nav="${ids[1]}"]`)
    if (engine === 'webkit') {
      // Headless WebKit can finish dragTo without a dragstart.
      const dataTransfer = await p.evaluateHandle(() => new DataTransfer())
      await start.dispatchEvent('dragstart', { dataTransfer })
      const point = await end.evaluate((el) => { const r = el.getBoundingClientRect(); return { clientX: r.x + 40, clientY: r.y + 4 } })
      await end.dispatchEvent('dragover', { dataTransfer, ...point })
      await expect.poll(() => end.evaluate((el) => !!el.closest('.drop-before'))).toBe(true)
      await end.dispatchEvent('drop', { dataTransfer, ...point })
      await start.dispatchEvent('dragend', { dataTransfer })
    } else await start.dragTo(end, { targetPosition: { x: 40, y: 4 } })
    await expect.poll(() => at.writes.length).toBe(4)
    expect(await listed()).toEqual(['aa-one', 'aa-two', 'aa-three'])
    await at.answer('refuse')
    await expect.poll(listed).toEqual(['aa-two', 'aa-three', 'aa-one'])
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a role moved: above the other at once, back when refused', async () => {
  const guild = f.demo.kimaki.guild
  for (const name of ['Aster', 'Briar']) await guild.roles.create({ name })
  const p = await f.page('desktop')
  try {
    const at = await door(p, '**/client/guilds/*/roles')
    await serverSettings(p, 'Roles')
    const rows = async () => (await p.locator('.settings-channel-group .settings-label').allTextContents()).filter((n) => /Aster|Briar/.test(n))
    await p.getByRole('button', { name: 'Edit Briar' }).waitFor()
    const was = await rows(), [first, second] = was as [string, string]
    await p.getByRole('button', { name: `Move ${second} up` }).click()
    expect(await rows()).toEqual([second, first])
    await at.answer('refuse')
    await expect.poll(rows).toEqual(was)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a button that asks the hub: under way in the button, one request however often he presses, and the old state when refused', async () => {
  const p = await f.page('desktop')
  const rings = (b: Locator) => b.locator('.waits-ring').count()
  try {
    // A question stays until the hub has answered it, and cannot be called off by then.
    const erase = await door(p, '**/client/telemetry')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Privacy$/ }).click()
    const told = async (list: Door) => list.writes.filter((w) => !w.startsWith('POST'))
    await p.getByRole('button', { name: 'Erase', exact: true }).click()
    const ask = p.getByRole('alertdialog', { name: 'Erase' }), yes = ask.locator('.button.danger')
    await yes.click()
    await expect.poll(() => rings(yes)).toBe(1)
    await yes.click({ force: true })
    await ask.getByRole('button', { name: 'Cancel' }).click({ force: true })
    expect(await ask.count()).toBe(1)
    expect(await told(erase)).toHaveLength(1)
    await erase.answer('refuse')
    await p.locator('.settings-layer').getByRole('alert').filter({ hasText: 'Refused here.' }).waitFor()
    expect(await ask.count()).toBe(1)
    await expect.poll(() => yes.getAttribute('aria-disabled')).toBe(null)
    // Save goes only once it is saved.
    const me = await door(p, '**/client/me')
    await p.locator('.settings-nav-item', { hasText: /^My Account$/ }).click()
    const name = p.getByRole('textbox', { name: 'Display name' })
    await name.fill('Robin')
    const save = p.locator('.settings-field', { has: name }).getByRole('button', { name: /^Save/ })
    await save.click()
    await expect.poll(() => rings(save)).toBe(1)
    await me.answer('let')
    await expect.poll(() => save.count()).toBe(0)
    expect(me.writes).toHaveLength(1)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a scheduled message he cancels: the ring is in the cross, and the row goes once it is cancelled', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const made = await p.evaluate(async (channel_id) => (await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'message', channel_id, content: 'Water the plants', at: Date.now() + 3_600_000 }) })).status, f.demo.website.id)
    expect(made).toBeLessThan(300)
    const at = await door(p, '**/client/schedules/*')
    await openDashboardTab(p, 'Scheduled')
    const row = p.locator('.reminder-row.scheduled', { hasText: 'Water the plants' }), cross = row.getByRole('button', { name: 'Cancel scheduled message' })
    await row.hover()
    await cross.click()
    await expect.poll(() => cross.locator('.send-mark').count()).toBe(1)
    expect(await cross.isVisible()).toBe(true)
    expect(await row.getByRole('button', { name: 'Edit scheduled message' }).isDisabled()).toBe(true)
    await at.answer('refuse')
    await row.getByRole('alert').waitFor()
    await cross.click()
    await at.answer('let')
    await row.waitFor({ state: 'detached' })
    expect(at.writes).toHaveLength(2)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

const row = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true })

test.skipIf(!behaviour)('in the menu of a message: a bookmark stands there at once, a deleted one goes quiet, and a refusal says what was not done', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const last = p.locator('.message:not(.system)').last(), menu = async () => { await last.click({ button: 'right' }); await row(p, 'Copy Message Link').waitFor() }
    const saved = await door(p, '**/client/bookmarks/**')
    await menu()
    await row(p, 'Bookmark Message').click()
    await menu()
    await row(p, 'Remove Bookmark').waitFor()
    await p.keyboard.press('Escape')
    await saved.answer('refuse')
    await p.getByRole('alert').filter({ hasText: 'The message was not bookmarked. Refused here.' }).waitFor()
    await menu()
    await row(p, 'Bookmark Message').click()
    await saved.answer('let')
    await expect.poll(() => p.evaluate(async () => (await (await fetch('/client/bookmarks')).json()).bookmarks.length)).toBe(1)
    await menu()
    await row(p, 'Remove Bookmark').waitFor()

    const gone = await door(p, '**/client/channels/*/messages/*'), id = await last.getAttribute('id')
    await row(p, 'Delete Message').click()
    await row(p, 'Delete').click()
    const it = p.locator(`#${id}`), dim = () => it.evaluate((e) => Number(getComputedStyle(e).opacity))
    await expect.poll(dim).toBeLessThan(0.6)
    await gone.answer('refuse')
    await p.getByRole('alert').filter({ hasText: 'The message was not deleted. Refused here.' }).waitFor()
    await expect.poll(dim).toBe(1)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('in the menu of a thread: closed, muted and a favourite at once, back when refused, and each refusal says what was not done', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const thread = p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`), menu = async () => { await thread.first().click({ button: 'right' }); await row(p, 'Copy Link').waitFor() }
    const said = (text: string) => p.getByRole('alert').filter({ hasText: text }).waitFor()
    const closing = await door(p, '**/client/channels/*')
    await menu()
    await row(p, 'Close Thread').click()
    await thread.waitFor({ state: 'detached' })
    await closing.answer('refuse')
    await thread.waitFor()
    await said('The thread was not closed. Refused here.')

    const muting = await door(p, '**/client/notifications/*')
    await menu()
    await row(p, 'Mute Thread').click()
    await row(p, 'For 1 Hour').click()
    await menu()
    await p.getByRole('menuitem', { name: 'Unmute Thread' }).waitFor()
    await p.keyboard.press('Escape')
    await muting.answer('refuse')
    await said('Not muted. Refused here.')

    const stars = await door(p, '**/client/favourites/*')
    await menu()
    await row(p, 'Add to Favorites').click()
    await stars.answer('refuse')
    await said('Not added to Favorites. Refused here.')
    await menu()
    await row(p, 'Add to Favorites').waitFor()
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('marked unread and refused: read again as it was, in the list and in the open chat, and it says so', async () => {
  const p = await f.page('desktop')
  try {
    const said = () => p.getByRole('alert').filter({ hasText: 'Not marked as unread. Refused here.' })
    const row = p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).first(), at = () => row.evaluate((e) => e.classList.contains('unread'))
    await f.demo.website.send('One more to mark')
    // Read once and opened again: no line of its own stands there.
    for (const [id, words] of [[f.demo.website.id, 'One more to mark'], [f.demo.thread.id, ''], [f.demo.website.id, 'One more to mark']] as const) {
      await f.go(p, `#/c/${id}`)
      await p.locator('.app > .chat .message', { hasText: words }).first().waitFor()
      await p.waitForTimeout(500)
    }
    await expect.poll(at).toBe(false)
    // What it has read by itself is told before the door is shut.
    await p.waitForTimeout(800)
    const door_ = await door(p, '**/client/read')
    await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Mark Unread' }).click()
    await expect.poll(at).toBe(true)
    await door_.answer('refuse')
    await said().waitFor()
    expect(await at()).toBe(false)
    await said().getByRole('button').click()
    await said().waitFor({ state: 'detached' })

    await p.locator('.app > .chat .message').last().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Mark Unread' }).click()
    const line = p.locator('.app > .chat .new-divider').first()
    await line.waitFor()
    await door_.answer('refuse')
    await said().waitFor()
    await line.waitFor({ state: 'detached' })

    // One he had marked before stays marked, also when a second place for it is refused.
    const mark = async (back: number) => { const all = p.locator('.app > .chat .message'); await all.nth(await all.count() - back).click({ button: 'right' }); await p.getByRole('menuitem', { name: 'Mark Unread' }).click() }
    const under = () => line.evaluate((e) => { const y = e.getBoundingClientRect().top; return [...document.querySelectorAll('.app > .chat .message')].filter((m) => m.getBoundingClientRect().bottom <= y + 8).length })
    await said().getByRole('button').click()
    await mark(1)
    await door_.answer('let')
    await line.waitFor()
    const first = await under()
    await mark(2)
    await expect.poll(under).not.toBe(first)
    await door_.answer('refuse')
    await said().waitFor()
    await expect.poll(under).toBe(first)
    await p.waitForTimeout(600)
    expect(await under()).toBe(first)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a change refused after he has left its page is said where he is then', async () => {
  const p = await f.page('desktop')
  try {
    const at = await door(p, '**/client/link-previews')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Privacy$/ }).click()
    await p.getByRole('switch', { name: 'Link previews' }).click()
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    await at.answer('refuse')
    await p.getByRole('alert').filter({ hasText: 'An earlier change was not saved. Refused here.' }).waitFor()
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a reminder he cancels on a phone: the ring is in its cross, a refusal says what was not done, a lost answer never says it is still there', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(async (channel_id) => { await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'reminder', content: 'Water the plants', channel_id, at: Date.now() + 3_600_000 }) }) }, f.demo.website.id)
    const at = await door(p, '**/client/schedules/*')
    await p.locator('.chat-header .menu').first().tap()
    await openDashboardTab(p, 'Scheduled', true)
    const row = p.locator('.reminder-row', { hasText: 'Water the plants' }), cross = row.locator('.hold-row-quick button')
    const cancel = async () => { await cross.tap(); await p.locator('.sheet').getByRole('button', { name: 'Cancel Reminder' }).or(p.getByRole('menuitem', { name: 'Cancel Reminder' })).tap() }
    await cancel()
    await cross.locator('.send-mark').waitFor()
    await at.answer('refuse')
    await expect.poll(() => row.locator('.reminder-error').allTextContents()).toEqual(['Not cancelled. Refused here.'])
    await expect.poll(() => cross.locator('.send-mark').count()).toBe(0)
    await cancel()
    await at.answer('lose')
    await expect.poll(() => row.count()).toBe(0)
    expect(at.writes).toHaveLength(2)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)
