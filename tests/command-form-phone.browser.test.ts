// Slash commands as Discord's iPhone app has them (SlashCommand.tsx), on a phone first, then an iPad and
// a computer. "/" opens the picker over the box: Frequently Used (what was used most on this device, by
// count; nothing with no history), then each app's commands under its name, each row the app's picture,
// "/name" bold, its description on one line and the app's name at the end, and the apps as tabs along
// its foot. A picked command stays in the box as text, its options as chips typed inline; over the box
// a header with the app's picture, "/name" and the options as pills ("optional" before the optional
// ones, the one the caret is in filled with the accent) and the focused option's description. Its
// choices stand over the header, as wide as the box, readable to their end and never sideways, and
// never under the keyboard. The box's own round Send runs it; Backspace at its name or the x takes it
// away; a command with no options waits for Send too; a required option left empty is said under
// the header in Discord's words. The chat stays at its bottom as the header comes and a chip grows.
// A computer keeps Enter to run. FOLD_SHOTS takes the stills in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { appKeyboard, behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold, type Size } from './fold-kit.ts'
import { plainText } from '../web/src/command-text.ts'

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
// One of each kind of option: text, a person, a channel, a number, yes or no, a file.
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
// Shaped like /login: no options at all.
const SIGN_IN = { name: 'sign-in', description: 'Connect an account provider' }

let f: Fold
const ran: Array<{ name: string; options: Array<{ name: string; value: unknown; options?: unknown }> }> = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const command of [SET_MODEL, FILE_REPORT, ROLL_OUT, SIGN_IN]) await f.demo.bot.application!.commands.create(command, f.hub.options.config.guildId)
  f.demo.bot.on('interactionCreate', (i) => {
    if (i.isChatInputCommand()) ran.push({ name: i.commandName, options: i.options.data.map((o) => ({ name: o.name, value: o.value })) })
  })
  // Enough of a chat to scroll: the chat is at its end before a command is picked.
  for (let i = 0; i < 30; i++) await f.demo.website.send(`Earlier note ${i}: a line or two of what the agent said, long enough to wrap on a phone's width.`)
}, 180_000)
afterAll(async () => { if (f) await f.stop() })

const PHONE = { width: 440, height: 956 }
const IPAD = { width: 1376, height: 1032 }

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 120_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

async function chat(size: Size, { touch = true, theme = 'vocorum', app = {}, storage = {} }: { touch?: boolean; theme?: 'vocorum' | 'dark'; app?: AppMode; storage?: Record<string, string> } = {}) {
  const p = await f.page(size, { ...(theme === 'dark' && { theme: 'dark' }), ...storage }, { touch, ...app })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
const box = (p: Page) => p.locator('.composer textarea').first()
// What is in the box, with ordinary spaces for the room round its chips.
const words = async (p: Page) => plainText(await box(p).inputValue())
const picker = (p: Page) => p.getByRole('listbox', { name: 'Commands' })
const row = (p: Page, name: string) => picker(p).locator('.slash-item').filter({ has: p.locator('.slash-name').getByText(`/${name}`, { exact: true }) }).first()
async function pick(p: Page, name: string) {
  await box(p).fill(`/${name.split(' ')[0]}`)
  await row(p, name).click()
}
const head = (p: Page) => p.locator('.slash-head')
// The box emptied: the command goes with its name.
const leave = async (p: Page) => { await box(p).fill(''); await expect.poll(() => head(p).count()).toBe(0) }
const pill = (p: Page, name: string) => p.locator('.slash-pill', { hasText: new RegExp(`^${name}$`) })
const choices = (p: Page) => p.locator('.slash-choices')
const run = (p: Page) => p.getByRole('button', { name: 'Run command' })
// The bot can receive the command and publish its Running row before the
// request returns. Only the acknowledged form is ready for the next pick.
async function sent(p: Page, before: number, name: string) {
  await head(p).waitFor({ state: 'detached' })
  await expect.poll(() => box(p).inputValue()).toBe('')
  await expect.poll(() => ran.slice(before).map(c => c.name)).toEqual([name])
}
const pills = (p: Page) => p.locator('.slash-pills > :is(.slash-pill, .slash-optional)').allTextContents()
// Where the picker's app tabs stand: along its foot (a phone) or in a column on its left (an iPad, a computer).
const tabsPlace = (p: Page) =>
  p.evaluate(() => {
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
    const card = document.querySelector('.palette.commands')!
    return { card: rect(card), bar: rect(card.querySelector('.commands-tabs')!), list: rect(card.querySelector('.commands-list')!), tabs: [...card.querySelectorAll('.commands-tab')].map(rect), on: card.querySelector('.commands-tab.on')?.getAttribute('aria-label') }
  })
const atFoot = (t: Awaited<ReturnType<typeof tabsPlace>>) => [Math.abs(t.bar.left - t.card.left) <= 1, Math.abs(t.bar.width - t.card.width) <= 1, t.bar.top >= t.list.bottom - 0.5, t.tabs.every((x) => Math.abs(x.top - t.tabs[0]!.top) <= 0.5)]
const inColumn = (t: Awaited<ReturnType<typeof tabsPlace>>) => [Math.abs(t.bar.left - t.card.left) <= 1, Math.round(t.bar.width), Math.abs(t.bar.top - t.card.top) <= 1, t.list.left >= t.bar.right - 0.5, t.tabs.every((x, i) => i === 0 || (Math.abs(x.left - t.tabs[0]!.left) <= 0.5 && Math.round(x.top - t.tabs[i - 1]!.bottom) === 8)), t.tabs.map((x) => Math.round(x.width))]
const line = (p: Page) => p.locator('.slash-head-line').innerText()
const accent = (p: Page) => p.evaluate(() => { const probe = document.createElement('i'); probe.style.color = 'var(--accent)'; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c })

// The iPhone app's keyboard, which lies over the page (web/src/keyboard.ts): the app says its height on the
// root and the box stands lifted over it; a block stands where it lies. Returns where the keyboard begins.
const KEYBOARD = 411
const keyboardOver = async (p: Page) => {
  await appKeyboard(p, KEYBOARD)
  return p.evaluate((height) => {
    const block = document.createElement('div')
    block.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${height}px;z-index:1000;background:#2c2c31;border-top:1px solid #3a3a40`
    document.body.append(block)
    return window.innerHeight - height
  }, KEYBOARD)
}

// Where the header, the box, the chips and the choices are drawn.
const shape = (p: Page) =>
  p.evaluate(() => {
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
    // Every run of an element's text, as drawn (a wrapped line is a run of its own).
    const runs = (el: Element) => { const range = document.createRange(); range.selectNodeContents(el); return [...range.getClientRects()].filter((r) => r.width > 0).map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })) }
    const list = document.querySelector<HTMLElement>('.slash-choices'), card = document.querySelector('.slash-head')
    const composer = document.querySelector('.composer')!, area = composer.querySelector('textarea')!
    return {
      screen: { width: window.innerWidth, height: window.innerHeight },
      header: rect(document.querySelector('.chat-header')!),
      head: card && rect(card),
      composer: rect(composer),
      box: rect(document.querySelector('.composer-box')!),
      text: rect(area),
      chips: [...document.querySelectorAll('.slash-ink')].map((m) => ({ text: m.textContent, runs: runs(m) })),
      list: list && {
        ...rect(list),
        scrollWidth: list.scrollWidth,
        clientWidth: list.clientWidth,
        scrollLeft: list.scrollLeft,
        rows: [...list.querySelectorAll('.slash-item')].map((row) => ({ text: row.querySelector('.slash-name')!.textContent ?? '', box: rect(row), runs: runs(row.querySelector('.slash-name')!) })),
      },
    }
  })

// A button's box and whether a finger reaches it there, and how tall the part of the screen that reaches it is.
const button = (b: Locator) =>
  b.evaluate((el) => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2
    const mine = (y: number) => { const at = document.elementFromPoint(x, y); return Boolean(at && el.contains(at)) }
    let top = r.top, bottom = r.bottom
    while (top > r.top - 12 && mine(top - 1)) top--
    while (bottom < r.bottom + 12 && mine(bottom)) bottom++
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, touch: bottom - top, reached: mine(r.top + r.height / 2), fill: getComputedStyle(el).backgroundColor }
  })
// The choices: as wide as the box, inside the screen, under the chat's header, over the command's header, never sideways, each readable to its end.
async function readable(p: Page, s: Awaited<ReturnType<typeof shape>>, what: string) {
  const list = s.list!
  expect.soft(Math.abs(list.left - s.box.left), `${what}: the list starts at the box`).toBeLessThanOrEqual(1)
  expect.soft(Math.abs(list.right - s.box.right), `${what}: the list ends at the box`).toBeLessThanOrEqual(1)
  expect.soft(list.right, `${what}: the list ends inside the screen`).toBeLessThanOrEqual(s.screen.width)
  expect.soft(list.top, `${what}: the list stays under the chat's header`).toBeGreaterThanOrEqual(s.header.bottom)
  expect.soft(list.bottom, `${what}: the list stands over the command's header`).toBeLessThanOrEqual(s.head!.top + 0.5)
  expect.soft([list.scrollWidth <= list.clientWidth, list.scrollLeft], `${what}: the list does not scroll sideways`).toEqual([true, 0])
  expect.soft(await choices(p).evaluate((el) => { el.scrollLeft = 1000; const at = el.scrollLeft; el.scrollLeft = 0; return at }), `${what}: the list cannot be moved sideways`).toBe(0)
  for (const r of list.rows) {
    expect.soft(r.runs.length, `"${r.text}" is drawn`).toBeGreaterThan(0)
    expect.soft(Math.min(...r.runs.map((x) => x.left)), `"${r.text}" begins inside the list`).toBeGreaterThanOrEqual(list.left)
    expect.soft(Math.max(...r.runs.map((x) => x.right)), `"${r.text}" ends inside the list`).toBeLessThanOrEqual(list.right)
  }
}

for (const theme of ['vocorum', 'dark'] as const) for (const phone of [false, true]) test.skipIf(!behaviour)(`F116: typed command and argument colours, selection and send (${theme}, ${phone ? 'phone' : 'desktop'})`, async () => {
  const p = await chat(phone ? PHONE : { width: 1440, height: 900 }, { theme, touch: phone, app: { ios: phone } })
  try {
    const area = box(p)
    const sample = async (stage: string) => {
      if (process.env['INK_SHOTS']) await p.locator('.composer').screenshot({ path: `${process.env['INK_SHOTS']}/${theme}-${phone}-${stage}.png` })
      const paint = await area.evaluate((el: HTMLTextAreaElement) => {
        const layer = el.parentElement!.querySelector('.slash-backdrop')
        const ink = (selector: string, word: string) => {
          const part = [...(layer?.querySelectorAll(selector) ?? [])].find(el => el.textContent === word)
          return part && part.getBoundingClientRect().width > 0 ? getComputedStyle(part).color : null
        }
        const r = el.getBoundingClientRect(), b = layer?.getBoundingClientRect()
        const probe = document.createElement('i'); probe.style.color = 'var(--text-strong)'; document.body.append(probe)
        const strong = getComputedStyle(probe).color; probe.remove()
        return { aligned: b && Math.abs(b.left - r.left) < 2 && Math.abs(b.top - r.top) < 2, name: ink('span', el.value.split(' ')[0]!), plain: layer && getComputedStyle(layer).color, strong, flag: ink('.tk-attr', '--session'), caret: getComputedStyle(el).caretColor, text: layer?.textContent?.replace(/\u200b$/, ''), value: el.value }
      })
      expect.soft(paint.text).toBe(paint.value)
      expect.soft(paint.aligned).toBe(true)
      // A picked name is white; before that it is as plain as the words.
      expect.soft(paint.name).toBe(stage === 'form' ? paint.strong : paint.plain)
      expect.soft(paint.flag).toBeTruthy()
      expect.soft([paint.plain, paint.strong]).not.toContain(paint.flag)
      expect.soft(paint.caret).not.toBe('rgba(0, 0, 0, 0)')
    }
    const raw = '/session-id --session demo'
    await area.fill(raw)
    await sample('raw')
    await p.reload()
    await expect.poll(() => area.inputValue()).toBe(raw)
    await pick(p, 'file-report')
    await area.pressSequentially('--session demo')
    await sample('form')
    const text = await area.inputValue()
    await area.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length - 4, el.value.length))
    await p.keyboard.insertText('trial')
    expect(await area.inputValue()).toBe(text.replace(/demo$/, 'trial'))
    const before = ran.length
    await area.dispatchEvent('compositionstart')
    expect(await area.evaluate(el => getComputedStyle(el).color)).not.toBe('rgba(0, 0, 0, 0)')
    await area.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await area.dispatchEvent('compositionend')
    expect(await area.inputValue()).toContain('trial')
    expect(ran.length).toBe(before)
    await pill(p, 'owner').click()
    await choices(p).locator('.slash-item').first().click()
    if (phone) await run(p).tap()
    else await area.press('Enter')
    await sent(p, before, 'file-report')
    expect(ran.at(-1)?.options[0]?.value).toBe('--session trial')
  } finally { await p.context().close() }
}, 45_000)

inBoth('phone: the picker lists Frequently Used, then each app with its rows and tabs; typing filters it', async (app) => {
  const p = await chat(PHONE, { app })
  await box(p).fill('/')
  await picker(p).getByRole('option').first().waitFor()
  // No history on this device: no Frequently Used; each app under its name, a tab each.
  const heads = async () => (await p.locator('.commands-head').allTextContents()).map((t) => t.trim())
  const tabs = () => p.locator('.commands-tabs .commands-tab').evaluateAll((all) => all.map((t) => t.getAttribute('aria-label')))
  expect(await heads()).toEqual(['Vocorum', 'Workstation'])
  expect(await tabs()).toEqual(['Vocorum', 'Workstation'])
  expect(atFoot(await tabsPlace(p)), 'a phone keeps the tabs along the picker\'s foot').toEqual([true, true, true, true])
  const card = await p.locator('.palette.commands').evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom } })
  const outer = await p.locator('.composer-box').evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top } })
  expect.soft([Math.abs(card.left - outer.left) <= 1, Math.abs(card.right - outer.right) <= 1, Math.round(outer.top - card.bottom)], 'the picker is the box\'s width, 8 over it').toEqual([true, true, 8])
  // Each row: the app's picture (ours: our mark), "/name" bold over a one-line description cut with an ellipsis, the app's name at the end.
  const rows = await picker(p).locator('.slash-item').evaluateAll((all) => all.slice(0, 20).map((r) => {
    const box = (sel: string) => { const el = r.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width } }
    const name = r.querySelector('.slash-name')!, desc = r.querySelector('.command-description')
    return { name: name.textContent, height: r.getBoundingClientRect().height, row: (() => { const b = r.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width } })(), picture: (() => { const b = r.firstElementChild!.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width } })(), app: r.querySelector('.command-app')?.textContent, appBox: box('.command-app'), weight: getComputedStyle(name).fontWeight, cut: desc && [getComputedStyle(desc).textOverflow, getComputedStyle(desc).whiteSpace], sideways: r.scrollWidth - r.clientWidth }
  }))
  for (const r of rows) {
    expect.soft(Math.round(r.height), `${r.name} is a 48 row`).toBe(48)
    expect.soft(Math.round(r.picture!.width), `${r.name} has a 32 picture`).toBe(32)
    expect.soft(Number(r.weight), `${r.name} is bold`).toBeGreaterThanOrEqual(700)
    expect.soft(r.cut, `${r.name}'s description is one line cut with an ellipsis`).toEqual(['ellipsis', 'nowrap'])
    expect.soft([r.app, Math.round(r.row!.right - r.appBox!.right)], `${r.name} ends with its app's name`).toEqual([r.name!.startsWith('/set-model') || r.name!.startsWith('/file-report') ? 'Workstation' : r.app, 16])
    expect.soft(r.sideways, `${r.name} fits its row`).toBeLessThanOrEqual(0)
  }
  expect(rows[0]!.app).toBe('Vocorum')
  // A tab brings its app's section to the top of the list.
  await p.locator('.commands-tab[aria-label="Workstation"]').click()
  await expect.poll(() => picker(p).evaluate((el) => { const h = [...el.querySelectorAll<HTMLElement>('.commands-head')][1]!; return Math.abs(h.offsetTop - el.scrollTop) <= 1 })).toBe(true)
  expect(await p.locator('.commands-tab.on').getAttribute('aria-label')).toBe('Workstation')
  // Typing filters, best match first.
  await box(p).fill('/set-m')
  await expect.poll(() => picker(p).locator('.slash-name').allTextContents()).toEqual(['/set-model'])

  // Used here, a command comes first next time: by count, most first.
  const before = ran.length
  for (let i = 0; i < 2; i++) {
    await pick(p, 'sign-in')
    await run(p).tap()
    await sent(p, before + i, 'sign-in')
  }
  await pick(p, 'set-model')
  await run(p).click()
  await sent(p, before + 2, 'set-model')
  await box(p).fill('/')
  await picker(p).getByRole('option').first().waitFor()
  expect(await heads()).toEqual(['Frequently Used', 'Vocorum', 'Workstation'])
  expect(await tabs()).toEqual(['Frequently Used', 'Vocorum', 'Workstation'])
  expect((await picker(p).locator('.slash-name').allTextContents()).slice(0, 2)).toEqual(['/sign-in', '/set-model'])
  // Not while filtering: what is typed is matched.
  await box(p).fill('/s')
  await picker(p).getByRole('option').first().waitFor()
  expect((await heads())[0]).not.toBe('Frequently Used')
  await p.context().close()
})

inBoth('phone: a picked command stays in the box: chips typed inline, pills with the accent on the focused one, choices over the header readable to their end, the round Send runs it', async (app) => {
  const p = await chat(PHONE, { app })
  await pick(p, 'set-model')
  await head(p).waitFor()
  // The header: the app's picture, "/set-model", "optional" and the pills; the command's description under them.
  expect(await p.locator('.slash-head-name').textContent()).toBe('/set-model')
  expect(await p.locator('.slash-head-row > :first-child').evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(24)
  expect(await pills(p)).toEqual(['optional', 'model', 'variant', 'scope'])
  expect(await line(p)).toBe(SET_MODEL.description)
  expect(await words(p)).toBe('/set-model ')
  expect(await p.locator('.slash-pill.on').count()).toBe(0)
  // The header is a card of its own, 8 over the box; a pill is 24 high, a finger reaches 44.
  const s0 = await shape(p)
  expect.soft(Math.round(s0.composer.top - s0.head!.bottom), 'the header stands 8 over the box').toBe(8)
  const variant = await button(pill(p, 'variant'))
  expect.soft([Math.round(variant.height), variant.touch >= 44 || variant.height >= 44], 'a pill is 24 high, 44 to the finger').toEqual([24, true])

  // A pill puts its chip in the box with the caret in it: filled with the accent, its description under it, its choices over the header.
  await pill(p, 'variant').click()
  await expect.poll(() => words(p)).toBe('/set-model variant: ')
  await expect.poll(() => p.locator('.slash-pill.on').textContent()).toBe('variant')
  expect(await pill(p, 'variant').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await accent(p))
  expect(await pill(p, 'model').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(await accent(p))
  expect(await line(p)).toBe('Thinking level, or none')
  await choices(p).locator('.slash-item', { hasText: 'High' }).waitFor()
  await choices(p).locator('.slash-item', { hasText: 'High' }).click()
  await expect.poll(() => words(p)).toBe('/set-model variant: High ')
  await expect.poll(() => choices(p).count()).toBe(0)
  // The longest choices: each reads to its end, the list never sideways.
  await pill(p, 'model').click()
  await expect.poll(() => words(p)).toBe('/set-model variant: High model: ')
  await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
  const s = await shape(p)
  await readable(p, s, 'model')
  expect(s.list!.rows.map((r) => r.text)).toEqual(MODELS)
  for (const r of s.list!.rows) {
    expect.soft(PROVIDERS.some((name) => r.text.startsWith(`${name} · `)), `"${r.text}" begins with its provider`).toBe(true)
    expect.soft(r.box.height, `"${r.text}" is a finger high`).toBeGreaterThanOrEqual(44)
  }
  await choices(p).locator('.slash-item', { hasText: MODELS[8]! }).click()
  await expect.poll(() => words(p)).toBe(`/set-model variant: High model: ${MODELS[8]} `)
  // The chips: each option on its grey ground, inside the box, over its own words.
  const chips = (await shape(p)).chips
  expect(chips.map((c) => plainText(c.text ?? ''))).toEqual(['variant: High', `model: ${MODELS[8]}`])
  const t = (await shape(p)).text
  for (const c of chips) for (const r of c.runs) expect.soft(r.left >= t.left - 0.5 && r.right <= t.right + 0.5 && r.top >= t.top - 0.5, `${c.text} lies in the box`).toBe(true)
  // Back in a chip: its list opens with its choice marked, in view.
  await pill(p, 'model').click()
  await expect.poll(() => choices(p).evaluate((el) => {
    const row = el.querySelector('[aria-selected=true]')
    if (!row) return null
    const list = el.getBoundingClientRect(), r = row.getBoundingClientRect()
    return [row.textContent, r.top >= list.top - 1 && r.bottom <= list.bottom + 1]
  })).toEqual([MODELS[8], true])

  // The round Send, in the accent, inside the box: the box's own Send and microphone stand aside, and no Cancel or Send words.
  const go = await button(run(p))
  expect.soft([Math.round(go.width), Math.round(go.height), go.reached, go.fill], 'the round Send').toEqual([36, 36, true, await accent(p)])
  expect.soft(go.right <= s.composer.right && go.left >= s.composer.left, 'Send is in the box').toBe(true)
  expect.soft(await p.locator('.composer :is(button[aria-label="Send"], button[aria-label="Record a voice message"]):visible').count()).toBe(0)
  expect.soft(await p.getByRole('button', { name: /^(Send|Cancel)$/ }).count()).toBe(0)
  const before = ran.length
  await run(p).click()
  await expect.poll(() => ran.length).toBe(before + 1)
  await p.getByText('Running /set-model').last().waitFor()
  expect(ran.slice(before)).toEqual([{ name: 'set-model', options: [{ name: 'variant', value: 'high' }, { name: 'model', value: 'model-8' }].sort((a, b) => SET_MODEL.options.findIndex((o) => o.name === a.name) - SET_MODEL.options.findIndex((o) => o.name === b.name)) }])
  await expect.poll(() => head(p).count()).toBe(0)
  expect(await words(p)).toBe('')
  await p.context().close()
})

inBoth('phone: Backspace removes a command or its empty chip; a command with no options waits for Send (X042)', async (app) => {
  const p = await chat(PHONE, { app })
  await pick(p, 'set-model')
  await head(p).waitFor()
  // The header holds the picture, the name and the pills, and no other button.
  expect(await head(p).locator('button').evaluateAll((all) => all.map((b) => b.className.split(' ')[0]))).toEqual(['slash-pill', 'slash-pill', 'slash-pill'])
  expect(await p.getByRole('button', { name: /cancel/i }).count()).toBe(0)
  await box(p).press('Backspace')
  await expect.poll(() => head(p).count()).toBe(0)
  expect(await words(p)).toBe('')
  await pick(p, 'set-model')
  await pill(p, 'scope').click()
  await expect.poll(() => words(p)).toBe('/set-model scope: ')
  // Backspace in a chip deletes letters, then the empty chip, then the command.
  await p.keyboard.type('ab')
  await box(p).press('Backspace')
  await box(p).press('Backspace')
  await expect.poll(() => words(p)).toBe('/set-model scope: ')
  await box(p).press('Backspace')
  await expect.poll(() => words(p)).toBe('/set-model ')
  expect(await head(p).count()).toBe(1)
  await box(p).press('Backspace')
  await expect.poll(() => head(p).count()).toBe(0)
  expect(await words(p)).toBe('')
  // A tap on /abort in the phone film only fills the box. Backspace can still cancel.
  const before = ran.length
  await pick(p, 'sign-in')
  expect(await words(p)).toBe('/sign-in ')
  await head(p).waitFor()
  await box(p).press('Backspace')
  await expect.poll(() => words(p)).toBe('')
  await pick(p, 'sign-in')
  expect(ran.length).toBe(before)
  await p.getByRole('button', { name: 'Run command' }).tap()
  await sent(p, before, 'sign-in')
  expect(ran.at(-1)).toEqual({ name: 'sign-in', options: [] })
  await p.getByText('Running /sign-in').last().waitFor()
  await p.context().close()
})

inBoth('phone: a required option left empty is said under the header in Discord\'s words, the caret put in it', async (app) => {
  const p = await chat(PHONE, { app })
  await pick(p, 'file-report')
  await head(p).waitFor()
  // Required first, then "optional" and the rest; the first required one is in the box with the caret.
  expect(await pills(p)).toEqual(['title', 'owner', 'optional', 'channel', 'days', 'private', 'attachment'])
  expect(await words(p)).toBe('/file-report title: ')
  await expect.poll(() => p.locator('.slash-pill.on').textContent()).toBe('title')
  const before = ran.length
  await run(p).click()
  await expect.poll(() => line(p)).toBe('This option is required. Specify a value.')
  expect(await p.locator('.slash-head-line').getAttribute('role')).toBe('alert')
  expect(await pill(p, 'title').getAttribute('class')).toContain('missing')
  expect(plainText((await p.locator('.slash-ink.missing').textContent())!)).toBe('title: ')
  await p.keyboard.type('Weekly numbers')
  await expect.poll(() => line(p)).toBe(FILE_REPORT.options[0]!.description)
  expect(await p.locator('.slash-ink.missing').count(), 'its chip is no longer marked once it has a value').toBe(0)
  // The next one wanting: its chip comes into the box, the caret in it.
  await run(p).click()
  await expect.poll(() => words(p)).toBe('/file-report title: Weekly numbers owner: ')
  await expect.poll(() => p.locator('.slash-pill.on').textContent()).toBe('owner')
  expect(await line(p)).toBe('This option is required. Specify a value.')
  // A person is picked from their list.
  await choices(p).locator('.slash-item').first().waitFor()
  await readable(p, await shape(p), 'owner')
  await choices(p).locator('.slash-item').first().click()
  await expect.poll(() => line(p)).not.toBe('This option is required. Specify a value.')
  await run(p).click()
  await expect.poll(() => ran.length).toBe(before + 1)
  expect(ran.at(-1)!.name).toBe('file-report')
  expect(ran.at(-1)!.options.map((o) => o.name)).toEqual(['title', 'owner'])
  expect(ran.at(-1)!.options[0]!.value).toBe('Weekly numbers')
  await p.context().close()
})

inBoth('phone: many options are one row of pills that scrolls sideways inside the header, the focused one kept in view; the page never scrolls sideways', async (app) => {
  const p = await chat(PHONE, { app })
  await pick(p, 'file-report')
  await head(p).waitFor()
  const row = () => p.locator('.slash-pills').evaluate((el) => {
    const r = el.getBoundingClientRect(), on = el.querySelector('.slash-pill.on')?.getBoundingClientRect()
    const tops = [...el.querySelectorAll('.slash-pill')].map((x) => Math.round(x.getBoundingClientRect().top))
    return { scrolls: el.scrollWidth > el.clientWidth, scrollLeft: el.scrollLeft, oneRow: new Set(tops).size === 1, onInView: Boolean(on && on.left >= r.left - 0.5 && on.right <= r.right + 0.5), page: document.documentElement.scrollWidth - window.innerWidth, inside: r.right <= window.innerWidth }
  })
  const start = await row()
  expect(start, 'one row, wider than the header, scrolling inside it').toMatchObject({ scrolls: true, oneRow: true, onInView: true, page: 0, inside: true })
  expect(await p.locator('.slash-head-row').evaluate((el) => Math.round(el.getBoundingClientRect().height)), 'the header keeps one row of pills').toBe(24)
  // The caret moves into a later option's chip: its pill comes into view.
  await p.keyboard.type('Weekly days: 7')
  await expect.poll(() => p.locator('.slash-pill.on').textContent()).toBe('days')
  await expect.poll(async () => (await row()).onInView).toBe(true)
  const later = await row()
  expect(later.scrollLeft, 'the row scrolled to it').toBeGreaterThan(0)
  expect([later.page, later.oneRow]).toEqual([0, true])
  await p.keyboard.type(' attachment: ')
  await expect.poll(() => p.locator('.slash-pill.on').textContent()).toBe('attachment')
  await expect.poll(async () => (await row()).onInView).toBe(true)
  expect((await button(pill(p, 'attachment'))).touch, 'a finger reaches 44 of it, scrolled too').toBeGreaterThanOrEqual(44)
  // Back into the first chip: the row comes back to it.
  await box(p).evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(19, 19) })
  await box(p).press('ArrowRight')
  await expect.poll(() => p.locator('.slash-pill.on').textContent()).toBe('title')
  await expect.poll(async () => (await row()).onInView).toBe(true)
  // A finger's drag on the row moves the row only.
  await p.locator('.slash-pills').evaluate((el) => { el.scrollLeft = 10_000 })
  expect(await p.evaluate(() => [document.documentElement.scrollWidth - window.innerWidth, window.scrollX])).toEqual([0, 0])
  await p.context().close()
})

inBoth('phone: a command\'s subcommands are commands of their own in the picker, each with its options', async (app) => {
  const p = await chat(PHONE, { app })
  await box(p).fill('/roll')
  await expect.poll(() => picker(p).locator('.slash-name').allTextContents()).toEqual(['/roll-out preview', '/roll-out production'])
  await row(p, 'roll-out production').click()
  await head(p).waitFor()
  expect(await p.locator('.slash-head-name').textContent()).toBe('/roll-out production')
  expect(await pills(p)).toEqual(['tag', 'optional', 'notify'])
  expect(await words(p)).toBe('/roll-out production tag: ')
  await p.keyboard.type('v2.4.0')
  const before = ran.length
  await run(p).click()
  await expect.poll(() => ran.length).toBe(before + 1)
  await p.getByText('Running /roll-out').last().waitFor()
  expect(ran.slice(before).map((r) => [r.name, r.options[0]?.name])).toEqual([['roll-out', 'production']])
  await p.context().close()
})

// Only the iPhone app lays its keyboard over the page; a browser's keyboard makes the window shorter.
test.skipIf(!behaviour)('phone, the keyboard lying over the page: the choices stop under the chat\'s header and over the command\'s, Send stays over the keyboard (as the app)', async () => {
  const p = await chat(PHONE, { app: { ios: true } })
  const keyboard = await keyboardOver(p)
  await pick(p, 'set-model')
  await pill(p, 'model').click()
  await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
  const s = await shape(p), list = s.list!
  const bottom = await p.locator('.composer').evaluate((el) => el.getBoundingClientRect().bottom)
  expect.soft(Math.round(keyboard - bottom), 'the box stands 10 over the keyboard').toBe(10)
  expect.soft(list.top, 'the choices stop 8 short of the header').toBeGreaterThanOrEqual(s.header.bottom + 8)
  expect.soft(list.bottom, 'the choices end over the command\'s header').toBeLessThanOrEqual(s.head!.top)
  expect.soft(list.height, 'the choices keep their room').toBeGreaterThanOrEqual(120)
  await readable(p, s, 'model, keyboard up')
  for (const b of [await button(run(p)), await button(pill(p, 'scope'))]) expect.soft([b.bottom <= keyboard, b.reached], 'Send and the pills are over the keyboard').toEqual([true, true])
  // Six options and a person's list: the same.
  await leave(p)
  await pick(p, 'file-report')
  await pill(p, 'owner').click()
  await choices(p).locator('.slash-item').first().waitFor()
  const six = await shape(p)
  expect.soft(six.list!.top, 'the choices stay under the header').toBeGreaterThanOrEqual(six.header.bottom + 8)
  expect.soft(six.list!.bottom, 'the choices end over the command\'s header').toBeLessThanOrEqual(six.head!.top)
  const go = await button(run(p))
  expect.soft([go.bottom <= keyboard, go.reached], 'Send stays over the keyboard').toEqual([true, true])
  // The picker too.
  await leave(p)
  await box(p).fill('/')
  await picker(p).getByRole('option').first().waitFor()
  const card = await p.locator('.palette.commands').evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom } })
  expect.soft(card.top, 'the picker stays under the header').toBeGreaterThanOrEqual(s.header.bottom + 8)
  expect.soft(card.bottom, 'the picker ends over the keyboard').toBeLessThanOrEqual(keyboard)
  await p.context().close()
}, 120_000)

// How far the chat is from its end.
const fromEnd = (p: Page) => p.locator('.chat-history').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
test.skipIf(!behaviour)('phone: the chat stays at its bottom as a command with chips is picked and as a chip grows to a second line (as the app)', async () => {
  const p = await chat(PHONE, { app: { ios: true } })
  await keyboardOver(p)
  await p.locator('.chat-history').getByText('Earlier note 29', { exact: false }).waitFor()
  await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
  await pick(p, 'file-report')
  await head(p).waitFor()
  await p.waitForTimeout(300)
  await expect.poll(() => fromEnd(p), { message: 'at the bottom with the header and a chip' }).toBeLessThanOrEqual(3)
  const lines = () => box(p).evaluate((el) => Math.round(el.getBoundingClientRect().height))
  const one = await lines()
  await p.keyboard.type('A weekly report of the numbers that matter most')
  await expect.poll(lines).toBeGreaterThan(one)
  await p.waitForTimeout(300)
  await expect.poll(() => fromEnd(p), { message: 'at the bottom with the chip on a second line' }).toBeLessThanOrEqual(3)
  await p.keyboard.type(', and of the ones that do not, with the reasons for each')
  await p.waitForTimeout(300)
  await expect.poll(() => fromEnd(p), { message: 'at the bottom as it grows again' }).toBeLessThanOrEqual(3)
  // The command goes: the chat is still at its end.
  await leave(p)
  await p.waitForTimeout(300)
  await expect.poll(() => fromEnd(p), { message: 'at the bottom once the command is gone' }).toBeLessThanOrEqual(3)
  await p.context().close()
}, 90_000)

inBoth('iPad: the same picker, header and chips at its size, the round Send, and the choices inside the box\'s width', async (app) => {
  const p = await chat(IPAD, { app })
  await box(p).fill('/')
  await picker(p).getByRole('option').first().waitFor()
  expect(await p.locator('.commands-tabs .commands-tab').count()).toBeGreaterThanOrEqual(2)
  // The apps in a column on the picker's left, the selected one marked.
  const t = await tabsPlace(p)
  expect(inColumn(t), 'the apps stand in a 48 column on the left, 32 discs 8 apart').toEqual([true, 48, true, true, true, t.tabs.map(() => 32)])
  expect(t.on).toBe('Vocorum')
  await box(p).fill('/set')
  await row(p, 'set-model').click()
  await head(p).waitFor()
  expect(await pills(p)).toEqual(['optional', 'model', 'variant', 'scope'])
  await pill(p, 'model').click()
  await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
  const s = await shape(p), list = s.list!
  expect.soft([list.left >= 0, list.right <= s.screen.width, list.scrollWidth <= list.clientWidth, list.scrollLeft], 'the choices are inside, never sideways').toEqual([true, true, true, 0])
  expect.soft(list.top, 'the choices stay under the header').toBeGreaterThanOrEqual(s.header.bottom)
  for (const r of list.rows) expect.soft(Math.max(...r.runs.map((x) => x.right)), `"${r.text}" ends inside the list`).toBeLessThanOrEqual(list.right)
  await choices(p).locator('.slash-item', { hasText: MODELS[3]! }).click()
  const go = await button(run(p))
  expect.soft([go.reached, go.fill], 'the round Send in the accent').toEqual([true, await accent(p)])
  const before = ran.length
  await run(p).click()
  await expect.poll(() => ran.length).toBe(before + 1)
  expect(ran.at(-1)).toEqual({ name: 'set-model', options: [{ name: 'model', value: 'model-3' }] })
  await p.context().close()
})

test.skipIf(!behaviour)('a computer keeps Enter to run: picked by Enter, a pill clicked, arrows keep the marked choice in view, Enter takes it and Enter runs', async () => {
  const p = await chat('desktop', { touch: false })
  await box(p).fill('/set-mo')
  await picker(p).getByRole('option', { name: /\/set-model/, selected: true }).waitFor()
  // Discord's desktop rows: 56 high; the apps in a column on the left.
  expect(Math.round(await row(p, 'set-model').evaluate((el) => el.getBoundingClientRect().height))).toBe(56)
  const t = await tabsPlace(p)
  expect(inColumn(t), 'the apps stand in a 48 column on the left').toEqual([true, 48, true, true, true, t.tabs.map(() => 32)])
  await box(p).press('Enter')
  await head(p).waitFor()
  expect(await words(p)).toBe('/set-model ')
  // No Send of its own on a computer, as the box has none: Enter runs it.
  expect(await run(p).count()).toBe(0)
  await pill(p, 'model').click()
  await choices(p).locator('.slash-item').nth(MODELS.length - 1).waitFor()
  const s = await shape(p)
  expect.soft([s.list!.scrollWidth <= s.list!.clientWidth, s.list!.scrollLeft]).toEqual([true, 0])
  expect(s.list!.rows.slice(0, 5).map((r) => Math.round(r.box.height))).toEqual([32, 32, 32, 32, 32])
  const marked = () => p.evaluate(() => {
    const list = document.querySelector('.slash-choices')!.getBoundingClientRect(), row = document.querySelector('.slash-choices [aria-selected=true]')
    if (!row) return null
    const r = row.getBoundingClientRect()
    return { text: row.textContent, inView: r.top >= list.top - 1 && r.bottom <= list.bottom + 1 }
  })
  for (let i = 0; i < MODELS.length; i++) await box(p).press('ArrowDown')
  await expect.poll(marked).toEqual({ text: MODELS[MODELS.length - 1], inView: true })
  await box(p).press('ArrowDown')
  await expect.poll(marked).toEqual({ text: MODELS[0], inView: true })
  const before = ran.length
  await box(p).press('Enter')
  await expect.poll(() => words(p)).toBe(`/set-model model: ${MODELS[0]} `)
  await box(p).press('Enter')
  await expect.poll(() => ran.length).toBe(before + 1)
  expect(ran.slice(before)).toEqual([{ name: 'set-model', options: [{ name: 'model', value: 'model-0' }] }])
  // Picked again at once, before the bot's answer to the first has come back to the page: the
  // answer, when it comes, leaves the new one in the box.
  await box(p).fill('/set-mo')
  await box(p).press('Enter')
  await head(p).waitFor()
  await p.getByText('Running /set-model').last().waitFor()
  await p.waitForTimeout(100)
  expect([await head(p).count(), await words(p)]).toEqual([1, '/set-model '])
  // Escape takes a command away.
  await box(p).press('Escape')
  await expect.poll(() => head(p).count()).toBe(0)
  await p.context().close()
})

// A file whose upload lands after its command was removed is dropped: the same command picked again
// starts with its file option empty, and nothing is carried into the box.
test.skipIf(!behaviour)('a file still uploading when its command goes leaves nothing, not even its failure, on the command picked next', async () => {
  const p = await chat('desktop', { touch: false })
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  // The upload is held, then fails: a late failure must not show its error on the command picked next.
  await p.route('**/client/uploads', async (route) => { await held; await route.fulfill({ status: 500, json: { message: 'the hub is away' } }) })
  const pickFile = async () => {
    await box(p).fill('/file-report')
    await p.locator('.palette.commands .slash-item', { hasText: '/file-report' }).first().click()
    await p.locator('input[type=file][data-option="attachment"]').setInputFiles({ name: 'late.txt', mimeType: 'text/plain', buffer: Buffer.from('late') })
  }
  await pickFile()
  await expect.poll(() => words(p)).toContain('attachment: late.txt')
  await box(p).press('Escape')
  await expect.poll(() => words(p)).not.toContain('/file-report')
  await box(p).fill('/file-report')
  await p.locator('.palette.commands .slash-item', { hasText: '/file-report' }).first().click()
  release()
  await p.waitForTimeout(800)
  expect(await words(p)).not.toContain('late.txt')
  expect(await p.getByText(/late\.txt was not uploaded/).count()).toBe(0)
  await p.context().close()
}, 60_000)

// The stills, before (main, its own form) and after: the picker after "/", a picked command with an
// optional option focused, and the required check, at 440x956 as the app with the keyboard up.
const opened = async (p: Page, name: string) => {
  await box(p).fill(`/${name}`)
  await p.locator('.palette.commands .slash-item').first().waitFor()
  await p.locator('.palette.commands .slash-item', { hasText: `/${name}` }).first().click()
}
const isNew = async (p: Page) => (await p.locator('.slash-line').count()) === 0
for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!stills)(`stills: slash commands on a phone, as the app with the keyboard up, ${theme}`, async () => {
    const p = await chat(PHONE, { theme, app: { ios: true }, storage: { 'slash-used': JSON.stringify({ 'bot:set-model': 3, 'bot:sign-in': 2, 'bot:file-report': 1 }) } })
    await keyboardOver(p)
    await box(p).fill('/')
    await p.locator('.palette.commands .slash-item').first().waitFor()
    await still(p, `slash-picker-${theme}`)
    await opened(p, 'set-model')
    if (await isNew(p)) {
      await pill(p, 'variant').click()
      await choices(p).locator('.slash-item').first().waitFor()
    } else await p.locator('.slash-line [data-option="variant"]').focus()
    await still(p, `slash-optional-${theme}`)
    if (await isNew(p)) await leave(p)
    else await p.keyboard.press('Escape')
    await opened(p, 'file-report')
    if (await isNew(p)) {
      await run(p).click()
      await p.locator('.slash-head-line.missing').waitFor()
    } else await p.locator('.slash-hint').waitFor()
    await still(p, `slash-required-${theme}`)
    // Many options: the row scrolled to a later one.
    if (await isNew(p)) {
      await p.keyboard.type('Weekly numbers days: 7')
      await p.locator('.slash-pill.on', { hasText: 'days' }).waitFor()
      await still(p, `slash-many-${theme}`)
    }
    await p.context().close()
  }, 120_000)
}
test.skipIf(!stills)('stills: slash commands on an iPad and a computer', async () => {
  for (const theme of ['vocorum', 'dark'] as const)
    for (const [name, size, touch] of [['ipad', IPAD, true], ['desktop', 'desktop', false]] as const) {
      const p = await chat(size, { touch, theme, storage: { 'slash-used': JSON.stringify({ 'bot:set-model': 3, 'bot:sign-in': 2, 'bot:file-report': 1 }) } })
      await box(p).fill('/')
      await p.locator('.palette.commands .slash-item').first().waitFor()
      await still(p, `slash-picker-${name}-${theme}`)
      await opened(p, 'set-model')
      if (await isNew(p)) {
        await pill(p, 'model').click()
        await choices(p).locator('.slash-item').first().waitFor()
      }
      await still(p, `slash-optional-${name}-${theme}`)
      await p.context().close()
    }
}, 180_000)
