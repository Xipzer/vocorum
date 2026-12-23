// Activity colours the unread gutter. The title carries unread independently.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, MODES, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let busy = '', fresh = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const b = await f.demo.kimaki.threads.create({ name: 'Gutter busy' })
  await b.send('Started.')
  busy = b.id
  const u = await f.demo.kimaki.threads.create({ name: 'Gutter unread' })
  await u.send('Something new.')
  fresh = u.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const row = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
const gutter = (p: Page, id: string) => row(p, id).evaluate((el) => { const s = getComputedStyle(el, '::after'); return { content: s.content, colour: s.backgroundColor } })
const ink = (p: Page) => p.evaluate(() => { const i = document.createElement('i'); i.style.color = 'var(--text-strong)'; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c })

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`phone: a working thread has a coloured gutter mark; ordinary unread keeps the white pip (as ${mode})`, async () => {
    const p = await f.page('phone', {}, { touch: true, ...app })
    if (engine === 'webkit') await pairedEvents(f, p)
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      const t = (await f.demo.kimaki.threads.fetch(busy))!
      await t.sendTyping()
      await t.send('-# ┣ shell _pnpm test_')
      await expect.poll(() => row(p, busy).getAttribute('data-thread-activity')).toBe('busy')
      // Once read, activity is still visible in the gutter.
      // The thread has to have been on the screen: gone again before it was drawn, it stays unread, and rightly.
      const read = p.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/client/read') && (r.postData() ?? '').includes(busy))
      await f.go(p, `#/c/${busy}`)
      await read
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await expect.poll(() => row(p, busy).getAttribute('class')).not.toContain('unread')
      const active = await gutter(p, busy)
      expect(active.content).not.toBe('none')
      expect(active.colour).not.toBe(await ink(p))
      expect(await row(p, busy).locator('.st.busy').count()).toBe(0)
      // A new arrival brightens the name, without replacing the working signal.
      await t.send('-# ┣ shell _checking changes_')
      await expect.poll(() => row(p, busy).getAttribute('class')).toContain('unread')
      expect(await gutter(p, busy)).toEqual(active)
      expect(await row(p, busy).locator('.channel-name').evaluate(n => getComputedStyle(n).color)).toBe(await ink(p))
      expect(await row(p, busy).getAttribute('aria-description')).toContain('Unread messages')
      // A first visit marks the initial history read. Only a new arrival makes it unread.
      const unread = (await f.demo.kimaki.threads.fetch(fresh))!
      await unread.send('A new message for the list.')
      await expect.poll(() => row(p, fresh).getAttribute('class')).toContain('unread')
      const pip = await gutter(p, fresh)
      expect(pip.content).not.toBe('none')
      expect(pip.colour).toBe(await ink(p))
    } finally { await p.context().close() }
  }, 60_000)
