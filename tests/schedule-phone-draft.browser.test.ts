import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const mode of ['unchanged', 'back', 'preedit', 'failed status', 'different receipt']) {
  test.skipIf(!behaviour)(`phone schedule: ${mode}`, async () => {
    const p = await f.page('phone', { theme: mode === 'back' ? 'dark' : 'vocorum' })
    const box = p.locator('.composer textarea').first(), channel = f.demo.kimaki.id
    const hold = Promise.withResolvers<void>()
    const original = 'Phone draft', preview = original + '語'
    let errors = 0, messages = 0, schedules = 0
    p.on('pageerror', () => errors++)
    try {
      await p.route('**/client/channels/*/messages', r => {
        if (r.request().method() !== 'POST') return r.fallback()
        messages++
        return r.abort()
      })
      await p.route('**/client/schedules', async r => {
        if (r.request().method() !== 'POST') return r.fallback()
        schedules++
        const body = r.request().postDataJSON()
        await hold.promise
        await r.fulfill({ json: { id: '881', user_id: f.owner, kind: 'message', channel_id: channel,
          content: mode === 'different receipt' ? 'Another' : body.content, message_id: null, flags: 0, delivery: null, cron: null, zone: null,
          status: mode === 'failed status' ? 'failed' : 'pending', next_at: mode === 'failed status' ? null : body.at,
          last_run_at: mode === 'failed status' ? body.at : null, last_result: mode === 'failed status' ? 'Not sent' : null, created_at: Date.now() } })
      })
      await f.go(p, `#/c/${channel}`)
      const saved = () => p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`) ?? '', channel)
      await box.fill(original)
      await box.blur()
      await p.getByRole('button', { name: 'Add to message' }).tap()
      await p.getByRole('toolbar', { name: 'Add to message' }).getByRole('button', { name: 'Schedule' }).tap()
      await p.getByRole('menuitem', { name: /In 1 hour/ }).tap()
      await expect.poll(() => schedules).toBe(1)
      if (mode === 'back') {
        await box.fill('Edited')
        expect(await saved()).toBe('Edited')
        await box.fill(original)
      }
      if (mode === 'preedit') {
        await box.evaluate((el, value) => {
          el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
          el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }))
        }, preview)
        expect(await box.inputValue()).toBe(preview)
      }
      expect(await saved()).toBe(original)
      const response = p.waitForResponse(r => r.url().endsWith('/client/schedules') && r.request().method() === 'POST')
      hold.resolve()
      await (await response).finished()
      await p.getByText(/^(Message scheduled for |Could not confirm the schedule\.)/).first().waitFor()
      const success = await p.getByText(/^Message scheduled for /).count()
      const visible = await box.inputValue(), disk = await saved()
      if (mode === 'preedit') {
        // A plain Event carries no composition data and means cancellation.
        await box.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '語' })))
        expect(await box.getAttribute('data-composing')).toBeNull()
        expect(await box.inputValue()).toBe(preview)
      }
      await p.reload()
      const reopened = await box.inputValue()
      console.log('PHONE', JSON.stringify({ engine, mode, visible, disk, reopened, success, errors, schedules, messages }))
      expect([errors, messages, schedules]).toEqual([0, 0, 1])
      expect(disk).toBe(mode === 'unchanged' ? '' : original)
      expect(visible).toBe(mode === 'preedit' ? preview : disk)
      expect(reopened).toBe(visible)
      expect(success).toBe(['failed status', 'different receipt'].includes(mode) ? 0 : 1)
    } finally {
      hold.resolve()
      await p.context().close()
    }
  })
}
