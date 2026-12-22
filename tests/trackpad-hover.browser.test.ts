// An iPad has a finger and a trackpad, and one answer to `(hover: hover)`: no. Its trackpad lit nothing, and
// where hover was let through for it, a finger's tap stayed lit. Hover follows the pointer last used
// (web/src/last-input.ts): what the trackpad is over is lit, and a finger's touch puts every such light out.
// Read from the real iPad, 21 Dec: the trackpad's moves and presses say "mouse", a finger's press "touch".
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const fill = (el: Locator) => el.evaluate((e) => getComputedStyle(e).backgroundColor)
const settle = (p: Page) => p.evaluate(async () => {
  await new Promise(requestAnimationFrame)
  await Promise.allSettled(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished))
  await new Promise(requestAnimationFrame)
})

test.skipIf(!behaviour)('an iPad: the trackpad lights what it is over, and a finger leaves nothing lit', async () => {
  const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    expect(await p.evaluate(() => matchMedia('(hover: hover)').matches), 'the device says it has no hover').toBe(false)
    const me = p.locator('.user-panel-me').filter({ visible: true }).first()
    const row = p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).filter({ visible: true }).first()
    await me.waitFor()
    await settle(p)
    const rest = { me: await fill(me), row: await fill(row) }
    // The trackpad, on the button, on a row, and off both.
    await me.hover()
    await expect.poll(() => fill(me)).not.toBe(rest.me)
    await row.hover()
    await expect.poll(() => fill(row)).not.toBe(rest.row)
    await expect.poll(() => fill(me)).toBe(rest.me)
    await p.mouse.move(900, 500)
    await expect.poll(() => fill(row)).toBe(rest.row)
    // A finger opens his card and puts it away beside it: the button it tapped is as it was.
    await me.tap()
    const card = p.locator('.sheet.self-sheet')
    await card.waitFor()
    await p.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    await settle(p)
    expect(await fill(me), 'the tapped button is not lit').toBe(rest.me)
    // The trackpad again: it lights again. Chromium puts a tap's own hover under the finger up to 300 ms late, on any page,
    // and would take the row's: no hand is on the trackpad that soon.
    await p.waitForTimeout(400)
    await p.mouse.move(900, 480)
    await row.hover()
    await expect.poll(() => fill(row)).not.toBe(rest.row)
    // And a finger anywhere puts that light out, though the trackpad's pointer has not moved.
    await p.touchscreen.tap(900, 60)
    await expect.poll(() => fill(row)).toBe(rest.row)
  } finally { await p.context().close() }
}, 60_000)

// But not in a message, his ruling of 22 Dec with a film of Discord's iPad: "the desktop row highlight/quick-access
// toolbar for messages appears on iPad ... disruptive, to be honest, as it can interfere with scrolling".
test.skipIf(!behaviour)("an iPad: a message is the same under the trackpad, and its actions are in its sheet, by a right click", async () => {
  const chat = await f.demo.kimaki.threads.create({ name: 'Under the trackpad' })
  const one = await chat.send('A line with a [link](https://example.com) and a block\n```ts\nconst a = 1\n```')
  await one.react('🎉')
  await chat.send('Under it.')
  /** Everything of the message that a pointer could change. */
  const drawn = (row: Locator) => row.evaluate((el) => [el, ...el.querySelectorAll('*')].map((e) => {
    const s = getComputedStyle(e)
    return [e.className, s.backgroundColor, s.backgroundImage, s.color, s.opacity, s.display, s.visibility, s.textDecorationLine, s.borderColor, s.boxShadow].join(' | ')
  }))
  const look = async (touch: boolean) => {
    const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    await f.go(p, `#/c/${chat.id}`)
    const row = p.locator(`#m-${one.id}`)
    await row.waitFor()
    await p.mouse.move(700, 20)
    await settle(p)
    return { p, row, rest: await drawn(row) }
  }
  const ipad = await look(true), computer = await look(false)
  try {
    for (const part of ['.markdown a', '.codeblock', '.reaction', '.author-avatar']) {
      await ipad.row.locator(part).first().hover()
      // Longer than a tip or a reaction's list of names waits.
      await ipad.p.waitForTimeout(400)
      await settle(ipad.p)
      expect(await drawn(ipad.row), `on its ${part}`).toEqual(ipad.rest)
      expect(await ipad.p.locator('.message-actions, .tip, .reaction-tip').count(), `on its ${part}`).toBe(0)
    }
    await ipad.p.mouse.click(700, (await ipad.row.boundingBox())!.y + 6, { button: 'right' })
    const sheet = ipad.p.locator('.sheet-layer.phone.tablet .sheet')
    await sheet.getByRole('menuitem', { name: 'Reply' }).waitFor()
    // A computer keeps all of it.
    await computer.row.locator('.reaction').first().hover()
    await computer.row.locator('.message-actions').waitFor()
    await expect.poll(() => drawn(computer.row)).not.toEqual(computer.rest)
  } finally { await ipad.p.context().close(); await computer.p.context().close() }
}, 90_000)
