// What an agent asks is found, opened and answered from every list as in its chat: the way to the question itself, a form
// that comes after the press, a computer that is away, a question that ended while he wrote, five at once.
// Both engines (FOLD_ENGINE=webkit).
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, FileUploadBuilder, LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, type Interaction, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
const taken: string[] = []
let closed = false
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // This file's answers alone.
  f.demo.bot.removeAllListeners('interactionCreate')
  f.demo.bot.on('interactionCreate', async (i: Interaction) => {
    if (i.isButton() && i.customId === 'ask-files') await i.showModal(new ModalBuilder().setCustomId('files-form').setTitle('Upload files').addLabelComponents(new LabelBuilder().setLabel('Files').setFileUploadComponent(new FileUploadBuilder().setCustomId('files').setMinValues(1).setMaxValues(2).setRequired(true))))
    if (i.isButton() && i.customId === 'ask-words') await i.showModal(new ModalBuilder().setCustomId('words-form').setTitle('Your answer').addLabelComponents(new LabelBuilder().setLabel('Your answer').setTextInputComponent(new TextInputBuilder().setCustomId('words').setStyle(TextInputStyle.Paragraph))))
    if (i.isModalSubmit() && i.customId === 'words-form') {
      const said = i.fields.getTextInputValue('words')
      if (!closed) { taken.push(said); await i.deferUpdate(); return }
      // As Kimaki answers a form whose question is over: privately, with his words, and `outcome` for the page.
      await fetch(`${f.hub.localUrl}/api/v10/interactions/${i.id}/${i.token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 4, data: { content: `This question is closed. You wrote: ${said}`, flags: MessageFlags.Ephemeral, outcome: 'gone' } }) })
    }
  })
}, 60_000)
afterAll(async () => { await f?.stop() })

const button = (id: string, label: string) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Primary)
/** A thread whose question stands far above what its agent said since. */
async function asked(name: string, words: string, id: string, label: string, after = 0) {
  const thread = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  const question = await thread.send({ content: words, components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button(id, label))] })
  for (let i = 0; i < after; i++) await thread.send(`Meanwhile I go on with part ${i}.\nIt has a second line.\nAnd a third.`)
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.ask?.messageId === question.id)
  return { thread, question: question.id, over: async () => { await question.edit({ content: `-# clicked "${label}"`, components: [] }) } }
}
const inSight = (p: Page, id: string) => expect.poll(() => p.evaluate((mid) => {
  const el = document.getElementById(`m-${mid}`), b = el?.getBoundingClientRect()
  return Boolean(b && b.top >= 0 && b.bottom <= innerHeight && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest(`#m-${mid}`))
}, id), { timeout: 15_000 }).toBe(true)

for (const size of ['desktop', 'tablet', 'phone'] as const) {
  const touch = size !== 'desktop'
  const page = () => f.page(size === 'tablet' ? { width: 1180, height: 820 } : size, {}, touch ? { touch: true, ios: true } : {}), start = () => (size === 'phone' ? '#/channels' : `#/c/${f.demo.website.id}`)

  test.skipIf(!behaviour)(`${size}: every list leads to the question, however much came after it`, async () => {
    const q = await asked(`Lanterns ${size}`, 'Shall the lanterns go up tonight?', 'go', 'Yes, tonight', 26)
    try {
      for (const list of ['Agents', 'Inbox'] as const) {
        const p = await page()
        await f.go(p, start())
        const panel = list === 'Agents' ? await openDashboardTab(p, 'Waiting', touch) : (await openInbox(p, size), p.locator('.inbox-panel'))
        const row = panel.locator('.need-card, .notif, .notification').filter({ hasText: `Lanterns ${size}` }).first()
        await row.waitFor()
        await (row.locator('.ov-main').count().then((n) => (n ? row.locator('.ov-main') : row.locator('.notif-quote')))).then((at) => (touch ? at.tap() : at.click()))
        await inSight(p, q.question)
        await p.context().close()
      }
    } finally { await q.over() }
  }, 90_000)

  test.skipIf(!behaviour)(`${size}: a file or words wanted: the form opens from the list, over its chat`, async () => {
    const q = await asked(`Harbour photos ${size}`, 'I need the photos of the harbour.', 'ask-files', 'Upload files'), p = await page()
    try {
      await f.go(p, start())
      const card = (await openDashboardTab(p, 'Waiting', touch)).locator('.need-card', { hasText: `Harbour photos ${size}` }), press = card.getByRole('button', { name: 'Upload files' })
      await press.waitFor()
      await (touch ? press.tap() : press.click())
      const form = p.getByRole('dialog', { name: 'Upload files' })
      await form.locator('input[type=file]').waitFor({ state: 'attached' })
      expect(await p.evaluate(() => location.hash)).toContain(q.thread.id)
      // One more than it takes: said, and the field holds those that go.
      const file = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })
      await form.locator('input[type=file]').setInputFiles(['a.txt', 'b.txt', 'c.txt'].map(file))
      await form.getByText('Up to 2 files. The first 2 are chosen.').waitFor()
      expect(await form.locator('input[type=file]').evaluate((el: HTMLInputElement) => [...el.files!].map((one) => one.name))).toEqual(['a.txt', 'b.txt'])
    } finally { await p.context().close(); await q.over() }
  }, 90_000)
}

async function openInbox(p: Page, size: string) {
  const at = p.locator('.inbox-button').first()
  await at.waitFor()
  await (size === 'desktop' ? at.click() : at.tap())
  await p.locator('.inbox-panel').waitFor()
}

test.skipIf(!behaviour)('a question that ended while he wrote: he is told, and his words stand', async () => {
  const q = await asked('Name of the boat', 'What shall the boat be called?', 'ask-words', 'Other…'), p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${q.thread.id}`)
    await p.getByRole('button', { name: 'Other…' }).click()
    const form = p.getByRole('dialog', { name: 'Your answer' }), box = form.locator('textarea')
    await box.fill('The small heron')
    closed = true
    await q.over()
    await form.getByRole('button', { name: 'Submit' }).click()
    await form.getByText('This question is closed. Your answer was not sent.').waitFor()
    expect(await box.inputValue()).toBe('The small heron')
    expect(taken).toEqual([])
  } finally { closed = false; await p.context().close() }
}, 60_000)

const plan = async (name: string, id = 'plan') => {
  const thread = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  await thread.send('I have put it all beside this thread.')
  await waitFor(() => f.hub.sessions.summaryOf(thread.id) !== undefined)
  const body = JSON.stringify({ title: 'Where things stand', sections: [{ title: 'Needs you', items: [{ id: 'a', title: 'Shall the boat go out?', choices: [{ label: 'Yes' }, { label: 'No' }] }] }] })
  const answer = await fetch(`${f.hub.localUrl}/hub/workspace/${thread.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', 'x-ws-kind': 'briefing' }, body })
  expect(answer.status).toBe(200)
  return thread
}
const shows = (p: Page) => p.locator('.workspace-pop iframe[title="Where things stand"]').waitFor()

test.skipIf(!behaviour)('the alert of a Briefing opens the Briefing: in an open window, in a new one, and in the app', async () => {
  const thread = await plan('Boat plans')
  const p = await f.page('desktop'), app = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate((data) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data })), { type: 'notification-click', channel_id: thread.id, message_id: null, url: `/#/c/${thread.id}?w=plan` })
    await shows(p)
    // The app hands its page the chat alone.
    await f.go(app, `#/c/${f.demo.website.id}`)
    await app.evaluate((to) => { location.hash = to }, `#/c/${thread.id}`)
    await shows(app)
  } finally { await p.context().close(); await app.context().close() }
  const fresh = await f.page('desktop')
  try {
    await f.go(fresh, `#/c/${thread.id}?w=plan`)
    await shows(fresh)
  } finally { await fresh.context().close() }
}, 90_000)

test.skipIf(!behaviour)('five ask at once: a press as an answered one leaves the list never answers the next one in its place', async () => {
  const pressed: string[] = [], hear = async (i: Interaction) => {
    if (!i.isButton() || !i.customId.startsWith('go-')) return
    pressed.push(i.customId)
    await i.update({ content: 'Answered', components: [] })
  }
  f.demo.bot.on('interactionCreate', hear)
  for (const n of ['one', 'two', 'three', 'four', 'five']) await asked(`Part ${n}`, `Shall part ${n} go on?`, `go-${n}`, `Go ${n}`)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const panel = await openDashboardTab(p, 'Waiting'), go = (n: string) => panel.getByRole('button', { name: `Go ${n}`, exact: true })
    await go('five').waitFor()
    const { x, y } = (await go('two').boundingBox())!
    // The very frame in which the next one stands where the answered one stood.
    await p.evaluate(([x, y]) => {
      const w = window as { again?: number }, look = () => {
        const there = document.elementFromPoint(x!, y!)?.closest('button')
        if (there?.textContent !== 'Go three') return void requestAnimationFrame(look)
        w.again = performance.now()
        there.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x!, clientY: y! }))
      }
      look()
    }, [x + 6, y + 6])
    await p.mouse.click(x + 6, y + 6)
    await p.waitForFunction(() => (window as { again?: number }).again !== undefined)
    await p.waitForTimeout(700)
    expect(pressed).toEqual(['go-two'])
    // A press of its own is one.
    await p.mouse.click(x + 6, y + 6)
    await expect.poll(() => pressed).toEqual(['go-two', 'go-three'])
  } finally { f.demo.bot.off('interactionCreate', hear); await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('its computer away: the lists hold the answers back and say why, as the chat does', async () => {
  const q = await asked('Paint the shed', 'Which colour for the shed?', 'red', 'Red'), p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const card = (await openDashboardTab(p, 'Waiting')).locator('.need-card', { hasText: 'Paint the shed' }), red = card.getByRole('button', { name: 'Red' })
    await red.waitFor()
    expect(await red.isEnabled()).toBe(true)
    await f.demo.bot.destroy()
    await expect.poll(() => red.isEnabled(), { timeout: 30_000 }).toBe(false)
    const said = await card.locator('.answers-away').innerText()
    await f.go(p, `#/c/${q.thread.id}`)
    await p.locator('.message .answers-away').first().waitFor()
    expect(await p.locator('.message .answers-away').first().innerText()).toBe(said)
  } finally { await p.context().close() }
}, 90_000)
