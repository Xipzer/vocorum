// A phone turned across has 390px of height, and what stands over or in a chat keeps to what is left of it: the jump button
// over no other button, a call's tiles whole.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, engine, soundless, startFold, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

let f: Fold, dm = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ args: engine === 'webkit' ? [] : ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  const sam = await memberDevice(f.hub, 'Sam')
  dm = (await sam.device.json('/client/dms', { method: 'POST', json: { recipient_id: f.owner } })).id
  for (let i = 0; i < 40; i++) await sam.device.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: `Line ${i} about the boat` } })
}, 120_000)
afterAll(async () => { await f?.stop() })

const ACROSS = { width: 844, height: 390 }

test.skipIf(!behaviour)('the jump button goes while the keyboard or the emoji leave it no room, and is back after', async () => {
  const p = await f.page(ACROSS, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${dm}`)
    await p.getByText('Line 39 about the boat', { exact: true }).waitFor()
    await p.locator('.chat-history').last().evaluate((el) => { el.scrollTop = 200 })
    const jump = p.locator('.present-button')
    await jump.waitFor()
    // Seen, it lies on nothing but the list.
    const over = () => jump.evaluate((el) => {
      const b = el.getBoundingClientRect(), header = document.querySelector('.chat-header')!.getBoundingClientRect()
      return b.height > 0 && b.top < header.bottom
    })
    expect(await over()).toBe(false)
    await p.locator('.composer textarea').last().tap()
    await appKeyboard(p, 209)
    await expect.poll(() => jump.isVisible()).toBe(false)
    await appKeyboard(p, 0)
    await expect.poll(() => jump.isVisible()).toBe(true)
    await p.getByRole('button', { name: /emoji/i }).last().tap()
    await p.locator('.emoji-drawer').waitFor()
    expect(await over()).toBe(false)
    expect(await jump.isVisible()).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a call: who is in it, whole, over its buttons', async () => {
  const p = await f.page(ACROSS, {}, { touch: true })
  try {
    await soundless(p.context())
    await f.go(p, `#/c/${dm}`)
    await p.getByRole('button', { name: 'Start voice call' }).tap()
    await expect.poll(() => p.locator('.voice-tile').count()).toBe(2)
    const read = () => p.locator('.voice-stage').evaluate((el) => {
      const stage = el.getBoundingClientRect(), tiles = [...el.querySelectorAll('.voice-tile')].map((t) => t.getBoundingClientRect())
      return { whole: tiles.every((t) => t.top >= stage.top && t.bottom <= stage.bottom && t.height > 150), rows: new Set(tiles.map((t) => Math.round(t.top))).size }
    })
    await expect.poll(read).toEqual({ whole: true, rows: 1 })
    // As many as a row holds.
    for (const n of [1, 3, 4]) {
      await p.locator('.voice-tiles').evaluate((el, n) => {
        const one = el.querySelector('.voice-tile')!.cloneNode(true)
        el.replaceChildren(...Array.from({ length: n }, () => one.cloneNode(true)))
        el.setAttribute('class', `voice-tiles n${n}`)
      }, n)
      expect(await read(), `${n}`).toEqual({ whole: true, rows: 1 })
    }
  } finally { await p.context().close() }
}, 60_000)
