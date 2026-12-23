// The line down a channel's threads ends at the last thread's own elbow, also when that row carries a role
// line, or has its linked sessions open under it.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

// How far the line ends from the foot of the last row's elbow, which it meets where the corner starts.
const past = (p: Page) => p.evaluate(() => {
  const tree = [...document.querySelectorAll('.sidebar .tree')].find((t) => t.textContent?.includes('Tree'))!
  const row = [...tree.querySelectorAll('.channel:not(.linked-row)')].at(-1)!
  const elbow = row.getBoundingClientRect().top + parseFloat(getComputedStyle(row, '::before').height)
  return { past: Math.round((tree.querySelector('.trunk')!.getBoundingClientRect().bottom - elbow) * 10) / 10, last: row.textContent, linked: tree.querySelectorAll('.linked-row').length }
})

for (const kind of ['desktop', 'phone'] as const) for (const last of ['plain', 'role', 'linked'] as const)
  test.skipIf(!behaviour)(`${kind}: the line ends at the last thread: ${last}`, async () => {
    const one = await f.demo.kimaki.threads.create({ name: 'Tree one' }), two = await f.demo.kimaki.threads.create({ name: 'Tree two' })
    await two.send('First'); await one.send('Later')
    const p = await f.page(kind, {}, kind === 'phone' ? { touch: true } : {})
    try {
      await rewriteState(p, (s) => ({ ...s, threads: s.threads.filter((t) => t.id === one.id || t.id === two.id).map((t) => (t.id === two.id && last === 'role' ? { ...t, role_line: 'Keeps the tree' } : t)) }))
      if (last === 'linked') await p.route((u) => u.pathname === `/client/channels/${two.id}/links`, (r) => r.fulfill({ json: { links: Array.from({ length: 4 }, (_, i) => ({ id: String(9100 + i), kind: 'liaison', count: 1, last: new Date().toISOString(), messageId: '1', messageChannelId: two.id })) } }))
      await f.go(p, last === 'linked' ? `#/c/${two.id}` : `#/c/${f.demo.kimaki.id}`)
      if (kind === 'phone' && last === 'linked') await p.locator('.chat-header .menu').first().tap()
      await p.locator('.sidebar .tree .channel', { hasText: 'Tree one' }).waitFor()
      if (last === 'linked') {
        await p.locator('.sidebar .link-chip').click()
        await expect.poll(async () => (await past(p)).linked).toBeGreaterThan(0)
        await p.waitForTimeout(500)
      }
      const at = await past(p)
      console.log('TREE', JSON.stringify({ engine, kind, row: last, ...at }))
      // A phone's bend is 12 tall, a computer's 6: the line stops inside it, never beside the curve.
      expect(at.past).toBe(kind === 'phone' ? -10 : -4)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('two threads change places with the tree as tall as before: the line ends at the elbow of the one now last', async () => {
  const lower = await f.demo.kimaki.threads.create({ name: 'Tree lower' }), upper = await f.demo.kimaki.threads.create({ name: 'Tree upper' })
  const p = await f.page('desktop')
  try {
    // The upper row alone has a role line, so its elbow sits elsewhere in its row.
    await rewriteState(p, (s) => ({ ...s, threads: s.threads.filter((t) => t.id === lower.id || t.id === upper.id).map((t) => (t.id === upper.id ? { ...t, role_line: 'Keeps the tree' } : t)) }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await expect.poll(async () => (await past(p)).last).toContain('Tree lower')
    const heights = await p.evaluate(async () => {
      const tree = [...document.querySelectorAll('.sidebar .tree')].find((t) => t.textContent?.includes('Tree'))!
      const before = tree.getBoundingClientRect().height, rows = [...tree.querySelectorAll('.channel:not(.linked-row)')]
      const unit = (el: Element) => { while (!el.parentElement!.contains(rows[1]!)) el = el.parentElement!; return el }
      unit(rows[0]!).parentElement!.append(unit(rows[0]!))
      await new Promise((done) => setTimeout(done, 300))
      return [before, tree.getBoundingClientRect().height]
    })
    expect(heights[1]).toBe(heights[0])
    const at = await past(p)
    expect(at.last).toContain('Tree upper')
    expect(at.past).toBe(-4)
  } finally { await p.context().close() }
}, 60_000)
