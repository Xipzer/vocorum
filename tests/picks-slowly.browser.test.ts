// Messages are picked and let go of on a device that draws few frames.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready && engine === 'webkit') f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })
const y = (p: Page, css: string) => p.evaluate((css) => Math.round(document.querySelector(css)!.getBoundingClientRect().top * 10) / 10, css)

// WebKit's clock of a glide is ahead of what it draws, most as it ends. Seen where frames are long: here each takes 40 ms.
test.skipIf(!ready || engine !== 'webkit')('Select Messages and Cancel on a slow device: the chat stands where it stood', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Finds, picking' }) as ThreadChannel
  const log = async (n: number) => { for (let i = 0; i < n; i++) await thread.send(i % 3 ? `Sounding ${i}: sand.` : `Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i} and the wind had gone round to the west.`) }
  await log(36)
  const long = await thread.send(Array.from({ length: 9 }, (_, i) => `-# Mark ${i + 1}: the lead touched sand at ${i + 3} fathoms.`).join('\n'))
  await log(30)
  const p = await f.page({ width: 1032, height: 1376 }, {}, { motion: true, touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator(`.app > .chat #m-${long.id}`), dock = p.getByRole('region', { name: 'Message selection' })
    await row.waitFor({ state: 'attached' })
    await p.waitForTimeout(1500)
    await row.evaluate((el) => { const list = el.closest('.chat-history')!; list.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3 })
    await p.waitForTimeout(900)
    await p.evaluate(() => { const slow = () => { const t = performance.now(); while (performance.now() - t < 40); requestAnimationFrame(slow) }; slow() })
    const moved: number[] = [], css = `.app > .chat #m-${long.id}`
    for (let n = 0; n < 5; n++) {
      const was = await y(p, css)
      await row.locator('.markdown').first().click({ button: 'right' })
      await p.getByRole('menuitem', { name: 'Select Messages', exact: true }).tap()
      await dock.waitFor()
      await p.waitForTimeout(700)
      await dock.getByRole('button', { name: 'Cancel' }).tap()
      await dock.waitFor({ state: 'detached' })
      await p.waitForTimeout(700)
      moved.push(Math.round(await y(p, css) - was))
    }
    expect(moved.join(' ')).toBe(moved.map(() => 0).join(' '))
  } finally { await p.context().close() }
}, 120_000)
