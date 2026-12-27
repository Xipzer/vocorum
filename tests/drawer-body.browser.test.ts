import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour || engine !== 'chromium') return
  f = await startFold()
  const note = await f.demo.website.send('Garden notes')
  await note.reply(`<@${f.owner}> Spring planting`)
  await f.hub.events.flush()
}, 45_000)
afterAll(async () => { if (f) await f.stop() })

const surfaces = [
  // A phone's Inbox is Discord's Notifications page: its rows are `.notif-open`, with no swipe.
  ['Notifications', 'inbox', '.notif-open'],
  ['Agents', 'agents', '.today-main'],
  ['Machines', 'machines', '.db-machine-words'],
] as const
const proof = process.env['DRAWER_PROOF']
for (const [title, key, selector] of surfaces) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour || engine !== 'chromium')(`phone drawer body: ${title} ${theme}`, async () => {
    const p = await f.page('phone', { theme }, { touch: true, ios: true })
    try {
      p.setDefaultTimeout(10_000)
      await p.emulateMedia({ reducedMotion: theme === 'dark' ? 'no-preference' : 'reduce' })
      const machines = Array.from({ length: 24 }, (_, i) => ({ name: `Studio ${i}`, online: true, running: 1, waiting: 0, failed: 0 }))
      const sessions = machines.map((m, i) => ({ id: i ? String(8000 + i) : f.demo.website.id, title: m.name, state: 'busy', since: new Date().toISOString() }))
      await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions } }))
      await p.route('**/client/inbox', async r => {
        const response = await r.fetch(), json = await response.json()
        const first = json.mentions[0]
        json.mentions = [first, ...machines.map((_, i) => ({ ...first, message: { ...first.message, id: String(7000 + i), content: `Garden ${i}` } }))]
        await r.fulfill({ response, json })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .menu').first().tap()
      const trigger = p.locator(`.user-panel > .${key}-button`)
      await trigger.tap()
      const drawer = p.locator(`.${key}-panel`), body = drawer.locator('.panel-body').first()
      const row = body.locator(selector).first()
      await row.waitFor()
      const settled = () => drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))).then(() => true))
      await settled()
      const url = p.url()
      const client = await p.context().newCDPSession(p)
      const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const top = () => drawer.evaluate(el => Math.round(el.getBoundingClientRect().top))
      const scroll = () => body.evaluate(el => el.scrollTop)
      const set = (offset: number) => body.evaluate((el, y) => { el.scrollTop = y }, offset)
      const measure = async () => ({ y: (await top()) - origin, scroll: await scroll() })
      const origin = await top()
      const point = (await row.boundingBox())!
      const x = Math.round(point.x + point.width / 2), y = Math.round(point.y + point.height / 2)
      const start = async () => { await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }) }
      const move = async (dy: number, dx = 0) => {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] })
        await frame()
        return measure()
      }
      const end = async (cancel = false) => { await client.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] }); await frame() }
      await drawer.evaluate(el => {
        el.addEventListener('click', () => sessionStorage.setItem('drawer-click', 'yes'), true)
      })
      await set(96)
      await frame()
      const initial = await measure()
      await start()
      const moves = []
      for (const delta of [32, 64, 96, 128, 176, 232, 176, 64]) moves.push(await move(delta))
      await end(true)
      await set(0)
      await frame()
      await start()
      const pulled = await move(42), further = await move(250)
      await end(true)
      await settled()
      const cancelled = await measure()
      if (key === 'inbox') {
        await start()
        const across = await move(4, -110)
        await end()
        expect(across.y).toBe(0)
        // A notification reveals nothing sideways (no swipe on its row): the stroke opens nothing either.
        await p.waitForTimeout(300)
        expect([await drawer.locator('[data-open]').count(), await p.locator('.sheet-layer').count()]).toEqual([0, 0])
        expect(p.url()).toBe(url)
      }
      // Thrown: 94 px in 64 ms and the lift, all by the finger's own clock, however late a busy machine sends them.
      const began = Date.now() / 1000
      const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', ms: number, dy?: number) =>
        client.send('Input.dispatchTouchEvent', { type, touchPoints: dy === undefined ? [] : [{ x, y: y + dy }], timestamp: began + ms / 1000 })
      await finger('touchStart', 0, 0)
      await finger('touchMove', 32, 24)
      await frame()
      await finger('touchMove', 64, 94)
      await finger('touchEnd', 72)
      await frame()
      const closed = await drawer.waitFor({ state: 'detached' }).then(() => true, () => false)
      const clicks = await p.evaluate(() => sessionStorage.getItem('drawer-click'))
      if (proof) fs.writeFileSync(path.join(proof, `${title}-${theme}.json`), JSON.stringify({ origin, x, y, initial, moves, pulled, further, cancelled, clicks, closed }))
      expect.soft(initial.scroll).toBe(96)
      expect.soft(moves[1]!.scroll).toBeLessThan(96)
      expect.soft(moves[1]!.y).toBe(0)
      expect.soft(moves[5]).toEqual({ y: 136, scroll: 0 })
      expect.soft(moves[6]).toEqual({ y: 80, scroll: 0 })
      expect.soft(moves[7]!.y).toBe(0)
      expect.soft(pulled.y).toBe(42)
      expect.soft(further.y).toBe(250)
      expect.soft(cancelled.y).toBe(0)
      expect.soft(clicks).toBeNull()
      expect.soft(p.url()).toBe(url)
      expect.soft(closed).toBe(true)
      if (closed) await trigger.tap()
      await row.waitFor()
      await settled()
      const tapTarget = key === 'machines' ? drawer.locator('.db-machine-acts button, [role=tab]:not([aria-selected=true])').first() : row
      await tapTarget.evaluate(el => el.addEventListener('click', () => sessionStorage.setItem('drawer-tap', 'yes'), { once: true }))
      await tapTarget.tap()
      expect(await p.evaluate(() => sessionStorage.getItem('drawer-tap'))).toBe('yes')
    } finally { await p.context().close() }
  }, 60_000)
}

// What he pulls can still be loading: its mark gives way to the rows under the finger, and with them the node it came down on.
for (const [title, key, selector] of surfaces) for (const how of ['thrown', 'drawn', 'tapped'] as const) {
  // Notifications is a whole page: there is no dim above it.
  if (key === 'inbox' && how === 'tapped') continue
  test.skipIf(!behaviour || engine !== 'chromium')(`phone drawer body: ${title} fills while it is ${how}`, async () => {
    const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
    try {
      p.setDefaultTimeout(10_000)
      let answer!: () => void
      const held = new Promise<void>(done => (answer = done))
      await p.route(key === 'inbox' ? '**/client/inbox' : '**/client/overview', async r => {
        const response = key === 'inbox' ? await r.fetch() : undefined, json = await response?.json()
        await held
        const machines = Array.from({ length: 24 }, (_, i) => ({ name: `Studio ${i}`, online: true, running: 1, waiting: 0, failed: 0 }))
        const sessions = machines.map((m, i) => ({ id: i ? String(8000 + i) : f.demo.website.id, title: m.name, state: 'busy', since: new Date().toISOString() }))
        await r.fulfill(response ? { response, json } : { json: { machines, sessions } })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .menu').first().tap()
      await p.locator(`.user-panel > .${key}-button`).tap()
      const drawer = p.locator(`.${key}-panel`), body = drawer.locator('.panel-body').first()
      await body.waitFor()
      await drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))).then(() => true))
      const at = (await body.boundingBox())!, x = Math.round(at.x + at.width / 2), y = Math.round(at.y + 120)
      const client = await p.context().newCDPSession(p), began = Date.now() / 1000
      const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', ms: number, dy?: number, to = y) =>
        client.send('Input.dispatchTouchEvent', { type, touchPoints: dy === undefined ? [] : [{ x, y: to + dy }], timestamp: began + ms / 1000 })
      const filled = async () => {
        const read = p.waitForResponse(r => r.url().includes(key === 'inbox' ? '/client/inbox' : '/client/overview'))
        answer()
        await (await read).finished()
        // The rows stand where the mark was, with the finger still down. Notifications and Agents wait for the lift (StillRows).
        if (key === 'machines') await drawer.locator('.outlines, .page-waits').first().waitFor({ state: 'detached' })
      }
      if (how === 'tapped') {
        // On the dim above it.
        await finger('touchStart', 0, 0, 30)
        await filled()
        await finger('touchEnd', 60)
      } else {
        await finger('touchStart', 0, 0)
        await finger('touchMove', 32, 24)
        await filled()
        const far = how === 'drawn' ? 420 : 94
        await finger('touchMove', 64, far)
        if (how === 'drawn') await finger('touchMove', 900, far + 1)
        await finger('touchEnd', how === 'drawn' ? 1100 : 72)
      }
      expect(await drawer.waitFor({ state: 'detached' }).then(() => true, () => false)).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
}
