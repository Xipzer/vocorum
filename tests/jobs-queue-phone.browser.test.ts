import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { appKeyboard, atRest, MODES, ready, safeArea, shots, stage, startFold, type Fold, engine } from './fold-kit.ts'
import { waitFor, shownText } from './helpers.ts'
import { holdRow } from './hold-in-view.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function swipe(p: Page, list: Locator, gutter = false) {
  const cdp = await p.context().newCDPSession(p)
  const r = (await list.boundingBox())!
  const clip = (await p.locator('.wait-sections').boundingBox())!
  const x = r.x + (gutter ? 6 : r.width / 3), y = Math.min(clip.y + clip.height, r.y + r.height) - 8
  expect(y - Math.max(r.y, clip.y)).toBeGreaterThan(12)
  const before = await list.evaluate(el => el.scrollTop)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 15 }] })
    await p.waitForTimeout(12)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
  await expect.poll(() => list.evaluate(el => el.scrollTop), { timeout: 1500 }).toBeGreaterThan(before + 10)
  // Let inertial scrolling settle before a tap (which would otherwise just stop the flick).
  await p.waitForTimeout(550)
}

for (const [mode, app] of MODES) for (const [width, height] of [[440, 956], [320, 568]] as const) {
  // The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
  test.skipIf(!ready || engine !== 'chromium')(`${width}pt, ${mode}: jobs and queued prompts fit together and both scroll by touch`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Check reports ${width} ${mode}` })
    const send = async (route: string, body: unknown, method = 'PUT') => {
      const r = await fetch(`${f.origin}/hub/${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      expect(r.status).toBe(200)
    }
    await send('hello', { features: ['delivery'] }, 'POST')
    await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.sendChoice === true)
    const job = async (i: number) => send(`jobs/${thread.id}/check-${i}`, { label: `Reviewing the archive ${i}`, value: 69, max: 633, unit: 'records', detail: '1 open · 7 awaiting release · 13 blocked', message_id: (await thread.send(`Report ${i}`)).id })
    const queue = (n: number) => send(`queues/${thread.id}`, { seq: n, merge_auto: true, sleep: null, left: [], items: Array.from({ length: n }, (_, i) => ({ id: `q-${i}`, from: { kind: 'agent', name: 'Relay (Bridge)' }, text: `Check the remaining records ${i}`, queuedAt: Date.now() })) })
    await job(1)
    await queue(1)
    const p = await f.page({ width, height }, {}, { touch: true, ...app })
    try {
      if (width === 440) await safeArea(p, { top: 59, bottom: 34 })
      await f.go(p, `#/c/${thread.id}`)
      const draft = Array.from({ length: 18 }, (_, i) => `Draft line ${i}`).join('\n')
      const box = p.locator('.composer textarea').first()
      await box.fill(draft)
      await box.blur()
      const count = p.locator('.strip-count')
      await count.filter({ hasText: '1 running · 1 waiting' }).tap()
      const panel = p.locator('.wait-panel[data-open]')
      await panel.locator('.queue-auto').waitFor()
      const lists = panel.locator('.queue-rows')
      const sections = panel.locator('.wait-sections')
      const reachable = (control: Locator) => control.evaluate(el => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      })
      const toggle = panel.getByRole('switch', { name: 'Merge by themselves' })
      const measure = () => lists.evaluateAll(els => els.map(el => [el.clientHeight, el.scrollHeight]))
      const capture = async (key: string) => {
        if (!stage) return
        console.log(key, await measure(), await panel.boundingBox())
        for (const theme of ['vocorum', 'dark']) {
          await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
          await panel.screenshot({ path: `${shots}/mixed-${stage}-${width}-${mode}-${key}-${theme}.png`, animations: 'disabled' })
        }
      }
      await atRest(p)
      await capture('one')
      expect(await lists.count()).toBe(2)
      expect((await measure()).every(([client, scroll]) => client! >= scroll!)).toBe(true)
      expect(await reachable(toggle)).toBe(true)
      // A hold on the queued row opens its menu; Delete there asks first, and a tap beside the question keeps it.
      const row = panel.locator('.queue-row .hold-row').first()
      expect(await reachable(row)).toBe(true)
      await holdRow(row)
      const remove = p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Delete', exact: true })
      await expect.poll(() => reachable(remove)).toBe(true)
      await remove.tap()
      const confirm = p.locator('.sheet.confirm')
      await confirm.getByRole('menuitem', { name: 'Delete', exact: true }).waitFor()
      await p.locator('.sheet-layer').tap({ position: { x: 20, y: 20 } })
      await confirm.waitFor({ state: 'detached' })
      expect(await shownText(count)).toBe('1 running · 1 waiting')
      for (let i = 2; i <= 16; i++) await job(i)
      await queue(16)
      await count.filter({ hasText: '16 running · 16 waiting' }).waitFor()
      await atRest(p)
      await capture('many')
      for (const i of [0, 1]) await swipe(p, lists.nth(i))
      expect(await reachable(count)).toBe(true)
      if (app.ios) await appKeyboard(p, width === 440 ? 330 : 216)
      else await p.setViewportSize({ width, height: height - (width === 440 ? 330 : 216) })
      await p.waitForTimeout(400)
      await atRest(p)
      await capture('keyboard')
      const header = (await p.locator('.chat > .chat-header').first().boundingBox())!
      expect((await panel.boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height - 1)
      for (let i = 0; i < 3 && !await reachable(toggle); i++) await swipe(p, sections, true)
      await expect.poll(() => reachable(toggle), { timeout: 2000 }).toBe(true)
      await capture('switch')
      await swipe(p, lists.last())
      // With the keyboard still up the last job finishing leaves a usable queue.
      for (let i = 1; i <= 16; i++) await send(`jobs/${thread.id}/check-${i}`, { state: 'done' })
      await expect.poll(() => shownText(count)).toBe('16 waiting')
      await capture('single')
      expect(await lists.count()).toBe(1)
      expect(await lists.first().evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(44)
      if (!await reachable(toggle)) await swipe(p, sections, true)
      expect(await reachable(toggle)).toBe(true)
      expect(await reachable(count)).toBe(true)
      await count.tap()
      await panel.waitFor({ state: 'detached' })
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  }, 90_000)
}
