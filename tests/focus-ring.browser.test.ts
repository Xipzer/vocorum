// The blue ring round the whole chat, on an iPhone: a message was held and deleted, and the
// chat took its focus and drew a ring until the box was tapped. A ring says where the keyboard is. It shows
// while he moves with one (Tab, the arrows, F6) and never after a tap, a click or the trackpad, on any
// element, whatever gave that element the focus (web/src/last-input.ts). Where the focus goes is as it was.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, overlayOn, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'
import { where } from './gone-focus-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const FOCUSABLE = 'button, a[href], select, summary, input[type=checkbox], input[type=radio], [tabindex], [data-live-rows]'
// What draws a ring on an element: its outline, or its shadow, its own or that of its ::before and ::after.
// `sweep` hands the focus to everything in view, as code does after a tap, and names what then looks ringed.
const kit = (p: Page) => p.addInitScript(() => {
  const look = (el: Element) => ['', '::before', '::after'].map((part) => {
    const s = getComputedStyle(el, part || null)
    if (part && s.content === 'none') return ''
    return `${s.outlineStyle === 'none' || !parseFloat(s.outlineWidth) ? '' : `outline ${s.outlineColor}`}|${s.boxShadow}|${s.borderColor}`
  }).join(' / ')
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').split(' ').slice(0, 3).join('.')}[${el.getAttribute('aria-label') ?? el.getAttribute('role') ?? ''}]`
  const outlined = (el: Element) => look(el).includes('outline')
  Object.assign(window, { rings: {
    // Around what has the focus, or, on a control with a face of its own (a server in the rail), around that.
    now: () => { const out: string[] = [], at = document.activeElement; for (let el = at; el && el !== document.body; el = el.parentElement) if (outlined(el)) out.push(name(el)); if (at?.matches('button, a')) for (const el of at.querySelectorAll('*')) if (outlined(el)) out.push(name(el)); return out },
    sweep: (focusable: string) => {
      const still = document.createElement('style'); still.textContent = '*, *::before, *::after { transition: none !important; animation: none !important }'; document.head.append(still)
      const drawn: string[] = []; let tried = 0
      for (const el of document.querySelectorAll<HTMLElement>(focusable)) {
        const b = el.getBoundingClientRect()
        if (el.matches(':read-write, :disabled') || el.closest('[inert], [aria-hidden="true"]') || !b.width || !b.height || b.bottom < 0 || b.top > innerHeight || b.right < 0 || b.left > innerWidth) continue
        ;(document.activeElement as HTMLElement | null)?.blur?.()
        const rest = look(el)
        el.focus({ preventScroll: true })
        if (document.activeElement !== el) continue
        tried++
        if (look(el) !== rest) drawn.push(name(el))
        el.blur()
      }
      still.remove()
      return { tried, drawn: [...new Set(drawn)] }
    },
  } })
})
type Rings = { rings: { now: () => string[]; sweep: (s: string) => { tried: number; drawn: string[] } } }
const now = (p: Page) => p.evaluate(() => (window as unknown as Rings).rings.now())
const sweep = (p: Page) => p.evaluate((s) => (window as unknown as Rings).rings.sweep(s), FOCUSABLE)

const phone = async () => { const p = await f.page('phone', { theme: 'dark' }, { ios: true }); await kit(p); return p }
const own = (content: string) => f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.owner, content })
const gone = (p: Page, id: string) => p.locator(`#m-${id}`).waitFor({ state: 'detached' })
const sheet = (p: Page) => p.locator('.sheet-layer.phone')

test.skipIf(!behaviour)('an iPhone: a message held and deleted leaves no ring round the chat, nor does a message that arrives, nor Back and another chat', async () => {
  const p = await phone()
  try {
    const m = await own('Held, and then deleted')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await overlayOn(p)
    // A tap on it first gives it the focus, as his did (the way of a finger, no ring).
    await p.locator(`#m-${m.id}`).tap()
    expect(await where(p)).toBe('list message')
    expect(await now(p)).toEqual([])
    await holdRow(p.locator(`#m-${m.id}`))
    await sheet(p).locator('.sheet-item', { hasText: 'Delete Message' }).tap()
    await sheet(p).locator('.sheet-answer', { hasText: 'Yes' }).tap()
    await gone(p, m.id)
    await sheet(p).waitFor({ state: 'detached' })
    // The chat keeps his place, for VoiceOver and the next key, and says nothing of it.
    expect(await where(p)).toBe('list messages')
    expect(await now(p)).toEqual([])
    const next = await f.demo.website.send('And one arrives')
    await p.locator(`#m-${next.id}`).waitFor()
    expect(await now(p)).toEqual([])
    await p.locator('.chat-header .menu').tap()
    await p.locator('.app > .sidebar:not([aria-hidden=true])').waitFor()
    expect(await now(p)).toEqual([])
    await p.locator(`.channel-list [data-nav="${f.demo.kimaki.id}"]`).filter({ visible: true }).first().tap()
    await p.locator('.app > .chat:not([aria-hidden=true]) .message').last().waitFor()
    await p.waitForTimeout(400)
    expect(await now(p)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPhone: a held message whose sheet he put away, then gone; a reaction tapped off: no ring', async () => {
  const p = await phone()
  try {
    const m = await own('Held, put away, then gone')
    const liked = await f.demo.website.send('Tap this reaction off')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await overlayOn(p)
    await p.locator(`#m-${liked.id}`).waitFor()
    await holdRow(p.locator(`#m-${m.id}`))
    await sheet(p).locator('.sheet').waitFor()
    await sheet(p).tap({ position: { x: 20, y: 60 } })
    await sheet(p).waitFor({ state: 'detached' })
    expect(await now(p)).toEqual([])
    expect(await p.evaluate(async ([c, id]) => (await fetch(`/client/channels/${c}/messages/${id}`, { method: 'DELETE' })).status, [f.demo.website.id, m.id])).toBeLessThan(300)
    await gone(p, m.id)
    await p.waitForTimeout(100)
    expect(await now(p)).toEqual([])
    expect(await p.evaluate(async ([c, id]) => (await fetch(`/client/channels/${c}/messages/${id}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT' })).status, [f.demo.website.id, liked.id])).toBeLessThan(300)
    const pills = p.locator(`#m-${liked.id} .reaction:not(.add)`)
    await pills.first().waitFor()
    await pills.first().focus()
    await pills.first().tap()
    await expect.poll(() => pills.count()).toBe(0)
    await p.waitForTimeout(100)
    expect(await now(p)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPad, by keyboard, trackpad and finger in turns: the ring is the keyboard\'s, and the focus stays where it was', async () => {
  const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, { touch: true, ios: true })
  await kit(p)
  try {
    const m = await own('One line among others')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${m.id}`).waitFor()
    const at = () => p.evaluate(() => { const a = document.activeElement!; return `${a.tagName} ${a.getAttribute('aria-label') ?? a.className}` })
    await p.mouse.move(700, 400)
    await p.keyboard.press('F6')
    await p.keyboard.press('Tab')
    const held = await at()
    expect((await now(p)).length, `a ring on ${held}`).toBeGreaterThan(0)
    // A nudged desk, then a move of the trackpad.
    await p.mouse.move(702, 401)
    expect((await now(p)).length).toBeGreaterThan(0)
    await p.mouse.move(760, 460)
    expect(await now(p)).toEqual([])
    expect(await at()).toBe(held)
    await p.keyboard.press('Tab')
    const second = await at()
    expect((await now(p)).length, `a ring on ${second}`).toBeGreaterThan(0)
    // A finger, on nothing: only the ring goes.
    await p.evaluate(() => window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 9, isPrimary: true })))
    expect(await now(p)).toEqual([])
    expect(await at()).toBe(second)
    // Typing starts none: his words, and the arrows of the caret.
    const box = p.locator('.footer .composer textarea').first()
    await box.tap()
    await p.keyboard.type('two words')
    await p.keyboard.press('ArrowLeft')
    expect(await p.evaluate(() => document.documentElement.hasAttribute('data-keys'))).toBe(false)
    await p.keyboard.press('Tab')
    expect((await now(p)).length, 'a ring on what Tab reaches from the box').toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Option with Tab, a Mac\'s way to every control, rings what it reaches', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  await kit(p)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-history .message').first().waitFor()
    await p.locator('.chat-title').first().focus()
    expect(await now(p)).toEqual([])
    // As WebKit moves it, which Chromium does not do for this pair of keys.
    await p.keyboard.press('Alt+Tab')
    expect(await p.evaluate(() => document.documentElement.hasAttribute('data-keys'))).toBe(true)
    await p.locator('.chat-title').first().focus()
    expect((await now(p)).length).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 60_000)

for (const [device, size, touch] of [['a phone', 'phone', true], ['a computer', 'desktop', false]] as const) {
  test.skipIf(!behaviour)(`${device}: nothing in view is ringed by a focus given after a ${touch ? 'tap' : 'click'}, and Tab rings what it reaches`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch, ios: touch })
    await kit(p)
    try {
      const m = await own('A line to press')
      await f.go(p, `#/c/${f.demo.website.id}`)
      const row = p.locator(`#m-${m.id}`)
      await row.waitFor()
      const press = () => touch ? row.tap({ position: { x: 80, y: 8 } }) : row.click({ position: { x: 80, y: 8 } })
      const tried: Record<string, number> = {}
      const look = async (view: string) => { const s = await sweep(p); tried[view] = s.tried; expect(s.drawn, view).toEqual([]) }
      await press()
      await look('chat')
      if (touch) { await holdRow(row); await sheet(p).locator('.sheet').waitFor(); await sheet(p).locator('.sheet').tap({ position: { x: 180, y: 6 } }) } else await row.click({ button: 'right' })
      await p.locator('.sheet .sheet-item').first().waitFor()
      await look('message menu')
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      if (touch) { await p.locator('.chat-header .menu').tap(); await p.locator('.app > .sidebar:not([aria-hidden=true])').waitFor(); await look('channels') }
      const on = (l: Locator) => touch ? l.tap() : l.click()
      await on(p.locator('.agents-button').filter({ visible: true }).first())
      await p.locator('.agents-panel').waitFor()
      await look('agents')
      await p.keyboard.press('Escape')
      await p.locator('.agents-panel').waitFor({ state: 'detached' })
      await on(p.locator('.user-panel-me').filter({ visible: true }).first())
      await p.locator('.sheet, .self-card').first().waitFor()
      await look('his card')
      if (!touch) { await p.keyboard.press('Escape'); await p.locator('.self-card').waitFor({ state: 'detached' }); await on(p.getByRole('button', { name: 'Settings', exact: true })) }
      await on(p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).first())
      await p.getByRole('dialog', { name: 'Settings' }).waitFor()
      await look('settings')
      console.log(device, JSON.stringify(tried))
      for (const n of Object.values(tried)) expect(n).toBeGreaterThan(2)
      const seen: boolean[] = []
      for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); seen.push((await p.evaluate(() => document.activeElement === document.body || document.activeElement!.matches(':read-write'))) || (await now(p)).length > 0) }
      expect(seen.filter(Boolean).length, 'Tab shows where it is').toBeGreaterThanOrEqual(5)
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour)('a control that ends where its box cuts has the ring on itself, whole, and one with room has it round itself', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(() => {
      const one = (kind: string, room: number) => `<div style="overflow:hidden;display:inline-flex;padding:${room}px"><button class="${kind}">Copy</button></div>`
      const box = document.createElement('div')
      box.id = 'edges'
      box.style.cssText = 'position:fixed;left:400px;top:300px;z-index:99'
      box.innerHTML = ['button', 'icon-button', 'link-button', 'button primary', 'button success', 'button danger'].flatMap((kind) => [one(kind, 0), one(kind, 8)]).join('')
      document.body.append(box)
      box.querySelector('button')!.focus()
    })
    await p.keyboard.press('Tab'); await p.keyboard.press('Shift+Tab')
    const got: string[] = []
    for (let i = 0; i < 12; i++) {
      got.push(await p.evaluate(() => { const s = getComputedStyle(document.activeElement!); return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineOffset}${s.outlineColor === s.color ? ', as its words' : ''}` }))
      if (process.env['RING_SHOT']) await p.screenshot({ path: `${process.env['RING_SHOT']}/ring-${i}.png`, clip: { x: 390, y: 285, width: 760, height: 70 } })
      await p.keyboard.press('Tab')
    }
    const round = 'solid 2px 2px'
    expect(got).toEqual([...Array.from({ length: 3 }, () => ['solid 2px -2px', round]).flat(), ...Array.from({ length: 3 }, () => ['solid 2px -4px, as its words', round]).flat()])
  } finally { await p.context().close() }
}, 60_000)
