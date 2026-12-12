// A bot command's form on a phone, sized by the screen and not by its longest line: the choices
// stand over the form at its width and never scroll sideways, each choice readable to its end; one
// field a row at the form's width, its placeholder cut with an ellipsis; a Send and a Cancel button
// with their words at the form's foot, and no keyboard hint on a touch screen. With more fields
// than there is room for (the keyboard up), the form scrolls inside itself and Send stays in view,
// where the keyboard makes the window shorter and where it lies over the page (the iPhone app).
// An iPad keeps the fields and the choices inside the form; a computer keeps Discord's line: the
// command, then its fields, then "Enter to run". FOLD_SHOTS takes the form in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { appKeyboard, behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold, type Size } from './fold-kit.ts'

const PROVIDERS = ['Northwind', 'Juniper Cloud', 'Halcyon Compute Exchange', 'Open Relay Collective']
const MODELS = [
  'Northwind · Meridian Opus 4.8',
  'Northwind · Meridian Opus 5',
  'Northwind · Meridian Opus 5 Fast',
  'Northwind · Meridian Opus 5.5 Fast',
  'Northwind · Meridian Sonnet 4.6',
  'Juniper Cloud · Meridian Sonnet 5 Extended Thinking',
  'Juniper Cloud · Meridian Sonnet 5 Extended Thinking Fast',
  'Halcyon Compute Exchange · Meridian Reasoner 4.8 Fast',
  'Halcyon Compute Exchange · Meridian Reasoner 4.8 Extended Thinking Fast',
  'Halcyon Compute Exchange · halcyon/meridian-reasoner-4.8-extended-thinking-preview',
  'Open Relay Collective · Meridian Opus 5.5 Fast (preview, long context)',
  'Open Relay Collective · Meridian Sonnet 4.6 Fast',
]
// Shaped like an agent's model command: three options, none required, with long descriptions.
const SET_MODEL = {
  name: 'set-model',
  description: 'Set the model for this session',
  options: [
    { type: 3, name: 'model', description: 'Model (default: the one in use); with a provider prefix', choices: MODELS.map((name, i) => ({ name, value: `model-${i}` })) },
    { type: 3, name: 'variant', description: 'Thinking level, or none', choices: ['None', 'Low', 'Medium', 'High'].map((name) => ({ name, value: name.toLowerCase() })) },
    { type: 3, name: 'scope', description: 'Where it applies (default: this session)', choices: [{ name: 'This session', value: 'session' }, { name: 'This channel', value: 'channel' }, { name: 'Everywhere', value: 'global' }] },
  ],
}
// One of each kind of field: text, a person, a channel, a number, yes or no, a file.
const FILE_REPORT = {
  name: 'file-report',
  description: 'File a report',
  options: [
    { type: 3, name: 'title', description: 'A short title for the report, as it shows in the list', required: true },
    { type: 6, name: 'owner', description: 'Who the report is for', required: true },
    { type: 7, name: 'channel', description: 'Where the report is posted (default: here)' },
    { type: 4, name: 'days', description: 'How many days back the report looks' },
    { type: 5, name: 'private', description: 'Only you see the reply' },
    { type: 11, name: 'attachment', description: 'A file to send along with the report' },
  ],
}
const ROLL_OUT = {
  name: 'roll-out',
  description: 'Roll a build out',
  options: [
    { type: 1, name: 'preview', description: 'To the preview site', options: [{ type: 3, name: 'branch', description: 'The branch to build (default: the one checked out)' }, { type: 3, name: 'note', description: 'A note for the log' }] },
    { type: 1, name: 'production', description: 'To the live site', options: [{ type: 3, name: 'tag', description: 'The release tag to roll out', required: true }, { type: 5, name: 'notify', description: 'Tell the channel when it is live' }] },
  ],
}

let f: Fold
const ran: Array<{ name: string; options: Array<{ name: string; value: unknown }> }> = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const command of [SET_MODEL, FILE_REPORT, ROLL_OUT]) await f.demo.bot.application!.commands.create(command, f.hub.options.config.guildId)
  f.demo.bot.on('interactionCreate', (i) => {
    if (i.isChatInputCommand()) ran.push({ name: i.commandName, options: i.options.data.map((o) => ({ name: o.name, value: o.value })) })
  })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PHONE = { width: 440, height: 956 }
// The same phone with the room a keyboard leaves (the test browser has no keyboard of its own).
// A browser's way only: in the app the window keeps its height and the keyboard lies over the page.
const PHONE_KEYBOARD = { width: 440, height: 520 }
const IPAD = { width: 1376, height: 1032 }

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

async function chat(size: Size, { touch = true, theme = 'vocorum', app = {} }: { touch?: boolean; theme?: 'vocorum' | 'dark'; app?: AppMode } = {}) {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, { touch, ...app })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
async function open(p: Page, name: string) {
  await p.locator('.composer textarea').first().fill(`/${name}`)
  await p.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: new RegExp(`/${name}`) }).first().click()
  await p.locator('.slash-line').waitFor()
}
const choices = (p: Page) => p.locator('.slash-line-wrap > .palette')
const field = (p: Page, name: string) => p.locator(`.slash-line [data-option="${name}"]`)
const send = (p: Page) => p.locator('.slash-line button[type=submit]')
const cancel = (p: Page) => p.locator('.slash-line button[aria-label="Cancel command"]')

// The iPhone app's keyboard, which lies over the page (web/src/keyboard.ts): the page keeps the
// whole screen, the app says the keyboard's height on the root, and the box stands lifted over it.
// As the app, the page is told of the keyboard as the app tells it and moves its own layers. In a
// browser's window that is staged: as the app and keyboard.ts leave the page once the keyboard is up.
// Both with a block where the keyboard lies. Returns where the keyboard begins. The block is as tall
// as leaves the room of the report between the header and the keyboard, 493pt (the test browser has
// no status bar over the header).
const KEYBOARD = 411
const keyboardOver = async (p: Page, app: AppMode = {}) => {
  if (!app.ios) throw new Error('only the app lays its keyboard over the page')
  await appKeyboard(p, KEYBOARD)
  return p.evaluate((height) => {
    const block = document.createElement('div')
    block.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${height}px;z-index:1000;background:#2c2c31;border-top:1px solid #3a3a40`
    document.body.append(block)
    return window.innerHeight - height
  }, KEYBOARD)
}
// The keyboard goes down again.
const keyboardGone = (p: Page) => appKeyboard(p, 0)

// Where the form, its fields and its choices are drawn.
const shape = (p: Page) =>
  p.evaluate(() => {
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
    // Every run of an element's text, as drawn (a wrapped line is a run of its own).
    const runs = (el: Element) => { const range = document.createRange(); range.selectNodeContents(el); return [...range.getClientRects()].filter((r) => r.width > 0).map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })) }
    const form = document.querySelector<HTMLElement>('.slash-line')!, list = document.querySelector<HTMLElement>('.slash-line-wrap > .palette')
    // The width the form gives its fields: the inside of what holds them.
    const holder = form.querySelector<HTMLElement>('.slash-arg')?.parentElement ?? form, style = getComputedStyle(holder)
    return {
      screen: { width: window.innerWidth, height: window.innerHeight },
      header: rect(document.querySelector('.chat-header')!),
      form: { ...rect(form), inner: holder.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), sideways: Math.max(form.scrollWidth - form.clientWidth, holder.scrollWidth - holder.clientWidth) },
      chip: rect(form.querySelector('.slash-chip')!),
      list: list && {
        ...rect(list),
        scrollWidth: list.scrollWidth,
        clientWidth: list.clientWidth,
        scrollLeft: list.scrollLeft,
        rows: [...list.querySelectorAll('.slash-item')].map((row) => ({ text: row.querySelector('.slash-name')!.textContent ?? '', box: rect(row), runs: runs(row.querySelector('.slash-name')!) })),
      },
      fields: [...form.querySelectorAll<HTMLElement>('.slash-arg')].map((arg) => {
        const control = arg.querySelector<HTMLElement>('input:not([type=file]), .slash-file')!
        // How the field cuts what it holds and its hint (the browser itself clips the hint of the field being typed in).
        return { ...rect(arg), name: arg.querySelector('.slash-arg-name')!.textContent ?? '', control: rect(control), cut: control.matches('input') ? [...new Set([getComputedStyle(control).textOverflow, document.activeElement === control ? 'ellipsis' : getComputedStyle(control, '::placeholder').textOverflow])].join(' ') : getComputedStyle(control.querySelector('span')!).textOverflow }
      }),
    }
  })

// A button's box, its words as drawn, and how tall the part of the screen that reaches it is.
const button = (b: Locator) =>
  b.evaluate((el) => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2
    const mine = (y: number) => { const at = document.elementFromPoint(x, y); return Boolean(at && el.contains(at)) }
    let top = r.top, bottom = r.bottom
    while (top > r.top - 12 && mine(top - 1)) top--
    while (bottom < r.bottom + 12 && mine(bottom)) bottom++
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, touch: bottom - top, words: (el as HTMLElement).innerText.trim(), reached: mine(r.top + r.height / 2) }
  })
const hintShown = (p: Page) => p.getByText('Enter to run', { exact: true }).isVisible()

inBoth('phone: the choices stand over the form at its width and read to their end; one field a row; Send and Cancel', async (app) => {
  const p = await chat(PHONE, { app })
  await open(p, 'set-model')
  await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
  const s = await shape(p), list = s.list!

  // The choices: as wide as the form, inside the screen, under the header, never sideways.
  expect.soft(list.left, 'the list starts at the form').toBeGreaterThanOrEqual(s.form.left - 0.5)
  expect.soft(list.right, 'the list ends inside the screen').toBeLessThanOrEqual(s.screen.width)
  expect.soft(Math.abs(list.width - s.form.width), 'the list is as wide as the form').toBeLessThanOrEqual(1)
  expect.soft(list.top, 'the list stays under the header').toBeGreaterThanOrEqual(s.header.bottom)
  expect.soft(list.scrollWidth, 'the list does not scroll sideways').toBeLessThanOrEqual(list.clientWidth)
  expect.soft(list.scrollLeft, 'the list is not scrolled sideways').toBe(0)
  // Nor can a finger's drift move it: there is nothing to its side.
  expect.soft(await choices(p).evaluate((el) => { el.scrollLeft = 1000; const at = el.scrollLeft; el.scrollLeft = 0; return at }), 'the list cannot be moved sideways').toBe(0)
  expect.soft(s.form.sideways, 'the form does not scroll sideways').toBeLessThanOrEqual(0)
  expect(list.rows.map((r) => r.text)).toEqual(MODELS)
  for (const row of list.rows) {
    expect.soft(PROVIDERS.some((name) => row.text.startsWith(`${name} · `)), `"${row.text}" begins with its provider`).toBe(true)
    expect.soft(row.runs.length, `"${row.text}" is drawn`).toBeGreaterThan(0)
    expect.soft(Math.min(...row.runs.map((r) => r.left)), `"${row.text}" begins inside the list`).toBeGreaterThanOrEqual(list.left)
    expect.soft(Math.max(...row.runs.map((r) => r.right)), `"${row.text}" ends inside the list`).toBeLessThanOrEqual(list.right)
    expect.soft(row.box.height, `"${row.text}" is a finger high`).toBeGreaterThanOrEqual(44)
  }

  // The fields: one a row, each the form's inner width, the placeholder cut with an ellipsis.
  expect(s.fields.map((x) => x.name.replace(/[?:\s]/g, ''))).toEqual(['model', 'variant', 'scope'])
  for (const [i, x] of s.fields.entries()) {
    expect.soft(Math.abs(x.width - s.form.inner), `${x.name} is as wide as the form inside`).toBeLessThanOrEqual(1)
    if (i > 0) expect.soft(x.top, `${x.name} is on a row of its own`).toBeGreaterThanOrEqual(s.fields[i - 1]!.bottom)
    expect.soft(x.height, `${x.name} is a finger high`).toBeGreaterThanOrEqual(44)
    expect.soft(x.control.right, `${x.name}'s field ends inside it`).toBeLessThanOrEqual(x.right + 0.5)
    expect.soft(x.cut, `${x.name}'s placeholder is cut with an ellipsis`).toBe('ellipsis')
  }

  // The foot: no keyboard hint on a touch screen; Send and Cancel with their words, side by side.
  expect.soft(await hintShown(p), '"Enter to run" is not shown on a touch screen').toBe(false)
  const go = await button(send(p)), stop = await button(cancel(p))
  expect.soft(go.words, 'Send carries its word').toBe('Send')
  expect.soft(stop.words, 'Cancel carries its word').toBe('Cancel')
  expect.soft(Math.abs(go.top - stop.top), 'Send and Cancel are side by side').toBeLessThanOrEqual(1)
  expect.soft(go.left - stop.right, 'Send follows Cancel, a gap between them').toBeGreaterThan(0)
  expect.soft(go.left - stop.right, 'Send and Cancel stand together').toBeLessThanOrEqual(16)
  for (const [name, b] of [['Send', go], ['Cancel', stop]] as const) {
    expect.soft(Math.max(b.height, b.touch), `${name} is 44 to the finger`).toBeGreaterThanOrEqual(44)
    expect.soft(b.left >= s.form.left && b.right <= s.form.right && b.bottom <= s.screen.height, `${name} is inside the form`).toBe(true)
  }
  // Send takes the theme's accent, as the message box's; Cancel does not.
  const fills = await p.evaluate(() => {
    const probe = document.createElement('i')
    probe.style.color = 'var(--accent)'
    document.body.append(probe)
    const accent = getComputedStyle(probe).color
    probe.remove()
    return { accent, send: getComputedStyle(document.querySelector('.slash-line button[type=submit]')!).backgroundColor, cancel: getComputedStyle(document.querySelector('.slash-line button[aria-label="Cancel command"]')!).backgroundColor }
  })
  expect.soft(fills.send, 'Send is filled with the accent').toBe(fills.accent)
  expect.soft(fills.cancel, 'Cancel is not').not.toBe(fills.accent)

  // A choice moves on to the next field, whose choices stand in the same place; Send runs the command.
  const before = ran.length
  await choices(p).locator('.slash-item', { hasText: MODELS[8]! }).click()
  await expect.poll(() => field(p, 'model').inputValue()).toBe(MODELS[8])
  await choices(p).locator('.slash-item', { hasText: 'High' }).waitFor()
  const next = (await shape(p)).list!
  expect.soft([next.scrollWidth <= next.clientWidth, next.scrollLeft]).toEqual([true, 0])
  // Back on a field that holds a choice, its list opens with that choice in view, marked.
  // (A field left closes its list 150ms later: past that, so the two do not cross.)
  await p.waitForTimeout(200)
  await field(p, 'model').focus()
  await expect.poll(() => choices(p).evaluate((el) => {
    const row = el.querySelector('[aria-selected=true]')
    if (!row) return null
    const list = el.getBoundingClientRect(), r = row.getBoundingClientRect()
    return [row.textContent, r.top >= list.top - 1 && r.bottom <= list.bottom + 1]
  })).toEqual([MODELS[8], true])
  await send(p).click()
  await expect.poll(() => ran.length).toBe(before + 1)
  await p.getByText('Running /set-model').last().waitFor()
  expect(ran.slice(before)).toEqual([{ name: 'set-model', options: [{ name: 'model', value: 'model-8' }] }])
  await expect.poll(() => p.locator('.slash-line').count()).toBe(0)

  // Cancel closes the form and the message box is back; nothing was sent.
  await open(p, 'set-model')
  await cancel(p).click()
  await expect.poll(() => p.locator('.slash-line').count()).toBe(0)
  await p.locator('.composer textarea').first().waitFor()
  expect(ran.length).toBe(before + 1)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('phone, the room a keyboard leaves: a form of six fields scrolls inside itself and Send stays in view', async () => {
  const p = await chat(PHONE_KEYBOARD)
  await open(p, 'file-report')
  await field(p, 'title').waitFor()
  const s = await shape(p)
  expect(s.fields.map((x) => x.name.replace(/[?:\s]/g, ''))).toEqual(['title', 'owner', 'channel', 'days', 'private', 'attachment'])
  // The form stays between the header and the screen's end, with the 120pt the choices keep over it.
  expect.soft(s.form.top, 'the form leaves the choices their room under the header').toBeGreaterThanOrEqual(s.header.bottom + 120)
  expect.soft(s.form.bottom, 'the form ends on the screen').toBeLessThanOrEqual(s.screen.height)
  expect.soft(s.form.sideways, 'the form does not scroll sideways').toBeLessThanOrEqual(0)
  for (const x of s.fields) expect.soft(Math.abs(x.width - s.form.inner), `${x.name} is as wide as the form inside`).toBeLessThanOrEqual(1)
  // What is required is said; the hint for a keyboard is not.
  expect.soft(await p.locator('.slash-hint').innerText(), 'what is missing is said').toBe('2 required')
  expect.soft(await hintShown(p)).toBe(false)
  expect.soft(await send(p).isDisabled()).toBe(true)

  // The fields scroll inside the form; Send and Cancel stay where they are, in view.
  const scrolls = () => p.evaluate(() => {
    const form = document.querySelector<HTMLElement>('.slash-line')!
    const el = [form, ...form.querySelectorAll<HTMLElement>('*')].find((x) => /auto|scroll/.test(getComputedStyle(x).overflowY) && x.scrollHeight > x.clientHeight + 1)
    if (!el) return null
    const last = form.querySelector('.slash-arg:last-of-type')!.getBoundingClientRect(), box = el.getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, scrollTop: el.scrollTop, last: { top: last.top, bottom: last.bottom } }
  })
  const start = await scrolls(), go = await button(send(p)), stop = await button(cancel(p))
  expect(start, 'the form scrolls inside itself').not.toBeNull()
  expect.soft(start!.last.bottom, 'the last field starts out of view').toBeGreaterThan(start!.bottom)
  expect.soft([go.reached, stop.reached], 'Send and Cancel are in view').toEqual([true, true])
  expect.soft(go.bottom, 'Send is on the screen').toBeLessThanOrEqual(s.screen.height)
  expect.soft(go.top, 'Send is under the fields').toBeGreaterThanOrEqual(start!.bottom - 0.5)
  // The last field (a file) comes into view when it takes the focus, and Send has not moved.
  await field(p, 'attachment').focus()
  await expect.poll(async () => { const now = await scrolls(); return Boolean(now && now.last.top >= now.top - 0.5 && now.last.bottom <= now.bottom + 0.5) }).toBe(true)
  const after = await button(send(p))
  expect.soft([after.top, after.reached]).toEqual([go.top, true])
  expect.soft(await field(p, 'attachment').locator('span').evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis')

  // A person's choices (with their glyph) stand over the form, under the header, inside the screen.
  await field(p, 'owner').focus()
  await choices(p).locator('.slash-item .suggest-glyph').first().waitFor()
  const people = (await shape(p)).list!
  expect.soft(people.top, 'the choices stay under the header').toBeGreaterThanOrEqual(s.header.bottom)
  expect.soft([people.left >= 0, people.right <= s.screen.width, people.scrollWidth <= people.clientWidth, people.scrollLeft]).toEqual([true, true, true, 0])
  await p.context().close()
}, 90_000)

// Only the iPhone app lays its keyboard over the page; a browser's keyboard makes the window shorter, which the
// test above covers. (A browser window used to stand in for the app here by setting the keyboard's variables by
// hand; keyboard.ts now sets them itself as focus moves, and the hand-set values were sometimes undone mid-test.)
test.skipIf(!behaviour)('phone, the keyboard lying over the page: the choices stop under the header, the form scrolls inside itself, Send stays over the keyboard (as the app)', async () => {
  const app: AppMode = { ios: true }
  const p = await chat(PHONE, { app })
  // The keyboard is up before the command is chosen, and stays.
  const keyboard = await keyboardOver(p, app)
  await open(p, 'set-model')
  await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
  const s = await shape(p), list = s.list!
  const box = await p.locator('.composer-box').evaluate((el) => el.getBoundingClientRect().bottom)
  expect.soft(Math.round(keyboard - box), 'the box stands 10 over the keyboard').toBe(10)
  expect.soft(list.top, 'the choices stop 8 short of the header').toBeGreaterThanOrEqual(s.header.bottom + 8)
  expect.soft(list.bottom, 'the choices end over the form').toBeLessThanOrEqual(s.form.top)
  expect.soft(list.height, 'the choices keep their room').toBeGreaterThanOrEqual(120)
  for (const b of [await button(send(p)), await button(cancel(p))]) expect.soft([b.bottom <= keyboard, b.reached], 'Send and Cancel are over the keyboard').toEqual([true, true])
  await cancel(p).click()
  await expect.poll(() => p.locator('.slash-line').count()).toBe(0)

  // Six fields: more than the room. The form keeps the choices their 120 under the header and scrolls inside itself.
  await open(p, 'file-report')
  await field(p, 'owner').focus()
  await choices(p).locator('.slash-item').first().waitFor()
  const six = await shape(p), people = six.list!
  expect.soft(six.form.top, 'the form leaves the choices their room under the header').toBeGreaterThanOrEqual(six.header.bottom + 120)
  expect.soft(people.top, 'the choices stay under the header').toBeGreaterThanOrEqual(six.header.bottom)
  const fields = await p.locator('.slash-line').evaluate((form) => {
    const el = [form, ...form.querySelectorAll<HTMLElement>('*')].find((x) => /auto|scroll/.test(getComputedStyle(x).overflowY) && x.scrollHeight > x.clientHeight + 1)
    return el ? el.getBoundingClientRect().bottom : null
  })
  expect(fields, 'the form scrolls inside itself').not.toBeNull()
  const go = await button(send(p))
  expect.soft([go.top >= fields! - 0.5, go.bottom <= keyboard, go.reached], 'Send stays in view, under the fields and over the keyboard').toEqual([true, true, true])
  // The keyboard goes: the form has the whole room again and no longer scrolls.
  await keyboardGone(p)
  await expect.poll(() => p.locator('.slash-line').evaluate((form) => [form, ...form.querySelectorAll<HTMLElement>('*')].some((x) => /auto|scroll/.test(getComputedStyle(x).overflowY) && x.scrollHeight > x.clientHeight + 1))).toBe(false)
  await p.context().close()
}, 90_000)

inBoth('phone: a command with subcommands keeps them and their fields inside the form', async (app) => {
  const p = await chat(PHONE, { app })
  await open(p, 'roll-out')
  await field(p, 'branch').waitFor()
  const inside = async () => {
    const s = await shape(p)
    const subs = await p.locator('.slash-line .slash-sub').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, height: r.height } }))
    for (const sub of subs) expect.soft(sub.left >= s.form.left && sub.right <= s.form.right, 'a subcommand is inside the form').toBe(true)
    for (const x of s.fields) expect.soft(Math.abs(x.width - s.form.inner), `${x.name} is as wide as the form inside`).toBeLessThanOrEqual(1)
    expect.soft(s.form.sideways, 'the form does not scroll sideways').toBeLessThanOrEqual(0)
    return s
  }
  expect((await inside()).fields.map((x) => x.name.replace(/[?:\s]/g, ''))).toEqual(['branch', 'note'])
  expect.soft(await send(p).isDisabled()).toBe(false)
  await p.locator('.slash-line .slash-sub', { hasText: 'production' }).click()
  await field(p, 'tag').waitFor()
  expect((await inside()).fields.map((x) => x.name.replace(/[?:\s]/g, ''))).toEqual(['tag', 'notify'])
  expect.soft(await p.locator('.slash-hint').innerText()).toBe('1 required')
  expect.soft(await send(p).isDisabled()).toBe(true)
  await field(p, 'tag').fill('v2.4.0')
  await expect.poll(() => send(p).isDisabled()).toBe(false)
  const before = ran.length
  await send(p).click()
  await expect.poll(() => ran.length).toBe(before + 1)
  await p.getByText('Running /roll-out').last().waitFor()
  expect(ran.slice(before).map((r) => [r.name, r.options[0]?.name])).toEqual([['roll-out', 'production']])
  await p.context().close()
}, 90_000)

inBoth('iPad: the fields and the choices stay inside the form, with Send and Cancel and no keyboard hint', async (app) => {
  const p = await chat(IPAD, { app })
  for (const name of ['set-model', 'file-report']) {
    await open(p, name)
    if (name === 'set-model') await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
    else { await field(p, 'owner').focus(); await choices(p).locator('.slash-item').first().waitFor() }
    const s = await shape(p), list = s.list!
    expect.soft([list.left >= s.form.left - 0.5, list.right <= s.form.right + 0.5], `/${name}: the choices are inside the form`).toEqual([true, true])
    expect.soft([list.scrollWidth <= list.clientWidth, list.scrollLeft, s.form.sideways <= 0], `/${name}: nothing scrolls sideways`).toEqual([true, 0, true])
    expect.soft(list.top, `/${name}: the choices stay under the header`).toBeGreaterThanOrEqual(s.header.bottom)
    for (const row of list.rows) expect.soft(Math.max(...row.runs.map((r) => r.right)), `"${row.text}" ends inside the list`).toBeLessThanOrEqual(list.right)
    for (const x of s.fields) {
      expect.soft([x.left >= s.form.left, x.right <= s.form.right, x.control.right <= x.right + 0.5], `/${name}: ${x.name} is inside the form`).toEqual([true, true, true])
      expect.soft(x.cut, `/${name}: ${x.name} is cut with an ellipsis`).toBe('ellipsis')
    }
    expect.soft(await hintShown(p), `/${name}: no keyboard hint on a touch screen`).toBe(false)
    const go = await button(send(p)), stop = await button(cancel(p))
    expect.soft([go.words, stop.words], `/${name}: Send and Cancel carry their words`).toEqual(['Send', 'Cancel'])
    expect.soft([go.right <= s.form.right, stop.right <= s.form.right, go.reached, stop.reached], `/${name}: Send and Cancel are inside the form`).toEqual([true, true, true, true])
    await cancel(p).click()
    await expect.poll(() => p.locator('.slash-line').count()).toBe(0)
  }
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a computer keeps the line: the command, its fields, "Enter to run" and the two icons; the marked choice stays in view', async () => {
  const p = await chat('desktop', { touch: false })
  await open(p, 'set-model')
  await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
  const s = await shape(p)
  // The line: the chip and the three fields share a centre; the hint and the icons share theirs,
  // at the line's end (under the fields where these three long ones leave them no room).
  const centre = (r: { top: number; bottom: number }) => (r.top + r.bottom) / 2
  const hint = await p.locator('.slash-hint').evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, text: el.textContent } })
  const go = await button(send(p)), stop = await button(cancel(p))
  for (const part of s.fields) expect(Math.abs(centre(part) - centre(s.chip))).toBeLessThanOrEqual(1)
  for (const part of [go, stop]) expect(Math.abs(centre(part) - centre(hint))).toBeLessThanOrEqual(1)
  expect(centre(hint)).toBeGreaterThanOrEqual(centre(s.chip))
  expect(s.fields.map((x) => Math.round(x.height))).toEqual([28, 28, 28])
  expect(s.fields[0]!.left).toBeGreaterThan(s.chip.right)
  expect(s.fields[1]!.left).toBeGreaterThan(s.fields[0]!.right)
  expect(s.fields[2]!.left).toBeGreaterThan(s.fields[1]!.right)
  // Each field is as wide as what it holds, not the line.
  expect(new Set(s.fields.map((x) => Math.round(x.width))).size).toBeGreaterThan(1)
  expect([hint.text, await hintShown(p)]).toEqual(['Enter to run', true])
  // The icons, with no words: 32 square, Send then Cancel at the line's end.
  expect([go.words, stop.words]).toEqual(['', ''])
  expect([go.height, go.right - go.left, stop.height, stop.right - stop.left].map(Math.round)).toEqual([32, 32, 32, 32])
  expect(go.left).toBeGreaterThan(hint.left)
  expect(stop.left).toBeGreaterThanOrEqual(go.right)
  expect(s.form.right - stop.right).toBeLessThanOrEqual(8)
  // The choices: Discord's 32 rows, and the arrows keep the marked one in view past the fold.
  const list = s.list!
  expect(list.rows.slice(0, 5).map((r) => Math.round(r.box.height))).toEqual([32, 32, 32, 32, 32])
  expect.soft([list.scrollWidth <= list.clientWidth, list.scrollLeft]).toEqual([true, 0])
  const marked = () => p.evaluate(() => {
    const list = document.querySelector('.slash-line-wrap > .palette')!.getBoundingClientRect(), row = document.querySelector('.slash-line-wrap > .palette [aria-selected=true]')
    if (!row) return null
    const r = row.getBoundingClientRect()
    return { text: row.textContent, inView: r.top >= list.top - 1 && r.bottom <= list.bottom + 1 }
  })
  for (let i = 0; i < MODELS.length; i++) await field(p, 'model').press('ArrowDown')
  await expect.poll(marked).toEqual({ text: MODELS[MODELS.length - 1], inView: true })
  await field(p, 'model').press('ArrowDown')
  await expect.poll(marked).toEqual({ text: MODELS[0], inView: true })
  // Enter takes it and runs from the keyboard, as before.
  const before = ran.length
  await field(p, 'model').press('Enter')
  await expect.poll(() => field(p, 'model').inputValue()).toBe(MODELS[0])
  await p.keyboard.press('Enter')
  await expect.poll(() => ran.length).toBe(before + 1)
  expect(ran.slice(before)).toEqual([{ name: 'set-model', options: [{ name: 'model', value: 'model-0' }] }])
  await p.context().close()
}, 90_000)

// The pair: the form open on its first field with the choices showing, and filled, in both themes.
for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!stills)(`stills: the form on a phone, ${theme}`, async () => {
    const p = await chat(PHONE, { theme })
    await open(p, 'set-model')
    await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
    await still(p, `command-form-${theme}`, p.locator('.slash-line'))
    // The long choices, at the list's end.
    await choices(p).evaluate((el) => { el.scrollTop = el.scrollHeight })
    await still(p, `command-form-list-end-${theme}`, p.locator('.slash-line'))
    await choices(p).locator('.slash-item', { hasText: MODELS[8]! }).click()
    await choices(p).locator('.slash-item', { hasText: 'High' }).click()
    await choices(p).locator('.slash-item', { hasText: 'This channel' }).click()
    await expect.poll(() => choices(p).count()).toBe(0)
    await still(p, `command-form-filled-${theme}`, p.locator('.slash-line'))
    await p.context().close()

    // The room a keyboard leaves, with six fields of every kind.
    const short = await chat(PHONE_KEYBOARD, { theme })
    await open(short, 'file-report')
    await field(short, 'owner').focus()
    await choices(short).locator('.slash-item').first().waitFor()
    await still(short, `command-form-keyboard-${theme}`, short.locator('.slash-line'))
    await short.context().close()

    // The report: the keyboard lying over the page (the grey block), the model's choices open.
    const over = await chat(PHONE, { theme, app: { ios: true } })
    await keyboardOver(over, { ios: true })
    await open(over, 'set-model')
    await choices(over).locator('.slash-item').nth(MODELS.length - 1).waitFor()
    await still(over, `command-form-over-keyboard-${theme}`, over.locator('.slash-line'))
    await over.keyboard.press('Escape')
    await open(over, 'file-report')
    await field(over, 'title').waitFor()
    await still(over, `command-form-over-keyboard-six-${theme}`, over.locator('.slash-line'))
    await over.context().close()
  }, 90_000)
}
test.skipIf(!stills)('stills: subcommands on a phone, an iPad and a computer', async () => {
  const phone = await chat(PHONE)
  await open(phone, 'roll-out')
  await phone.locator('.slash-line .slash-sub', { hasText: 'production' }).click()
  await field(phone, 'tag').waitFor()
  await still(phone, 'command-form-subcommands', phone.locator('.slash-line'))
  await phone.context().close()
  for (const [name, size, touch] of [['ipad', IPAD, true], ['desktop', 'desktop', false]] as const) {
    const p = await chat(size, { touch })
    await open(p, 'set-model')
    await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
    await still(p, `command-form-${name}`, p.locator('.slash-line'))
    await p.keyboard.press('Escape')
    await open(p, 'file-report')
    await field(p, 'title').waitFor()
    await still(p, `command-form-${name}-six`, p.locator('.slash-line'))
    await p.context().close()
  }
}, 120_000)
