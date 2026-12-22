import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

// The held press calls back into the render that saw its pointerdown.
test.skipIf(!behaviour)('schedule hold: a desktop with a mouse has no held Send', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByPlaceholder('Message #website').fill('Held words')
    expect(await p.locator('.composer .send').count()).toBe(0)
  } finally { await p.context().close() }
})

for (const mode of ['unchanged', 'revert', 'B and back', 'different', 'peer restore']) test.skipIf(!behaviour)(`schedule hold: ${mode}`, async () => {
  const p = await f.page('phone')
  const id = f.demo.website.id, A = 'Held words'
  const field = p.getByPlaceholder('Message #website')
  let posts = 0, errors = 0, sends = 0
  p.on('pageerror', () => errors++)
  try {
    await p.route('**/client/channels/*/messages', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      sends++
      return r.abort()
    })
    await p.route('**/client/schedules', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      const body = r.request().postDataJSON()
      posts++
      return r.fulfill({ json: { id: '996', user_id: f.owner, kind: 'message', channel_id: id,
        content: body.content, message_id: null, flags: 0, delivery: null, cron: null, zone: null,
        status: 'pending', next_at: body.at, last_run_at: null, last_result: null, created_at: Date.now() } })
    })
    await f.go(p, `#/c/${id}`)
    await field.fill(A)
    const disk = () => p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`), id)
    await expect.poll(disk).toBe(A)
    await field.focus()
    const send = p.locator('.composer .send')
    const pointer = (type: string) => send.evaluate((el, type) => {
      const r = el.getBoundingClientRect()
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', isPrimary: true, pointerId: 7,
        clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }))
    }, type)
    await pointer('pointerdown')
    if (mode === 'revert' || mode === 'different') {
      await p.keyboard.type('z')
      if (mode === 'revert') await p.keyboard.press('Backspace')
      await expect.poll(disk).toBe(mode === 'revert' ? A : `${A}z`)
    }
    if (mode === 'B and back') {
      await p.keyboard.press('ControlOrMeta+a')
      await p.keyboard.type('B')
      await expect.poll(disk).toBe('B')
      await p.keyboard.press('ControlOrMeta+a')
      await p.keyboard.type(A)
      await expect.poll(disk).toBe(A)
    }
    if (mode === 'peer restore') await p.evaluate(async ({ id, A }) => {
      const key = `draft:${localStorage.getItem('input:active')}:${id}`
      const peer = document.createElement('iframe')
      document.body.append(peer)
      for (const value of ['B', A]) {
        const heard = new Promise<void>(done => {
          const changed = (e: StorageEvent) => {
            if (e.key !== key || e.newValue !== value) return
            window.removeEventListener('storage', changed)
            done()
          }
          window.addEventListener('storage', changed)
        })
        peer.contentWindow!.localStorage.setItem(key, value)
        await heard
      }
      peer.remove()
    }, { id, A })
    const later = p.getByRole('menuitem', { name: /In 1 hour/ })
    await later.waitFor()
    await pointer('pointerup')
    await later.click()
    await p.getByText(/^Message scheduled for /).first().waitFor()
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const visible = await field.inputValue(), saved = await disk()
    console.log('HOLD', JSON.stringify({ engine, mode, visible, saved, posts, sends, errors }))
    expect([posts, sends, errors]).toEqual([1, 0, 0])
    expect([visible, saved]).toEqual(mode === 'unchanged' ? ['', null] :
      mode === 'different' ? [`${A}z`, `${A}z`] : [A, A])
  } finally { await p.context().close() }
})
