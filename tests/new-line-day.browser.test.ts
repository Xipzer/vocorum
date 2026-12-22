// The first new message begins a day: the New messages line stands above the date, as the day is new too, and a jump to
// that message brings the line into view with it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const yesterday = new Date(Date.now() - 24 * 3600_000)
for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`${size}: the New messages line stands above the date it begins with`, async () => {
    const room = await f.demo.kimaki.threads.create({ name: `Two days ${size}` })
    const old: string[] = [], fresh: string[] = []
    for (let i = 0; i < 20; i++) old.push((await room.send(`Before ${i}`)).id)
    await f.hub.twin.prisma.message.updateMany({ where: { channelId: room.id }, data: { timestamp: yesterday } })
    await f.hub.store.markRead(f.owner, [[room.id, old.at(-1)!]])
    for (let i = 0; i < 40; i++) fresh.push((await room.send(`After ${i}\nA second line.`)).id)
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.app > .chat .chat-history').waitFor()
      await p.evaluate((to) => { location.hash = to }, `#/c/${room.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator('.new-divider').waitFor()
      const around = () => pane.locator('.new-divider').evaluate((el) => [el.previousElementSibling, el, el.nextElementSibling, el.nextElementSibling?.nextElementSibling].map((e) => e?.id || e?.className))
      expect(await around()).toEqual([`m-${old.at(-1)}`, 'new-divider', 'day-divider', `m-${fresh[0]}`])
      if (process.env['NEW_DAY_STILL']) { await p.waitForTimeout(500); await p.screenshot({ path: `${process.env['NEW_DAY_STILL']}-${size}.png` }) }
      // From the newest back to the first new one, by its own link: the line and the date come with it.
      await p.evaluate((to) => { location.hash = to }, `#/c/${room.id}/${fresh.at(-1)}`)
      await expect.poll(() => pane.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(3)
      await p.evaluate((to) => { location.hash = to }, `#/c/${room.id}/${fresh[0]}`)
      const inView = () => pane.evaluate((el, id) => {
        const box = el.getBoundingClientRect(), line = el.querySelector('.new-divider'), row = document.getElementById(`m-${id}`)
        return !line ? 'read' : line.getBoundingClientRect().top >= box.top && row!.getBoundingClientRect().bottom <= box.bottom
      }, fresh[0]!)
      await expect.poll(inView).not.toBe(false)
    } finally { await p.context().close() }
  }, 60_000)
