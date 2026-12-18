import path from 'node:path'
import type { Locator } from 'playwright-core'
import { expect, test } from 'vitest'
import { engine, ready, shots, stage, startFold } from './fold-kit.ts'

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: Agents opens on visible requests and follows dismissal, answers and fresh requests`, async () => {
    const f = await startFold()
    try {
      const phone = size === 'phone'
      const p = await f.page(size, {}, { ios: phone })
      const press = (el: Locator) => phone ? el.tap() : el.click()
      const since = new Date(Date.now() - 180_000).toISOString()
      const sessions = [
        { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, ask: { text: 'Which cover should we use?', messageId: '101' } },
        { id: f.demo.website.id, title: 'Publish the preview', state: 'waiting', since, ask: { text: 'Publish the preview now?', messageId: '102', choices: [{ customId: 'publish', label: 'Publish', style: 1 }] } },
        { id: f.demo.kimaki.id, title: 'Prepare release notes', state: 'busy', since },
      ]
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: [], sessions } }))
      let accepted = false
      await p.route('**/client/interactions', r => r.fulfill({ json: { acknowledged: accepted } }))
      const robot = p.locator('.agents-button')
      const panel = p.locator('.agents-panel')
      const waiting = panel.getByRole('tab', { name: /^Waiting/ })
      const counts = async (n: number) => {
        const badges = n ? [String(n)] : []
        await expect.poll(() => robot.locator('.count-badge').allTextContents()).toEqual(badges)
        expect(await waiting.locator('.count-badge').allTextContents()).toEqual(badges)
        expect(await waiting.getAttribute('aria-selected')).toBe('true')
        expect(await panel.locator('.ov-item').count()).toBe(n)
      }
      const open = async () => {
        await press(robot)
        await panel.waitFor()
      }
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await expect.poll(() => robot.locator('.count-badge').textContent()).toBe('2')
      await open()
      if (stage) {
        for (const theme of ['vocorum', 'dark']) {
          await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
          await panel.screenshot({ path: path.join(shots, `agents-${stage}-${size}-${theme}.png`), animations: 'disabled' })
        }
        if (stage === 'before') return
      }
      await counts(2)
      const review = panel.locator('.ov-item', { hasText: 'Review the cover' })
      if (phone && engine === 'webkit') {
        await review.getByRole('button', { name: 'Actions for Review the cover' }).tap()
      } else if (phone) {
        // Swiping over the question reveals Dismiss without opening or answering it.
        expect(await review.getByRole('button', { name: 'Dismiss' }).count()).toBe(0)
        const cdp = await p.context().newCDPSession(p)
        const box = (await review.locator('.ov-main').boundingBox())!
        const point = (dx: number) => ({ x: box.x + box.width - 40 - dx, y: box.y + 10 })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0)] })
        for (const dx of [20, 50, 80, 110]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(dx)] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await review.getByRole('button', { name: 'Dismiss' }).waitFor()
        await counts(2)
      }
      await press(review.getByRole('button', { name: 'Dismiss' }))
      await counts(1)
      await p.reload()
      await p.locator('.app').waitFor()
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await expect.poll(() => robot.locator('.count-badge').textContent()).toBe('1')
      await open()
      await counts(1)
      const answer = panel.getByRole('button', { name: 'Publish', exact: true })
      await press(answer)
      await panel.getByText(/bot didn't answer/).waitFor()
      await counts(1)
      accepted = true
      await press(answer)
      await counts(0)
      // A phone's drawer has no X (SheetDismiss): it goes by Back.
      if (phone) await p.goBack()
      else await press(panel.locator('.panel-close'))
      await panel.waitFor({ state: 'detached' })
      await open()
      const running = panel.getByRole('tab', { name: 'Running' })
      expect(await running.getAttribute('aria-selected')).toBe('true')
      const fresh = { ...sessions[0]!, since: new Date().toISOString(), ask: { messageId: '103', text: 'Is this version ready?' } }
      f.hub.events.send('SESSION_STATE', fresh, { channelId: fresh.id })
      await expect.poll(() => waiting.locator('.count-badge').allTextContents()).toEqual(['1'])
      expect(await running.getAttribute('aria-selected')).toBe('true')
      await press(waiting)
      await counts(1)
      await panel.getByText(fresh.ask.text).waitFor()
      if (!phone) await panel.locator('.ov-item').hover()
      f.hub.events.send('SESSION_STATE', { ...fresh, state: 'idle', ask: undefined }, { channelId: fresh.id })
      await counts(0)
    } finally { await f.stop() }
  }, 60_000)
}
