// A message that is a long job is drawn as its card from its first frame: its bare words came first, and what stands
// above moved as the card took their place.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, thread = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const t = await f.demo.kimaki.threads.create({ name: 'Charts to print' })
  thread = t.id
  for (const id of ['north', 'south', 'inner']) {
    const m = await t.send(`**Chart ${id}** · updated <t:1700000000:R>`)
    const r = await fetch(`${f.origin}/hub/jobs/${t.id}/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: `Chart ${id}`, message_id: m.id, run_id: `run_${m.id}`, at: 1, value: 3, max: 10 }) })
    expect(r.status).toBe(200)
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** From before the page's own code: how the three are drawn, each time that changes. */
const watch = (p: Page) => p.addInitScript(() => {
  const seen: string[] = (window as unknown as { seen: string[] }).seen = []
  const look = () => {
    const rows = [...document.querySelectorAll('.app > .chat .message')].filter((m) => m.textContent!.includes('Chart ')), now = `${rows.length} messages, ${rows.filter((m) => m.querySelector('.job-card')).length} cards`
    if (rows.length && seen.at(-1) !== now) seen.push(now)
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
})
const seen = (p: Page) => p.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0))

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a job's card stands there with its chat, ${size}`, async () => {
  const p = await f.page(size, {}, { motion: true, touch: size === 'phone' })
  await watch(p)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') { await p.getByRole('button', { name: 'Channels' }).first().tap(); await p.locator('.sidebar.open .user-panel').waitFor() }
  // Every answer takes its time, as on a phone's line.
  await p.route('**/client/{threads,channels}/*/**', async (r) => { await new Promise((done) => setTimeout(done, 350)); await r.fallback().catch(() => {}) })
  const row = p.locator(`.sidebar [data-nav="${thread}"]`).first()
  await row.waitFor()
  await row.hover()
  await p.waitForTimeout(600)
  await seen(p)
  await p.mouse.down()
  await p.waitForTimeout(90)
  await p.mouse.up()
  await p.locator('.app > .chat .job-card').nth(2).waitFor()
  await p.waitForTimeout(500)
  expect(await seen(p), 'opened for the first time').toEqual(['3 messages, 3 cards'])

  // The app is started anew: the chat it keeps is there before the hub has said anything.
  await p.waitForTimeout(1800)
  await p.reload()
  await p.locator('.app > .chat .job-card').nth(2).waitFor()
  await p.waitForTimeout(1200)
  expect(await seen(p), 'after a restart').toEqual(['3 messages, 3 cards'])
  await p.context().close()
}, 60_000)
