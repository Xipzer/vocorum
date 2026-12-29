// What he typed in a form he left before the hub answered is still his (kept.ts): a refusal that comes after
// is said, and the form opens again with his words, as it does when he left it by a slip. Cancelled, or taken by the hub, it
// opens empty.
// Both engines (FOLD_ENGINE=webkit).

import { ChannelType, type ForumChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { pull } from './phone-attach-kit.ts'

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

  // The pill stands above the form's card, never as loose red text in it.
  for (const size of /^(New post|Your answer)$/.test(form.name) ? (['desktop', 'phone'] as const) : (['desktop'] as const)) test.skipIf(!behaviour)(`${form.name}, ${size}: refused, the form says why in the red pill, all of it and over no field, and goes again`, async () => {
    const p = await f.page(size)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const words = await typed(p, form)
    let refuse = true
    await p.route(form.route, (r) => r.request().method() !== 'POST' || (form.name === 'Your answer' && r.request().postDataJSON().type !== 'modal') ? r.fallback()
      : refuse ? r.fulfill({ status: 403, json: { error: LONG } }) : r.fulfill({ status: 502, json: { error: 'Bad gateway' } }))
    await form.submit(p)
    const place = p.locator('.forum-new, [role=dialog]'), note = place.getByRole('alert'), pill = p.locator('.error-pill')
    await note.waitFor()
    expect(await note.innerText()).toBe(LONG)
    await pill.waitFor()
    await pill.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const drawn = await pill.evaluate((el) => {
      const text = el.querySelector('span')!, own = el.getBoundingClientRect(), hits = (b: DOMRect) => own.left < b.right && own.right > b.left && own.top < b.bottom && own.bottom > b.top
      return { all: text.scrollWidth <= text.clientWidth && text.scrollHeight <= text.clientHeight, inside: own.left >= 0 && own.right <= innerWidth && own.top >= 0 && own.bottom <= innerHeight,
        covers: [...document.querySelectorAll('[role=dialog] :is(input, textarea, button, .field-label)')].filter((f) => hits(f.getBoundingClientRect())).length }
    })
    expect(drawn).toEqual({ all: true, inside: true, covers: 0 })
    expect(await place.locator('.error').count()).toBe(0)
    // What he types has room at the field's edge.
    for (const pad of await form.fields(p).evaluateAll((all) => all.map((el) => parseFloat(getComputedStyle(el).paddingLeft)))) expect(pad).toBeGreaterThanOrEqual(8)
    if (process.env['ERROR_SHOTS']) await p.screenshot({ path: `${process.env['ERROR_SHOTS']}/${form.name.replace(' ', '-')}-${size}.png` })
    expect(await values(p, form)).toEqual(words)
    // A hub that broke has nothing to tell him: the app says what was not done.
    refuse = false
    await form.submit(p)
    await expect.poll(() => note.innerText()).toBe(form.notDone)
    await p.context().close()
  }, 60_000)

  // The agent's own form and a post are left another way (Modal.tsx, Forum.tsx).
  if (/^Create/.test(form.name)) for (const phone of [false, true]) test.skipIf(!behaviour)(`${form.name}, ${phone ? 'a phone' : 'a computer'}: left by a slip, his words are there again`, async () => {
    const p = await f.page('desktop', {}, { touch: phone })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const words = await typed(p, form), card = dialog(p, form.name)
    const ways = [escape, () => p.mouse.click(4, 4), () => p.evaluate(() => history.back()), phone
      ? async () => { const at = (await card.locator('.grab').boundingBox())!; await pull(p, [at.x + at.width / 2, at.y + at.height / 2], 300) }
      : () => card.getByRole('button', { name: 'Close' }).click()]
    for (const way of ways) {
      if (phone) { await p.setViewportSize({ width: 390, height: 844 }); await atRest(p) }
      await way(p)
      await form.fields(p).first().waitFor({ state: 'detached' })
      if (phone) await p.setViewportSize({ width: 1440, height: 900 })
      await form.open(p)
      expect(await values(p, form)).toEqual(words)
    }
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

for (const form of FORMS.slice(0, 2)) for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${form.name}, ${size}: the app starts anew, and his words are in the form until he sends or cancels it`, async () => {
  const p = await f.page(size)
  const written = () => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('form:')).length)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const words = await typed(p, form)
  expect(await written()).toBe(1)
  await p.reload()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await form.open(p)
  expect(await values(p, form)).toEqual(words)
  await p.locator('form, [role=dialog]').getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await written()).toBe(0)
  await p.reload()
  await form.open(p)
  expect(await values(p, form)).toEqual(form.blank)
  // Emptied by hand it is nothing to keep.
  await form.fields(p).last().fill('A')
  expect(await written()).toBe(1)
  await form.fields(p).last().fill('')
  expect(await written()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a key is never written on the device, asked for in one line or in several; the long words beside it are', async () => {
  const p = await f.page('desktop')
  const [, answer] = FORMS as [Form, Form]
  await p.route('**/client/interactions', async (r) => {
    const response = await r.fetch(), said = await response.json()
    if (said.type === 9) said.data.components.push({ type: 1, components: [{ type: 4, custom_id: 'key', label: 'Your key', style: 1, value: 'prefilled-one' }] }, { type: 1, components: [{ type: 4, custom_id: 'pem', label: 'Private key', style: 2, required: false }] })
    await r.fulfill({ response, json: said })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await answer.open(p)
  await answer.fields(p).first().fill('The long words')
  const body = 'bWFkZSB1cCBmb3IgYSB0ZXN0'.repeat(4), edge = (at: string) => `-----${at} PRIVATE KEY-----`
  await answer.fields(p).last().fill([edge('BEGIN'), body, edge('END')].join('\n'))
  const key = dialog(p, 'Your answer').locator('input')
  await key.fill('a-made-up-key')
  const all = await p.evaluate(() => JSON.stringify(Object.entries(localStorage)))
  expect(all).toContain('The long words')
  expect(all).not.toContain('a-made-up-key')
  expect(all).not.toContain(body)
  expect(all).not.toContain('prefilled-one')
  await p.reload()
  await answer.open(p)
  expect(await values(p, answer)).toEqual(['The long words', ''])
  expect(await key.inputValue()).toBe('prefilled-one')
  await p.context().close()
}, 60_000)

// Off the line the form waits: left by a slip nothing is sent once the hub is back, and the words are still his.
test.skipIf(!behaviour)('Create Channel: left while it waits for the hub, it is not made, and its name is there again', async () => {
  const form = FORMS.find((x) => x.name === 'Create Channel')!, p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const words = await typed(p, form)
  let off = true, sent = 0
  await p.route(form.route, (r) => { if (r.request().method() !== 'POST') return r.fallback(); if (off) return r.abort('internetdisconnected'); sent++; return r.fulfill({ status: 403, json: { error: 'No' } }) })
  await form.submit(p)
  await p.waitForTimeout(500)
  await escape(p)
  await form.fields(p).first().waitFor({ state: 'detached' })
  off = false
  await p.waitForTimeout(3000)
  expect(sent).toBe(0)
  await form.open(p)
  expect(await values(p, form)).toEqual(words)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a new secret, half typed: Settings closed and opened again, all of it is there; added, it is empty', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, '#/settings/secrets')
    const name = p.getByRole('textbox', { name: 'Name', exact: true }), value = p.getByLabel('Value', { exact: true })
    await name.fill('OAK_KEY')
    await value.fill('made-up-value')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await name.waitFor({ state: 'detached' })
    await p.evaluate(() => { location.hash = '#/settings/secrets' })
    await name.waitFor()
    expect([await name.inputValue(), await value.inputValue()]).toEqual(['OAK_KEY', 'made-up-value'])
    // In this window's memory alone.
    expect(await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes('made-up-value'))).toBe(false)
    await p.getByRole('button', { name: 'Add', exact: true }).click()
    await expect.poll(async () => [await name.inputValue(), await value.inputValue()]).toEqual(['', ''])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: a secret\'s new value, half typed and left, does not go with a change of its computers', async () => {
  const p = await f.page('phone', {}, { ios: [...new Set([...IOS_APP_FEATURES, 'step-up'])], touch: true })
  await p.addInitScript(() => {
    const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: any) => Promise<unknown> } }).__TAURI_INTERNALS__, base = tauri.invoke, said: unknown[] = []
    ;(window as unknown as { said: unknown[] }).said = said
    tauri.invoke = async (cmd, args) => {
      if (cmd !== 'confirm_step_up') return base(cmd, args)
      said.push(args.body)
      const { secrets } = await (await fetch('/client/secrets')).json()
      return { ...secrets.find((s: { name: string }) => s.name === 'ELM_KEY'), machines: args.body.machines }
    }
  })
  try {
    await f.go(p, '#/settings/secrets')
    await p.getByRole('button', { name: 'Add a secret' }).tap()
    await p.getByLabel('Name', { exact: true }).fill('ELM_KEY')
    await p.getByLabel('Value', { exact: true }).fill('made-up')
    await p.getByRole('button', { name: 'Add', exact: true }).tap()
    await p.getByText('ELM_KEY is in the vault.').waitFor()
    await atRest(p)
    await p.getByRole('button', { name: 'Back', exact: true }).last().tap()
    await p.getByLabel('Name', { exact: true }).waitFor({ state: 'detached' })
    await p.getByText('ELM_KEY', { exact: true }).first().tap()
    await p.getByText('Change', { exact: true }).tap()
    const value = p.getByLabel('New value for ELM_KEY')
    await value.fill('half')
    await atRest(p)
    await p.getByRole('button', { name: 'Back', exact: true }).last().tap()
    await value.waitFor({ state: 'detached' })
    await p.getByRole('switch', { name: /may use it/ }).first().tap()
    await p.getByRole('button', { name: 'Save', exact: true }).tap()
    await expect.poll(() => p.evaluate(() => (window as unknown as { said: unknown[] }).said.length)).toBe(1)
    expect(await p.evaluate(() => Object.keys((window as unknown as { said: object[] }).said[0]!))).toEqual(['machines'])
    // It is there still, where he left it.
    await p.getByText('Change', { exact: true }).tap()
    expect(await value.inputValue()).toBe('half')
  } finally { await p.context().close() }
}, 60_000)
