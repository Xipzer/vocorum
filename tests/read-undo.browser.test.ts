// Mark All as Read empties the list of what is still to be done: one press brings back exactly that, on every device, and
// what came in meanwhile is there as well.
import { ChannelType, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, oak: TextChannel, elm: TextChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const make = async (name: string) => (await f.demo.kimaki.guild.channels.create({ name, type: ChannelType.GuildText })) as TextChannel
  oak = await make('oak')
  elm = await make('elm')
}, 120_000)
afterAll(async () => { await f?.stop() })

const ask = async (c: TextChannel, words: string) => { await c.send(`<@${f.owner}> ${words}`); await f.hub.events.flush() }
const say = async (c: TextChannel, words: string) => { await c.send(words); await f.hub.events.flush() }
const row = (p: Page, name: string) => p.locator('.channel', { hasText: name })
const count = (p: Page, name: string) => row(p, name).locator('.badge').first().textContent({ timeout: 500 }).catch(() => '')
const unread = (p: Page, name: string) => row(p, name).first().evaluate((el) => el.closest('.unread') !== null || el.querySelector('.unread') !== null)
const shot = async (p: Page, name: string) => { if (process.env['SHOTS_TO']) { await atRest(p); await p.screenshot({ path: `${process.env['SHOTS_TO']}/undo-${name}-${engine}.png` }) } }
const undo = (p: Page) => p.getByRole('button', { name: 'Undo', exact: true })
const computer = async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  await row(p, 'oak').first().waitFor()
  await row(p, 'elm').first().waitFor()
  return p
}
const reset = async (p: Page) => { await f.go(p, `#/c/${oak.id}`); await p.waitForTimeout(700); await f.go(p, `#/c/${elm.id}`); await p.waitForTimeout(700); await f.go(p, `#/c/${f.demo.website.id}`) }

test.skipIf(!behaviour)('a phone: Mark All as Read, then Undo: each chat counts what it counted, here and on the computer, and what came since', async () => {
  const other = await computer()
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await row(p, 'oak').first().waitFor()
    await ask(oak, 'prune the oak'); await ask(oak, 'water the oak'); await ask(elm, 'look at the elm')
    for (const w of [p, other]) { await expect.poll(() => count(w, 'oak')).toBe('2'); await expect.poll(() => count(w, 'elm')).toBe('1') }
    await p.locator('.user-panel .inbox-button').tap()
    const page = p.locator('.inbox-panel')
    await page.locator('.notif', { hasText: 'water the oak' }).waitFor()
    await page.getByRole('button', { name: 'More' }).tap()
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Mark All as Read' }).tap()
    for (const w of [p, other]) { await expect.poll(() => count(w, 'oak')).toBe(''); await expect.poll(() => count(w, 'elm')).toBe('') }
    await ask(elm, 'the elm again')
    for (const w of [p, other]) await expect.poll(() => count(w, 'elm')).toBe('1')
    await undo(p).waitFor()
    await shot(p, 'phone')
    await undo(p).tap()
    for (const w of [p, other]) { await expect.poll(() => count(w, 'oak')).toBe('2'); await expect.poll(() => count(w, 'elm')).toBe('2') }
    // The hub has it too: a page opened now shows the same.
    const third = await computer()
    await expect.poll(() => count(third, 'oak')).toBe('2')
    await expect.poll(() => count(third, 'elm')).toBe('2')
    await reset(third)
    await third.context().close()
  } finally { await p.context().close(); await other.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a computer: a whole server read by one press comes back by Undo, and a hub that cannot takes the page back', async () => {
  const p = await computer(), other = await computer()
  try {
    await say(oak, 'leaves are falling'); await ask(elm, 'rake the leaves')
    for (const w of [p, other]) { await expect.poll(() => unread(w, 'oak')).toBe(true); await expect.poll(() => count(w, 'elm')).toBe('1') }
    const all = async () => {
      await p.locator('.side-title').click()
      await p.getByRole('menuitem', { name: 'Mark As Read' }).click()
      for (const w of [p, other]) { await expect.poll(() => unread(w, 'oak')).toBe(false); await expect.poll(() => count(w, 'elm')).toBe('') }
    }
    await all()
    await undo(p).waitFor()
    // The card of a message that has just come stands at the same corner, and leaves the Undo free. (Those of what was read are gone.)
    await expect.poll(() => p.locator('.notice').count()).toBe(0)
    await ask((await f.demo.kimaki.guild.channels.create({ name: 'yew', type: ChannelType.GuildText })) as TextChannel, 'clip the yew')
    await p.locator('.notice').waitFor()
    const card = await p.locator('.notice').boundingBox(), bar = (await p.locator('.snackbar').boundingBox())!
    expect(card && card.y + card.height <= bar.y, `${JSON.stringify(card)} over ${JSON.stringify(bar)}`).toBe(true)
    await shot(p, 'computer')
    await undo(p).click()
    for (const w of [p, other]) { await expect.poll(() => unread(w, 'oak')).toBe(true); await expect.poll(() => count(w, 'elm')).toBe('1') }
    await undo(p).waitFor({ state: 'detached' })
    await all()
    let off = true
    await p.route('**/client/read', (r) => (off ? r.fulfill({ status: 403, json: { message: 'Not now' } }) : r.continue()))
    await undo(p).click()
    await p.getByText('It was not undone.', { exact: false }).first().waitFor()
    await expect.poll(() => count(p, 'elm')).toBe('')
    expect(await unread(p, 'oak')).toBe(false)
    off = false
    await reset(p)
  } finally { await p.context().close(); await other.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a computer: one chat marked as read has no Undo, and Mark Unread there brings back all of it', async () => {
  const p = await computer()
  try {
    await ask(oak, 'first'); await ask(oak, 'second'); await say(oak, 'third')
    await expect.poll(() => count(p, 'oak')).toBe('2')
    const press = async (name: string) => { await row(p, 'oak').first().click({ button: 'right' }); await p.getByRole('menuitem', { name }).click() }
    await press('Mark As Read')
    await expect.poll(() => count(p, 'oak')).toBe('')
    expect(await undo(p).count()).toBe(0)
    await press('Mark Unread')
    await expect.poll(() => count(p, 'oak')).toBe('2')
  } finally { await p.context().close() }
}, 60_000)

const press = async (p: Page, name: string, what: string) => { await row(p, name).first().click({ button: 'right' }); await p.getByRole('menuitem', { name: what }).click() }

test.skipIf(!behaviour)('a computer: a category read at once, then Mark Unread on its first channel: that channel alone', async () => {
  const { guild } = f.demo.kimaki, wood = await guild.channels.create({ name: 'wood', type: ChannelType.GuildCategory })
  const make = async (name: string) => (await guild.channels.create({ name, type: ChannelType.GuildText, parent: wood.id })) as TextChannel
  const ash = await make('ash'), fir = await make('fir')
  const p = await computer()
  try {
    await say(ash, 'one'); await say(fir, 'two')
    for (const c of ['ash', 'fir']) await expect.poll(() => unread(p, c)).toBe(true)
    await p.locator('.sidebar').getByText('wood', { exact: true }).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Mark As Read' }).click()
    for (const c of ['ash', 'fir']) await expect.poll(() => unread(p, c)).toBe(false)
    await press(p, 'ash', 'Mark Unread')
    await expect.poll(() => unread(p, 'ash')).toBe(true)
    await p.waitForTimeout(400)
    expect(await unread(p, 'fir')).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: a channel read for its thread, and written in and read since: Mark Unread is the channel\'s own', async () => {
  const acorn = await oak.threads.create({ name: 'acorn' })
  const p = await computer()
  try {
    await row(p, 'acorn').first().waitFor()
    await acorn.send('in the thread'); await f.hub.events.flush()
    await expect.poll(() => unread(p, 'acorn')).toBe(true)
    await press(p, 'oak', 'Mark As Read')
    await expect.poll(() => unread(p, 'acorn')).toBe(false)
    await say(oak, 'after')
    await expect.poll(() => unread(p, 'oak')).toBe(true)
    await reset(p)
    await expect.poll(() => unread(p, 'oak')).toBe(false)
    await press(p, 'oak', 'Mark Unread')
    await expect.poll(() => unread(p, 'oak')).toBe(true)
    expect(await unread(p, 'acorn')).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run that failed: read, it leaves the bell; Undo of Mark All as Read and Mark Unread bring it back', async () => {
  const p = await computer(), other = await computer()
  const bell = (w: Page) => w.locator('.inbox-button').first().getAttribute('aria-label')
  try {
    const run = await f.demo.kimaki.threads.create({ name: 'Broken errand' })
    await say(run as never, 'Working')
    const before = await bell(p)
    await say(run as never, '**Error** the model stopped answering')
    for (const w of [p, other]) await expect.poll(() => bell(w)).not.toBe(before)
    const after = await bell(p)
    await p.locator('.inbox-button').first().click()
    await p.locator('.inbox-panel').getByRole('button', { name: 'Mark all read' }).click()
    await undo(p).waitFor()
    for (const w of [p, other]) await expect.poll(() => bell(w)).not.toBe(after)
    await undo(p).click()
    for (const w of [p, other]) await expect.poll(() => bell(w)).toBe(after)
    await p.keyboard.press('Escape')
    await press(p, 'Broken errand', 'Mark As Read')
    for (const w of [p, other]) await expect.poll(() => bell(w)).toBe(before)
    await press(p, 'Broken errand', 'Mark Unread')
    for (const w of [p, other]) await expect.poll(() => bell(w)).toBe(after)
  } finally { await p.context().close(); await other.context().close() }
}, 90_000)
