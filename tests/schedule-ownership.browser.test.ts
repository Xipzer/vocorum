import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const modes = ['same insertion', 'same composition', 'peer change back', 'absent before', 'denied before',
  'shadow before', 'owner missing', 'owner denied', 'retired refusal', 'partial', 'empty response', 'malformed',
  'unavailable', 'peer after readback', 'next edit']
type Probe = { denied: string; writes: string[]; peer: (value: string | null) => void; dropShadow: () => void; disk: () => string | null }
declare global { interface Window { scheduleOwnerProbe: Probe } }

for (const mode of modes) test.skipIf(!behaviour)(`schedule ownership: ${mode}`, async () => {
  const p = await f.page('desktop', { theme: mode.includes('before') ? 'dark' : 'vocorum' })
  const channel = f.demo.kimaki.id, A = 'Initial words', B = 'Later words'
  const field = p.getByPlaceholder('Message #kimaki')
  const release = Promise.withResolvers<void>()
  let posts = 0, messages = 0, errors = 0
  p.on('pageerror', () => errors++)
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  try {
    await p.route('**/client/channels/*/messages', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      messages++
      return r.abort()
    })
    await p.route('**/client/schedules', async r => {
      if (r.request().method() !== 'POST') return r.fallback()
      const body = r.request().postDataJSON()
      posts++
      await release.promise
      if (mode === 'retired refusal') return r.fulfill({ status: 403, json: { error: 'Old request refused' } })
      if (mode === 'unavailable') return r.fulfill({ status: 503, json: { error: 'Unavailable' } })
      if (mode === 'empty response') return r.fulfill({ status: 204 })
      if (mode === 'malformed') return r.fulfill({ status: 200, contentType: 'application/json', body: '{' })
      return r.fulfill({ json: { id: '931', user_id: f.owner, kind: 'message', channel_id: channel, content: A,
        flags: 0, delivery: null, cron: null, zone: null, message_id: null, next_at: body.at, created_at: Date.now(),
        last_run_at: null, last_result: null, ...(mode === 'partial' ? {} : { status: 'pending' }) } })
    })
    await f.go(p, `#/c/${channel}`)
    await field.fill(A)
    await frames()
    const key = await p.evaluate(channel => `draft:${localStorage.getItem('input:active')}:${channel}`, channel)
    expect(await p.evaluate(k => localStorage.getItem(k), key)).toBe(A)
    await p.evaluate(({ key, mode, B }) => {
      const proto = Storage.prototype, get = proto.getItem, put = proto.setItem, remove = proto.removeItem
      const probe: Probe = window.scheduleOwnerProbe = {
        writes: [], denied: mode === 'denied before' ? key : '',
        peer: value => value === null ? remove.call(localStorage, key) : put.call(localStorage, key, value),
        dropShadow: () => remove.call(sessionStorage, key),
        disk: () => get.call(localStorage, key),
      }
      if (mode === 'absent before') probe.peer(null)
      if (mode === 'shadow before') sessionStorage.setItem(key, B)
      proto.getItem = function (k) {
        if (this === localStorage && k === probe.denied) throw new DOMException('Unavailable', 'SecurityError')
        const value = get.call(this, k)
        // A peer wins immediately after successful readback, before React commits.
        if (this === localStorage && k === key && mode === 'peer after readback' &&
            value === null && probe.writes.length === 1) probe.peer(B)
        return value
      }
      proto.setItem = function (k, value) {
        if (k === key) probe.writes.push(`put:${value}`)
        return put.call(this, k, value)
      }
      proto.removeItem = function (k) {
        if (k === key) probe.writes.push('remove')
        return remove.call(this, k)
      }
    }, { key, mode, B })
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
    await expect.poll(() => posts).toBe(1)
    await p.evaluate(({ key, mode, A }) => {
      const probe = window.scheduleOwnerProbe
      probe.denied = mode === 'owner denied' ? 'input:active' : ''
      if (mode === 'owner missing') localStorage.removeItem('input:active')
      if (mode === 'retired refusal') localStorage.setItem('input:active', 'different')
      if (mode === 'absent before') probe.peer(A)
      if (mode === 'shadow before') probe.dropShadow()
    }, { key, mode, A })
    if (mode === 'peer change back') {
      await p.evaluate(async ({ key, A, B }) => {
        const peer = document.createElement('iframe')
        document.body.append(peer)
        for (const value of [B, A]) {
          const received = new Promise<void>(done => {
            const changed = (event: StorageEvent) => {
              if (event.key !== key || event.newValue !== value) return
              window.removeEventListener('storage', changed)
              done()
            }
            window.addEventListener('storage', changed)
          })
          peer.contentWindow!.localStorage.setItem(key, value)
          await received
        }
        peer.remove()
      }, { key, A, B })
    }
    if (mode.startsWith('same')) {
      await field.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.select() })
      if (mode === 'same insertion') await p.keyboard.insertText(A)
      else await field.evaluate((el, text) => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }))
      }, A)
      await frames()
    }
    const response = p.waitForResponse(r => r.url().endsWith('/client/schedules') && r.request().method() === 'POST')
    release.resolve()
    await (await response).finished()
    await frames()
    // A 503 may be a hub that is going down: the app looks whether it is there before it says so.
    if (mode === 'unavailable') await p.getByText(/^Could not confirm the schedule\./).waitFor()
    const success = await p.getByText(/^Message scheduled for /).count()
    const uncertain = await p.getByText(/^Could not confirm the schedule\./).count()
    const stale = await p.getByText(/Old request refused/).count()
    const visible = await field.inputValue()
    if (mode === 'next edit') {
      await field.fill(B)
      await frames()
    }
    const { disk, writes } = await p.evaluate(() => ({
      disk: window.scheduleOwnerProbe.disk(), writes: window.scheduleOwnerProbe.writes,
    }))
    console.log('OWNERSHIP', JSON.stringify({ engine, mode, posts, messages, errors, visible, disk, writes, success, uncertain, stale }))
    const cleared = mode === 'peer after readback' || mode === 'next edit'
    expect([posts, messages, errors, stale]).toEqual([1, 0, 0, 0])
    const missing = ['partial', 'empty response', 'malformed', 'unavailable'].includes(mode)
    expect(success).toBe(Number(!missing && mode !== 'retired refusal'))
    expect(uncertain).toBe(Number(missing))
    expect(visible).toBe(cleared ? '' : A)
    expect(disk).toBe(cleared ? B : A)
    expect(writes).toEqual(mode.startsWith('same') ? [`put:${A}`] :
      mode === 'next edit' ? ['remove', `put:${B}`] : cleared ? ['remove'] : [])
  } finally {
    release.resolve()
    await p.context().close()
  }
})
