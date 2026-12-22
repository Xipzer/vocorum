// The rule for whatever comes up over the page on a phone (his rulings of 12, 14 and 15 Dec: they
// "are essentially the same surface"): no X on it, a flick down from any row of it takes it away, a tap on
// what shows above it takes it away and presses nothing there, and Back takes it away and it alone.
// It was fixed one drawer at a time and came back on the next (upgrade-21dec/recurring.md 7): so every
// one of them is here, and a new one is one line. As the app on a phone, in both engines.
// And none of them switches a part of the page off as a whole (`inert`) as it comes or goes: WebKit then styles,
// lays out and paints all of that part again, 40 ms in a chat of 60, in the frame the move should begin.
// And what goes, goes: neither the card nor the dark behind it is there in one frame and not in the next.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { FLICK, settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const CARD = '.sheet-layer.phone > .sheet, .overlay > .modal, .side-panel, .settings-layer'
const hold = async (p: Page, selector: string) => {
  const el = p.locator(selector).locator('visible=true').first()
  await el.waitFor()
  await el.evaluate((node) => { const r = node.getBoundingClientRect(); node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0, clientX: r.x + Math.min(40, r.width / 2), clientY: r.y + r.height / 2 })) })
}
const item = async (p: Page, name: string | RegExp) => { await rest(p); await p.locator('.sheet-layer').getByRole('menuitem', { name }).first().tap() }
const list = async (p: Page) => { if (!(await p.locator('.sidebar.open').count())) await p.locator('.chat-header .menu').tap(); await p.locator('.sidebar.open').waitFor(); await rest(p) }
const rest = async (p: Page) => { await p.waitForTimeout(80); await settle(p) }
const me = async (p: Page) => { await list(p); await p.locator('.sidebar .user-panel-me').tap(); await p.locator('.sheet.self-sheet').waitFor(); await rest(p) }

const SHEETS: Record<string, (p: Page) => Promise<unknown>> = {
  "a message's sheet": (p) => hold(p, '.chat-history .message .markdown'),
  'its emoji': async (p) => { await hold(p, '.chat-history .message .markdown'); await rest(p); await p.locator('.sheet-quick.add').tap(); await p.locator('.sheet-layer .emoji-picker').waitFor() },
  "someone's profile": (p) => p.locator('.chat-history .message .avatar').locator('visible=true').first().tap(),
  "the chat's page": (p) => p.locator('.chat-header .chat-title').tap(),
  "the channel's topic": async (p) => { await p.locator('.chat-header .chat-title').tap(); await rest(p); await p.locator('.channel-page-topic').tap(); await p.locator('.sheet.topic-sheet').waitFor() },
  "a channel's sheet": async (p) => { await list(p); await hold(p, `.channel-list [data-nav="${f.demo.kimaki.id}"]`) },
  "a thread's sheet": async (p) => { await list(p); await hold(p, `.channel-list [data-nav="${f.demo.thread.id}"]`) },
  "a category's sheet": async (p) => { await list(p); await hold(p, '.channel-list .category-name') },
  "the server's sheet": async (p) => { await list(p); await p.locator('.sidebar .side-title').locator('visible=true').first().tap() },
  'his profile': me,
  'his status': async (p) => { await list(p); await hold(p, '.sidebar .user-panel-me') },
  'the Inbox': async (p) => { await list(p); await p.locator('.sidebar .user-panel .inbox-button').tap() },
  Agents: async (p) => { await list(p); await p.locator('.sidebar .user-panel .agents-button').tap() },
  Settings: async (p) => { await me(p); await p.locator('.sheet.self-sheet').getByRole('button', { name: /^Settings/ }).first().tap(); await p.locator('.settings-layer').waitFor() },
  'Create Channel': async (p) => { await list(p); await hold(p, '.channel-list .category-name'); await item(p, 'Create Channel'); await p.locator('.modal.create-channel').waitFor() },
  'Delete Message': async (p) => { await hold(p, '.chat-history .message .markdown'); await item(p, 'Delete Message'); await p.locator('.sheet.confirm').waitFor() },
}

const phone = async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport'] })
  await p.addInitScript(() => {
    // What reaches the page behind the layers: a click there has pressed something.
    const w = window as unknown as { behind: string[]; switched: string[] }
    w.behind = []
    w.switched = []
    new MutationObserver((all) => { for (const { target } of all) if (target instanceof Element && target.querySelectorAll('*').length > 20) w.switched.push(`${target.id}.${target.className}`) })
      .observe(document, { subtree: true, attributes: true, attributeFilter: ['inert'] })
    document.addEventListener('click', (e) => { if (e.isTrusted && e.target instanceof Element && !e.target.closest('.sheet-layer, .overlay, .settings-layer, .panel-shield')) w.behind.push(e.target.className?.toString() || e.target.tagName) }, true)
  })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-history .message .markdown').last().waitFor()
  await rest(p)
  return p
}
const away = async (p: Page) => {
  for (let i = 0; i < 4 && (await cards(p)); i++) { await p.keyboard.press('Escape'); await rest(p) }
  if (await cards(p)) await f.go(p, `#/c/${f.demo.kimaki.id}`)
}
// A panel in a sheet is that sheet.
const cards = (p: Page) => p.locator(CARD).locator('visible=true').evaluateAll((all, CARD) => all.filter((el) => !el.parentElement!.closest(CARD)).length, CARD)
const switched = (p: Page) => p.evaluate(() => [...new Set((window as unknown as { switched: string[] }).switched.splice(0))])
// Each frame until the top card is gone: how much of it stands on the screen, and how dark it is behind it (0 to 1).
const film = (p: Page) => p.evaluate((CARD) => {
  const el = [...document.querySelectorAll<HTMLElement>(CARD)].filter((el) => el.getClientRects().length && !el.parentElement!.closest(CARD)).at(-1)!
  const layer = el.closest('.sheet-layer, .overlay'), tall = el.offsetHeight
  const dark = (of: Element | null, part?: string) => {
    const s = of && getComputedStyle(of, part)
    return s && (!part || s.content !== 'none') && s.display !== 'none' && s.backgroundColor !== 'rgba(0, 0, 0, 0)' ? Number(s.opacity) : 0
  }
  const last = { card: 1, dark: 0, frames: 0 }
  ;(window as unknown as { last: typeof last }).last = last
  const step = () => {
    if (!el.isConnected) return
    const outer = layer ? Number(getComputedStyle(layer).opacity) : 1
    // Down, or off to the right (a page).
    const r = el.getBoundingClientRect(), left = Math.min((innerHeight - r.top) / tall, (innerWidth - r.left) / r.width)
    last.card = Math.max(0, Math.min(1, left)) * Number(getComputedStyle(el).opacity) * outer
    last.dark = Math.max(dark(layer) * outer, dark(layer, '::before') * outer, dark(document.querySelector('.settings-dim')), dark(document.querySelector('.panel-shield')))
    last.frames++
    requestAnimationFrame(step)
  }
  step()
}, CARD)
// The dark behind a panel is still there until it is gone (Panels.tsx PanelShield): to go with it, as a dialog's.
const DARK_STAYS = new Set(['Agents'])
const last = (p: Page) => p.evaluate(() => (window as unknown as { last: { card: number; dark: number; frames: number } }).last)
// The top one: its box, its visible X if it has one, and a row in it a finger can take.
const top = (p: Page) => p.evaluate((CARD) => {
  const all = [...document.querySelectorAll<HTMLElement>(CARD)].filter((el) => el.getClientRects().length && !el.closest('[data-leaving]') && !el.parentElement!.closest(CARD))
  const el = all.at(-1)!, r = el.getBoundingClientRect(), foot = Math.min(r.bottom, innerHeight)
  const seen = (b: Element) => { const s = getComputedStyle(b), q = b.getBoundingClientRect(); return q.width > 1 && q.height > 1 && Number(s.opacity) > 0.05 && s.visibility === 'visible' && !/^rect\(0/.test(s.clip) && !(s.color === 'rgba(0, 0, 0, 0)') }
  const x = [...el.querySelectorAll<HTMLElement>('button')].filter((b) => b.dataset['mode'] !== 'pushed' && /^close\b/i.test(b.getAttribute('aria-label') ?? b.textContent ?? '') && b.querySelector('svg') && seen(b) && b.getBoundingClientRect().top - r.top < 80).map((b) => b.className)
  // A row or a line of text; a card that has none (a form, a question) is taken by its own surface.
  let row: { x: number; y: number } | null = null, bare: { x: number; y: number } | null = null
  for (let y = r.top + Math.min(110, (foot - r.top) * 0.4); y < foot - 24 && !row; y += 10) {
    const at = document.elementFromPoint(innerWidth / 2, y)
    if (!at || !el.contains(at) || at.closest('input, textarea, select, [contenteditable=true], [role=slider], [data-drag-handle]')) continue
    if (at.closest('button, a, li, [role=menuitem], [role=row], label, p')) row = { x: innerWidth / 2, y }
    else bare ??= { x: innerWidth / 2, y }
  }
  row ??= bare
  return { x, row, y: Math.round(r.top), what: `${el.className}` }
}, CARD)

for (const [name, open] of Object.entries(SHEETS))
  test.skipIf(!behaviour)(`as the app on a phone, ${name}: no X, a flick from a row, a tap above and Back each take it away, and it alone`, async () => {
    const p = await phone()
    try {
      for (const way of ['flick', 'tap above', 'back']) {
        await open(p)
        await rest(p)
        expect(await cards(p), `${name}: open`).toBeGreaterThan(0)
        const t = await top(p), n = await cards(p)
        expect(t.x, `${t.what}: no X`).toEqual([])
        await p.evaluate(() => { (window as unknown as { behind: string[] }).behind.length = 0 })
        expect.soft(await switched(p), `${name}: switched off as it came`).toEqual([])
        await film(p)
        if (way === 'flick') {
          expect(t.row, `${t.what}: a row to take, ${t.y}`).not.toBeNull()
          await stroke(p, t.row!, 'down', FLICK)
        } else if (way === 'tap above') {
          // A page of its own height has nothing above it to tap.
          if (t.y < 20) { await p.evaluate(() => history.back()); await expect.poll(() => cards(p)).toBe(n - 1); await away(p); continue }
          await p.touchscreen.tap(195, Math.round(t.y / 2))
        } else await p.evaluate(() => history.back())
        await expect.poll(() => cards(p), { message: `${name}, ${way}: gone` }).toBe(n - 1)
        const end = await last(p)
        if (way === 'flick') expect.soft(Math.max(end.card, DARK_STAYS.has(name) ? 0 : end.dark), `${name}, ${way}: in its last frame ${JSON.stringify(end)}`).toBeLessThan(0.35)
        await rest(p)
        expect(await p.evaluate(() => (window as unknown as { behind: string[] }).behind), `${name}, ${way}: nothing pressed behind it`).toEqual([])
        expect.soft(await switched(p), `${name}, ${way}: switched off as it went`).toEqual([])
        // Whatever it stood over, away too, for the next way.
        await away(p)
      }
    } finally { await p.context().close() }
  }, 90_000)
