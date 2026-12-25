// What he typed in a form he left before the hub answered is still his (kept.ts): a refusal that comes after
// is said, and the form opens again with his words. Cancelled, or taken by the hub, it opens empty.
// Both engines (FOLD_ENGINE=webkit).

import { ChannelType, type ForumChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold, forum: ForumChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  forum = (await f.demo.kimaki.guild.channels.create({ name: 'kept-forum', type: ChannelType.GuildForum })) as ForumChannel
}, 60_000)
afterAll(async () => { await f?.stop() })

const go = (p: Page, id: string) => p.evaluate((hash) => { location.hash = hash }, `#/c/${id}`)
const dialog = (p: Page, name: string) => p.getByRole('dialog', { name })
const escape = (p: Page) => p.keyboard.press('Escape')

type Form = { name: string; route: string; notDone: string; open: (p: Page) => Promise<unknown>; fields: (p: Page) => ReturnType<Page['locator']>; submit: (p: Page) => Promise<unknown>; leave: (p: Page) => Promise<unknown>; blank: string[] | null }
const FORMS: Form[] = [
  { name: 'New post', route: '**/client/channels/*/threads', notDone: 'The post was not made.', blank: ['', ''],
    open: async (p) => { await go(p, forum.id); await p.getByRole('button', { name: /New post/i }).first().click() },
    fields: (p) => p.locator('.forum-new .forum-new-title, .forum-new textarea'),
    submit: (p) => p.locator('.forum-new').getByRole('button', { name: 'Post', exact: true }).click(), leave: (p) => go(p, f.demo.website.id) },
  { name: 'Your answer', route: '**/client/interactions', notDone: 'The form was not sent.', blank: [''],
    open: async (p) => { await go(p, f.demo.thread.id); await p.getByRole('button', { name: 'Other…' }).click() },
    fields: (p) => dialog(p, 'Your answer').locator('textarea'),
    submit: (p) => dialog(p, 'Your answer').getByRole('button', { name: 'Submit' }).click(), leave: escape },
  { name: 'Create Channel', route: '**/client/guilds/*/channels', notDone: 'The channel was not created.', blank: [''],
    open: async (p) => { await p.locator('.side-title').click(); await p.getByRole('menuitem', { name: /^Create Channel$/i }).click() },
    fields: (p) => dialog(p, 'Create Channel').getByPlaceholder('new-channel'),
    submit: (p) => dialog(p, 'Create Channel').getByRole('button', { name: 'Create Channel' }).click(), leave: escape },
  // Its name is suggested from the message, so opened afresh it is not empty.
  { name: 'Create Thread', route: '**/client/channels/*/messages/*/threads', notDone: 'The thread was not created.', blank: null,
    open: async (p) => { await go(p, f.demo.website.id); await p.locator('.message').last().click({ button: 'right' }); await p.getByRole('menuitem', { name: 'Create Thread' }).click() },
    fields: (p) => dialog(p, 'Create Thread').locator('input'),
    submit: (p) => dialog(p, 'Create Thread').getByRole('button', { name: 'Create Thread' }).click(), leave: escape },
]
const values = async (p: Page, form: Form) => {
  await form.fields(p).first().waitFor()
  return form.fields(p).evaluateAll((all) => all.map((field) => (field as HTMLInputElement).value))
}
async function typed(p: Page, form: Form) {
  await form.open(p)
  await form.fields(p).first().waitFor()
  const words: string[] = []
  for (let i = 0; i < (await form.fields(p).count()); i++) await form.fields(p).nth(i).fill((words[i] = `My words ${i}`))
  return words
}

const LONG = 'You can’t do this here: your role on this hub does not allow it, and only its owner can change that in the settings.'
for (const form of FORMS) {
  test.skipIf(!behaviour)(`${form.name}: left before the hub refused it, he is told and his words are there`, async () => {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const words = await typed(p, form)
    const answer = Promise.withResolvers<void>()
    let sent = 0
    await p.route(form.route, async (r) => {
      if (r.request().method() !== 'POST' || (form.name === 'Your answer' && r.request().postDataJSON().type !== 'modal')) return r.fallback()
      sent++
      await answer.promise
      await r.fulfill({ status: 403, json: { error: 'Refused by the test.' } })
    })
    await form.submit(p)
    await waitFor(() => sent === 1)
    await form.leave(p)
    await form.fields(p).first().waitFor({ state: 'detached' })
    answer.resolve()
    await p.getByText(`${form.notDone} Refused by the test.`).waitFor()
    await form.open(p)
    expect(await values(p, form)).toEqual(words)
    await p.context().close()
  }, 60_000)

  // An error is drawn one way, on the thing that failed, never as loose red text under it.
  for (const size of /^(New post|Your answer)$/.test(form.name) ? (['desktop', 'phone'] as const) : (['desktop'] as const)) test.skipIf(!behaviour)(`${form.name}, ${size}: refused, the form says why in the app's one error, all of it, and goes again`, async () => {
    const p = await f.page(size)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const words = await typed(p, form)
    let refuse = true
    await p.route(form.route, (r) => r.request().method() !== 'POST' || (form.name === 'Your answer' && r.request().postDataJSON().type !== 'modal') ? r.fallback()
      : refuse ? r.fulfill({ status: 403, json: { error: LONG } }) : r.fulfill({ status: 502, json: { error: 'Bad gateway' } }))
    await form.submit(p)
    const place = p.locator('.forum-new, [role=dialog]'), note = place.locator('.error-note[role=alert]')
    await note.waitFor()
    expect(await note.locator('.error-note-text').innerText()).toBe(LONG)
    const drawn = await note.evaluate((el) => {
      const text = el.querySelector('.error-note-text')!, form = el.closest('.forum-new, [role=dialog]')!.getBoundingClientRect(), own = el.getBoundingClientRect()
      return { all: text.scrollWidth <= text.clientWidth && text.scrollHeight <= text.clientHeight, inside: own.left >= form.left && own.right <= form.right }
    })
    expect(drawn).toEqual({ all: true, inside: true })
    expect(await place.locator('.error').count()).toBe(0)
    // What he types has room at the field's edge.
    for (const pad of await form.fields(p).evaluateAll((all) => all.map((el) => parseFloat(getComputedStyle(el).paddingLeft)))) expect(pad).toBeGreaterThanOrEqual(8)
    if (process.env['ERROR_SHOTS']) await p.screenshot({ path: `${process.env['ERROR_SHOTS']}/${form.name.replace(' ', '-')}-${size}.png` })
    expect(await values(p, form)).toEqual(words)
    // A hub that broke has nothing to tell him: the app says what was not done.
    refuse = false
    await form.submit(p)
    await expect.poll(() => note.locator('.error-note-text').innerText()).toBe(form.notDone)
    await p.context().close()
  }, 60_000)

  test.skipIf(!behaviour)(`${form.name}: cancelled, it opens afresh`, async () => {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const words = await typed(p, form)
    await p.locator('form, [role=dialog]').getByRole('button', { name: 'Cancel', exact: true }).click()
    await form.fields(p).first().waitFor({ state: 'detached' })
    await form.open(p)
    const again = await values(p, form)
    if (form.blank) expect(again).toEqual(form.blank)
    else expect(again).not.toEqual(words)
    await p.context().close()
  }, 60_000)
}

test.skipIf(!behaviour)('New post: a look at another chat, or Escape, keeps what he typed; once posted it is empty', async () => {
  const [form] = FORMS as [Form]
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const words = await typed(p, form)
  await go(p, f.demo.website.id)
  await form.fields(p).first().waitFor({ state: 'detached' })
  await form.open(p)
  expect(await values(p, form)).toEqual(words)
  await escape(p)
  await form.open(p)
  expect(await values(p, form)).toEqual(words)
  await form.submit(p)
  await form.fields(p).first().waitFor({ state: 'detached' })
  await form.open(p)
  expect(await values(p, form)).toEqual(['', ''])
  await p.context().close()
}, 60_000)
