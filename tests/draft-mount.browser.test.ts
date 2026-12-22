import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

type Probe = {
  fault: string; writes: string[]; events: string[]
  local: () => (string | null)[]
  peer: (text: string | null) => void
}
declare global { interface Window { mountProbe: Probe } }
const A = 'First words', B = 'Independent text', C = 'Other viewer', D = 'First edit'
const cases = [
  'restored', 'peer during read', 'peer after absence', 'shadow', 'unreadable', 'unreadable reload',
  'volatile', 'volatile absent', 'volatile empty', 'viewer', 'viewer volatile', 'regrant',
  'first', 'same', 'edit', 'clear', 'IME cancel', 'IME commit', 'IME same', 'recover', 'selection', 'send',
]
for (const mode of cases) test.skipIf(!behaviour)(`draft mount: ${mode}`, async () => {
  const p = await f.page('desktop')
  const id = f.demo.kimaki.id, other = f.demo.website.id
  const field = p.getByPlaceholder('Message #kimaki')
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const open = async (which: string) => {
    await p.evaluate(which => { location.hash = `#/c/${which}` }, which)
    await p.getByPlaceholder(which === id ? 'Message #kimaki' : 'Message #website').waitFor()
    await frames()
  }
  let changed = false, revoked = false, errors = 0, messages = 0, schedules = 0
  p.on('pageerror', () => errors++)
  try {
    await p.route('**/client/schedules', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      schedules++
      return r.abort()
    })
    await p.route('**/client/channels/*/messages', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      messages++
      const body = r.request().postDataJSON()
      return r.fulfill({ json: { id: '991015', channel_id: id, nonce: body.nonce, content: body.content, timestamp: new Date().toISOString(),
        author: { id: f.owner, username: 'Reader' }, type: 0, attachments: [], embeds: [], edited_timestamp: null, reactions: [] } })
    })
    if (mode.startsWith('viewer') || mode === 'regrant') await rewriteState(p, s => {
      if (changed) {
        s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: '991011', global_name: 'Different viewer' })
        s.me.id = '991011'
      }
      if (revoked) s.channels = s.channels.map(x => x.id === id ? { ...x, permissions: String((1n << 10n) | (1n << 16n)) } : x)
      return s
    })
    await f.go(p, `#/c/${other}`)
    await p.getByPlaceholder('Message #website').waitFor()
    const owner = await p.evaluate(() => localStorage.getItem('input:active')!)
    const key = `draft:${owner}:${id}`, alt = `draft:${owner.replace(/:\d+$/, ':991011')}:${id}`
    expect(key).not.toBe(alt)
    const volatile = ['volatile', 'volatile absent', 'volatile empty', 'viewer volatile', 'regrant', 'same', 'edit', 'clear', 'IME cancel', 'IME commit', 'IME same', 'recover'].includes(mode)
    const empty = ['first', 'peer after absence'].includes(mode)
    const denied = mode.startsWith('unreadable')
    const initial = empty ? null : denied || mode === 'shadow' ? B : A
    await p.evaluate(({ key, alt, initial, A, C, mode }) => {
      if (initial) localStorage.setItem(key, initial)
      localStorage.setItem(alt, C)
      if (mode === 'shadow') sessionStorage.setItem(key, A)
    }, { key, alt, initial, A, C, mode })
    const install = ({ key, alt, fault, origin, B }: { key: string; alt: string; fault: string; origin: string; B: string }) => {
      if (location.origin !== origin) return
      const proto = Storage.prototype, get = proto.getItem, put = proto.setItem, remove = proto.removeItem
      const probe: Probe = window.mountProbe = {
        fault, writes: [], events: [],
        local: () => [get.call(localStorage, key), get.call(sessionStorage, key), get.call(localStorage, alt)],
        peer: text => text === null ? remove.call(localStorage, key) : put.call(localStorage, key, text),
      }
      for (const type of ['beforeinput','input']) document.addEventListener(type, e => {
        if (e.target instanceof HTMLTextAreaElement) probe.events.push(`${type}:${(e as InputEvent).inputType}`)
      }, true)
      proto.getItem = function (k) {
        const text = get.call(this, k)
        if (this === localStorage && k === key) {
          if (probe.fault === 'read') throw new DOMException('Refused', 'SecurityError')
          if (probe.fault === 'race') { probe.fault = ''; probe.peer(B) }
        }
        return text
      }
      proto.setItem = function (k, v) {
        if (k === key || k === alt) {
          probe.writes.push(`${k === alt ? 'other' : 'own'} put:${v}`)
          if (probe.fault === 'write') throw new DOMException('Full', 'QuotaExceededError')
        }
        return put.call(this, k, v)
      }
      proto.removeItem = function (k) {
        if (k === key || k === alt) {
          probe.writes.push(`${k === alt ? 'other' : 'own'} remove`)
          if (probe.fault === 'write') throw new DOMException('Refused', 'SecurityError')
        }
        return remove.call(this, k)
      }
    }
    const args = { key, alt, origin: f.origin, B, fault: denied ? 'read' : mode.startsWith('peer ') ? 'race' : '' }
    if (mode === 'unreadable reload') {
      await open(id)
      await p.addInitScript(install, args)
      await p.reload()
      await field.waitFor()
      await frames()
    } else {
      await p.evaluate(install, args)
      await open(id)
    }
    const take = async () => {
      await frames()
      return p.evaluate(() => ({ field: document.querySelector<HTMLTextAreaElement>('.composer textarea')!.value,
        raw: window.mountProbe.local(), writes: window.mountProbe.writes.splice(0), events: window.mountProbe.events.splice(0) }))
    }
    const first = await take()
    const access = () => f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    if (volatile) {
      await p.evaluate(() => { window.mountProbe.fault = 'write' })
      if (mode === 'volatile empty') await field.fill('')
      else {
        await field.fill(D)
        await field.fill(A)
      }
      const failed = await take()
      expect(failed.writes).toContain(mode === 'volatile empty' ? 'own remove' : `own put:${A}`)
      await p.evaluate(value => {
        window.mountProbe.peer(value)
        window.mountProbe.fault = ''
      }, mode === 'volatile absent' ? null : B)
    } else await p.evaluate(() => { window.mountProbe.fault = '' })
    if (mode.startsWith('viewer')) {
      changed = true
      access()
      await expect.poll(() => p.evaluate(() => localStorage.getItem('input:active'))).toMatch(/:991011$/)
      await open(id)
      expect(await field.inputValue()).toBe(C)
      changed = false
      access()
      await expect.poll(() => p.evaluate(() => localStorage.getItem('input:active'))).toBe(owner)
      await open(id)
    } else if (mode === 'regrant') {
      revoked = true
      access()
      await p.locator('.archived-bar').waitFor()
      revoked = false
      access()
      await field.waitFor()
    } else if (volatile || mode === 'restored') {
      await open(other)
      await open(id)
    }
    const mounted = await take()
    const select = () => field.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(0, el.value.length, 'backward') })
    if (mode === 'first' || mode === 'edit') await field.fill(D)
    if (mode === 'clear') await field.fill('')
    if (mode === 'same') {
      await select()
      await p.keyboard.insertText(A)
    }
    if (mode === 'selection') {
      await select()
      await field.press('ArrowRight')
      await select()
      await frames()
      expect(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([0, A.length, 'backward'])
    }
    if (mode.startsWith('IME')) {
      await select()
      await field.evaluate(el => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '候補')
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: '候補', isComposing: true, inputType: 'insertCompositionText' }))
      })
      const preview = await take()
      expect(preview.field).toBe('候補')
      expect(preview.writes).toEqual([])
      await field.evaluate((el, { mode, A, D }) => {
        const value = mode === 'IME commit' ? D : A
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: mode === 'IME cancel' ? '' : value }))
      }, { mode, A, D })
    }
    if (mode === 'recover') await p.evaluate(({ thread, text }) => window.dispatchEvent(new CustomEvent('vocorum:send-again', { detail: { thread, text } })), { thread: id, text: D })
    if (mode === 'send') {
      await field.press('Enter')
      await expect.poll(() => messages).toBe(1)
      await expect.poll(() => field.inputValue()).toBe('')
    }
    const after = await take()
    console.log('MOUNT', JSON.stringify({ engine, mode, first, mounted, after, messages, schedules, errors }))
    expect([messages, schedules, errors]).toEqual([Number(mode === 'send'), 0, 0])
    const visible = mode === 'volatile empty' || denied || empty ? '' : mode === 'shadow' ? B : A
    const disk = mode === 'volatile absent' || mode === 'first' ? null : volatile || mode.startsWith('peer ') ? B : initial
    expect(first.writes).toEqual([])
    expect(mounted.writes).toEqual([])
    expect(mounted.field).toBe(visible)
    expect(mounted.raw).toEqual([disk, mode === 'shadow' ? A : null, C])
    const action = ['first','edit','IME commit'].includes(mode) ? D : ['same','IME same'].includes(mode) ? A :
      ['clear','send'].includes(mode) ? '' : mode === 'recover' ? `${A}\n${D}` : undefined
    expect(after.writes).toEqual(action === undefined ? [] : [action ? `own put:${action}` : 'own remove'])
    expect(after.field).toBe(action ?? visible)
    expect(after.raw).toEqual([action === undefined ? disk : action || null, mode === 'shadow' ? A : null, C])
  } finally { await p.context().close() }
})
