// Typing goes on after a picked command, as in Discord (web/src/SlashCommand.tsx, command-text.ts): picked from the list it
// waits in the box, words typed after it are in its option from the first letter on, those with no option to go to are in
// the box when it has run, and none is lost. Its name is bold and white, and the caret stands where the letters end.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const GARDEN = { name: 'garden-notes', description: 'Notes on the beds', options: [{ type: 3, name: 'arguments', description: 'What to note' }] }
const TIDY = { name: 'tidy-shed', description: 'Tidy the shed' }
const LEVEL = {
  name: 'pick-level',
  description: 'How long it may think',
  options: [
    { type: 3, name: 'level', description: 'How much', choices: ['Low', 'Medium', 'High'].map((name) => ({ name, value: name.toLowerCase() })) },
    { type: 3, name: 'scope', description: 'Where', choices: [{ name: 'This thread', value: 'thread' }, { name: 'Everywhere', value: 'all' }] },
  ],
}
const PLOT = {
  name: 'book-plot',
  description: 'Book a plot',
  options: [
    { type: 3, name: 'plot', description: 'Which one', required: true },
    { type: 11, name: 'sketch', description: 'A drawing of it' },
    { type: 4, name: 'days', description: 'For how long' },
    { type: 3, name: 'note', description: 'Anything else' },
  ],
}

let f: Fold
let ran: Array<{ name: string; options: Record<string, unknown> }> = []
// The bot answers when this is done.
let answer = Promise.resolve()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const command of [GARDEN, TIDY, LEVEL, PLOT]) await f.demo.bot.application!.commands.create(command, f.hub.options.config.guildId)
  f.demo.bot.removeAllListeners('interactionCreate')
  f.demo.bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    ran.push({ name: i.commandName, options: Object.fromEntries(i.options.data.map((o) => [o.name, o.value])) })
    await answer
    await i.reply(`Done: /${i.commandName}`)
  })
}, 180_000)
beforeEach(() => { ran = []; answer = Promise.resolve() })
afterAll(async () => { if (f) await f.stop() })

const DEVICES = [
  ['computer', { width: 1280, height: 800 }, {}],
  ['phone', { width: 440, height: 956 }, { touch: true, ios: true }],
] as const
type Device = (typeof DEVICES)[number]
async function chat([, size, options]: Device, storage: Record<string, string> = {}, scale = 1) {
  const p = await f.page(size, { theme: 'dark', ...storage }, { ...options, scale })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await box(p).waitFor()
  return p
}
const box = (p: Page) => p.locator('.composer textarea').first()
const head = (p: Page) => p.locator('.slash-head')
const plain = (text: string | null) => text?.replace(/\s+/g, ' ')
const words = async (p: Page) => plain(await box(p).inputValue())
const chips = async (p: Page) => (await p.locator('.slash-ink').allTextContents()).map(plain)
const caret = (p: Page) => box(p).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd].map((at) => at - el.value.length))
const choices = (p: Page) => p.locator('.slash-choices .slash-item .slash-name').allTextContents()
async function pick(p: Page, name: string) {
  await box(p).fill(`/${name}`)
  await p.locator('.slash-item.command').first().click()
  await head(p).waitFor({ timeout: 5000 })
}
const send = async ([device]: Device, p: Page) => device === 'phone' ? p.getByRole('button', { name: 'Run command' }).tap() : p.keyboard.press('Enter')

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: picked from the list, a command with nothing to fill in waits in the box, and runs when sent`, async () => {
  const p = await chat(device)
  try {
    for (const by of ['a click', 'a key']) {
      await box(p).fill('/tidy')
      await p.locator('.slash-item.command').first().waitFor()
      if (by === 'a key') await p.keyboard.press('Tab')
      else await p.locator('.slash-item.command').first().click()
      await head(p).waitFor({ timeout: 5000 })
      expect([await words(p), ran], `by ${by}`).toEqual(['/tidy-shed ', []])
      await send(device, p)
      await expect.poll(() => ran).toEqual([{ name: 'tidy-shed', options: {} }])
      await head(p).waitFor({ state: 'detached' })
      expect(await box(p).inputValue()).toBe('')
      ran = []
    }
  } finally { await p.context().close() }
}, 60_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: words typed after a command are in its option from the first letter on, and reach the bot`, async () => {
  const p = await chat(device)
  try {
    await pick(p, 'garden-notes')
    await p.keyboard.type('w')
    await expect.poll(() => chips(p)).toEqual(['arguments: w'])
    expect(await caret(p), 'behind what he typed').toEqual([0, 0])
    await p.keyboard.type('ater the roses --twice, 3 beds')
    await expect.poll(() => chips(p)).toEqual(['arguments: water the roses --twice, 3 beds'])
    await send(device, p)
    await expect.poll(() => ran).toEqual([{ name: 'garden-notes', options: { arguments: 'water the roses --twice, 3 beds' } }])
    await head(p).waitFor({ state: 'detached' })
    expect(await box(p).inputValue()).toBe('')

    // Put in whole, as an input method does.
    await pick(p, 'garden-notes')
    await p.keyboard.insertText('water')
    await expect.poll(() => chips(p)).toEqual(['arguments: water'])
    await p.keyboard.insertText(' it')
    await expect.poll(() => chips(p)).toEqual(['arguments: water it'])
    await send(device, p)
    await expect.poll(() => ran.at(-1)).toEqual({ name: 'garden-notes', options: { arguments: 'water it' } })
    await head(p).waitFor({ state: 'detached' })

    // The required one first, a number ends with its space, a file takes no words.
    await pick(p, 'book-plot')
    await p.keyboard.type('by the pond')
    await expect.poll(() => chips(p)).toEqual(['plot: by the pond'])
    await send(device, p)
    await expect.poll(() => ran.at(-1)).toEqual({ name: 'book-plot', options: { plot: 'by the pond' } })
    await head(p).waitFor({ state: 'detached' })
    await pick(p, 'book-plot')
    await p.keyboard.type('A7 days: 12 mind the beans')
    await expect.poll(() => chips(p)).toEqual(['plot: A7', 'days: 12', 'note: mind the beans'])
    await send(device, p)
    await expect.poll(() => ran.at(-1)).toEqual({ name: 'book-plot', options: { plot: 'A7', days: 12, note: 'mind the beans' } })

    // Pasted, and with its option's own name before it.
    await head(p).waitFor({ state: 'detached' })
    await pick(p, 'garden-notes')
    await p.keyboard.type('arguments: x')
    await expect.poll(() => chips(p)).toEqual(['arguments: x'])
  } finally { await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: the choices of an option open at its first letter, and an option's own name can still be typed`, async () => {
  const p = await chat(device)
  try {
    await pick(p, 'pick-level')
    await p.keyboard.type('med')
    await expect.poll(() => choices(p)).toEqual(['Medium'])
    expect(await chips(p)).toEqual(['level: med'])
    await p.locator('.slash-choices .slash-item').first().click()
    await expect.poll(() => chips(p)).toEqual(['level: Medium'])
    // The one left: the next words are its.
    await p.keyboard.type('eve')
    await expect.poll(() => chips(p)).toEqual(['level: Medium', 'scope: eve'])
    await expect.poll(() => choices(p)).toEqual(['Everywhere'])
    await p.locator('.slash-choices .slash-item').first().click()
    await send(device, p)
    await expect.poll(() => ran).toEqual([{ name: 'pick-level', options: { level: 'medium', scope: 'all' } }])
    await head(p).waitFor({ state: 'detached' })

    // Two left: the beginning of a name waits, and with its colon it is that option.
    await pick(p, 'pick-level')
    await p.keyboard.type('sc')
    await expect.poll(() => words(p)).toBe('/pick-level sc')
    expect(await chips(p)).toEqual([])
    await p.keyboard.type('ope: th')
    await expect.poll(() => chips(p)).toEqual(['scope: th'])
    await expect.poll(() => choices(p)).toEqual(['This thread'])
  } finally { await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: words with no option to go to are in the box when the command has run, also those typed meanwhile`, async () => {
  const p = await chat(device)
  let done = () => {}
  try {
    await pick(p, 'tidy-shed')
    await p.keyboard.type('and then the')
    expect(await chips(p)).toEqual([])
    answer = new Promise((resolve) => { done = resolve })
    await send(device, p)
    await expect.poll(() => ran).toEqual([{ name: 'tidy-shed', options: {} }])
    await box(p).press('End')
    await p.keyboard.type(' roses')
    done()
    await head(p).waitFor({ state: 'detached' })
    await expect.poll(() => box(p).inputValue()).toBe('and then the roses')
    expect(await caret(p)).toEqual([0, 0])
    await p.keyboard.type(' too')
    expect(await box(p).inputValue()).toBe('and then the roses too')
    expect(ran.length, 'it ran once').toBe(1)

    // In another chat as the answer comes, they are this one's draft.
    await pick(p, 'tidy-shed')
    await p.keyboard.type('water it')
    answer = new Promise((resolve) => { done = resolve })
    await send(device, p)
    await expect.poll(() => ran.length).toBe(2)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await expect.poll(() => box(p).inputValue()).toBe('')
    done()
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => box(p).inputValue()).toBe('water it')
  } finally { done(); await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: typed whole, without the list, it is the command from the space on, never a message`, async () => {
  const p = await chat(device)
  try {
    const posted: string[] = []
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/messages')) posted.push(r.postData() ?? '') })
    await box(p).click()
    await p.keyboard.type('/garden-notes')
    expect(await head(p).count()).toBe(0)
    await p.keyboard.type(' ')
    await head(p).waitFor()
    expect([await words(p), await caret(p)]).toEqual(['/garden-notes ', [0, 0]])
    await p.keyboard.type('water the roses')
    await expect.poll(() => chips(p)).toEqual(['arguments: water the roses'])
    await send(device, p)
    await expect.poll(() => ran).toEqual([{ name: 'garden-notes', options: { arguments: 'water the roses' } }])
    await head(p).waitFor({ state: 'detached' })
    // What it wants first is asked for, as after a pick.
    await p.keyboard.type('/book-plot ')
    await expect.poll(() => chips(p)).toEqual(['plot: '])
    await p.keyboard.type('by the pond')
    await send(device, p)
    await expect.poll(() => ran.at(-1)).toEqual({ name: 'book-plot', options: { plot: 'by the pond' } })
    await head(p).waitFor({ state: 'detached' })
    // Its name written before words that are there, and a line that comes in as a whole.
    await p.keyboard.type('sweep it')
    await box(p).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0))
    await p.keyboard.type('/garden-notes ')
    await expect.poll(() => chips(p)).toEqual(['arguments: sweep it'])
    await p.keyboard.type('Please ')
    await expect.poll(() => chips(p)).toEqual(['arguments: Please sweep it'])
    await box(p).fill('')
    await head(p).waitFor({ state: 'detached' })
    await p.keyboard.insertText('/pick-level level: High scope: Everywhere')
    await expect.poll(() => chips(p)).toEqual(['level: High', 'scope: Everywhere'])
    await send(device, p)
    await expect.poll(() => ran.at(-1)).toEqual({ name: 'pick-level', options: { level: 'high', scope: 'all' } })
    await head(p).waitFor({ state: 'detached' })
    // A name no command has, and one behind other words, are words.
    for (const line of ['/garden-note water', 'see /garden-notes water']) {
      await p.keyboard.type(line)
      expect([await words(p), await head(p).count()]).toEqual([line, 0])
      await box(p).fill('')
    }
    if (device[0] === 'computer') {
      // Undo after a run gives its line back as words, and Enter puts the command there again.
      await p.keyboard.type('/garden-notes one more')
      await p.keyboard.press('Enter')
      await head(p).waitFor({ state: 'detached' })
      await p.keyboard.press('Control+z')
      await expect.poll(() => words(p)).toMatch(/^\/garden-notes arguments: one more ?$/)
      const before = ran.length
      await p.keyboard.press('Enter')
      await expect.poll(() => chips(p)).toEqual(['arguments: one more'])
      expect(ran.length).toBe(before)
      await p.keyboard.press('Enter')
      await expect.poll(() => ran.length).toBe(before + 1)
      expect(ran.at(-1)).toEqual({ name: 'garden-notes', options: { arguments: 'one more' } })
    }
    expect(posted).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: what is typed while a command runs is the next draft, never a longer value`, async () => {
  const p = await chat(device)
  let done = () => {}
  try {
    for (const [at, back, how] of [['the end of its value', 0, 'keys'], ['the middle of it', 4, 'keys'], ['its end', 0, 'an input method']] as const) {
      await pick(p, 'garden-notes')
      await p.keyboard.type('water the roses')
      await expect.poll(() => chips(p)).toEqual(['arguments: water the roses'])
      for (let i = 0; i < back; i++) await p.keyboard.press('ArrowLeft')
      const strip = await head(p).innerText()
      answer = new Promise((resolve) => { done = resolve })
      await send(device, p)
      await expect.poll(() => ran).toEqual([{ name: 'garden-notes', options: { arguments: 'water the roses' } }])
      if (how === 'keys') await p.keyboard.type('and the beds')
      else await p.keyboard.insertText('and the beds')
      expect([await chips(p), await head(p).innerText()], `sent with the caret at ${at}`).toEqual([['arguments: water the roses'], strip])
      done()
      await head(p).waitFor({ state: 'detached' })
      expect([await box(p).inputValue(), await caret(p)], `typed after ${at}, by ${how}`).toEqual(['and the beds', [0, 0]])
      expect(ran.length, 'it ran once').toBe(1)
      await box(p).fill('')
      ran = []
    }
  } finally { done(); await p.context().close() }
}, 60_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: with no answer yet it is the same run for as long as the bot gets the same, whatever is typed after it`, async () => {
  const p = await chat(device)
  try {
    const sent: Array<{ attempt: string; options: unknown[] }> = []
    await p.route('**/client/commands', async (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      sent.push(r.request().postDataJSON())
      await r.fulfill({ json: { acknowledged: false } })
    })
    const again = async (times: number) => {
      await send(device, p)
      await expect.poll(() => sent.length).toBe(times)
      await p.getByText('No answer yet from /book-plot.').waitFor()
    }
    await pick(p, 'book-plot')
    await p.keyboard.type('by the pond')
    await again(1)
    expect(sent[0]!.options).toEqual([{ name: 'plot', type: 3, value: 'by the pond' }])
    // The next words are for no option of it, though three are empty.
    await p.keyboard.type('and the shed')
    expect(await chips(p)).toEqual(['plot: by the pond'])
    await again(2)
    // Nor does an empty one change what the bot gets.
    await p.locator('.slash-pill', { hasText: 'note' }).click()
    await expect.poll(() => chips(p)).toEqual(['plot: by the pond', 'note: '])
    await again(3)
    expect(sent.slice(1)).toEqual([sent[0], sent[0]])
    expect(await words(p)).toContain('and the shed')
    // What he writes in it does.
    await p.locator('.slash-pill', { hasText: 'note' }).click()
    await p.keyboard.type('quiet')
    await expect.poll(() => chips(p)).toEqual(['plot: by the pond', 'note: quiet'])
    await again(4)
    expect(sent[3]!.options).toEqual([{ name: 'plot', type: 3, value: 'by the pond' }, { name: 'note', type: 3, value: 'quiet' }])
    expect(sent[3]!.attempt).not.toBe(sent[0]!.attempt)
  } finally { await p.context().close() }
}, 60_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: an answer takes the word about an older run with it, and nothing of that shows for a moment`, async () => {
  const p = await chat(device)
  let done = () => {}
  try {
    const note = p.locator('.composer-box :is(.command-unanswered, .command-working)')
    // Every state the box is in once the command has left it.
    const watch = () => p.evaluate(() => {
      const box = document.querySelector('.composer-box')!, seen: string[] = []
      new MutationObserver(() => {
        const note = box.querySelector<HTMLElement>('.command-unanswered, .command-working')
        if (note && !box.querySelector('.slash-head')) seen.push(note.innerText)
      }).observe(box, { childList: true, subtree: true })
      ;(window as unknown as { seen: string[] }).seen = seen
    })
    const seen = () => p.evaluate(() => (window as unknown as { seen: string[] }).seen)
    const unanswered = async (what: string) => {
      answer = new Promise((resolve) => { done = resolve })
      await pick(p, 'garden-notes')
      await p.keyboard.type(what)
      await send(device, p)
      await p.getByText('No answer yet from /garden-notes.').waitFor({ timeout: 15_000 })
    }
    // The bot answers after all, with the command still in the box.
    await unanswered('water')
    await watch()
    done()
    await head(p).waitFor({ state: 'detached' })
    await expect.poll(() => note.count()).toBe(0)
    expect(await seen(), 'a late answer').toEqual([])
    // It is run again with other words, which it answers.
    await unanswered('weed')
    await box(p).fill('')
    await note.waitFor()
    answer = Promise.resolve()
    await pick(p, 'garden-notes')
    await p.keyboard.type('sweep')
    await watch()
    await send(device, p)
    await head(p).waitFor({ state: 'detached' })
    await expect.poll(() => note.count()).toBe(0)
    expect(await seen(), 'a later run').toEqual([])
    expect(ran.map((r) => r.options['arguments'])).toEqual(['water', 'weed', 'sweep'])
  } finally { done(); await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('computer: Undo gives back what stood before a word went into its option, and Backspace takes a chip, then the command', async () => {
  const p = await chat(DEVICES[0])
  try {
    await pick(p, 'garden-notes')
    await p.keyboard.type('w')
    await expect.poll(() => chips(p)).toEqual(['arguments: w'])
    await p.keyboard.press('Control+z')
    await expect.poll(() => box(p).inputValue()).toBe('/garden-notes ')
    expect(await caret(p)).toEqual([0, 0])
    await p.keyboard.type('water')
    await expect.poll(() => chips(p)).toEqual(['arguments: water'])
    for (let i = 0; i < 5; i++) await p.keyboard.press('Backspace')
    await expect.poll(() => chips(p)).toEqual(['arguments: '])
    await p.keyboard.press('Backspace')
    await expect.poll(() => box(p).inputValue()).toBe('/garden-notes ')
    expect(await head(p).count()).toBe(1)
    await p.keyboard.press('Backspace')
    await head(p).waitFor({ state: 'detached' })
    expect(await box(p).inputValue()).toBe('')

    // Out of the last chip and back in it, by one key each.
    await pick(p, 'garden-notes')
    await p.keyboard.type('water')
    await p.keyboard.press('ArrowRight')
    await p.keyboard.type('later')
    await expect.poll(() => words(p)).toBe('/garden-notes arguments: water later')
    expect(await chips(p)).toEqual(['arguments: water'])
    for (let i = 0; i < 6; i++) await p.keyboard.press('Backspace')
    await p.keyboard.type('ed')
    await expect.poll(() => chips(p)).toEqual(['arguments: watered'])
    // The command taken away leaves the words that were in no option.
    await p.keyboard.press('ArrowRight')
    await p.keyboard.type('and the rest')
    await p.keyboard.press('Escape')
    await head(p).waitFor({ state: 'detached' })
    expect([await box(p).inputValue(), await caret(p)]).toEqual(['and the rest', [0, 0]])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: the room round a chip stays in the box: copied, cut and scheduled, a command is the words he typed', async () => {
  const p = await chat(DEVICES[0])
  try {
    // What the box puts on the clipboard.
    await p.evaluate(() => document.addEventListener('copy', (e) => { document.body.dataset['copied'] = e.clipboardData!.getData('text/plain') }))
    await p.evaluate(() => document.addEventListener('cut', (e) => { document.body.dataset['copied'] = e.clipboardData!.getData('text/plain') }))
    const copied = () => p.evaluate(() => document.body.dataset['copied'])
    await pick(p, 'garden-notes')
    await p.keyboard.type('water the roses')
    await p.keyboard.press('Control+a')
    await p.keyboard.press('Control+c')
    await expect.poll(copied).toBe('/garden-notes arguments: water the roses')
    await box(p).evaluate((el: HTMLTextAreaElement) => { const at = el.value.indexOf('arguments'); el.setSelectionRange(at, el.value.length) })
    await p.keyboard.press('Control+x')
    await expect.poll(copied).toBe('arguments: water the roses')
    await expect.poll(() => words(p)).toBe('/garden-notes ')
    expect(await head(p).count()).toBe(1)
    await p.keyboard.press('Control+v')
    await expect.poll(() => chips(p)).toEqual(['arguments: water the roses'])
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    const asked = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/client/schedules'))
    await p.getByRole('menuitem', { name: /In 1 Hour/ }).click()
    expect((await asked).postDataJSON()).toMatchObject({ content: '/garden-notes arguments: water the roses' })
  } finally { await p.context().close() }
}, 60_000)

// The box as drawn, at two pixels to one: where the caret is, and the colours along a line of it.
async function drawn(p: Page, at = 0) {
  const clip = await box(p).evaluate((el) => {
    el.style.caretColor = 'rgb(255, 0, 255)'
    const r = el.closest('.composer')!.getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  })
  const png = (await p.screenshot({ clip, caret: 'initial' })).toString('base64')
  return p.evaluate(async ({ png, clip, at }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]))
    const c = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!
    c.drawImage(image, 0, 0)
    const { data } = c.getImageData(0, 0, image.width, image.height), scale = image.width / clip.width
    const colour = (x: number, y: number) => [...data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)]
    const caret: Array<{ x: number; y: number }> = []
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const [r, g, b] = colour(x, y)
      if (r! > 215 && g! < 40 && b! > 215) caret.push({ x: clip.x + x / scale, y: clip.y + y / scale })
    }
    const y = Math.max(0, Math.round((at - clip.y) * scale))
    return { caret: caret.length ? { x: Math.min(...caret.map((c) => c.x)), y: caret[Math.floor(caret.length / 2)]!.y } : null, line: Array.from({ length: image.width }, (_, x) => ({ x: clip.x + x / scale, colour: colour(x, y) })) }
  }, { png, clip, at })
}
// It blinks: seen right after a key.
async function drawnCaret(p: Page) {
  for (let i = 0; i < 12; i++) {
    await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('ArrowRight')
    const { caret } = await drawn(p)
    if (caret) return caret
  }
  throw new Error('No caret drawn')
}
// The letter before `end` in the layer under the box, and where the box itself sets it: as the last of a text cut there,
// where Safari's engine gives its exact place.
const letter = (p: Page, end: number) => p.locator('.slash-backdrop > div').evaluate((el, end) => {
  const at = (root: Element) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange()
    let left = end, n = walk.nextNode()
    while (n && n.textContent!.length < left) { left -= n.textContent!.length; n = walk.nextNode() }
    range.setStart(n!, left - 1); range.setEnd(n!, left)
    const r = range.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }
  const bare = el.cloneNode(false) as HTMLElement
  bare.textContent = el.textContent!.slice(0, end)
  const drawn = at(el)
  el.replaceWith(bare)
  const own = at(bare)
  bare.replaceWith(el)
  return { drawn, own }
}, end)
const LONG = 'water the roses beside the pond, then the tulips, and write down how much each bed had. '.repeat(3).trim()

for (const device of DEVICES) for (const size of [12, 16, 24]) test.skipIf(!behaviour)(`${device[0]}: the name is bold and white, and the caret stands where it ends and where a value ends (text of ${size})`, async () => {
  const p = await chat(device, {}, 2)
  try {
    await p.evaluate((size) => document.documentElement.style.setProperty('--fs-body', `${size}px`), size)
    const caretAfter = async (text: string, what: string) => {
      const caret = await drawnCaret(p), { drawn, own } = await letter(p, text.length)
      expect.soft(Math.max(Math.abs(drawn.right - own.right), Math.abs(drawn.top - own.top)), `${what}: its letters end where the box's own do`).toBeLessThanOrEqual(0.5)
      // Each engine draws its caret on a whole pixel beside that.
      expect.soft(Math.abs(caret.x - drawn.right), `${what}: the caret at ${caret.x}, the letters to ${drawn.right}`).toBeLessThan(1)
      expect.soft(caret.y > drawn.top && caret.y < drawn.bottom, `${what}: on its line`).toBe(true)
    }
    const height = () => box(p).evaluate((el) => el.clientHeight)
    await pick(p, 'tidy-shed')
    expect(await box(p).evaluate((el) => getComputedStyle(el).fontSize)).toBe(`${size}px`)
    const strong = await p.evaluate(() => { const probe = document.createElement('i'); probe.style.color = 'var(--text-strong)'; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c })
    expect(await p.locator('.slash-backdrop span').first().evaluate((el) => { const s = getComputedStyle(el); return [el.textContent, s.color, Number(s.fontWeight) >= 600 || Number.parseFloat(s.webkitTextStrokeWidth) > 0] })).toEqual(['/tidy-shed', strong, true])
    await p.keyboard.press('ArrowLeft')
    await caretAfter('/tidy-shed', 'the name')
    await box(p).fill('')
    await pick(p, 'garden-notes')
    await p.keyboard.type('beans')
    await caretAfter(await box(p).inputValue(), 'a value')
    const one = await height()
    await p.keyboard.type(`, ${LONG}`)
    await expect.poll(height).toBeGreaterThan(one + 30)
    await caretAfter(await box(p).inputValue(), 'a value of several lines')
  } finally { await p.context().close() }
}, 90_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: a chip has Discord's room before it, in it and after it`, async () => {
  const p = await chat(device, {}, 2)
  try {
    await pick(p, 'garden-notes')
    await box(p).fill('')
    await pick(p, 'book-plot')
    await p.keyboard.type('A7 days: 12 ')
    await expect.poll(() => chips(p)).toEqual(['plot: A7', 'days: 12'])
    const text = await box(p).inputValue()
    const [name, plot, colon, a, seven] = await Promise.all(['/book-plot', 'plot', 'plot:', 'A', 'A7'].map(async (w) => (await letter(p, w[0] === '/' ? w.length : text.indexOf(w, 10) + w.length)).drawn))
    // Over the letters, under the chip's edge.
    const { line } = await drawn(p, await p.locator('.slash-ink').first().evaluate((el) => el.getBoundingClientRect().top) + 2)
    const like = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 4)
    const find = (from: number, is: (i: number) => boolean) => line.find((c, i) => c.x > from && is(i))!.x
    const ground = line.find((c) => c.x > name!.right)!.colour, cell = line.find((c) => c.x > a!.left)!.colour
    // Three in a row: no mixed pixel at an edge.
    const outside = (i: number) => [0, 1, 2].every((k) => like(line[i + k]!.colour, ground))
    const start = find(name!.right, (i) => !like(line[i]!.colour, ground)), end = find(seven!.right, outside), first = (await letter(p, text.indexOf('plot', 10) + 1)).drawn.left
    const room = [start - name!.right, first - start, find(plot!.right, (i) => like(line[i]!.colour, cell)) - plot!.right, a!.left - find(colon!.left, (i) => like(line[i]!.colour, cell)), end - seven!.right, find(end, (i) => !like(line[i]!.colour, ground)) - end]
    // A phone's chip has no line round it: that pixel is room there.
    const unlined = device[0] === 'phone' ? 1 : 0, discord = [5 + unlined, 9, 8, 8, 9, 5 + 2 * unlined]
    expect(room.map((v, i) => Math.abs(v - discord[i]!) <= 1.5), room.join(' ')).toEqual(discord.map(() => true))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a chip goes to a new line whole, and is in the box there', async () => {
  const p = await chat(DEVICES[1])
  try {
    await pick(p, 'pick-level')
    for (const [i, key] of ['med', 'eve'].entries()) {
      await p.keyboard.type(key)
      await expect.poll(() => choices(p)).toHaveLength(1)
      await p.locator('.slash-choices .slash-item').tap()
      await expect.poll(() => p.locator('.slash-ink').count()).toBe(i + 1)
    }
    await expect.poll(() => chips(p)).toEqual(['level: Medium', 'scope: Everywhere'])
    const lines = new Set<number>()
    for (let width = 520; width >= 300; width -= 5) {
      await p.setViewportSize({ width, height: 956 })
      const drawn = await p.locator('.slash-ink').evaluateAll((chips) => chips.map((chip) => {
        const r = chip.getBoundingClientRect(), box = chip.closest('.composer')!.getBoundingClientRect(), field = chip.closest('.composer')!.querySelector('textarea')!.getBoundingClientRect()
        return { rows: chip.getClientRects().length, top: r.top, inside: r.left > box.left && r.right < field.right + 1 }
      }))
      expect(drawn.map(({ rows, inside }) => ({ rows, inside })), `${width} wide`).toEqual([{ rows: 1, inside: true }, { rows: 1, inside: true }])
      lines.add(new Set(drawn.map((c) => c.top)).size)
    }
    expect([...lines].sort(), 'on one line and on two').toEqual([1, 2])
  } finally { await p.context().close() }
}, 60_000)

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: nothing is blue but what is code: a flag, a string, a number`, async () => {
  const p = await chat(device)
  try {
    const coloured = () => p.locator('.slash-backdrop [class^="tk-"]').allTextContents()
    for (const line of ['/garden-notes', '/garden-shed water']) {
      await box(p).fill(line)
      await p.locator('.slash-backdrop').waitFor()
      expect(await p.locator('.slash-backdrop').evaluate((el) => [...el.querySelectorAll('span')].map((s) => getComputedStyle(s).color === getComputedStyle(el).color)), 'no command yet, it is plain text').toEqual([true])
    }
    await pick(p, 'garden-notes')
    await p.keyboard.type('water it, don\'t wait for Sam\'s "old roses" --twice, 3 beds')
    await expect.poll(coloured).toEqual(['"old roses"', '--twice', '3'])
  } finally { await p.context().close() }
}, 60_000)
