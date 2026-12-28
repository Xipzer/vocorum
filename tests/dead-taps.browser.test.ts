import { afterAll, beforeAll, expect, test } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { listedThread } from './helpers.ts'

// A press counts for what the finger went down on (web/src/dead-taps.ts), with the browser's own input: a finger's in
// Chromium (WebKit's test browser gives whole taps only), a mouse's in both.

let f: Fold
const threads: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  await f.hub.telemetry.set(true)
  for (const name of ['Harbour lamps', 'Tide tables', 'Rope store']) {
    const thread = await f.demo.website.threads.create({ name })
    await thread.send(`About ${name}`)
    threads.push(thread.id)
  }
}, 60_000)
afterAll(async () => { await f?.stop() })

type Hand = { down: () => Promise<unknown>; up: () => Promise<unknown> }
async function hand(p: Page, on: Locator, touch: boolean): Promise<Hand> {
  const box = (await on.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
  if (!touch) return { down: async () => { await p.mouse.move(x, y); await p.mouse.down() }, up: () => p.mouse.up() }
  const cdp = await p.context().newCDPSession(p)
  return {
    down: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }),
    up: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
  }
}
/** Every click there is, by the words of what it fell on. */
const clicks = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { heard: string[] }
  w.heard = []
  document.addEventListener('click', (e) => { w.heard.push((e.target as Element).closest('button, a')?.textContent?.trim() ?? '(nothing)') })
})
const heard = (p: Page) => p.evaluate(() => (window as unknown as { heard: string[] }).heard)
const open = (p: Page) => p.evaluate(() => location.hash)
/** Something comes in above it, as a new row does. */
const pushDown = (on: Locator, px = 60) => on.evaluate((el, px) => {
  const room = document.createElement('div')
  room.style.cssText = `flex: none; height: ${px}px`
  el.before(room)
}, px)

for (const [kind, touch] of [['finger, phone', true], ['mouse, computer', false]] as const) {
  const runs = behaviour && !(touch && engine === 'webkit')
  const start = async () => {
    const p = await f.page(touch ? 'phone' : 'desktop', {}, { ...(touch && { touch: true, ios: true }), motion: 'reduced' })
    // With motion the rows glide, and how far one has got within a press depends on the machine.
    await f.go(p, touch ? '' : '#/x/terminal')
    if (touch && !(await p.locator('.sidebar.open').count())) await p.locator('.chat-header .menu').tap()
    const row = await listedThread(p, 'Tide tables')
    await p.waitForTimeout(700)
    await clicks(p)
    return { p, row }
  }

  test.runIf(runs)(`${kind}: a row pushed away under the press opens, once`, async () => {
    const { p, row } = await start()
    try {
      const by = await hand(p, row, touch)
      await by.down()
      const was = (await row.boundingBox())!.y
      await pushDown(row)
      await p.waitForTimeout(60)
      expect((await row.boundingBox())!.y - was).toBeGreaterThan(50)
      await by.up()
      await expect.poll(() => open(p)).toContain(threads[1])
      await p.waitForTimeout(400)
      expect(await heard(p)).toHaveLength(1)
    } finally { await p.context().close() }
  })

  test.runIf(runs)(`${kind}: a row whose words are drawn anew under the press opens, once`, async () => {
    const { p, row } = await start()
    try {
      const by = await hand(p, row.locator('.channel-name'), touch)
      await by.down()
      await row.locator('.channel-name').evaluate((el) => el.replaceWith(el.cloneNode(true)))
      await by.up()
      await expect.poll(() => open(p)).toContain(threads[1])
      await p.waitForTimeout(900)
      expect(await heard(p)).toHaveLength(1)
    } finally { await p.context().close() }
  })

  test.runIf(runs)(`${kind}: one that stays is pressed once`, async () => {
    const { p, row } = await start()
    try {
      const by = await hand(p, row, touch)
      await by.down()
      await p.waitForTimeout(60)
      await by.up()
      await expect.poll(() => open(p)).toContain(threads[1])
      await p.waitForTimeout(900)
      expect(await heard(p)).toHaveLength(1)
    } finally { await p.context().close() }
  })

  test.runIf(runs)(`${kind}: nothing is pressed that is gone, disabled, covered, or let go of elsewhere`, async () => {
    const { p, row } = await start()
    try {
      const at = await open(p)
      for (const what of ['gone', 'off', 'covered'] as const) {
        const by = await hand(p, row, touch)
        await by.down()
        await row.evaluate((el, what) => {
          const button = el as HTMLButtonElement
          if (what === 'off') button.disabled = true
          else if (what === 'gone') button.style.display = 'none'
          else {
            const over = document.createElement('div')
            over.id = 'over'
            over.style.cssText = 'position: fixed; inset: 0; z-index: 9999'
            document.body.append(over)
          }
        }, what)
        await p.waitForTimeout(60)
        await by.up()
        await p.waitForTimeout(400)
        expect([what, await open(p)]).toEqual([what, at])
        await row.evaluate((el) => { (el as HTMLButtonElement).disabled = false; (el as HTMLElement).style.display = ''; document.querySelector('#over')?.remove() })
      }
      if (!touch) {
        const by = await hand(p, row, false), box = (await row.boundingBox())!
        await by.down()
        await p.mouse.move(box.x + box.width / 2, box.y + box.height * 3)
        await by.up()
        await p.waitForTimeout(400)
        expect(await open(p)).toBe(at)
      }
    } finally { await p.context().close() }
  })
}

test.runIf(behaviour)('mouse, computer: a row dragged elsewhere is not pressed by a right click where the drag began', async () => {
  const p = await f.page('desktop', {}, { motion: 'reduced' })
  try {
    await f.go(p, '#/x/terminal')
    const row = await listedThread(p, 'Tide tables'), before = await open(p), menu = p.getByRole('menuitem').first()
    await p.waitForTimeout(700)
    await row.evaluate((el: HTMLElement) => { el.draggable = true })
    await clicks(p)
    const { x, y, width, height } = (await row.boundingBox())!
    await row.dragTo(await listedThread(p, 'Rope store'))
    await pushDown(row)
    await p.waitForTimeout(100)
    await p.mouse.click(x + width / 2, y + height / 2, { button: 'right' })
    await menu.waitFor()
    await p.waitForTimeout(500)
    expect(await heard(p)).toEqual([])
    expect(await open(p)).toBe(before)
    expect(await menu.isVisible()).toBe(true)
  } finally { await p.context().close() }
})

test.runIf(behaviour && engine === 'chromium')('a finger whose touch the app refused presses nothing, moved or not', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, '')
    if (!(await p.locator('.sidebar.open').count())) await p.locator('.chat-header .menu').tap()
    const row = await listedThread(p, 'Tide tables')
    await p.waitForTimeout(700)
    const at = await open(p), by = await hand(p, row, true)
    await row.evaluate((el) => el.addEventListener('touchend', (e) => e.preventDefault(), { passive: false }))
    await by.down()
    await pushDown(row)
    await by.up()
    await p.waitForTimeout(500)
    expect(await open(p)).toBe(at)
  } finally { await p.context().close() }
})

// What an iPhone does, which no test browser does: it sends no click for a press that lost its control, nor for one that
// stopped a gliding list. Here none of the browser's own clicks reaches the page.
test.runIf(behaviour && engine === 'chromium')('with no click at all from the browser: a floating button over a gliding list is pressed, a row in it is not, but one in a list that springs back at its end is', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true, motion: 'reduced' })
  try {
    await p.addInitScript(() => window.addEventListener('click', (e) => { if (e.isTrusted && e.detail) { e.stopImmediatePropagation(); e.preventDefault() } }, true))
    await f.go(p, `#/c/${threads[0]}`)
    await p.locator('.chat .message').last().waitFor()
    await p.waitForTimeout(700)
    // The button over the chat, while the chat scrolls.
    const menu = await hand(p, p.locator('.chat-header .menu'), true)
    await p.locator('.chat-history').evaluate((el) => el.dispatchEvent(new Event('scroll')))
    await menu.down()
    await menu.up()
    await p.locator('.sidebar.open').waitFor()
    const row = await listedThread(p, 'Tide tables')
    await p.waitForTimeout(700)
    const at = await open(p), list = p.locator('.sidebar .channel-list')
    // In the middle of its way.
    await list.evaluate((el) => {
      const room = el.appendChild(document.createElement('div'))
      room.style.cssText = 'flex: none; height: 2000px'
      el.scrollTop = 20
    })
    await p.waitForTimeout(300)
    const by = await hand(p, row, true)
    await list.evaluate((el) => el.dispatchEvent(new Event('scroll')))
    await by.down()
    await by.up()
    await p.waitForTimeout(400)
    expect(await open(p)).toBe(at)
    // Flung to its top: its last px bring no scroll, and the places read there may be a neighbour's.
    await list.evaluate((el) => { el.scrollTop = 0 })
    await p.waitForTimeout(500)
    const top = await hand(p, row, true)
    const back = () => p.evaluate((to) => { location.hash = to }, at)
    for (const neighbour of [false, true]) {
      await list.evaluate((el, neighbour) => {
        el.dispatchEvent(new Event('scroll'))
        if (neighbour) Object.assign(document, { elementFromPoint: () => el.lastElementChild })
      }, neighbour)
      if (neighbour) await p.waitForTimeout(150)
      await top.down()
      await top.up()
      await expect.poll(() => open(p), { timeout: 5_000 }).toContain(threads[1])
      await p.evaluate(() => { delete (document as Partial<Document>).elementFromPoint })
      await back()
      await p.waitForTimeout(700)
      if (!(await p.locator('.sidebar.open').count())) await p.locator('.chat-header .menu').evaluate((el) => (el as HTMLElement).click())
      await p.waitForTimeout(700)
    }
    // The list at rest, and the row pushed on.
    await top.down()
    await pushDown(row)
    await top.up()
    await expect.poll(() => open(p)).toContain(threads[1])
  } finally { await p.context().close() }
})

test.runIf(behaviour)('a tap just beside a control is told once he hits it, but not one that closed what lay there', async () => {
  await f.hub.telemetry.erase()
  const p = await f.page('phone', {}, { touch: true, ios: true, motion: 'reduced' })
  const dir = path.join(f.hub.options.paths.root, 'telemetry')
  const told = async () => {
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    await p.waitForTimeout(300)
    const files = fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((n) => n.endsWith('.jsonl') && !n.endsWith('.hub.jsonl')) : []
    return files.flatMap((n) => fs.readFileSync(path.join(dir, n), 'utf8').split('\n').filter(Boolean)).flatMap((line) => (JSON.parse(line) as { events: Array<{ k: string; s?: string }> }).events).filter((e) => e.k === 'dead-tap').map((e) => e.s)
  }
  try {
    await f.go(p, `#/c/${threads[0]}`)
    await expect.poll(() => p.evaluate(() => document.documentElement.dataset['recording'])).toBe('on')
    // A button, and over all of it a ground that goes as it is tapped.
    await p.evaluate(() => {
      const button = document.createElement('button'), ground = document.createElement('div')
      button.id = 'aim'
      button.textContent = 'Aim'
      button.style.cssText = 'position: fixed; left: 100px; top: 300px; width: 80px; height: 24px; z-index: 9998'
      ground.style.cssText = 'position: fixed; inset: 0; z-index: 9999'
      ground.onclick = () => ground.remove()
      document.body.append(button, ground)
    })
    await p.touchscreen.tap(140, 340)
    await p.waitForTimeout(350)
    await p.touchscreen.tap(140, 312)
    expect(await told()).toEqual([])
    await p.waitForTimeout(1600)
    await p.touchscreen.tap(140, 340)
    await p.waitForTimeout(350)
    await p.touchscreen.tap(140, 312)
    await expect.poll(told).toEqual(['beside'])
  } finally { await p.context().close() }
})

test.runIf(behaviour)('a tap that turned its control says so, and one that did nothing does not', async () => {
  await f.hub.telemetry.erase()
  const p = await f.page('phone', {}, { touch: true, ios: true, motion: 'reduced' })
  const dir = path.join(f.hub.options.paths.root, 'telemetry')
  try {
    await f.go(p, `#/c/${threads[0]}`)
    await expect.poll(() => p.evaluate(() => document.documentElement.dataset['recording'])).toBe('on')
    await p.evaluate(() => {
      const turns = document.createElement('button'), idle = document.createElement('button')
      turns.setAttribute('aria-expanded', 'false')
      turns.onclick = () => turns.setAttribute('aria-expanded', String(turns.getAttribute('aria-expanded') !== 'true'))
      for (const [i, el] of [turns, idle].entries()) { el.textContent = 'Aim'; el.style.cssText = `position: fixed; left: 100px; top: ${300 + i * 80}px; width: 80px; height: 40px; z-index: 9998`; document.body.append(el) }
    })
    for (const y of [320, 320, 400]) { await p.touchscreen.tap(140, y); await p.waitForTimeout(600) }
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    const taps = () => (fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((n) => n.endsWith('.jsonl') && !n.endsWith('.hub.jsonl')) : [])
      .flatMap((n) => fs.readFileSync(path.join(dir, n), 'utf8').split('\n').filter(Boolean)).flatMap((line) => (JSON.parse(line) as { events: Array<{ k: string; s?: string }> }).events).filter((e) => e.k === 'tap').map((e) => e.s ?? '')
    await expect.poll(taps).toEqual(['changed', 'changed', ''])
  } finally { await p.context().close() }
})
