import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState, NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

for (const page of ['Chat', 'Terminal', 'Forum', 'Unavailable']) {
  test.skipIf(!behaviour)(`${page}: the phone back arrow returns to Channels`, async () => {
    const p = await f.page('phone', {}, { ios: true })
    try {
      const id = page === 'Unavailable' ? '6444422277799' : f.demo.website.id
      if (page === 'Forum') await rewriteState(p, s => ({
        ...s, channels: s.channels.map(c => c.id === id ? { ...c, type: 15, available_tags: [] } : c),
      }))
      await f.go(p, page === 'Terminal' ? NO_CHAT : `#/c/${id}`)
      if (page === 'Forum') await p.locator('.forum-posts').waitFor()
      if (page === 'Terminal') await p.locator('.chat.terminal-page').waitFor()
      if (page === 'Unavailable') await p.locator('.chat.no-channel').waitFor()
      const back = p.locator('.app > .chat').getByRole('button', { name: 'Channels', exact: true })
      const shape = await back.evaluate(button => {
        const icon = button.querySelector<SVGSVGElement>('svg')!
        const r = button.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
        return {
          size: icon.getBoundingClientRect().width, span: icon.getBBox().width,
          reach: [-21, 21].every(d => button.contains(document.elementFromPoint(x + d, y)) && button.contains(document.elementFromPoint(x, y + d))),
        }
      })
      // Header CSS draws the 24-unit viewBox at 22px. A plain chevron spans just 6 units.
      expect(shape).toEqual({ size: 22, span: 16, reach: true })
      await back.tap()
      await p.locator('.sidebar.open').waitFor()
    } finally { await p.context().close() }
  })
}
