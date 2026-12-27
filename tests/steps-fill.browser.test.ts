// A chat whose newest messages are an agent's steps opens full: they fold to a few rows, and it stood with outlines over
// them until a second page was in. So it does from what the device kept, with the hub's answer still on its way.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('a chat of steps opens full with one answer, and from what the device kept', async () => {
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ios: true })
  try {
    const th = await f.demo.kimaki.threads.create({ name: 'Steps' })
    const first = (await th.send('The first')).id
    for (let i = 0; i < 39; i++) await th.send(`Line ${i}\nand more`)
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 9; j++) await th.send(`-# ┣ shell _check ${i} ${j}_`)
      await th.send(`Done ${i}`)
    }
    const pages: string[] = []
    let hold = false
    await p.route((url) => url.pathname === `/client/channels/${th.id}/messages`, async (route) => {
      pages.push(new URL(route.request().url()).searchParams.get('before') ?? 'newest')
      if (!hold) await route.continue()
    })
    // The list fills more than its pane, and nothing of the outlines is in it.
    const full = () => p.evaluate(() => {
      const list = document.querySelector<HTMLElement>('.app > .chat .chat-history')
      const rows = list?.querySelectorAll('[id^="m-"]')
      return Boolean(rows?.length && rows[0]!.getBoundingClientRect().top < list!.getBoundingClientRect().top)
    })
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(full).toBe(true)
    expect(pages[0]).toBe('newest')
    // One more is read later, at rest, for his way up: from above both pages the first answer brought.
    const kept = () => p.evaluate((id) => new Promise<number>((done) => {
      const open = indexedDB.open('vocorum-messages')
      open.onsuccess = () => {
        const all = open.result.transaction('pages').objectStore('pages').getAll()
        all.onsuccess = () => { open.result.close(); done((all.result as Array<{ messages: Array<{ channel_id: string }> }>).find((page) => page.messages[0]?.channel_id === id)?.messages.length ?? 0) }
      }
    }), th.id)
    await expect.poll(kept, { timeout: 8000 }).toBe(100)
    expect(pages.filter((before) => before !== 'newest' && before !== first)).toEqual([])
    hold = true
    await p.reload()
    await expect.poll(full, { timeout: 8000 }).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
