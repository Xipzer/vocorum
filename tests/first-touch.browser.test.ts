import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const chats = new Map<string, { id: string; rows: string[]; grow: () => Promise<unknown> }>()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.kimaki.send('Elsewhere')
  const thread = await f.demo.website.threads.create({ name: 'Stock check' })
  for (const [kind, room] of [['channel', f.demo.website], ['thread', thread]] as const) {
    const rows = []
    for (let i = 0; i < 107; i++) rows.push((await room.send(`Item ${i}`)).id)
    const tail = await room.send('Item 107')
    rows.push(tail.id)
    chats.set(kind, { id: room.id, rows, grow: () => tail.edit('Checking the next section. '.repeat(9)) })
  }
}, 40_000)
afterAll(async () => { await f?.stop() })

// Split the contact so a real history response can arrive before lift. Mobile
// WebKit only exposes whole taps, so dispatch the separate touch events there.
async function finger(p: Page, x: number, y: number) {
  if (engine === 'chromium') {
    const session = await p.context().newCDPSession(p)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', dy: number) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + dy }],
    })
    await send('touchStart', 0)
    return {
      move: async () => {
        // Just past Chromium's touch slop. Pause at the end to avoid a fling.
        for (const dy of [8, 17, 22, 24]) { await p.waitForTimeout(35); await send('touchMove', dy) }
        await p.waitForTimeout(110)
      },
      lift: async () => { await send('touchEnd', 0); await session.detach() },
    }
  }
  const target = await p.evaluateHandle(({ x, y }) => document.elementFromPoint(x, y)!, { x, y })
  const send = (type: string, dy: number) => target.evaluate((el, { type, x, y }) => {
    const point = { identifier: 1, target: el, clientX: x, clientY: y }
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { touches: type === 'touchend' ? [] : [point], changedTouches: [point] })
    el.dispatchEvent(event)
  }, { type, x, y: y + dy })
  await send('touchstart', 0)
  return { move: () => send('touchmove', 7), lift: async () => { await send('touchend', 0); await target.dispose() } }
}

for (const kind of ['channel', 'thread']) for (const contact of ['tap', 'swipe', 'stream']) {
  test.skipIf(!behaviour)(`phone app, ${kind}: first ${contact} across a history load and the first two jumps`, async () => {
    const { id, rows, grow } = chats.get(kind)!
    const last = rows.at(-1)!, tap = contact !== 'swipe'
    // What is new fits the view: he is at the newest, where the first touch comes.
    await f.hub.store.setRead(f.owner, [[id, rows.at(-3)!]])
    const read = async () => (await f.hub.store.readState(f.owner))[id]
    const p = await f.page('phone', {}, { touch: true, ios: true })
    const gate = Promise.withResolvers<void>()
    let disconnect: (() => void) | undefined
    try {
      // WebKit's fixture does not carry the secure cookie on the local socket.
      // Forward the synthetic bot's real edit to this page only.
      if (engine === 'webkit' && contact === 'stream') await p.routeWebSocket('**/client/events', ws => {
        ws.send(JSON.stringify({ t: 'HELLO', d: {}, s: 0 }))
        disconnect = f.hub.twin.observeDispatches((t, d) => {
          if (t === 'MESSAGE_UPDATE') ws.send(JSON.stringify({ t, d, s: 1 }))
        })
      })
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      let asked = false
      await p.route(u => u.pathname === `/client/channels/${id}/messages`, async route => {
        const url = new URL(route.request().url())
        if (url.searchParams.has('before')) {
          asked = true
          await gate.promise
        } else if (tap) {
          // A short first page asks for more automatically. A normal page of
          // compact messages is close enough to the top for the first swipe.
          url.searchParams.set('limit', '26')
          return route.fallback({ url: url.href })
        }
        await route.fallback()
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.evaluate(id => localStorage.setItem(`draft:${localStorage.getItem('input:active')}:${id}`, 'Check totals'), id)
      const pane = p.locator('.chat-history').first()
      const arrow = p.locator('.present-button')
      const tail = pane.locator(`#m-${last}`)
      const distance = () => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
      const open = async () => {
        await p.locator('.chat-header .menu').first().tap()
        await p.locator(`.sidebar.open [data-nav="${id}"]`).first().tap()
        await tail.waitFor()
        await p.waitForTimeout(420) // phone slide
        expect(Math.abs(await distance())).toBeLessThanOrEqual(2)
      }
      expect(await read()).toBe(rows.at(-3))
      await open()
      expect(await pane.locator('.new-divider').count()).toBe(1)
      // The phone can return to this same mounted view before history lands.
      if (kind === 'thread') await open()
      if (!tap) {
        await p.touchscreen.tap(215, 388)
        expect(await distance()).toBeLessThanOrEqual(2)
        expect(asked).toBe(false)
      }
      // The padding is on the list but has no pressed message to hold for us.
      const bottom = await pane.evaluate(el => el.getBoundingClientRect().bottom)
      const touch = await finger(p, 175, bottom - (tap ? 14 : 28))
      if (!tap) await touch.move()
      await expect.poll(() => asked).toBe(true)
      // A growing reply below the held row must leave that row in place
      // while the finger is on it, also as older rows arrive.
      if (contact === 'stream') {
        await grow()
        await expect.poll(distance).toBeGreaterThan(40)
      }
      const pending = await distance()
      const answered = p.waitForResponse(r => new URL(r.url()).searchParams.has('before'))
      gate.resolve()
      await answered
      await p.waitForTimeout(250)
      // The page is here and waits for the finger: a pan goes on in the coordinates it started in.
      const landed = await distance()
      expect(await pane.locator(`#m-${rows[45]}`).count()).toBe(0)
      await touch.lift()
      await pane.locator(`#m-${rows[45]}`).waitFor({ state: 'attached', timeout: 2500 })
      await p.waitForTimeout(260)
      const lifted = await distance()
      if (contact === 'stream') {
        expect.soft(Math.abs(landed - pending)).toBeLessThanOrEqual(2)
        // The finger never moved the list: lifted, it is shown the whole answer.
        await expect.poll(distance).toBeLessThanOrEqual(1)
      } else expect.soft(Math.max(...[pending, landed, lifted].map(Math.abs))).toBeLessThanOrEqual(tap ? 2 : 25)
      if (!tap && engine === 'chromium') expect.soft(lifted).toBeGreaterThan(3)
      expect.soft(await arrow.count()).toBe(0)
      // If already launched, press the offered arrow as-is. Otherwise scroll
      // away deliberately to expose it. No direct scroll writes or link jumps.
      for (let i = 0; i < 2; i++) {
        if (!await arrow.isVisible()) {
          // Chromium can apply the wheel before dispatching its scroll event.
          // Mobile WebKit only supports the paging keys here.
          const at = await distance()
          if (engine === 'chromium') {
            await p.mouse.move(215, 388)
            await p.mouse.wheel(0, -985)
          } else {
            await pane.press('PageUp')
            await pane.press('PageUp')
          }
          await p.waitForTimeout(700)
          if (engine === 'chromium') expect.soft(Math.abs(await distance() - at - 985)).toBeLessThanOrEqual(2)
        }
        expect(await distance()).toBeGreaterThan(720)
        await arrow.tap()
        await p.waitForTimeout(800)
        expect.soft(Math.abs(await distance())).toBeLessThanOrEqual(2)
        expect.soft(await arrow.count()).toBe(0)
      }
      await open()
      await p.touchscreen.tap(215, 388)
      expect(Math.abs(await distance())).toBeLessThanOrEqual(2)
      expect(await p.locator('.chat .composer textarea').first().inputValue()).toBe('Check totals')
      expect(await read()).toBe(last)
    } finally { disconnect?.(); gate.resolve(); await p.context().close() }
  }, 25_000)
}
