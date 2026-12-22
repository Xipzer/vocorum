import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const edit of [true, false]) test.skipIf(!behaviour)(`schedule menu: ${edit ? 'replacement before choice' : 'unchanged'}`, async () => {
  const p = await f.page('desktop')
  const id = f.demo.kimaki.id, text = 'Original text'
  const field = p.getByPlaceholder('Message #kimaki')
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
      return r.fulfill({ json: { id: '995', user_id: f.owner, kind: 'message', channel_id: id,
        content: body.content, message_id: null, flags: 0, delivery: null, cron: null, zone: null,
        status: 'pending', next_at: body.at, last_run_at: null, last_result: null, created_at: Date.now() } })
    })
    await f.go(p, `#/c/${id}`)
    await field.fill(text)
    const disk = () => p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`), id)
    await expect.poll(disk).toBe(text)
    await p.getByRole('button', { name: 'Add to message' }).click()
    if (edit) {
      for (const value of ['Different text', text]) {
        await field.evaluate((el, value) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }))
        }, value)
        await expect.poll(disk).toBe(value)
      }
    }
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
    await p.getByText(/^Message scheduled for /).first().waitFor()
    const visible = await field.inputValue(), saved = await disk()
    console.log('MENU', JSON.stringify({ engine, edit, visible, saved, posts, sends, errors }))
    expect([posts, sends, errors]).toEqual([1, 0, 0])
    expect([visible, saved]).toEqual(edit ? [text, text] : ['', null])
  } finally { await p.context().close() }
})
