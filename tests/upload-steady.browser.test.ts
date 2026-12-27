import { afterAll, beforeAll, expect, test } from 'vitest'
import sharp from 'sharp'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

// The line under a picture on its way was taken out as the picture was up and put in again without its Cancel. For a
// moment the row was a line shorter, and a list a few pixels off its end was moved by the rest of it (WebKit).
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { await f?.stop() })

for (const up of [0, 4, 60]) test.skipIf(!behaviour)(`a picture that is up moves nothing for him who stands ${up} px above the newest message`, async () => {
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ios: true }), channel = f.demo.kimaki.id
  const file = Promise.withResolvers<void>()
  try {
    for (let i = 0; i < 5; i++) await f.demo.kimaki.send(`Line ${i}\nand more\nand more`)
    await p.route('**/client/uploads', async (r) => { await file.promise; await r.continue() })
    await f.go(p, `#/c/${channel}`)
    const buffer = await sharp({ create: { width: 1200, height: 700, channels: 3, background: '#a52' } }).png().toBuffer()
    await p.locator('.composer > input[type=file]').first().setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer })
    await p.locator('.upload-thumb').first().waitFor()
    await p.getByRole('button', { name: 'Send', exact: true }).tap()
    const pane = p.locator('.app > .chat .chat-history')
    await pane.locator('.upload-state [role=progressbar]').waitFor()
    await p.waitForTimeout(600)
    await pane.evaluate((el, up) => {
      el.dispatchEvent(new Event('touchstart', { bubbles: true }))
      el.scrollTop -= up
      el.dispatchEvent(new Event('touchend', { bubbles: true }))
    }, up)
    await p.waitForTimeout(600)
    const at = await pane.evaluate((el) => Math.round([...el.querySelectorAll('[id^="m-"]')].at(-2)!.getBoundingClientRect().top))
    const places = pane.evaluate(async (el, at) => {
      const row = [...el.querySelectorAll('[id^="m-"]')].at(-2)!, seen = new Set([at])
      let full = 0
      // Until the hub has the message: from then on the line closes.
      for (const from = performance.now(); performance.now() - from < 8000 && el.querySelector('.upload-state:not(.leaving)');) {
        seen.add(Math.round(row.getBoundingClientRect().top))
        if (el.querySelector('.upload-state[aria-hidden]')) full++
        await new Promise(requestAnimationFrame)
      }
      return { full, seen: [...seen] }
    }, at)
    file.resolve()
    const { full, seen } = await places
    expect(full).toBeGreaterThan(0)
    expect(seen).toHaveLength(1)
  } finally {
    file.resolve()
    await p.context().close()
  }
}, 60_000)
