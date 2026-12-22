import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { behaviour, engine, signedContext, startFold, type Fold } from './fold-kit.ts'
import { LOGIN, pairedDevice, rewriteState, type TestDevice, NO_CHAT } from './helpers.ts'

let f: Fold, owner: TestDevice
let posted = 0
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
  owner = await pairedDevice(f.hub, 'draft-lifetime')
  vi.spyOn(f.hub.api, 'postMessage').mockImplementation(async () => { posted++; throw Error('No delivery') })
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const paths = [
  'quota switch', 'quota overview', 'quota grant', 'quota reload', 'quota late',
  'quota persist', 'quota edit', 'quota clear', 'previous switch', 'ordinary switch',
  'peer switch', 'peer reload', 'remove switch', 'remove reload', 'readback switch',
  'readback reload', 'shadow switch', 'shadow reload', 'read switch', 'read reload',
  'blind switch', 'blind reload', 'clean switch', 'clean edit',
]
type Trace = { stage: string; op: string; before: string | null; value: string | null; stack: string[] }
type Probe = { stage: string; fault: string; rows: Trace[]; raw: () => (string | null)[]; inputs: number }
declare global { interface Window { lifetime: Probe } }

for (const name of paths) test.skipIf(!behaviour)(`draft lifetime: ${name}`, async () => {
  const [mode, path] = name.split(' ')
  const c = await f.browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  await signedContext(c, owner.cookie!, f.origin)
  const p = await c.newPage()
  p.setDefaultTimeout(10_000)
  const id = f.demo.kimaki.id, other = f.demo.website.id
  const A = `Scheduled ${name}`, B = 'Durable peer B', C = 'Other channel draft', D = 'Intentional edit'
  const box = p.locator('.composer textarea').first()
  const held = Promise.withResolvers<void>()
  let errors = 0, messages = 0, posts = 0, revoked = false, accepted = false
  type Row = { id: string; user_id: string; channel_id: string; status: string; content: string; next_at: number }
  let receipt: Row | undefined
  const settle = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const phase = (stage: string, fault = '') => p.evaluate(({ stage, fault }) => {
    Object.assign(window.lifetime, { stage, fault })
  }, { stage, fault })
  const snap = async () => {
    await settle()
    return p.evaluate(() => ({
      field: document.querySelector<HTMLTextAreaElement>('.composer textarea')?.value ?? null,
      disk: window.lifetime.raw(), trace: window.lifetime.rows.splice(0), inputs: window.lifetime.inputs,
    }))
  }
  const scheduled = async () => (await owner.json<{ schedules: Row[] }>('/client/schedules')).schedules.filter(s => s.content === A)
  const quota = ['quota', 'ordinary', 'previous'].includes(mode!)
  const earlier = mode === 'previous'
  const scheduledHere = mode !== 'ordinary'
  const pre = earlier || (mode === 'quota' && path !== 'late') || mode === 'ordinary' || mode === 'peer'
  const check = async () => {
    const saved = await scheduled()
    expect(saved.length).toBe(Number(scheduledHere))
    if (scheduledHere) {
      expect(receipt).toMatchObject({ user_id: f.owner, channel_id: id, content: A, status: 'pending', kind: 'message', last_run_at: null })
      expect(saved[0]).toMatchObject({ id: receipt!.id, user_id: f.owner, channel_id: id, content: A, status: 'pending', next_at: receipt!.next_at })
    }
  }
  try {
    c.on('weberror', () => errors++)
    await c.route('**/client/channels/*/messages', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      messages++
      return r.abort()
    })
    await c.route('**/client/schedules', async r => {
      if (r.request().method() !== 'POST') return r.fallback()
      if (++posts !== 1) return r.abort()
      const body = r.request().postDataJSON()
      const response = await r.fetch()
      const row = await response.json()
      accepted = response.ok() && row.next_at === body.at && row.next_at > Date.now() && !!row.id
      receipt = row
      await held.promise
      return r.fulfill({ response })
    })
    if (path === 'grant') await rewriteState(p, state => ({ ...state, channels: state.channels.map(x =>
      x.id === id && revoked ? { ...x, permissions: String((1n << 10n) | (1n << 16n)) } : x) }))
    await f.go(p, `#/c/${id}`)
    await box.waitFor()
    const key = await p.evaluate(id => `draft:${localStorage.getItem('input:active')}:${id}`, id)
    const second = key.slice(0, -id.length) + other
    await p.evaluate(({ second, C }) => localStorage.setItem(second, C), { second, C })
    const install = ({ key, second, origin, fault, stage }: Record<string,string>) => {
      if (location.origin !== origin) return
      if (stage === 'reload') {
        if (sessionStorage.getItem('lifetime-reloaded')) { stage = 'final'; fault = '' }
        sessionStorage.setItem('lifetime-reloaded', '1')
      }
      const proto = Storage.prototype, get = proto.getItem, put = proto.setItem, remove = proto.removeItem
      const probe: Probe = window.lifetime = { stage: stage!, fault: fault!, inputs: 0, rows: [],
        raw: () => [get.call(localStorage, key!), get.call(sessionStorage, key!), get.call(localStorage, second!)] }
      document.addEventListener('input', e => {
        if (e.target instanceof HTMLTextAreaElement && e.target.closest('.composer')) probe.inputs++
      }, true)
      const log = (op: string, value: string | null) => probe.rows.push({
        stage: probe.stage, op, before: get.call(localStorage, key!), value,
        stack: (new Error().stack?.match(/index-[\w-]+\.js:\d+:\d+/g) ?? []).slice(0, 3),
      })
      proto.getItem = function (k) {
        if (this === localStorage && k === key && probe.fault === 'read') {
          log('refused read', null)
          throw new DOMException('Blocked', 'SecurityError')
        }
        return get.call(this, k)
      }
      proto.setItem = function (k, value) {
        if (this === localStorage && k === key) {
          if (probe.fault === 'quota') {
            log('refused put', value)
            throw new DOMException('Full', 'QuotaExceededError')
          }
          log('put', value)
        }
        if (this === localStorage && k === second) log('other put', value)
        return put.call(this, k, value)
      }
      proto.removeItem = function (k) {
        if (this === localStorage && k === key) {
          if (probe.fault === 'remove') {
            log('refused remove', null)
            throw new DOMException('Blocked', 'SecurityError')
          }
          log('remove', null)
          if (probe.fault === 'readback') probe.fault = 'read'
        }
        if (this === localStorage && k === second) log('other remove', null)
        return remove.call(this, k)
      }
    }
    const args = { key, second, origin: f.origin, stage: 'setup', fault: '' }
    await p.evaluate(install, args)
    if (earlier) await box.fill(B)
    await phase('author', quota ? 'quota' : '')
    await box.fill(A)
    const written = await snap()
    expect(written.field).toBe(A)
    expect(written.disk).toEqual([quota ? earlier ? B : null : A, null, C])
    expect(written.trace.some(t => t.op === 'refused put')).toBe(quota)
    if (scheduledHere) {
      await p.getByRole('button', { name: 'Add to message' }).click()
      await p.getByRole('menuitem', { name: 'Schedule message' }).click()
      await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
      await expect.poll(() => accepted).toBe(true)
    }
    const peerSave = async () => {
      const peer = await c.newPage()
      await f.go(peer, `#/c/${id}`)
      await peer.locator('.composer textarea').first().fill(B)
      await expect.poll(() => p.evaluate(() => window.lifetime.raw()[0])).toBe(B)
      await peer.close()
    }
    if (pre && !earlier) await peerSave()
    if (mode === 'shadow') await p.evaluate(({ key, A }) => sessionStorage.setItem(key, A), { key, A })
    await phase('receipt', quota ? 'quota' : mode === 'blind' ? 'read' : mode!)
    held.resolve()
    if (scheduledHere) await p.getByText(/^Message scheduled for /).first().waitFor()
    const notice = await p.getByText(/^Message scheduled for /).count()
    const ack = await snap()
    await check()
    await phase('recovered', path === 'persist' ? 'quota' : mode === 'blind' ? 'read' : '')
    if (!pre && mode !== 'clean') await peerSave()
    const recovered = await snap()
    const same = await box.elementHandle()
    const fault = path === 'persist' ? 'quota' : mode === 'blind' ? 'read' : ''
    await phase('suspend', fault)
    await p.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    })
    if (engine === 'chromium') {
      const client = await c.newCDPSession(p)
      await client.send('Page.setWebLifecycleState', { state: 'frozen' })
      await client.send('Page.setWebLifecycleState', { state: 'active' })
      await client.detach()
    }
    await p.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden')
      Reflect.deleteProperty(document, 'visibilityState')
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 2000 } }))
    })
    const resumed = await snap()
    expect(await same.evaluate(el => el.isConnected)).toBe(true)
    let away
    if (path === 'reload') {
      await p.addInitScript(install, { ...args, stage: 'reload', fault })
      await p.reload()
    } else if (path === 'edit' || path === 'clear') {
      await phase('intent')
      await box.fill(path === 'edit' ? D : '')
    } else {
      await phase('leave', fault)
      if (path === 'grant') {
        revoked = true
        f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
        await p.locator('.archived-bar').waitFor()
      } else {
        await p.evaluate(route => { location.hash = route }, path === 'overview' ? NO_CHAT : `#/c/${other}`)
        if (path !== 'overview') await p.getByPlaceholder('Message #website').waitFor()
      }
      await same.waitForElementState('hidden')
      expect(await same.evaluate(el => el.isConnected)).toBe(false)
      away = await snap()
      await phase('return', fault)
      if (path === 'grant') {
        revoked = false
        f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
      } else await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
    }
    await p.getByPlaceholder('Message #kimaki').waitFor()
    const returned = await snap()
    await phase('restored')
    const restored = await snap()
    if (path !== 'reload') await p.addInitScript(install, { ...args, stage: 'final' })
    await p.reload()
    await box.waitFor()
    const final = await snap()
    await check()
    console.log('LIFETIME', JSON.stringify({ name, engine, written, ack, recovered, resumed, away, returned, restored, final, accepted, posts, notice, messages, posted, errors }))
    expect([posts, notice, messages, posted, errors]).toEqual([Number(scheduledHere), Number(scheduledHere), 0, 0, 0])
    expect(ack.inputs).toBe(written.inputs)
    for (const x of [ack, recovered, resumed, away, returned, restored, final]) if (x) {
      expect(x.disk[2]).toBe(C)
      expect(x.trace.filter(t => t.op.startsWith('other') && t.value !== C)).toEqual([])
    }
    expect(resumed.disk).toEqual(recovered.disk)
    expect(resumed.inputs).toBe(written.inputs)
    if (away) {
      expect(away.disk).toEqual(resumed.disk)
      expect(away.field).toBe(['overview', 'grant'].includes(path!) ? null : C)
      expect(away.inputs).toBe(written.inputs)
    }
    if (path !== 'edit' && path !== 'clear') expect(returned.inputs).toBe(path === 'reload' ? 0 : written.inputs)
    const wanted = path === 'edit' ? D : path === 'clear' || mode === 'clean' ? null : B
    expect([returned.disk[0], restored.disk[0], final.disk[0], final.field]).toEqual([wanted, wanted, wanted, wanted ?? ''])
  } finally {
    held.resolve()
    await c.close()
  }
})
