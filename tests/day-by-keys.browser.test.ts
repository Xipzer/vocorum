// A day on a computer without the mouse: every daily thing once, with keys only. At each step the focus is on something that is
// there to be seen; where something closes, it is back at what opened it, or in the message box when nothing else had it.
import { afterAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { fillSurfaces, type Filled } from './surfaces-kit.ts'

let all: Promise<{ f: Fold; s: Filled }> | undefined
afterAll(async () => { await (await all)?.f.stop() })

const focus = (p: Page) => p.evaluate(() => {
  const el = document.activeElement as HTMLElement
  if (!el || el === document.body) return 'nothing'
  const r = el.getBoundingClientRect()
  if (r.bottom <= 0 || r.top >= innerHeight || r.width < 1 || el.closest('[aria-hidden="true"], [inert]')) return `out of sight: ${el.className}`
  return (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ')
})
const BOX = /^Message /
type Keys = { p: Page; /** Presses them, and has the focus come to rest on `on`. */ press: (keys: string, on: RegExp, say?: string) => Promise<void>; /** Goes on with one key until it is there. */ to: (on: RegExp, key?: string, most?: number) => Promise<void>; opens: (name: string | RegExp) => Promise<void>; closed: () => Promise<void> }
const day = (name: string, at: (f: Fold, s: Filled) => string, walk: (keys: Keys, f: Fold, s: Filled) => Promise<unknown>) => test.skipIf(!behaviour)(name, async () => {
  const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' }), layers = p.locator('[role="dialog"], [role="alertdialog"], [role="menu"], .side-panel, .workspace-pop')
  // Safari's engine stands for a Mac, which has no key of its own for a menu, and holds the app's shortcuts with Cmd.
  if (engine === 'webkit') {
    await p.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
    const press = p.keyboard.press.bind(p.keyboard)
    p.keyboard.press = (key, options) => press(key.replace('Control', 'Meta'), options)
  }
  try {
    await f.go(p, `#/c/${at(f, s)}`)
    await p.locator('.app > .chat .message').last().waitFor()
    await walk({ p,
      press: async (keys, on, say = keys) => { for (const key of keys.split(' ')) await p.keyboard.press(key); await expect.poll(() => focus(p), { message: `the focus after ${say}` }).toMatch(on) },
      to: async (on, key = 'Tab', most = 20) => {
        await atRest(p)
        for (let i = 0; i < most && !on.test(await focus(p)); i++) await p.keyboard.press(key)
        await expect.poll(() => focus(p), { message: `${most} times ${key}` }).toMatch(on)
      },
      opens: async (name) => { await p.getByRole('dialog', { name }).or(p.getByRole('alertdialog', { name })).or(p.getByRole('complementary', { name })).or(p.getByRole('menu', { name })).first().waitFor(); await atRest(p) },
      closed: async () => { await expect.poll(() => layers.count()).toBe(0) },
    }, f, s)
  } finally { await p.context().close() }
}, 60_000)
const at = (p: Page) => p.evaluate(() => /^#\/c\/(\d+)/.exec(location.hash)?.[1])
const box = (p: Page) => p.locator('.app > .chat .composer textarea').first()
/** To a message, from anywhere: F6 to the chat, the arrows from there. */
const message = async ({ p, to }: Keys, words: RegExp) => { await to(/^Messages$/, 'F6', 5); await p.keyboard.press('ArrowUp'); await to(words, 'ArrowUp', 8) }

day('to another chat and back: the box has the keyboard, and the app’s own keys are still its own', (f) => f.demo.website.id, async ({ p, press, opens, closed }, f, s) => {
  await press('Alt+ArrowDown', BOX)
  expect(await at(p)).toBe(s.quiet.id)
  await press('Alt+ArrowUp', BOX)
  expect(await at(p)).toBe(f.demo.website.id)
  await f.demo.kimaki.send('Something new')
  await p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"].unread`).waitFor()
  await press('Alt+Shift+ArrowUp', BOX)
  expect(await at(p)).toBe(f.demo.kimaki.id)
  await press('Control+Alt+ArrowUp Control+Alt+ArrowDown', BOX)
  await p.keyboard.press('Control+1'); await expect.poll(() => at(p)).toBe(undefined)
  await press('Control+2', BOX)
  // Nothing written yet: an Inbox, not Italic; a list of members, not Underline.
  await press('Control+i', /^Inbox$/); await opens('Inbox')
  await press('Escape', BOX); await closed()
  await p.keyboard.press('Control+u'); await opens('Members')
  await press('Escape', BOX); await closed()
  await press('Control+Comma', /^My Account$/); await press('Escape', BOX); await closed()
  await p.keyboard.type('a'); await p.keyboard.press('Control+i')
  expect(await box(p).inputValue()).toBe('a**')
})

day('Ctrl+K typed into at once: every letter arrives, Enter goes there and writes nothing', (f) => f.demo.website.id, async ({ p, press }, _, s) => {
  await p.keyboard.press('Control+k'); await p.keyboard.type('pier')
  expect(await p.locator('.switcher input').inputValue()).toBe('pier')
  await press('Enter', BOX)
  expect(await at(p)).toBe(s.pier.id)
  expect(await box(p).inputValue()).toBe('')
  await p.keyboard.type('and on'); expect(await box(p).inputValue()).toBe('and on')
  await press('Control+k', /./); await press('Escape', BOX)
  await press('Control+Slash', /^Keyboard shortcuts/); await press('Escape', BOX)
})

day('a message: answered, edited, reacted to, its menu, its bar, deleted', (f) => f.demo.website.id, async (keys, f) => {
  const { p, press, to, opens, closed } = keys, mine = /Track the importer/
  await message(keys, mine)
  await press('r', BOX); await p.getByText(/^Replying to/).first().waitFor(); await press('Escape', BOX)
  await message(keys, mine)
  await press('e', /^Edit Message$/); await p.keyboard.type(' now'); await press('Enter', /rollout now/)
  await press('+', /^Search emoji$/); await p.keyboard.type('rocket'); await press('Enter', /rollout now/)
  await p.locator('.message', { hasText: 'rollout now' }).getByRole('button', { name: /🚀|rocket/ }).waitFor()
  await press('+', /^Search emoji$/); await p.locator('.emoji-cell').first().waitFor(); await press('ArrowDown', /./); expect(await p.locator('.emoji-cell:focus').count()).toBe(1); await press('Escape', /rollout now/)
  await press('Shift+F10', /^Add Reaction$/); await press('ArrowDown', /^Edit Message$/); await press('Escape', /rollout now/)
  // The bar goes with the focus: from the menu of its button back to the message it was on.
  await to(/^More$/, 'Tab', 12); await press('Enter', /^Add Reaction$/); await press('Escape', /rollout now/)
  await press('Delete', /^Delete message\?/); await press('Escape', /rollout now/); await closed()
  await press('Delete', /^Delete message\?/); await opens(/^Delete message/); await p.waitForTimeout(350)
  await press('Enter', /^Messages$|^owner|^Workstation/); await closed()
  // The last one of his own, from the empty box.
  await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.owner, content: 'One more for the list' })
  await p.locator('.message', { hasText: 'One more for the list' }).waitFor()
  await p.keyboard.type('x'); await press('Backspace', BOX); await press('ArrowUp', /^Edit Message$/); await press('Escape', /One more for the list/)
})

day('an agent’s question is answered from the box', (_, s) => s.cards.id, async ({ p, press, to }) => {
  await p.keyboard.type('x'); await press('Backspace', BOX)
  await to(/^Pick the parts$/, 'Shift+Tab', 30)
  await press('Enter', /^Reader$/); await press('Space', /^Reader$/); await press('ArrowDown Space', /^Writer$/)
  await to(/^Cancel$/, 'Tab', 4); await press('Enter', /^Pick the parts$/)
})

day('F6 goes to the bar of his own too: Agents and back, and Tab stays in what is open', (f) => f.demo.website.id, async ({ p, press, to, opens, closed }) => {
  await to(/^Settings$/, 'F6', 4)
  for (const [what, panel] of [[/^Agents/, 'Agents'], [/^Machines/, 'Machines'], [/^Inbox/, 'Inbox']] as const) {
    await to(what, 'Tab', 8); await press('Enter', new RegExp(`^${panel}$`)); await opens(panel)
    const stops = new Set<string>()
    for (let i = 0; i < 40; i++) { await p.keyboard.press('Tab'); expect(await p.evaluate(() => Boolean(document.activeElement?.closest('.side-panel'))), `Tab in ${panel}`).toBe(true); stops.add(await focus(p)) }
    expect(stops.size).toBeGreaterThan(2)
    await press('Escape', what); await closed()
  }
  await to(/^Agents/, 'Shift+Tab', 8); await press('Enter', /^Agents$/); await to(/^Open to answer/, 'Tab', 12)
  await press('Enter', BOX)
})

day('Settings: the arrows go through its pages, and round by Tab the search is in view', (f) => f.demo.website.id, async ({ p, press, to, closed }) => {
  await press('Control+Comma', /^My Account$/)
  await to(/^Appearance$/, 'ArrowDown', 12); await press('Enter', /^Appearance$/)
  await p.locator('.settings-theme').first().waitFor()
  await press('Shift+Tab', /./); await press('Tab', /^Appearance$/)
  await to(/^Help$/, 'ArrowDown', 25)
  await to(/^Search settings$/, 'Tab', 60)
  await press('Escape', BOX); await closed()
})

day('what waits, a file, search and Help', (_, s) => s.queue.id, async (keys, f, s) => {
  const { p, press, to, closed } = keys
  await to(/^Messages$/, 'F6', 5); await to(/queued$/, 'Tab', 14)
  await press('Enter', /^Prompt queue/); await to(/^Move first$/, 'Tab', 4); await press('Escape', /queued$/)
  await f.go(p, `#/c/${s.cards.id}`)
  await to(/^Messages$/, 'F6', 6); await to(/^Harbour timetable$/, 'Tab', 14)
  await press('Enter', /^Workspace$/); await press('Escape', /^Harbour timetable$/); await closed()
  await press('Control+f', /^Search messages$/); await p.keyboard.type('harbour')
  await p.locator('.search-panel .result').first().waitFor(); await to(/Jump$/, 'Tab', 25); await press('Enter', /./); await press('Escape', /./)
  await press('Control+Comma', /^My Account$/); await to(/^Help$/, 'ArrowDown', 20); await press('Enter', /^Search in Help$/)
})

day('fast and held keys do everything once', (f) => f.demo.website.id, async ({ p, press }) => {
  await press('Control+Comma', /^My Account$/); await press('Escape Escape Escape', BOX)
  await p.keyboard.type('twice'); await p.keyboard.press('Enter'); await p.keyboard.press('Enter')
  await p.locator('.message', { hasText: 'twice' }).waitFor(); await p.waitForTimeout(500)
  expect(await p.locator('.message', { hasText: 'twice' }).count()).toBe(1)
  await press('F6 F6', /website/)
  for (let i = 0; i < 40; i++) await p.keyboard.down('ArrowDown')
  await p.keyboard.up('ArrowDown')
  await expect.poll(() => focus(p)).not.toMatch(/nothing|out of sight/)
})

day('Ctrl+Shift+U opens the choice of files at once, and a jump to a server goes from the box as well', (f) => f.demo.website.id, async ({ p, press }) => {
  await p.keyboard.type('Half a line')
  const asked = p.waitForEvent('filechooser')
  await p.keyboard.press('Control+Shift+KeyU')
  await (await asked).setFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('One') })
  await p.getByText('plan.txt').first().waitFor()
  expect(await p.getByRole('menu').count()).toBe(0)
  await press('Shift+Tab Tab', /./)
  await box(p).focus()
  await p.keyboard.press('Control+1'); await expect.poll(() => at(p)).toBe(undefined)
  await press('Control+2', BOX)
  expect(await box(p).inputValue()).toBe('Half a line')
})

day('a reminder is made, and what waits is taken out of the queue', (f) => f.demo.website.id, async (keys, f, s) => {
  const { p, press, to, closed } = keys, words = /Have a look at the numbers|importer|One more/
  await message(keys, words)
  await press('Shift+F10', /^Add Reaction$/); await to(/^Create Reminder/, 'ArrowDown', 20)
  await press('Enter', /./, 'Enter on Create Reminder'); await to(/hour/i, 'ArrowDown', 6)
  await press('Enter', words, 'the reminder’s time'); await closed()
  await f.go(p, `#/c/${s.queue.id}`)
  await to(/^Messages$/, 'F6', 5); await to(/queued$/, 'Tab', 14); await press('Enter', /^Prompt queue/)
  const sent: string[] = []
  p.on('request', (r) => { if (r.url().endsWith('/queue/actions')) sent.push(`${r.postDataJSON().action} ${r.postDataJSON().item}`) })
  await to(/^(Remove|Delete)$/, 'Tab', 6); await press('Enter', /^Delete from queue/)
  await p.waitForTimeout(350)
  await press('Enter', /./, 'the answer'); await expect.poll(() => sent).toEqual(['remove q1'])
})

day('what the mouse presses gets no ring: not as its dialog goes, nor as the window is left and come back to', (f) => f.demo.website.id, async ({ p, press, opens, closed }) => {
  const ring = () => p.evaluate(() => document.documentElement.hasAttribute('data-keys'))
  await p.keyboard.press('Control+Slash'); await opens('Keyboard shortcuts')
  await p.getByRole('dialog').getByRole('button', { name: 'Close' }).click(); await closed()
  expect(await ring()).toBe(false)
  await p.locator('.chat-header button[aria-label]').last().click()
  expect(await ring()).toBe(false)
  await p.evaluate(() => { const at = document.activeElement as HTMLElement; dispatchEvent(new Event('blur')); at?.blur(); dispatchEvent(new Event('focus')); at?.focus() })
  expect(await ring()).toBe(false)
  await press('Tab', /./); expect(await ring()).toBe(true)
  await p.locator('.app > .chat .message').last().click({ position: { x: 300, y: 4 } })
  expect(await ring()).toBe(false)
})

test.skipIf(!behaviour)('a Mac: Cmd alone is the app’s, and Ctrl with a letter stays with the field', async () => {
  const { f } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  await p.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const field = box(p)
    await field.click(); await p.keyboard.type('One line')
    await p.evaluate(() => { const w = window as unknown as { taken: string[] }; w.taken = []; addEventListener('keydown', (e) => { if (e.defaultPrevented) w.taken.push(e.key) }) })
    for (const key of 'aebfkinpu,/1'.split('')) await field.dispatchEvent('keydown', { key, code: /[a-z]/.test(key) ? `Key${key.toUpperCase()}` : '', ctrlKey: true, bubbles: true, cancelable: true })
    expect(await p.evaluate(() => (window as unknown as { taken: string[] }).taken)).toEqual([])
    expect(await p.locator('[role="dialog"], [role="menu"], .side-panel').count()).toBe(0)
    expect([await field.inputValue(), await at(p)]).toEqual(['One line', f.demo.website.id])
    for (const [key, opens] of [['k', '.switcher'], [',', '.settings-layer'], ['f', '.search-panel']] as const) {
      await p.keyboard.press(`Meta+${key}`); await p.locator(opens).waitFor(); await atRest(p)
      await p.keyboard.press('Escape'); await p.locator(opens).waitFor({ state: 'detached' })
    }
  } finally { await p.context().close() }
}, 60_000)
