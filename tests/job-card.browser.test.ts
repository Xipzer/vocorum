// A long job's live card (idea 26 A, docs/live-jobs.md): the machine's bot PUTs the job's progress to
// the hub, and the chat draws the card in the place of the bot's text bar for it, kept current with
// no reload and no model turn; while it runs, a line above the message box says how far, and a
// click on it goes to the card. Stalled is amber, Done and Failed close it. FOLD_SHOTS takes the card
// and the line in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let bar: string
const put = (id: string, body: Record<string, unknown>) =>
  fetch(`${f.origin}/hub/jobs/${f.demo.thread.id}/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => [r.status, await r.text()] as const)

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // The bot's text bar, as Fork posts it: the readable fallback the card takes the place of.
  bar = (await f.demo.thread.send('**Model downloads** · 33.2 of 304.5 GB · 10% ▰▱▱▱▱▱▱▱▱▱ · 8 files')).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const open = async (size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'og' = 'vocorum') => {
  const p = await f.page(size, theme === 'og' ? { theme: 'og' } : {})
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
const card = (p: Page) => p.locator(`#m-${bar} .job-card`)
const line = (p: Page) => p.locator('.status-line .job-line')

test.skipIf(!behaviour)('the card takes the bar message’s place and moves with each update; the line above the box says how far and goes to the card', async () => {
  expect((await put('models', { label: 'Model downloads', value: 33.2, max: 304.5, unit: 'GB', detail: '8 files', message_id: bar }))[0]).toBe(200)
  const p = await open()
  try {
    await card(p).waitFor()
    // The bar's text is not drawn under the card: one card, not two.
    expect(await p.locator(`#m-${bar} .markdown`).count()).toBe(0)
    expect(await card(p).locator('.bb-bar-head').innerText()).toMatch(/^Model downloads\s+33\.2 of 304\.5 GB · 10%$/)
    expect(await card(p).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('33.2')
    expect(await card(p).locator('.job-detail').innerText()).toBe('8 files')
    expect(await card(p).locator('.job-fresh').innerText()).toMatch(/^Updated \d+ s ago$/)
    expect(await line(p).innerText()).toBe('Model downloads · 33.2 of 304.5 GB · 10%')
    // The next update arrives live, with no reload.
    await put('models', { value: 151, detail: '4 of 8 files' })
    await expect.poll(() => card(p).locator('.bb-bar-head .num').innerText()).toBe('151 of 304.5 GB · 49%')
    await expect.poll(() => line(p).innerText()).toBe('Model downloads · 151 of 304.5 GB · 49%')
    // Scrolled away from the card, the line brings it back.
    await p.locator('.messages').first().evaluate((m) => m.scrollTo({ top: 0 }))
    await line(p).click()
    await expect.poll(() => card(p).evaluate((c) => { const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })).toBe(true)
    // Stalled: amber, with the time of its last update, on the card and the line.
    await put('models', { state: 'stalled' })
    await expect.poll(() => card(p).getAttribute('class')).toContain('stalled')
    expect(await card(p).locator('.job-fresh').innerText()).toMatch(/^Stalled · last update \d{2}:\d{2}$/)
    await expect.poll(() => line(p).innerText()).toMatch(/· stalled since \d{2}:\d{2}$/)
    // Back to running, then done: the line goes, the card says so and fills its bar.
    await put('models', { state: 'running', value: 304.5 })
    await put('models', { state: 'done' })
    await expect.poll(() => card(p).getAttribute('class')).toContain('done')
    expect(await card(p).locator('.job-fresh').innerText()).toMatch(/^Done at \d{2}:\d{2} · took \d+ s$/)
    await expect.poll(() => line(p).count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a job with no number shows how long it has run; a failed one says why; a reload reads them again', async () => {
  const build = (await f.demo.thread.send('**Release build** · running')).id
  await put('build', { label: 'Release build', detail: 'linking', message_id: build })
  const p = await open()
  try {
    const c = p.locator(`#m-${build} .job-card`)
    await c.waitFor()
    expect(await c.getByRole('progressbar').count()).toBe(0)
    expect(await c.locator('.job-fresh').innerText()).toMatch(/^Running for \d+ s · updated \d+ s ago$/)
    expect(await line(p).innerText()).toMatch(/^Release build · running for \d+ s$/)
    await put('build', { state: 'failed', error: 'out of disk space' })
    await expect.poll(() => c.locator('.job-error').innerText().catch(() => '')).toBe('out of disk space')
    await p.reload()
    await c.waitFor()
    expect(await c.getAttribute('class')).toContain('failed')
    expect(await c.locator('.job-fresh').innerText()).toMatch(/^Failed at \d{2}:\d{2}$/)
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const theme of ['vocorum', 'og'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: the card and the line, ${size}, ${theme} theme`, async () => {
      await put('models', { label: 'Model downloads', value: 33.2, max: 304.5, unit: 'GB', detail: '8 files', message_id: bar, state: 'running' })
      const p = await open(size, theme)
      try {
        await card(p).waitFor()
        await card(p).scrollIntoViewIfNeeded()
        await still(p, `job-running-${size}-${theme}`)
        await put('models', { state: 'stalled' })
        await p.locator(`#m-${bar} .job-card.stalled`).waitFor()
        await still(p, `job-stalled-${size}-${theme}`)
        await put('models', { state: 'running', value: 304.5 })
        await put('models', { state: 'done' })
        await p.locator(`#m-${bar} .job-card.done`).waitFor()
        await still(p, `job-done-${size}-${theme}`)
      } finally {
        await p.context().close()
      }
    }, 60_000)
