// Rename with a suggested name. With an edition's suggester, Rename on a thread (its row's menu,
// the header's More, the phone's title sheet) opens a dialog: the name to edit, and Suggest, which
// asks the suggester and fills the field, says it is thinking, or says why there is none. Without
// one, or for anyone but the hub owner, Rename stays the header's own field. Save renames through
// the hub, which tells the agents' bots as Discord does (a THREAD_UPDATE and a "renamed" message).
// T3_SHOTS=before|after takes the stills for the pair instead; "before" serves T3_WEB.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { chrome, fixtureWeb, SIZES, startScene, still, type Size } from './fixture-kit.ts'
import { rewriteState } from './helpers.ts'

const publicWeb = path.resolve(import.meta.dirname, '../web/dist')
const stage = process.env['T3_SHOTS'] ?? null
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const ready = Boolean(chrome && fs.existsSync(path.join(stage === 'before' ? (process.env['T3_WEB'] ?? '') : publicWeb, 'index.html')))
const behaviour = ready && !stage
const stills = ready && Boolean(stage)

let fixture: Awaited<ReturnType<typeof startScene>>
let plain: Awaited<ReturnType<typeof startScene>>

beforeAll(async () => {
  if (!ready) return
  if (stage === 'before') fixture = await startScene(process.env['T3_WEB']!)
  else {
    fixture = await startScene(await fixtureWeb())
    if (!stage) plain = await startScene(publicWeb)
  }
}, 120_000)
afterAll(async () => {
  await fixture?.stop()
  await plain?.stop()
})

const NAME = 'Fix footer on short turns'
const dialog = (p: Page) => p.getByRole('dialog', { name: 'Rename thread' })
const field = (p: Page) => dialog(p).getByLabel('Thread name')
async function fromRow(s: typeof fixture, p: Page) {
  await p.locator(`.sidebar [data-nav="${s.demo.thread.id}"]`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Rename' }).click()
}
const nameNow = async (s: typeof fixture) => (await s.t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: s.demo.thread.id } })).name

test.skipIf(!behaviour)('public build: Rename is the header field, no dialog and no Suggest', async () => {
  const p = await plain.page(SIZES.laptop)
  await plain.go(p, `#/c/${plain.demo.kimaki.id}`)
  await fromRow(plain, p)
  await expect.poll(() => p.locator('.chat-titles input.rename').inputValue()).toBe(NAME)
  expect(await dialog(p).count()).toBe(0)
  expect(await p.getByRole('button', { name: 'Suggest' }).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('with a suggester: the dialog suggests, the owner edits, Save renames through the hub and tells the bots', async () => {
  const p = await fixture.page(SIZES.laptop, { 'fixture.suggestMs': '1200' })
  await fixture.go(p, `#/c/${fixture.demo.kimaki.id}`)
  await fromRow(fixture, p)
  await expect.poll(() => field(p).inputValue()).toBe(NAME)
  await dialog(p).getByRole('button', { name: 'Suggest' }).click()
  await dialog(p).getByText('Assistant is thinking').waitFor()
  expect(await dialog(p).getByRole('button', { name: 'Suggest' }).isDisabled()).toBe(true)
  await expect.poll(() => field(p).inputValue(), { timeout: 10_000 }).toBe('Footbridge survey notes')
  await dialog(p).getByText('Suggested by Assistant. Edit it or save.').waitFor()
  await field(p).press('End')
  await field(p).pressSequentially(', part 2')
  const since = Date.now()
  await dialog(p).getByRole('button', { name: 'Save' }).click()
  await dialog(p).waitFor({ state: 'detached' })
  await expect.poll(() => nameNow(fixture)).toBe('Footbridge survey notes, part 2')
  // What Kimaki listens for: the CHANNEL_NAME_CHANGE message, by the owner, with the new name.
  const note = await fixture.t.hub.twin.prisma.message.findFirst({ where: { channelId: fixture.demo.thread.id, type: 4 }, orderBy: { id: 'desc' } })
  expect(note?.content).toBe('Footbridge survey notes, part 2')
  expect(note?.authorId).toBe(fixture.t.config.ownerUserId)
  expect(new Date(note!.timestamp).getTime()).toBeGreaterThanOrEqual(since - 1000)
  await p.context().close()
  await fixture.t.hub.twin.prisma.channel.update({ where: { id: fixture.demo.thread.id }, data: { name: NAME } })
}, 60_000)

test.skipIf(!behaviour)('a suggestion that arrives: a computer writes on in the field, a phone leaves its keyboard to him', async () => {
  for (const size of ['laptop', 'phone'] as const) {
    const p = await fixture.page(SIZES[size], { 'fixture.suggestMs': '400' })
    await fixture.go(p, `#/c/${fixture.demo.thread.id}`)
    if (size === 'laptop') await fromRow(fixture, p)
    else {
      await p.locator('.chat-header .chat-title').tap()
      await p.getByRole('button', { name: 'More options' }).tap()
      await p.getByRole('menuitem', { name: 'Rename' }).tap()
    }
    const typing = () => field(p).evaluate((el) => el === document.activeElement)
    const suggest = () => dialog(p).getByRole('button', { name: 'Suggest' })
    await (size === 'laptop' ? suggest().click() : suggest().tap())
    await dialog(p).getByText('Suggested by Assistant. Edit it or save.').waitFor()
    expect(await typing(), size).toBe(size === 'laptop')
    // Where he was writing already, he goes on.
    await field(p).focus()
    await suggest().evaluate((el: HTMLElement) => el.click())
    await dialog(p).getByText('Assistant is thinking').waitFor()
    await dialog(p).getByText('Suggested by Assistant. Edit it or save.').waitFor()
    expect(await typing(), `${size}, writing`).toBe(true)
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('no name: the note when given, else "No suggestion"; a failure says so; the field keeps its text', async () => {
  for (const [mode, line] of [['none', 'No suggestion'], ['note:model offline', 'model offline'], ['error:The thread could not be read', 'No name was suggested. The thread could not be read']] as const) {
    const p = await fixture.page(SIZES.laptop, { 'fixture.suggest': mode })
    await fixture.go(p, `#/c/${fixture.demo.kimaki.id}`)
    await fromRow(fixture, p)
    await dialog(p).getByRole('button', { name: 'Suggest' }).click()
    await dialog(p).getByText(line, { exact: true }).waitFor()
    expect(await field(p).inputValue()).toBe(NAME)
    expect(await dialog(p).getByRole('button', { name: 'Suggest' }).isEnabled()).toBe(true)
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a suggestion that never comes gives up after 50 s; closing the dialog cancels one on its way', async () => {
  const p = await fixture.page(SIZES.laptop, { 'fixture.suggest': 'hang' })
  await p.clock.install()
  await fixture.go(p, `#/c/${fixture.demo.kimaki.id}`)
  await fromRow(fixture, p)
  await dialog(p).getByRole('button', { name: 'Suggest' }).click()
  await dialog(p).getByText('Assistant is thinking').waitFor()
  await p.clock.runFor(49_000)
  expect(await dialog(p).getByText('Assistant is thinking').count()).toBe(1)
  await p.clock.runFor(1_500)
  await dialog(p).getByText('No suggestion', { exact: true }).waitFor()
  expect(await p.evaluate(() => (window as unknown as { fixtureAborted?: number }).fixtureAborted)).toBe(1)
  await dialog(p).getByRole('button', { name: 'Suggest' }).click()
  await dialog(p).getByText('Assistant is thinking').waitFor()
  await p.keyboard.press('Escape')
  await p.clock.runFor(500)
  await dialog(p).waitFor({ state: 'detached' })
  expect(await p.evaluate(() => (window as unknown as { fixtureAborted?: number }).fixtureAborted)).toBe(2)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a save refused after the dialog was closed: the failure names the thread, and the dialog opens with the typed name', async () => {
  const p = await fixture.page(SIZES.laptop)
  const gate = Promise.withResolvers<void>()
  let sent = 0
  await p.route(`**/client/channels/${fixture.demo.thread.id}`, async (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    sent++
    await gate.promise
    return r.fulfill({ status: 403, json: { error: 'You cannot rename this thread.' } })
  })
  await fixture.go(p, `#/c/${fixture.demo.kimaki.id}`)
  await fromRow(fixture, p)
  await field(p).fill('Typed before closing')
  await dialog(p).getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => sent).toBe(1)
  await p.keyboard.press('Escape')
  await dialog(p).waitFor({ state: 'detached' })
  gate.resolve()
  await p.getByText(`“${NAME}” not renamed. You cannot rename this thread.`, { exact: true }).waitFor()
  await fromRow(fixture, p)
  await expect.poll(() => field(p).inputValue()).toBe('Typed before closing')
  // Refused with the dialog open: it says so and holds the name. Cancel lets it go.
  await dialog(p).getByRole('button', { name: 'Save' }).click()
  await dialog(p).getByText('You cannot rename this thread.', { exact: true }).waitFor()
  expect(await field(p).inputValue()).toBe('Typed before closing')
  await dialog(p).getByRole('button', { name: 'Cancel' }).click()
  await dialog(p).waitFor({ state: 'detached' })
  await fromRow(fixture, p)
  await expect.poll(() => field(p).inputValue()).toBe(NAME)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('an edition that renames itself gets the name in place of the hub rename', async () => {
  const p = await fixture.page(SIZES.laptop, { 'fixture.apply': '1' })
  await fixture.go(p, `#/c/${fixture.demo.kimaki.id}`)
  await fromRow(fixture, p)
  await field(p).fill('Applied by the edition')
  await dialog(p).getByRole('button', { name: 'Save' }).click()
  await dialog(p).waitFor({ state: 'detached' })
  expect(await p.evaluate(() => (window as unknown as { fixtureApplied?: string[] }).fixtureApplied)).toEqual([fixture.demo.thread.id, 'Applied by the edition'])
  expect(await nameNow(fixture)).toBe(NAME)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the header\'s More and the phone\'s title sheet open the dialog; anyone but the hub owner gets the header field', async () => {
  const p = await fixture.page(SIZES.laptop)
  await fixture.go(p, `#/c/${fixture.demo.thread.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
  await p.getByRole('menuitem', { name: 'Rename' }).click()
  await expect.poll(() => field(p).inputValue()).toBe(NAME)
  await p.context().close()

  const phone = await fixture.page(SIZES.phone)
  await fixture.go(phone, `#/c/${fixture.demo.thread.id}`)
  await phone.locator('.chat-header .chat-title').tap()
  await phone.getByRole('button', { name: 'More options' }).tap()
  await phone.getByRole('menuitem', { name: 'Rename' }).tap()
  await expect.poll(() => field(phone).inputValue()).toBe(NAME)
  await phone.context().close()

  const guest = await fixture.page(SIZES.laptop)
  await rewriteState(guest, state => ({ ...state, hub_owner: false }))
  await fixture.go(guest, `#/c/${fixture.demo.thread.id}`)
  await guest.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
  await guest.getByRole('menuitem', { name: 'Rename' }).click()
  await expect.poll(() => guest.locator('.chat-titles input.rename').inputValue()).toBe(NAME)
  expect(await dialog(guest).count()).toBe(0)
  await guest.context().close()
}, 60_000)

// Stills: the row menu, the header's More, Rename opened, then (with a suggester) thinking,
// suggested and no suggestion. Before has the header field where after has the dialog.
test.skipIf(!stills)('stills', async () => {
  for (const size of [SIZES.uhd, SIZES.laptop, SIZES.phone] as Size[]) {
    const shot = (p: Page, row: string) => still(p, shots, `rename-${row}`, size, stage!)
    const p = await fixture.page(size, { 'fixture.suggestMs': '600000' })
    await fixture.go(p, `#/c/${fixture.demo.thread.id}`)
    await p.locator('.messages .message').last().waitFor()
    if (size.phone) {
      await p.locator('.chat-header .chat-title').tap()
      await p.getByRole('button', { name: 'More options' }).tap()
      await p.getByRole('menuitem', { name: 'Rename' }).waitFor()
      await shot(p, 'menu')
      await p.getByRole('menuitem', { name: 'Rename' }).tap()
    } else {
      await p.locator(`.sidebar [data-nav="${fixture.demo.thread.id}"]`).click({ button: 'right' })
      await p.getByRole('menuitem', { name: 'Rename' }).waitFor()
      await shot(p, 'menu')
      await p.keyboard.press('Escape')
      await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
      await p.getByRole('menuitem', { name: 'Rename' }).waitFor()
      await shot(p, 'header')
      await p.getByRole('menuitem', { name: 'Rename' }).click()
    }
    if (stage === 'before') {
      await p.locator('.chat-titles input.rename').waitFor()
      await shot(p, 'open')
    } else {
      await field(p).waitFor()
      await shot(p, 'open')
      await dialog(p).getByRole('button', { name: 'Suggest' }).click()
      await dialog(p).getByText('Assistant is thinking').waitFor()
      await shot(p, 'thinking')
    }
    await p.context().close()
    if (stage === 'before') continue
    for (const [mode, row] of [['name:Footbridge survey notes', 'suggested'], ['note:model offline', 'none']] as const) {
      const q = await fixture.page(size, { 'fixture.suggest': mode })
      await fixture.go(q, `#/c/${fixture.demo.thread.id}`)
      await q.locator('.messages .message').last().waitFor()
      if (size.phone) {
        await q.locator('.chat-header .chat-title').tap()
        await q.getByRole('button', { name: 'More options' }).tap()
        await q.getByRole('menuitem', { name: 'Rename' }).tap()
      } else {
        await q.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
        await q.getByRole('menuitem', { name: 'Rename' }).click()
      }
      await dialog(q).getByRole('button', { name: 'Suggest' }).click()
      await dialog(q).getByText(row === 'suggested' ? 'Suggested by Assistant. Edit it or save.' : 'model offline').waitFor()
      await shot(q, row)
      await q.context().close()
    }
  }
}, 240_000)
