// App overlay mode. A press can be interrupted without a final pointerup,
// or end without a compatibility click. Neither belongs to the next input.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold
const ready = behaviour && engine === 'chromium'
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const width of [390, 834]) {
  async function fixture() {
    const a = await f.demo.kimaki.threads.create({ name: 'First room' })
    const b = await f.demo.kimaki.threads.create({ name: 'Second room' })
    const first = await a.send('Check the first paragraph')
    const second = await b.send('Read the second paragraph')
    const p = await f.page({ width, height: width === 390 ? 844 : 1194 }, { theme }, { touch: true, ios: true })
    const errors: string[] = []
    p.on('pageerror', e => errors.push(e.message))
    await p.route('**/client/channels/*/messages', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      errors.push('unexpected send')
      return r.abort()
    })
    await f.go(p, `#/c/${a.id}`)
    const c = await p.context().newCDPSession(p)
    const box = p.locator('.composer textarea').first()
    const sheet = p.locator('.sheet-layer.phone .sheet').first()
    const start = async () => {
      const r = (await p.locator(`#m-${first.id} .markdown`).first().boundingBox())!
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{x: r.x + 40, y: r.y + 10}] })
    }
    const cancel = () => c.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    const shot = async (name: string) => {
      const path = process.env['HUB_SCREENSHOTS']
      if (path) await p.screenshot({ path: `${path}/${name}-${theme}-${width}.png` })
    }
    const change = async (to: 'a' | 'b') => {
      await p.evaluate(id => { location.hash = `#/c/${id}` }, to === 'a' ? a.id : b.id)
      await p.locator(`#m-${to === 'a' ? first.id : second.id}`).waitFor()
    }
    const draft = 'First 🧭\n  keep both lines'
    await box.fill(draft)
    await box.blur()
    await p.locator(`#m-${first.id}`).waitFor()
    const lift = () => c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const open = async () => { await start(); await sheet.waitFor(); await lift() }
    return { p, box, sheet, start, cancel, shot, change, draft, errors, first, c, lift, open }
  }

  test.skipIf(!ready)(`a message changed under a held finger cannot open a stale sheet ${theme} ${width}`, async () => {
    const { p, box, first, sheet, start, lift, open, draft, shot, errors } = await fixture()
    try {
      await start()
      await first.edit('Changed while the finger was down')
      await p.locator(`#m-${first.id}`).getByText('Changed while the finger was down', { exact: false }).first().waitFor()
      await p.waitForTimeout(650)
      await lift()
      await shot('held-edit')
      expect.soft(await sheet.count()).toBe(0)
      if (await sheet.count()) { await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' }) }
      await open()
      await sheet.locator('.sheet-item').filter({ hasText: /^Reply$/ }).tap()
      await p.locator('.reply-ping').waitFor()
      expect(await box.inputValue()).toBe(draft)
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`a replacement in the active selection requires a fresh review ${theme} ${width}`, async () => {
    const { p, box, first, sheet, open, draft, shot, errors } = await fixture()
    try {
      const second = await first.channel.send('Second paragraph to keep selected')
      await p.locator(`#m-${second.id}`).waitFor()
      const attempts: string[][] = []
      await p.route('**/messages/bulk-delete', async r => {
        attempts.push(r.request().postDataJSON().message_ids)
        await r.fulfill({ status: 409, json: { message: 'Synthetic refusal' } })
      })
      await open()
      await sheet.locator('.sheet-item').filter({ hasText: /^Select messages$/i }).tap()
      const check = (id: string) => p.locator(`[data-pick-id="${id}"]`)
      await check(second.id).tap()
      await p.locator('.pick-delete').tap()
      const review = p.getByRole('alertdialog', { name: 'Delete 2 messages?' })
      await review.waitFor()
      await first.edit('Changed after the review opened')
      await p.locator(`#m-${first.id}`).getByText('Changed after the review opened', { exact: false }).first().waitFor()
      await shot('changed-pick')
      expect.soft(await review.count()).toBe(0)
      expect.soft(await check(first.id).getAttribute('aria-checked')).toBe('false')
      expect(await check(second.id).getAttribute('aria-checked')).toBe('true')
      if (await review.count()) await review.getByRole('button', { name: 'Delete', exact: true }).tap()
      await review.waitFor({ state: 'detached' })
      expect.soft(attempts).toEqual([])
      if (!attempts.length) {
        await p.locator('.pick-delete').tap()
        const again = p.getByRole('alertdialog', { name: 'Delete 1 message?' })
        await again.waitFor()
        await p.keyboard.press('Escape')
        await again.waitFor({ state: 'detached' })
      }
      await p.locator('.pick-cancel').tap()
      expect(await box.inputValue()).toBe(draft)
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`a permission or viewer change during a drag cannot redirect the lift ${theme} ${width}`, async () => {
    const { p, c, first, box, sheet, open, lift, draft, shot, errors } = await fixture()
    try {
      const actions: string[] = []
      p.on('request', r => { if (/\/(messages\/|pins\/|bookmarks\/)/.test(r.url()) && r.method() !== 'GET') actions.push(r.method()) })
      let switched = false
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        if (!response.ok()) return r.fulfill({ response })
        const state = await response.json()
        if (!Array.isArray(state?.threads) || !state.me || !state.users) return r.fulfill({ response })
        for (const t of state.threads) if (t.id === first.channelId) t.permissions = String((1n << 38n) | 3072n | 64n)
        if (switched) {
          const user = state.users.find((u: { id: string }) => u.id === state.me.id)
          state.me.id = '909'; state.hub_owner = false
          Object.assign(user, { id: '909', global_name: 'Second reader' })
        }
        await r.fulfill({ json: state })
      })
      const refresh = async () => {
        const response = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
        f.hub.events.send('ACCESS_CHANGED', { guild_id: first.guildId })
        await f.hub.events.flush(); await (await response).finished()
      }
      const reopen = async () => {
        await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/channels')
        await p.evaluate(id => { location.hash = `#/c/${id}` }, first.channelId)
        await box.waitFor()
      }
      for (const swap of [false, true]) {
        await open()
        expect(await sheet.locator('.sheet-item').filter({ hasText: 'Delete Message' }).count()).toBe(swap ? 0 : 1)
        const r = (await sheet.boundingBox())!
        const x = r.x + r.width / 2, y = r.y + 15
        await c.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints: [{ x,y }] })
        for (const dy of [12, 34, 65]) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy }] })
        expect((await sheet.boundingBox())!.y).toBeGreaterThan(r.y + 20)
        switched = swap; await refresh()
        await sheet.waitFor({ state: 'detached' })
        await lift()
        if (swap) { await reopen(); await expect.poll(() => box.inputValue()).toBe('') }
        else expect(await box.inputValue()).toBe(draft)
        await shot(swap ? 'drag-viewer' : 'drag-permission')
        expect(await p.locator('.reply-ping, .sheet-layer, #root[aria-hidden]').count()).toBe(0)
      }
      switched = false; await refresh(); await reopen()
      await expect.poll(() => box.inputValue()).toBe(draft)
      await box.tap(); await p.keyboard.insertText('!')
      expect((await box.inputValue()).replace('!', '')).toBe(draft)
      expect(await box.inputValue()).toContain('!')
      expect(actions).toEqual([])
      expect(errors).toEqual([])
    } finally { await p.unrouteAll({ behavior: 'wait' }); await p.context().close() }
  }, 40_000)

  test.skipIf(!ready)(`a pending hold cannot fire after interruption ${theme} ${width}`, async () => {
    const { p, start, cancel, sheet, box, shot, draft, errors } = await fixture()
    try {
      await start()
      // The shell can keep both the lift and cancellation to itself.
      await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
      await p.waitForTimeout(600)
      await shot('interrupted-hold')
      expect.soft(await sheet.count()).toBe(0)
      await cancel()
      expect(await box.inputValue()).toBe(draft)
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`first deliberate tap after cancelled message hold is usable ${theme} ${width}`, async () => {
    const { p, start, cancel, sheet, box, shot, draft, errors } = await fixture()
    try {
      await start()
      await sheet.waitFor()
      await cancel()
      const reply = sheet.locator('.sheet-item', {hasText: 'Reply'}).first()
      await reply.tap()
      await p.waitForTimeout(260)
      await shot('first-reply')
      expect.soft(await p.getByText('Replying to').count()).toBe(1)
      expect.soft(await sheet.count()).toBe(0)
      expect(await box.inputValue()).toBe(draft)
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`rapid channel changes keep the right field and both drafts after keyboard and sheet handoff ${theme} ${width}`, async () => {
    const { p, start, cancel, sheet, box, shot, draft, change, errors } = await fixture()
    try {
      const other = 'Second channel only'
      await box.focus()
      await appKeyboard(p, 310)
      await change('b')
      expect(await box.inputValue()).toBe('')
      await box.fill(other)
      await change('a')
      await appKeyboard(p, 0)
      await box.blur()
      // The chat has followed the keyboard down: a row that moves from under a finger opens nothing.
      await atRest(p, '.chat-history .message')
      expect(await box.inputValue()).toBe(draft)
      await start()
      await sheet.waitFor()
      await cancel()
      await p.keyboard.press('Escape')
      await sheet.waitFor({state:'detached'})
      await change('b')
      await box.tap()
      await p.keyboard.insertText('!')
      expect.soft((await box.inputValue()).replace('!', '')).toBe(other)
      expect.soft(await box.inputValue()).toContain('!')
      await shot('next-field')
      const revised = await box.inputValue()
      for (let turn = 0; turn < 3; turn++) {
        await change('a')
        expect(await box.inputValue()).toBe(draft)
        await change('b')
        expect(await box.inputValue()).toBe(revised)
      }
      await p.reload()
      expect(await box.inputValue()).toBe(revised)
      await change('a')
      expect(await box.inputValue()).toBe(draft)
      expect(await p.locator('.sheet-layer, .attach-sheet, #root[aria-hidden]').count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  }, 25_000)
}
