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

for (const [device, size] of [['phone', 'phone'], ['iPad', { width: 1032, height: 1376 }]] as const) test.skipIf(!behaviour)(`${device}: a finger has 44 for what is scheduled, and for each part of the form that puts a key into the vault`, async () => {
  const chat = await f.demo.kimaki.threads.create({ name: `Harbour times ${device}` })
  await f.demo.kimaki.send('The tide stands at 3.2 m.')
  const p = await f.page(size, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${chat.id}`)
    await box(p).waitFor()
    expect(await p.evaluate(async (id) => (await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'message', channel_id: id, content: 'Later', at: Date.now() + 3600_000 }) })).ok, chat.id)).toBe(true)
    await p.locator('.scheduled-link').waitFor()
    await p.waitForTimeout(400)
    expect((await p.locator('.scheduled-link').boundingBox())!.height, 'drawn as it was').toBeLessThan(20)
    expect.soft((await reach(p, '.scheduled-link')).height, 'scheduled').toBeGreaterThanOrEqual(43)
    // Over a file it goes up only: the mark that takes the file out keeps what it has.
    await p.locator('.composer > input[type=file]').setInputFiles({ name: 'tide.txt', mimeType: 'text/plain', buffer: Buffer.from('3.2 m') })
    await p.locator('.upload-thumb-remove').waitFor()
    await p.waitForTimeout(400)
    expect.soft((await reach(p, '.scheduled-link')).height, 'scheduled, over a file').toBeGreaterThanOrEqual(42)
    expect.soft((await reach(p, '.upload-thumb-remove')).height, 'the mark on the file').toBeGreaterThanOrEqual(25)
    await p.locator('.upload-thumb-remove').click()
    await box(p).fill(`HARBOUR_TOKEN=${['sk', 'ant', 'api03'].join('-')}-Q7mZx2Lp9VtR4wYc8NbD1fHs6KjE3gAu0001abcdEFGH`)
    await p.getByRole('button', { name: 'Send', exact: true }).first().click()
    await p.locator('.secret-bar').getByRole('button', { name: 'Move to vault' }).click()
    await p.locator('.secret-field').waitFor()
    await p.waitForTimeout(400)
    for (const part of ['.secret-field', '.secret-machine']) expect.soft((await reach(p, part)).height, part).toBeGreaterThanOrEqual(40)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a thumb on the rim of the message box writes, and beside a button presses it', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await box(p).waitFor()
    const edge = (await p.locator('.composer-box').boundingBox())!
    const right = edge.x + edge.width - 3, foot = edge.y + edge.height - 3, middle = edge.x + edge.width / 2
    const writes = () => box(p).evaluate((el) => el === document.activeElement)
    // By the mouse: Chromium moves a tap near two targets to the one it takes for meant.
    for (const y of [edge.y + 3, foot]) {
      await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await p.mouse.click(middle, y)
      await expect.poll(writes).toBe(true)
    }
    await box(p).fill('From the corner')
    await box(p).evaluate((el) => el.addEventListener('blur', () => { document.body.dataset['left'] = 'yes' }, { once: true }))
    await p.mouse.click(middle, foot)
    expect(await writes()).toBe(true)
    expect(await p.evaluate(() => document.body.dataset['left'])).toBeUndefined()
    const at = (x: number, y: number) => p.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('button')?.className.split(' ').pop(), [x, y])
    expect([await at(edge.x + 4, foot), await at(edge.x + 4, edge.y + 8), await at(right, foot - 4)]).toEqual(['attach', 'attach', 'send'])
    await p.touchscreen.tap(right, foot - 4)
    await p.locator('.message', { hasText: 'From the corner' }).waitFor()
    await expect.poll(() => box(p).inputValue()).toBe('')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: with the keyboard up, a press beside a line of the draft brings the caret to that line', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const long = 'and a third line that is so long that the box has to wrap it once more at the least'
    const words = `First line\nthe second\n${long}\nlast`
    await box(p).fill(words)
    await box(p).focus()
    const edge = (await p.locator('.composer-box').boundingBox())!, text = (await box(p).boundingBox())!
    const top = text.y + await box(p).evaluate((el) => parseFloat(getComputedStyle(el).paddingTop)), left = edge.x + 24, right = edge.x + edge.width - 20
    const caret = () => box(p).evaluate((el) => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd, el === document.activeElement])
    const press = async (x: number, line: number) => {
      const y = top + line * 22 + 11
      expect(await p.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.className, [x, y])).toMatch(/^composer/)
      await p.mouse.click(x, y)
      return caret()
    }
    const second = words.indexOf('the second'), third = words.indexOf(long)
    expect(await press(left, 0)).toEqual([0, 0, true])
    expect(await press(left, 1)).toEqual([second, second, true])
    expect(await press(right, 0)).toEqual([10, 10, true])
    expect(await press(right, 1)).toEqual([second + 10, second + 10, true])
    expect(await press(left, 2)).toEqual([third, third, true])
    // At the end of a line that wraps, and not at the start of the next.
    const [end] = await press(right, 2), [next] = await press(left, 3)
    expect(Number(end)).toBeGreaterThan(third + 20)
    expect(Number(next) - Number(end)).toBe(1)
    expect(words[Number(end)]).toBe(' ')
    // Without the keyboard it comes back where it stood.
    await box(p).evaluate((el) => el.blur())
    expect(await press(left, 0)).toEqual([next, next, true])
  } finally { await p.context().close() }
}, 60_000)

for (const [why, name, says] of [
  ['a page that may not record', null, 'Microphone unavailable: it needs the app, or an https address.'],
  ['access refused', 'NotAllowedError', 'Microphone unavailable: access is off. Allow it beside the address of this page.'],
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
