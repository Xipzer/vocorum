// Paste at the end of a field for a code, a link or a key (web/src/PasteField.tsx): on a touch screen, while the field is
// empty. What it puts in is what typing would have, and is what is sent. Both engines (FOLD_ENGINE=webkit).

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ModalBuilder, TextInputBuilder, TextInputStyle, type TextChannel } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, iosApp, MODES, startFold, type Fold, type Size } from './fold-kit.ts'
import { LOGIN, visit } from './helpers.ts'

const check = test.skipIf(!behaviour)
const TABLET = { width: 1180, height: 820 }
const LINK = 'http://localhost:8080/callback?code=sample-code&state=sample-state'
let f: Fold
let channel: TextChannel
const sent: Array<{ code: string; pin: string }> = []

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const { bot } = f.demo
  // The demo bot's own answer to a press would come first.
  bot.removeAllListeners('interactionCreate')
  const text = (id: string, label: string, style = TextInputStyle.Short) => new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style)
  const row = (input: TextInputBuilder) => new ActionRowBuilder<TextInputBuilder>().addComponents(input)
  bot.on('interactionCreate', async (interaction) => {
    if (interaction.isButton()) await interaction.showModal(new ModalBuilder().setCustomId('code').setTitle('Authorization code').addComponents(
      row(text('code', 'Code')), row(text('pin', 'Short code').setMaxLength(8).setRequired(false)), row(text('note', 'Note', TextInputStyle.Paragraph).setRequired(false))))
    if (!interaction.isModalSubmit()) return
    sent.push({ code: interaction.fields.getTextInputValue('code'), pin: interaction.fields.getTextInputValue('pin') })
    await interaction.reply({ content: 'Signed in.' })
  })
  const guild = await bot.guilds.fetch(f.hub.options.config.guildId)
  channel = (await guild.channels.create({ name: 'laptop', type: ChannelType.GuildText })) as TextChannel
  await channel.send({ content: 'Sign in once more.', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('open').setLabel('Enter code').setStyle(ButtonStyle.Success))] })
}, 180_000)
afterAll(async () => { await f?.stop() })

// The clipboard, standing in: what is on it, by type; or 'refused', as when he sends the system's own Paste away.
const CLIPBOARD = `(() => {
  let clip = {}
  window.looks = 0
  window.copied = (next) => { clip = next }
  const look = async (answer) => { window.looks++; if (clip === 'refused') throw new DOMException('', 'NotAllowedError'); return answer() }
  const items = () => Object.keys(clip).length ? [{ types: Object.keys(clip), getType: async (type) => new Blob([clip[type]], { type }) }] : []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read: () => look(items), readText: () => look(() => clip['text/plain'] ?? ''), writeText: async () => {} } })
})()`
const copied = (p: Page, clip: Record<string, string> | 'refused') => p.evaluate((clip) => (window as unknown as { copied(clip: unknown): void }).copied(clip), clip)
const looks = (p: Page) => p.evaluate(() => (window as unknown as { looks: number }).looks)

const paste = (at: Locator | Page) => at.getByRole('button', { name: 'Paste', exact: true })
/** The Paste of one field. */
const its = (field: Locator) => paste(field.locator('xpath=..'))
const caret = (field: Locator) => field.evaluate((el: HTMLInputElement) => el === document.activeElement && [el.selectionStart, el.selectionEnd])

async function form(size: Size, { touch = true, ios = false, clipboard = CLIPBOARD as string | null } = {}) {
  const p = await f.page(size, {}, { touch, ios })
  if (clipboard) await p.addInitScript(clipboard)
  await f.go(p, `#/c/${channel.id}`)
  const open = p.locator('.message').getByRole('button', { name: 'Enter code' })
  await (touch ? open.tap() : open.click())
  const modal = p.locator('.modal'), field = (name: string) => modal.getByRole('textbox', { name, exact: true })
  await field('Code').waitFor()
  return { p, modal, code: field('Code'), pin: field('Short code'), submit: modal.getByRole('button', { name: 'Submit' }) }
}

for (const [mode, app] of MODES) check(`${mode}: a press fills a bot's field as typing does, and that is what the bot gets`, async () => {
  const { p, modal, code, pin, submit } = await form(TABLET, app)
  // One in each field of one line; the note has several.
  expect(await paste(modal).count()).toBe(2)
  // Of these only the note is words.
  expect(await modal.getByRole('textbox').evaluateAll((all) => all.map((el) => (el as HTMLInputElement).spellcheck))).toEqual([false, false, true])
  await expect.poll(() => caret(code)).toEqual([0, 0])
  await code.evaluate((el) => el.addEventListener('blur', () => { el.dataset['left'] = '' }))
  await copied(p, { 'text/plain': `\n  ${LINK.slice(0, 30)}\r\n${LINK.slice(30)} \n` })
  expect(await submit.isDisabled()).toBe(true)
  await its(code).tap()
  await expect.poll(() => code.inputValue()).toBe(LINK)
  expect(await caret(code)).toEqual([LINK.length, LINK.length])
  // Its end is what he sees of it, as after typing.
  expect(await code.evaluate((el) => el.scrollLeft > 0 && el.scrollWidth - el.clientWidth - el.scrollLeft < 3)).toBe(true)
  // The keyboard goes down with the focus: it never left.
  expect(await code.getAttribute('data-left')).toBeNull()
  expect(await submit.isEnabled()).toBe(true)
  expect(await paste(modal).count()).toBe(1)

  await code.fill('')
  await expect.poll(() => its(code).count()).toBe(1)
  await p.keyboard.type('a')
  await expect.poll(() => its(code).count()).toBe(0)
  await p.keyboard.press('Backspace')
  await its(code).tap()
  await expect.poll(() => code.inputValue()).toBe(LINK)

  await copied(p, { 'text/plain': '123456789012' })
  await its(pin).tap()
  await expect.poll(() => pin.inputValue()).toBe('12345678')
  expect(await caret(pin)).toEqual([8, 8])
  const before = sent.length
  await submit.tap()
  await expect.poll(() => sent.length).toBe(before + 1)
  expect(sent.at(-1)).toEqual({ code: LINK, pin: '12345678' })
  await p.context().close()
}, 90_000)

check('refused, nothing happens; with no words on the clipboard it says so and leaves the field alone', async () => {
  const { p, code } = await form('phone')
  const said = p.locator('.copy-notice, .snackbar')
  await copied(p, 'refused')
  await its(code).tap()
  await expect.poll(() => looks(p)).toBe(1)
  await p.waitForTimeout(300)
  expect([await code.inputValue(), await said.count(), await its(code).count()]).toEqual(['', 0, 1])
  for (const clip of [{}, { 'image/png': 'a picture' }, { 'text/plain': ' \n' }] as Array<Record<string, string>>) {
    await copied(p, clip)
    await its(code).tap()
    await p.getByRole('status').filter({ hasText: /^Nothing to paste$/ }).waitFor()
    // No tick: nothing was done.
    expect([await said.count(), await said.locator('svg').count(), await code.inputValue()]).toEqual([1, 0, ''])
    await said.tap()
    await said.waitFor({ state: 'detached' })
  }
  await p.context().close()
}, 90_000)

// Chromium has no address on its clipboard and is asked for its words alone.
test.skipIf(!behaviour || engine === 'chromium')('a link from a share sheet is an address and no words, and goes in all the same', async () => {
  const { p, code } = await form(TABLET, { ios: true })
  await copied(p, { 'text/uri-list': LINK })
  await its(code).tap()
  await expect.poll(() => code.inputValue()).toBe(LINK)
  expect(await looks(p)).toBe(1)
  await p.context().close()
}, 90_000)

// WebKit asks with the system's own Paste, which no test can press.
test.skipIf(!behaviour || engine === 'webkit')('what was really copied', async () => {
  const { p, code } = await form(TABLET, { clipboard: null })
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: f.origin })
  await p.evaluate((text) => navigator.clipboard.writeText(text), LINK)
  await its(code).tap()
  await expect.poll(() => code.inputValue()).toBe(LINK)
  await p.context().close()
}, 90_000)

/** Where the form, its fields and buttons are, and where a field's words start. */
const laid = (modal: Locator) => modal.evaluate((modal) => [modal, ...modal.querySelectorAll('input, textarea, .field-label, .modal-footer button')].map((el) => {
  const r = el.getBoundingClientRect()
  return [el.tagName, r.x, r.y, r.width, r.height, getComputedStyle(el).paddingLeft].join(' ')
}))

for (const [name, size] of [['tablet', TABLET], ['phone', 'phone']] as const) check(`${name}: nothing moves as it comes and goes, and the end of the field is the finger's`, async () => {
  const { p, modal, code, pin } = await form(size)
  await p.waitForTimeout(500)
  const empty = await laid(modal)
  expect(await its(code).evaluate((key) => {
    const r = key.closest('.paste-field')!.querySelector('input')!.getBoundingClientRect(), x = r.right - 20, y = r.y + r.height / 2
    return [[r.right - 1, y], [r.right - 40, y], [x, r.y + 1], [x, r.bottom - 1]].map(([x, y]) => key.contains(document.elementFromPoint(x!, y!)))
  })).toEqual([true, true, true, true])
  await code.fill('a')
  await pin.fill('a')
  await expect.poll(() => paste(modal).count()).toBe(0)
  expect(await laid(modal)).toEqual(empty)
  await p.context().close()

  // A page that may not read the clipboard at all.
  const bare = await form(size, { clipboard: `Object.defineProperty(navigator, 'clipboard', { value: undefined })` })
  await bare.p.waitForTimeout(500)
  expect(await paste(bare.modal).count()).toBe(0)
  expect(await laid(bare.modal)).toEqual(empty)
  await bare.p.context().close()
}, 90_000)

check('a computer has none, nor any room for it', async () => {
  const { p, modal, code } = await form('desktop', { touch: false })
  expect(await paste(modal).count()).toBe(0)
  const [left, right] = await code.evaluate((el) => [getComputedStyle(el).paddingLeft, getComputedStyle(el).paddingRight])
  expect(right).toBe(left)
  await p.context().close()
}, 90_000)

check('the keys an agent asks for: several lines go each to its row, as by hand, and with its text a field has the eye', async () => {
  const names = ['RENDER_API_KEY', 'RENDER_SERVICE_ID', 'RENDER_REGION']
  const thread = await f.demo.kimaki.threads.create({ name: 'Put the shop online' })
  const asked = await fetch(`${f.origin}/hub/secret-asks`, { method: 'POST', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ thread: thread.id, names, for: 'to put the shop online', new: true }) })
  expect(asked.status).toBe(200)
  const p = await f.page(TABLET, {}, { touch: true, ios: true })
  await p.addInitScript(CLIPBOARD)
  await f.go(p, `#/c/${thread.id}`)
  const card = p.locator('.secret-ask'), key = (at: number) => card.getByLabel(`Key for ${names[at]}`)
  await card.waitFor()
  const eyes = card.getByRole('button', { name: 'Show' })
  expect([await paste(card).count(), await eyes.count()]).toEqual([3, 0])
  await copied(p, { 'text/plain': '# from the site\nexport RENDER_API_KEY="sample-key"\nRENDER_SERVICE_ID=sample-service\n' })
  await its(key(2)).tap()
  await expect.poll(() => key(0).inputValue()).toBe('sample-key')
  expect([await key(1).inputValue(), await key(2).inputValue()]).toEqual(['sample-service', ''])
  expect([await paste(card).count(), await eyes.count()]).toEqual([1, 2])
  await copied(p, { 'text/plain': 'sample-region\n' })
  await its(key(2)).tap()
  await expect.poll(() => key(2).inputValue()).toBe('sample-region')
  await card.getByRole('button', { name: 'Save' }).tap()
  await card.getByText('3 keys saved').waitFor()
  await p.context().close()
}, 90_000)

check('a secret in Settings has it for the value, not for the name', async () => {
  const p = await f.page('phone', {}, { touch: true })
  await p.addInitScript(CLIPBOARD)
  await f.go(p, '#/settings/secrets')
  await p.getByRole('button', { name: 'Add a secret' }).tap()
  const value = p.getByLabel('Value', { exact: true })
  await value.waitFor()
  expect([await paste(p).count(), await its(value).count()]).toEqual([1, 1])
  await copied(p, { 'text/plain': 'sample-value\n' })
  await its(value).tap()
  await expect.poll(() => value.inputValue()).toBe('sample-value')
  await p.context().close()
}, 90_000)

check('the first screen: a code goes in as the field writes it, a whole link as it is', async () => {
  const c = await f.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  await iosApp(c, f.origin, 'phone')
  await c.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.97', platform: 'ios', paired: false, signedOut: false, origin: null, device: null, pendingLink: null, features: ['scan', 'pair-code', 'pair-advanced'] } }))
  await c.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  await c.addInitScript(CLIPBOARD)
  const p = await c.newPage()
  await visit(p, `${f.origin}/`)
  await p.getByRole('button', { name: 'Enter code' }).tap()
  const code = p.locator('#pairing-code')
  await its(code).tap()
  await p.getByRole('status').filter({ hasText: /^Nothing to paste$/ }).waitFor()
  // A whole one would go by itself.
  await copied(p, { 'text/plain': 'abc-12\n' })
  await its(code).tap()
  await expect.poll(() => code.inputValue()).toBe('ABC 12')
  expect(await caret(code)).toEqual([6, 6])
  await code.fill('')
  await copied(p, { 'text/plain': 'vocorum://pair?c=ABC123\n' })
  await its(code).tap()
  await expect.poll(() => code.inputValue()).toBe('vocorum://pair?c=ABC123')

  // Every detail by hand: the code, the address and the fingerprint, not the ports nor the device's name.
  await p.getByRole('button', { name: 'Back', exact: true }).tap()
  await p.getByRole('button', { name: 'Advanced setup' }).tap()
  await p.locator('#adv-code').fill('')
  await expect.poll(() => paste(p).count()).toBe(3)
  for (const id of ['adv-code', 'adv-hub', 'adv-fp']) expect(await its(p.locator(`#${id}`)).count(), id).toBe(1)
  await c.close()
}, 90_000)
