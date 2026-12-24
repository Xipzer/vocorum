import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, signedContext, startFold, type Fold } from './fold-kit.ts'
import { LOGIN, pairedDevice, type TestDevice } from './helpers.ts'

let f: Fold, owner: TestDevice
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
  owner = await pairedDevice(f.hub, 'schedule-storage')
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const A = 'Scheduled A', B = 'Keep B'
const cases = ['unchanged', 'volatile previous', 'volatile peer', 'peer', 'volatile denied read',
  'denied read', 'denied remove', 'ignored remove', 'session only', 'session shadow', 'session different',
  'denied session read', 'migrated', 'volatile empty', 'volatile equal', 'peer after clear']
for (const pick of [false, true]) for (const mode of pick ? ['unchanged', 'volatile peer', 'denied remove', 'session only'] : cases) {
  test.skipIf(!behaviour)(`schedule storage: ${pick ? 'pick' : 'quick'} ${mode}`, async () => {
    const context = await f.browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
    await signedContext(context, owner.cookie!, f.origin)
    await context.addInitScript(({ origin, theme }) => {
      if (location.origin === origin) localStorage.setItem('theme', theme)
    }, { origin: f.origin, theme: pick ? 'dark' : 'vocorum' })
    const p = await context.newPage()
    p.setDefaultTimeout(10_000)
    const channel = f.demo.kimaki.id
    const box = p.locator('.composer textarea').first()
    const held = Promise.withResolvers<void>()
    const requests: string[] = []
    let errors = 0, messages = 0
    const settle = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    // WebKit tells each request a reload cuts off as an error of the page.
    p.context().on('weberror', (e) => { if (!e.error().message.includes('access control checks')) errors++ })
    try {
      await p.context().route('**/client/channels/*/messages', r => {
        if (r.request().method() !== 'POST') return r.fallback()
        messages++
        return r.abort()
      })
      await p.context().route('**/client/schedules', async r => {
        if (r.request().method() !== 'POST') return r.fallback()
        const body = r.request().postDataJSON()
        requests.push(body.content)
        await held.promise
        return r.fulfill({ json: { id: '921', user_id: f.owner, kind: 'message', channel_id: channel,
          content: body.content, message_id: null, flags: 0, delivery: null, cron: null, zone: null,
          status: 'pending', next_at: body.at, last_run_at: null, last_result: null, created_at: Date.now() } })
      })
      await f.go(p, `#/c/${channel}`)
      await box.waitFor()
      const key = await p.evaluate(id => `draft:${localStorage.getItem('input:active')}:${id}`, channel)
      const disk = () => p.evaluate(k => [localStorage.getItem(k), sessionStorage.getItem(k)], key)
      if (mode === 'migrated') {
        await p.evaluate(({ key, A }) => sessionStorage.setItem(key, A), { key, A })
        await p.reload()
        expect(await box.inputValue()).toBe(A)
        expect(await disk()).toEqual([A, null])
      }
      if (['volatile previous', 'volatile denied read'].includes(mode)) {
        await box.fill(B)
        await expect.poll(disk).toEqual([B, null])
      }
      const volatile = mode.startsWith('volatile')
      // Intercept only this tab's chosen draft. Read back through the original methods.
      await p.evaluate(({ key, A, B, volatile, mode }) => {
        const proto = Storage.prototype, get = proto.getItem, put = proto.setItem, remove = proto.removeItem
        const log = { quota: 0, reads: 0, removes: 0, puts: 0 }
        const probe = {
          active: false, log,
          read: () => [get.call(localStorage, key), get.call(sessionStorage, key)],
        }
        Object.assign(window, { scheduleProbe: probe })
        proto.setItem = function (k, value) {
          if (k === key && this === localStorage && volatile && value === A) {
            log.quota++
            throw new DOMException('Full', 'QuotaExceededError')
          }
          if (probe.active && k === key) log.puts++
          return put.call(this, k, value)
        }
        proto.getItem = function (k) {
          if (probe.active && k === key && ((this === localStorage && mode.endsWith('denied read')) ||
            (this === sessionStorage && mode === 'denied session read'))) {
            log.reads++
            throw new DOMException('Unavailable', 'SecurityError')
          }
          return get.call(this, k)
        }
        proto.removeItem = function (k) {
          if (!probe.active || k !== key) return remove.call(this, k)
          log.removes++
          if (mode === 'denied remove') throw new DOMException('Unavailable', 'SecurityError')
          if (mode === 'ignored remove') return
          remove.call(this, k)
          // Synchronous interposition exercises readback and any second unconditional removal.
          if (mode === 'peer after clear' && log.removes === 1) put.call(this, k, B)
        }
      }, { key, A, B, volatile, mode })
      if (mode !== 'migrated') await box.fill(A)
      await settle()
      expect(await box.inputValue()).toBe(A)
      expect(await disk()).toEqual([volatile ? (['volatile previous', 'volatile denied read'].includes(mode) ? B : null) : A, null])
      await p.getByRole('button', { name: 'Add to message' }).click()
      await p.getByRole('menuitem', { name: 'Schedule message' }).click()
      await p.getByRole('menuitem', { name: pick ? 'Pick a time' : /In 1 hour/ }).click()
      if (pick) await p.getByRole('button', { name: 'Schedule', exact: true }).click()
      await expect.poll(() => requests.length).toBe(1)
      if (['volatile peer', 'peer', 'volatile equal'].includes(mode)) {
        const other = await p.context().newPage()
        await f.go(other, `#/c/${channel}`)
        const value = mode === 'volatile equal' ? A : B
        await other.locator('.composer textarea').first().fill(value)
        await expect.poll(disk).toEqual([value, null])
      }
      if (mode.startsWith('session ')) {
        await p.evaluate(({ key, A, B, mode }) => {
          if (mode === 'session only') localStorage.removeItem(key)
          sessionStorage.setItem(key, mode === 'session different' ? B : A)
        }, { key, A, B, mode })
      }
      const before = await disk()
      await p.evaluate(() => { (window as unknown as { scheduleProbe: { active: boolean } }).scheduleProbe.active = true })
      held.resolve()
      const success = p.getByText(/^Message scheduled for /)
      await success.first().waitFor()
      await settle()
      const visible = await box.inputValue(), notice = await success.count()
      const result = await p.evaluate(() => {
        const probe = (window as unknown as { scheduleProbe: { read: () => (string | null)[]; log: { quota: number; reads: number; removes: number; puts: number } } }).scheduleProbe
        return { after: probe.read(), ...probe.log }
      })
      await p.reload()
      const reopened = await box.inputValue()
      await settle()
      const final = await disk()
      console.log('STORAGE', JSON.stringify({ engine, pick, mode, before, visible, ...result, reopened, final, notice, errors, messages, posts: requests.length }))
      expect([requests, messages, errors, notice]).toEqual([[A], 0, 0, 1])
      expect(Boolean(result.quota)).toBe(volatile)
      const cleared = mode === 'unchanged' || mode === 'migrated'
      const expected = cleared ? [null, null] : mode === 'peer after clear' ? [B, null] : before
      expect(result.after).toEqual(expected)
      // The box follows what the other window saved, unless its own words could not be saved.
      expect(visible).toBe(cleared ? '' : mode === 'peer' ? B : A)
      expect(reopened).toBe(expected[0] ?? expected[1] ?? '')
      expect(final).toEqual(mode === 'session only' ? [A, null] : expected)
      expect(result.puts).toBe(0)
      expect(result.removes).toBe(cleared || ['denied remove', 'ignored remove', 'peer after clear'].includes(mode) ? 1 : 0)
    } finally {
      held.resolve()
      await p.context().close()
    }
  })
}
