// A message he scheduled that did not go is a loss: the chat it was for says so until he has done something about it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'

let f: Fold, mine: TestDevice
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  mine = await pairedDevice(f.hub, 'kitchen')
}, 60_000)
afterAll(async () => { await f?.stop() })

/** Schedules it, lets its time come, and the hub cannot post it. */
async function misses(content: string) {
  const at = Date.now() + 3_600_000, api = f.hub.api, post = api.postMessage
  await mine.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: f.demo.website.id, content, at, nonce: content } })
  return async () => {
    api.postMessage = async () => { throw new Error('The disk is full') }
    try { await f.hub.schedules.runDue(at + 1) } finally { api.postMessage = post }
  }
}

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: a scheduled message that did not go is said over the box until it is sent, and where nobody can write too`, async () => {
  const phone = size === 'phone', p = await f.page(size, { theme: 'dark' }, phone ? { ios: true, touch: true } : {})
  const line = p.locator('.scheduled-link'), press = (at: ReturnType<typeof p.locator>) => (phone ? at.tap() : at.click())
  const red = () => line.evaluate((el) => { const s = document.createElement('i'); s.style.color = 'var(--danger-text)'; el.append(s); const is = getComputedStyle(s).color; s.remove(); return getComputedStyle(el).color === is })
  const shot = async (what: string) => { await atRest(p); if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/unsent-${size}-${what}.png` }) }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const due = await misses(`Water the ferns, ${size}`)
    await expect.poll(() => line.innerText()).toMatch(/^\s*1 scheduled message · /)
    await due()
    await expect.poll(() => line.innerText()).toMatch(/^\s*1 scheduled message not sent$/)
    expect(await red()).toBe(true)
    await shot('line')

    await mine.json(`/client/channels/${f.demo.website.id}/output`, { method: 'PUT', json: { output: true } })
    await p.locator('.output-bar').waitFor()
    await expect.poll(() => line.innerText()).toMatch(/^\s*1 scheduled message not sent$/)
    await shot('shut')
    await mine.json(`/client/channels/${f.demo.website.id}/output`, { method: 'PUT', json: { output: false } })
    await p.locator('.output-bar').waitFor({ state: 'detached' })

    await press(line)
    await press(p.getByRole('button', { name: 'Send now' }).first())
    await expect.poll(async () => JSON.stringify(await mine.json(`/client/channels/${f.demo.website.id}/messages`))).toContain(`Water the ferns, ${size}`)
    await expect.poll(() => line.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
