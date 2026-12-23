// The new-messages bar and line on a computer, as Discord's (desktop captures f-03 and e-02 at 1x, Dark).
// Discord's bar hangs 8px in from the pane's left and 16px from its right, 34px tall with a faint 1px
// edge; its "N new messages since" is medium (500), its "Mark as Read" semibold beside a solid speech
// bubble with a tick. Ours ran 8px from the right, without the edge, all semibold, "Mark as read" with a
// ringed tick. The line was already Discord's: 16px in, 30px short of the pane's right, a 13px NEW tag.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('desktop: the new-messages bar and line sit and read as Discord\'s', async () => {
  const elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  await elsewhere.send('Elsewhere.')
  const th = await f.demo.kimaki.threads.create({ name: 'A few new' })
  const sent = []
  for (let i = 0; i < 21; i++) sent.push(await th.send(`Message ${i}`))
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${elsewhere.id}`)
    await p.locator('.chat').getByText('Elsewhere.').waitFor()
    await p.evaluate(async ([id, at]) => {
      await fetch('/client/read', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read: { [id!]: at } }) })
    }, [th.id, sent[20]!.id])
    await expect.poll(async () => (await f.hub.store.readState(f.owner))[th.id], { timeout: 15_000 }).toBe(sent[20]!.id)
    for (let i = 21; i < 30; i++) sent.push(await th.send(`Message ${i}`))
    await p.reload()
    await p.locator('.chat').getByText('Elsewhere.').waitFor()
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.new-bar').waitFor()
    await p.locator('.chat .new-divider').scrollIntoViewIfNeeded()
    const m = await p.evaluate(() => {
      const box = (e: Element) => e.getBoundingClientRect()
      const bar = document.querySelector('.new-bar')!, pane = bar.closest('.jump-dock')!.parentElement!
      const line = document.querySelector('.chat .new-divider')!, tag = line.querySelector('span')!
      const c = getComputedStyle(bar), jump = getComputedStyle(bar.querySelector('.new-bar-jump')!), read = bar.querySelector('.new-bar-read')!
      const b = box(bar), pb = box(pane), l = box(line), t = box(tag)
      return {
        bar: { left: b.left - pb.left, right: pb.right - b.right, height: b.height, edge: c.borderTopWidth, edgeColour: c.borderTopColor },
        weights: [jump.fontWeight, getComputedStyle(read).fontWeight],
        read: read.textContent, solidIcon: read.querySelector('svg')!.getAttribute('fill'),
        line: { left: l.left - pb.left, right: pb.right - t.right, tag: t.height },
      }
    })
    expect(m.bar).toEqual({ left: 8, right: 16, height: 34, edge: '1px', edgeColour: 'rgba(152, 152, 160, 0.11)' })
    expect(m.weights).toEqual(['500', '600'])
    expect(m.read).toBe('Mark as Read')
    expect(m.solidIcon).toBe('currentColor')
    expect(m.line).toEqual({ left: 16, right: 30, tag: 13 })
  } finally { await p.context().close() }
}, 240_000)

// Discord's iPhone app (captures 013, 010 and 025 of 5 Dec at 3x, Dark): the words 176 to 263 of 440, 18 under the text
// before them and 16 over the name after them; the rules from 13 inside each edge to 9 short of the words, (110 42 47)
// on (26 26 30); a reaction 6 under its message's words, the next name 20 under it.
test.skipIf(!behaviour)('phone: the New messages line and a reaction stand where Discord\'s do', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'A few new on a phone' })
  const read = await th.send('Read')
  await f.hub.store.setRead(f.owner, [[th.id, read.id]])
  const reacted = await th.send('New')
  await reacted.react('📝')
  const p = await f.page('phone', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat .new-divider').waitFor()
    await p.locator('.reaction').first().waitFor()
    const m = await p.evaluate(([read, fresh]) => {
      const box = (q: string) => document.querySelector(q)!.getBoundingClientRect()
      const line = document.querySelector('.chat .new-divider')!, words = line.querySelector('span')!, pane = box('.chat-history')
      const l = line.getBoundingClientRect(), w = words.getBoundingClientRect(), pill = box(`#m-${fresh} .reaction`), icon = box(`#m-${fresh} .reaction.add svg`)
      return {
        inset: [l.left - pane.left, pane.right - l.right], gap: getComputedStyle(line).columnGap,
        before: w.top - box(`#m-${read} .paragraph`).bottom, after: box(`#m-${fresh} .message-head`).top - w.bottom,
        words: getComputedStyle(words).color, reaction: [pill.top - box(`#m-${fresh} .paragraph`).bottom, pill.height], add: icon.width,
      }
    }, [read.id, reacted.id])
    expect(m).toEqual({ inset: [13, 13], gap: '9px', before: 18, after: 16, words: 'rgb(248, 126, 122)', reaction: [6, 30], add: 18 })
  } finally { await p.context().close() }
}, 120_000)
