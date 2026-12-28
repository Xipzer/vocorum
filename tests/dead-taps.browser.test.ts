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
    // From his lift to the press, each time.
    await p.evaluate(() => {
      const w = window as unknown as { waits: number[] }
      let up = 0
      w.waits = []
      window.addEventListener('pointerup', () => { up = performance.now() }, true)
      window.addEventListener('click', (e) => { if (!e.isTrusted && e.detail) w.waits.push(performance.now() - up) }, true)
    })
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
    expect(Math.min(...await p.evaluate(() => (window as unknown as { waits: number[] }).waits)), 'ms until it is pressed').toBeLessThan(80)
    // The list at rest, and the row pushed on.
    await top.down()
    await pushDown(row)
    await top.up()
    await expect.poll(() => open(p)).toContain(threads[1])
  } finally { await p.context().close() }
})

// Nothing shows where the reach of a round button ends that floats over the chat: a tap beside it that the chat has no control
// for is the button's, up to 32px from its middle.
for (const clicks of [true, false]) test.runIf(behaviour && engine === 'chromium')(`a tap just beside the button that floats over the chat presses it, ${clicks ? 'and the click goes no further' : 'also where the browser sends no click'}`, async () => {
  const lamps = await f.demo.website.threads.create({ name: `Lamps along the pier, ${clicks}` })
  for (let i = 1; i <= 60; i++) await lamps.send(`Lamp ${i}\nis lit from dusk on`)
  const p = await f.page('phone', {}, { touch: true, ios: true, motion: 'reduced' })
  try {
    if (!clicks) await p.addInitScript(() => window.addEventListener('click', (e) => { if (e.isTrusted && e.detail) { e.stopImmediatePropagation(); e.preventDefault() } }, true))
    await f.go(p, `#/c/${lamps.id}`)
    await p.locator('.chat .message', { hasText: 'Lamp 60' }).waitFor()
    await p.waitForTimeout(700)
    const cdp = await p.context().newCDPSession(p), list = p.locator('.app > .chat .chat-history'), button = p.locator('.present-button')
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
    /** More than a screen up, and where the middle of the button is then. */
    const away = async () => {
      await list.evaluate((el) => { el.scrollTop -= 900 })
      await button.waitFor()
      await p.waitForTimeout(500)
      const r = (await button.boundingBox())!
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }
    const tap = async (at: { x: number; y: number }, ms = 40) => { await touch('touchStart', at); await p.waitForTimeout(ms); await touch('touchEnd'); await p.waitForTimeout(400) }
    const stays = async (why: string) => expect(await button.count(), why).toBe(1)
    const on = (x: number, y: number) => p.evaluate(([x, y]) => document.elementFromPoint(x!, y!)!.closest('.present-button, .messages')?.classList[0], [x, y])

    let m = await away()
    expect([await on(m.x - 30, m.y), await on(m.x - 30, m.y - 30)], 'what lies there is the chat').toEqual(['messages', 'messages'])
    for (const [dx, dy] of [[-30, 0], [0, -30], [-30, -30]] as const) {
      await tap({ x: m.x + dx, y: m.y + dy })
      await expect.poll(() => button.count(), { message: `${dx} ${dy}` }).toBe(0)
      m = await away()
    }
    await tap({ x: m.x - 38, y: m.y - 38 })
    await stays('farther off')
    // A swipe that begins there is the chat's, and so is a finger that rests on it.
    const was = await list.evaluate((el) => el.scrollTop)
    await touch('touchStart', { x: m.x - 30, y: m.y })
    for (let i = 1; i <= 8; i++) { await touch('touchMove', { x: m.x - 30, y: m.y + i * 8 }); await p.waitForTimeout(16) }
    await touch('touchEnd')
    await p.waitForTimeout(500)
    expect(await list.evaluate((el) => el.scrollTop), 'the chat went with the finger').toBeLessThan(was)
    await stays('a swipe')
    await tap({ x: m.x - 30, y: m.y }, 700)
    await stays('a finger that rests')
    await p.keyboard.press('Escape')
    await p.waitForTimeout(500)
    if (!clicks) {
      await list.evaluate((el) => el.dispatchEvent(new Event('scroll')))
      await tap({ x: m.x - 30, y: m.y })
      await stays('one that stopped the gliding chat')
    }
    // Another control there has its own press.
    await p.locator('.app > .chat .messages').evaluate((el, at) => {
      const mine = document.createElement('button')
      mine.id = 'mine'
      mine.onclick = () => { mine.dataset['pressed'] = 'yes' }
      mine.style.cssText = 'position: fixed; left: 0; top: 0; width: 16px; height: 24px; z-index: 1'
      el.append(mine)
      const r = mine.getBoundingClientRect()
      mine.style.left = `${at.x - 38 - r.x}px`
      mine.style.top = `${at.y - 12 - r.y}px`
    }, m)
    await tap({ x: m.x - 30, y: m.y })
    if (clicks) expect(await p.locator('#mine').getAttribute('data-pressed')).toBe('yes')
    await stays('a control there')
    // The message box begins farther down than that. Were the button nearer, a tap in the box would still be the box's.
    const box = (await p.locator('.app > .chat .composer-box').boundingBox())!
    await button.evaluate((el, by) => { el.style.translate = `0 ${by}px` }, box.y - 28 - m.y)
    await tap({ x: m.x, y: box.y + 2 })
    await stays('the message box')
  } finally { await p.context().close() }
}, 60_000)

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
    // What is empty in the message box is the field's (message-box.ts): a press there was no miss. By the mouse: Chromium moves
    // a tap near a control to that control.
    await p.waitForTimeout(1600)
    const field = p.locator('.composer textarea'), words = (await field.boundingBox())!, box = (await p.locator('.composer-box').boundingBox())!
    const rim = { x: words.x + words.width / 2, y: (box.y + words.y) / 2 }
    expect(await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.closest('button, textarea'), rim)).toBeNull()
    await p.mouse.click(rim.x, rim.y)
    await p.waitForTimeout(350)
    await p.mouse.click(rim.x, words.y + words.height / 2)
    await p.waitForTimeout(600)
    expect(await told()).toEqual(['beside'])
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
    // In a message box: whether the caret came to the finger, and not where it is.
    const field = p.locator('.composer textarea')
    await field.fill('one two three four five six')
    const box = (await field.boundingBox())!
    for (const x of [30, 30, 90]) { await p.touchscreen.tap(box.x + x, box.y + box.height / 2); await p.waitForTimeout(600) }
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    await expect.poll(async () => (await taps()).slice(3)).toEqual(['changed', '', 'changed'])
  } finally { await p.context().close() }
})
