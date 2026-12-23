import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const run = behaviour && engine !== 'webkit'
beforeAll(async () => { if (run) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (run) await f.stop() })

for (const ios of [false, true]) test.skipIf(!run)(`phone ${ios ? 'app' : 'browser'}: a held chat accepts streaming edits without blocking touch start`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Live edits ${ios}` })
  await thread.send(Array.from({ length: 70 }, (_, i) => `Report ${i}`).join('\n'))
  const answer = await thread.send('Starting')
  const p = await f.page('phone', {}, { touch: true, ios })
  try {
    // Locators install Playwright's own blocking hit-target interceptor.
    await p.goto(`${f.origin}/#/c/${thread.id}`)
    const cdp = await p.context().newCDPSession(p)
    await expect.poll(() => p.evaluate(id => !!document.getElementById(`m-${id}`), answer.id)).toBe(true)
    const point = await p.evaluate(id => {
      const el = document.getElementById(`m-${id}`)!
      const list = el.closest('.chat-history')!
      const r = list.getBoundingClientRect()
      const probe = { blocking: true, down: 0, first: 0, top: list.scrollTop }
      Object.assign(window, { probe })
      window.addEventListener('touchstart', e => {
        probe.blocking = e.cancelable
        probe.down = performance.now()
      }, { once: true, passive: true })
      new MutationObserver(() => { if (el.textContent?.includes('Section')) probe.first ||= performance.now() }).observe(el, { subtree: true, childList: true, characterData: true })
      return { x: r.right - 8, y: r.top + r.height / 2 }
    }, answer.id)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    let text = ''
    const edits = []
    for (let i = 0; i < 36; i++) {
      text += `Section ${i} passed. `
      edits.push(answer.edit(text.trim()))
      await new Promise(resolve => setTimeout(resolve, 32))
    }
    await Promise.all(edits)
    await expect.poll(() => p.evaluate(id => document.getElementById(`m-${id}`)?.textContent, answer.id)).toContain(text.trim())
    const sample = await p.evaluate(id => {
      const el = document.getElementById(`m-${id}`)!
      const { blocking, down, first, top } = (window as unknown as { probe: { blocking: boolean; down: number; first: number; top: number } }).probe
      return { blocking, latency: first - down, shift: el.closest('.chat-history')!.scrollTop - top, top }
    }, answer.id)
    // A passive start must still let the long press take the rest of this finger.
    expect(await p.evaluate(() => !!document.querySelector('.sheet-layer.phone'))).toBe(true)
    for (const dy of [30, 60, 90]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, y: point.y + dy }] })
    expect(await p.evaluate(() => document.querySelector('.chat-history')!.scrollTop)).toBe(sample.top)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    // The finger never moved the list: lifted, it is at the newest line again.
    await expect.poll(() => p.evaluate(() => { const el = document.querySelector('.chat-history')!; return el.scrollHeight - el.clientHeight - el.scrollTop })).toBeLessThanOrEqual(1)
    console.log({ ios, ...sample })
    expect(sample.shift).toBe(0)
    expect(sample.blocking).toBe(false)
  } finally { await p.context().close() }
}, 60_000)
