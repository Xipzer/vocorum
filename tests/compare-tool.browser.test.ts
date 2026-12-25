// Compare with the previous version, over a picture in the Workspace: it wore the icon that opens the Workspace, two buttons
// from that very one, and on an iPad it floated by itself in the middle of the toolbar. Needs `pnpm build:web` and a browser.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
let f: Fold
let papers: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Pictures' })
  papers = thread.id
  await thread.send('Two versions of the pier.')
  await waitFor(() => f.hub.sessions.summaryOf(papers)?.machine)
  for (const end of ['', ' ']) {
    const laid = await fetch(`${f.origin}/hub/workspace/${papers}/items/pier`, { method: 'PUT', body: Buffer.concat([PNG, Buffer.from(end)]), headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'image/png', 'x-ws-kind': 'doc', 'x-ws-title': 'Pier' } })
    expect(laid.ok).toBe(true)
  }
}, 90_000)
afterAll(() => f?.stop())

for (const [name, size, touch] of [['a computer', { width: 1440, height: 900 }, false], ['an iPad', { width: 1376, height: 1032 }, true], ['a phone', { width: 402, height: 874 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: Compare has a drawing of its own and stands beside Download`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch, ios: touch })
    try {
      await f.go(p, `#/c/${papers}`)
      await p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }).click()
      const compare = p.locator('.workspace-pop').getByRole('button', { name: 'Compare with the previous version' })
      await compare.waitFor()
      const look = await compare.evaluate((el) => {
        const path = (b: Element) => b.querySelector('path')!.getAttribute('d'), box = el.getBoundingClientRect()
        const row = [...el.closest('.wsp-head')!.querySelectorAll('.icon-button')], down = row.find((b) => b.getAttribute('aria-label') === 'Download')!.getBoundingClientRect()
        return { alone: row.filter((b) => path(b) === path(el)).length === 1 && ![...document.querySelectorAll('.chat-header .icon-button')].some((b) => path(b) === path(el)), beside: down.left - box.right <= 12 && down.left >= box.right && Math.abs(down.top - box.top) <= 1 }
      })
      expect(look).toEqual({ alone: true, beside: true })
    } finally { await p.context().close() }
  }, 60_000)
