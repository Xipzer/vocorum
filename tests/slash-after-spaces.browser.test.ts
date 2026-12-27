// Spaces and line ends before the first "/" mean nothing (web/src/command-text.ts `fromSlash`): the list opens, a pick takes
// their place, and a command typed or pasted behind them runs like one without. What a cut or a delete leaves that is only
// spaces goes with it (web/src/message-box.ts), so a box that looks empty is empty, and Undo still gives back what was cut.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const GARDEN = { name: 'garden-notes', description: 'Notes on the beds', options: [{ type: 3, name: 'arguments', description: 'What to note' }] }
const TIDY = { name: 'tidy-shed', description: 'Tidy the shed' }

let f: Fold
let ran: Array<{ name: string; options: Record<string, unknown> }> = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const command of [GARDEN, TIDY]) await f.demo.bot.application!.commands.create(command, f.hub.options.config.guildId)
  f.demo.bot.removeAllListeners('interactionCreate')
  f.demo.bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    ran.push({ name: i.commandName, options: Object.fromEntries(i.options.data.map((o) => [o.name, o.value])) })
    await i.reply(`Done: /${i.commandName}`)
  })
}, 180_000)
beforeEach(() => { ran = [] })
afterAll(async () => { if (f) await f.stop() })

const DEVICES = [
  ['computer', { width: 1280, height: 800 }, {}],
  ['phone', { width: 440, height: 956 }, { touch: true, ios: true }],
] as const
type Device = (typeof DEVICES)[number]
async function chat([, size, options]: Device, name: string) {
  const room = await f.demo.kimaki.threads.create({ name })
  const p = await f.page(size, { theme: 'dark' }, options)
  await f.go(p, `#/c/${room.id}`)
  await box(p).waitFor()
  await box(p).click()
  return { p, room }
}
const box = (p: Page) => p.locator('.composer textarea').first()
const value = (p: Page) => box(p).inputValue()
const plain = async (p: Page) => (await value(p)).replace(/\s+/g, ' ')
const rows = (p: Page) => p.locator('.slash-item.command')
const empty = (p: Page) => box(p).evaluate((el: HTMLTextAreaElement) => [el.value, el.matches(':placeholder-shown')])
const select = (p: Page, start: number, end: number) => box(p).evaluate((el: HTMLTextAreaElement, [a, b]) => el.setSelectionRange(a!, b!), [start, end])
const send = async ([device]: Device, p: Page) => device === 'phone' ? p.getByRole('button', { name: 'Run command' }).tap() : p.keyboard.press('Enter')
const WORDS = 'The words he takes along to a command'

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: a cut that leaves a space leaves an empty box, "/" opens the list, and Undo gives the words back`, async () => {
  const { p } = await chat(device, `Cut on a ${device[0]}`)
  try {
    await p.keyboard.type(`${WORDS} `)
    await select(p, 0, WORDS.length)
    await p.keyboard.press('Control+x')
    await expect.poll(() => empty(p), { message: 'nothing is left, and the placeholder is back' }).toEqual(['', true])
    await p.keyboard.type('/')
    await rows(p).first().waitFor({ timeout: 5000 })
    await p.keyboard.press('Backspace')
    await p.keyboard.type(`${WORDS} `)
    await select(p, 0, WORDS.length)
    await p.keyboard.press('Control+x')
    await expect.poll(() => empty(p)).toEqual(['', true])
    await p.keyboard.press('Control+z')
    await expect.poll(() => value(p), { message: 'one Undo gives back all of it' }).toBe(`${WORDS} `)
    await p.keyboard.press('Control+Shift+z')
    await expect.poll(() => empty(p), { message: 'and Redo takes all of it' }).toEqual(['', true])
  } finally { await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: so does a delete of any kind, and a space typed into an empty box stays`, async () => {
  const { p } = await chat(device, `Delete on a ${device[0]}`)
  try {
    await p.keyboard.press('Space')
    expect(await empty(p), 'his own space stays').toEqual([' ', false])
    await p.keyboard.press('Shift+Enter')
    expect((await empty(p))[0], 'and so does his own line').toBe(' \n')
    for (const [what, words, at, key] of [
      ['a selection', 'pond ', [0, 4], 'Backspace'],
      ['the letter behind the caret', '\nx', [1, 1], 'Delete'],
      ['the last letter', ' \n x ', [4, 4], 'Backspace'],
      ['the last word', '  pond', [6, 6], 'Control+Backspace'],
    ] as const) {
      await box(p).fill('')
      await p.keyboard.insertText(words)
      await select(p, at[0], at[1])
      await p.keyboard.press(key)
      await expect.poll(() => empty(p), { message: what }).toEqual(['', true])
      await p.keyboard.press('Control+z')
      await expect.poll(() => value(p), { message: `${what}, taken back` }).toBe(words)
    }
    await box(p).fill('')
    await p.keyboard.insertText('two words ')
    await select(p, 0, 3)
    await p.keyboard.press('Backspace')
    expect(await value(p), 'words that are left keep their spaces').toBe(' words ')
  } finally { await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: behind spaces and line ends the list opens, and a pick takes their place`, async () => {
  const { p } = await chat(device, `Pick on a ${device[0]}`)
  try {
    for (const lead of [' ', '\n', ' \n\n ']) {
      await box(p).fill('')
      await p.keyboard.insertText(lead)
      await p.keyboard.type('/')
      await rows(p).first().waitFor({ timeout: 5000 })
      await p.keyboard.type('tidy')
      await expect.poll(() => rows(p).count()).toBe(1)
      if (device[0] === 'phone') await rows(p).first().tap()
      else await p.keyboard.press('Enter')
      await p.locator('.slash-head').waitFor({ timeout: 5000 })
      expect(await plain(p)).toBe('/tidy-shed ')
      expect(await box(p).evaluate((el: HTMLTextAreaElement) => el.selectionStart === el.value.length)).toBe(true)
      await p.keyboard.press('Escape')
      await p.locator('.slash-head').waitFor({ state: 'detached' })
    }
    expect(ran).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: typed or pasted behind a space it runs like one without, and is never a message`, async () => {
  const { p, room } = await chat(device, `Run on a ${device[0]}`)
  try {
    const before = (await room.messages.fetch()).filter((m) => m.content.includes('garden-notes')).size
    await p.keyboard.type(' /garden-notes the pond')
    await expect.poll(() => plain(p)).toBe('/garden-notes arguments: the pond')
    await send(device, p)
    await expect.poll(() => ran).toEqual([{ name: 'garden-notes', options: { arguments: 'the pond' } }])
    await expect.poll(() => value(p)).toBe('')
    ran = []
    await box(p).evaluate((el: HTMLTextAreaElement) => {
      const data = new DataTransfer()
      data.setData('text/plain', '\n /garden-notes the shed')
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await expect.poll(() => plain(p)).toBe('/garden-notes arguments: the shed')
    await send(device, p)
    await expect.poll(() => ran).toEqual([{ name: 'garden-notes', options: { arguments: 'the shed' } }])
    expect((await room.messages.fetch()).filter((m) => m.content.includes('garden-notes') && !m.content.startsWith('Done')).size).toBe(before)
  } finally { await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: a draft that begins with a space is the same after another chat`, async () => {
  const { p, room } = await chat(device, `Come back on a ${device[0]}`)
  const other = await f.demo.kimaki.threads.create({ name: `Another on a ${device[0]}` })
  const leave = async () => {
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, other.id)
    await p.getByPlaceholder(`Another on a ${device[0]}`).or(p.locator(`textarea[aria-label*="Another on a ${device[0]}"]`)).first().waitFor()
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, room.id)
    await p.locator(`textarea[aria-label*="Come back on a ${device[0]}"]`).first().waitFor()
    await box(p).click()
  }
  try {
    // One space, as a cut left it in a build before this one.
    await p.keyboard.press('Space')
    await leave()
    await p.keyboard.type('/')
    await rows(p).first().waitFor({ timeout: 5000 })
    await box(p).fill('')
    await p.keyboard.type(' /garden')
    await rows(p).first().waitFor({ timeout: 5000 })
    await leave()
    expect(await value(p)).toBe(' /garden')
    await rows(p).first().waitFor({ timeout: 5000 })
    await p.keyboard.type('-notes the bed')
    await expect.poll(() => plain(p)).toBe('/garden-notes arguments: the bed')
    // Kept as plain words: a command all the same, which goes into the box as one and is never a message.
    await p.evaluate((id) => {
      for (const key of Object.keys(localStorage)) if (key.endsWith(id) && key.startsWith('command:')) localStorage.removeItem(key)
      localStorage.setItem(Object.keys(localStorage).find((key) => key.startsWith('draft:') && key.endsWith(id))!, ' /garden-notes the gate')
    }, room.id)
    await p.reload()
    await expect.poll(() => value(p)).toBe(' /garden-notes the gate')
    if (device[0] === 'phone') await p.getByRole('button', { name: 'Send', exact: true }).tap()
    else { await box(p).click(); await p.keyboard.press('Enter') }
    await expect.poll(() => plain(p)).toBe('/garden-notes arguments: the gate')
    expect(ran).toEqual([])
  } finally { await p.context().close() }
}, 90_000)
