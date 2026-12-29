// A phone turned while messages are picked, or a window made another width: the list keeps its place, as it does for any reader.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const ids: string[] = []
let thread: ThreadChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  thread = await f.demo.kimaki.threads.create({ name: 'Harbour log, turned' }) as ThreadChannel
  for (let i = 0; i < 40; i++) ids.push((await thread.send(i % 3 ? `Sounding ${i}: sand.` : `Entry ${i} of the harbour log. ${'The tide stood at the mark and the wind went round to the west. '.repeat(3)}`)).id)
}, 120_000)
afterAll(async () => { await f?.stop() })

const fromEnd = (p: Page) => p.locator('.app > .chat .chat-history').evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
// Where the foot of a message stands over the foot of the list.
const overFoot = (p: Page, id: string) => p.locator(`.app > .chat #m-${id}`).evaluate((row) => Math.round(row.closest('.chat-history')!.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom))
const inSight = (p: Page, id: string) => p.locator(`.app > .chat #m-${id}`).evaluate((row) => {
  const box = row.getBoundingClientRect(), view = row.closest('.chat-history')!.getBoundingClientRect()
  return box.top < view.bottom - 1 && box.bottom > view.top + 1
})
const PHONE = { width: 390, height: 844 }, ACROSS = { width: 844, height: 390 }
const turn = async (p: Page, size: { width: number; height: number }) => { await p.setViewportSize(size); await p.waitForTimeout(700) }

for (const [who, from, to, how] of [
  ['a phone turned', PHONE, ACROSS, { touch: true, ios: true }],
  ['a computer\u2019s window made narrower', { width: 1280, height: 800 }, { width: 900, height: 800 }, {}],
] as const) {
  const start = async (id: string) => {
    const p = await f.page(from, {}, how), touch = 'touch' in how
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(`.app > .chat #m-${ids.at(-1)}`).waitFor()
    await p.waitForTimeout(1200)
    if (id !== ids.at(-1)) {
      await p.locator(`.app > .chat #m-${id}`).evaluate((row) => {
        const list = row.closest('.chat-history')!
        list.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
        list.scrollTop += row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom + 60
      })
      await p.waitForTimeout(900)
    }
    await p.locator(`.app > .chat #m-${id} .markdown`).first().click({ button: 'right' })
    const item = p.getByRole('menuitem', { name: 'Select Messages', exact: true })
    await (touch ? item.tap() : item.click())
    await p.getByRole('region', { name: 'Message selection' }).waitFor()
    await p.waitForTimeout(700)
    return p
  }

  test.skipIf(!behaviour)(`${who} as he picks messages at the end of a chat: it stays at its end`, async () => {
    const p = await start(ids.at(-1)!)
    try {
      expect(await fromEnd(p)).toBeLessThanOrEqual(1)
      for (const size of [to, from, to]) {
        await turn(p, size)
        expect(await fromEnd(p), `${size.width} wide`).toBeLessThanOrEqual(1)
        expect(await inSight(p, ids.at(-1)!)).toBe(true)
      }
      // What comes while he picks still moves nothing.
      const at = await overFoot(p, ids.at(-1)!), came = await thread.send('One more at the end')
      try {
        await p.locator(`.app > .chat #m-${came.id}`).waitFor({ state: 'attached' })
        await p.waitForTimeout(700)
        expect(Math.abs(await overFoot(p, ids.at(-1)!) - at)).toBeLessThanOrEqual(1)
      } finally { await came.delete() }
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${who} as he picks messages further up: what he picked stays in sight, and is where it was once it is turned back`, async () => {
    const id = ids[19]!, p = await start(id)
    try {
      const was = await overFoot(p, id)
      await turn(p, to)
      expect(await inSight(p, id)).toBe(true)
      await turn(p, from)
      expect(Math.abs(await overFoot(p, id) - was)).toBeLessThanOrEqual(2)
    } finally { await p.context().close() }
  }, 60_000)
}
