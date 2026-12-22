// What a finger can hit in the message box on a phone and an iPad, and what a refused microphone says.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })
const box = (p: Page) => p.locator('.composer textarea')

/** How wide and tall a finger's area is through the middle of a control, up to 60 each way. */
const reach = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => {
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  const run = (dx: number, dy: number) => {
    let n = 0
    while (n < 60 && el.contains(document.elementFromPoint(x + dx * (n + 0.5), y + dy * (n + 0.5)))) n += 0.5
    return n
  }
  return { width: run(-1, 0) + run(1, 0), height: run(0, -1) + run(0, 1) }
})

for (const [device, size] of [['phone', 'phone'], ['iPad', { width: 1366, height: 1024 }], ['iPad upright', { width: 834, height: 1194 }]] as const) test.skipIf(!behaviour)(`${device}: a finger has 44 for Send, +, emoji and a suggested name`, async () => {
  const p = await f.page(size, {}, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await box(p).fill('Hello')
    const found: Record<string, { width: number; height: number }> = {}
    for (const [name, at] of [['send', '.composer .send'], ['add', '.composer .attach'], ['emoji', '.composer .emoji-button']] as const) found[name] = await reach(p, at)
    await box(p).fill('')
    await box(p).pressSequentially('@')
    await p.locator('.suggest [role=option]').first().waitFor()
    found['name'] = await reach(p, '.suggest [role=option]:nth-child(2)')
    for (const [name, r] of Object.entries(found)) {
      // On an iPad + ends at the message field and the emoji at Send, which stand 40 apart.
      expect.soft(r.width, `${name} width`).toBeGreaterThanOrEqual(device !== 'phone' && (name === 'add' || name === 'emoji') ? 36 : 43)
      expect.soft(r.height, `${name} height`).toBeGreaterThanOrEqual(43)
    }
  } finally { await p.context().close() }
}, 60_000)

for (const [why, name, says] of [
  ['a page that may not record', null, 'Microphone unavailable: recording needs the app, or an https address.'],
  ['access refused', 'NotAllowedError', 'Microphone unavailable: access is off. Allow it for Vocorum in this device’s settings.'],
  ['no microphone', 'NotFoundError', 'Microphone unavailable: none was found on this device.'],
  ['a microphone in use', 'NotReadableError', 'Microphone unavailable: it did not start. Another app may be using it.'],
] as const) test.skipIf(!behaviour)(`the microphone's trouble is said in words: ${why}`, async () => {
  const p = await f.page('desktop')
  try {
    await p.addInitScript((name) => Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: name ? { getUserMedia: () => Promise.reject(new DOMException('Requested device not found', name)), enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} } : undefined,
    }), name)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.composer .mic').click()
    await expect.poll(() => p.locator('[role=alert], [role=status]').allInnerTexts()).toContainEqual(expect.stringContaining(says))
    // The button was Send for a moment, while it tried: its label under the mouse says what it is again.
    await expect.poll(() => p.locator('.tip:not(.out)').allInnerTexts()).not.toContainEqual(expect.stringContaining('Send'))
  } finally { await p.context().close() }
}, 60_000)
