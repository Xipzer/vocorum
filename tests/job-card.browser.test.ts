// A long job's live card (idea 26 A, docs/live-jobs.md): the machine's bot PUTs the job's progress to
// the hub, and the chat draws the card in the place of the bot's text bar for it, kept current with
// no reload and no model turn; while it runs, a line above the message box says how far, and a
// click on it goes to the card. A running card does not say how fresh it is: its bar moves from one
// report to the next in the time the job took between them. Stalled is amber, Done and Failed close
// it. FOLD_SHOTS takes the card and the line in both themes, desktop and phone.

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
  // A chat longer than a desktop window, so the card can leave the view whatever its own height.
  await f.demo.thread.send(Array.from({ length: 48 }, (_, i) => `Step ${i + 1} of the plan`).join('\n'))
  // The bot's text bar, as Fork posts it: the readable fallback the card takes the place of.
  bar = (await f.demo.thread.send('**Model downloads** · 33.2 of 304.5 GB · 10% ▰▱▱▱▱▱▱▱▱▱ · 8 files')).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const open = async (size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'og' = 'vocorum', app: { touch?: boolean; ios?: boolean } = {}) => {
  const p = await f.page(size, theme === 'og' ? { theme: 'og' } : {}, app)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
const card = (p: Page) => p.locator(`#m-${bar} .job-card`)
const line = (p: Page) => p.locator('.status-line .job-line')
// The line learns that the card left the view from the card's own visibility watch (an IntersectionObserver).
const SEEN = { timeout: 5_000 }
const awayFromCard = (p: Page) => p.locator('.messages').first().evaluate((m) => m.scrollTo({ top: 0 }))
/** When the hub heard a report, by its own clock. */
const heard = (answer: readonly [number, string]) => (JSON.parse(answer[1]) as { job: { updated_at: number } }).job.updated_at
/** How much of its track the bar fills now, of 100. */
const filled = (p: Page) =>
  card(p).getByRole('progressbar').evaluate((track) => {
    const t = track.getBoundingClientRect()
    return ((track.firstElementChild!.getBoundingClientRect().right - t.left) / t.width) * 100
  })
/** How long the bar's move takes, in ms, as the browser has it. */
const moveMs = (p: Page) => card(p).locator('.job-track > i').evaluate((i) => parseFloat(getComputedStyle(i).transitionDuration) * 1000)

// A phone opens the chat twice: as a browser, and as the iPhone app has it (the keyboard over the page).
for (const [where, size, app] of [['a desktop window', 'desktop', {}], ['a phone browser', 'phone', { touch: true }], ['the phone app', 'phone', { touch: true, ios: true }]] as const)
  test.skipIf(!behaviour)(`the card takes the bar message’s place and its bar moves from one report to the next with no word about its age; the line above the box says how far and goes to the card (${where})`, async () => {
    const first = await put('models', { label: 'Model downloads', value: 33.2, max: 304.5, unit: 'GB', detail: '8 files', message_id: bar, state: 'running' })
    expect(first[0]).toBe(200)
    const p = await open(size, 'vocorum', app)
    try {
      await card(p).waitFor()
      // The bar's text is not drawn under the card: one card, not two.
      expect(await p.locator(`#m-${bar} .markdown`).count()).toBe(0)
      expect(await card(p).locator('.bb-bar-head').innerText()).toMatch(/^Model downloads\s+33\.2 of 304\.5 GB · 10%$/)
      expect(await card(p).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('33.2')
      expect(await card(p).locator('.job-detail').innerText()).toBe('8 files')
      // Live, so not a word about how fresh it is, now or a few seconds on.
      expect(await card(p).locator('.job-fresh').count()).toBe(0)
      expect(await card(p).innerText()).not.toMatch(/ago|updated/i)
      // The bar stands where the job is, to less than a whole percent.
      expect(await filled(p)).toBeCloseTo((33.2 / 304.5) * 100, 0)
      // With the card whole on screen the line does not say it again: its mark and its name only.
      await expect.poll(() => line(p).innerText()).toBe('Model downloads')
      // The next report arrives live, with no reload: the number says it at once, and the bar sets off
      // for it, taking the time the job took between the two reports.
      // (The kit's windows ask for less motion, and get the bar in its place at once; this one asks for motion.)
      expect(await moveMs(p)).toBe(0)
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await p.waitForTimeout(1500)
      const second = await put('models', { value: 151, detail: '4 of 8 files' })
      await expect.poll(() => card(p).locator('.bb-bar-head .num').innerText()).toBe('151 of 304.5 GB · 49%')
      const gap = heard(second) - heard(first)
      expect(gap).toBeGreaterThan(1500)
      expect(await moveMs(p)).toBeCloseTo(gap, 0)
      const onTheWay = await filled(p)
      expect(onTheWay).toBeGreaterThan((33.2 / 304.5) * 100)
      expect(onTheWay).toBeLessThan((151 / 304.5) * 100 - 1)
      await expect.poll(() => filled(p), { timeout: gap + 5000 }).toBeCloseTo((151 / 304.5) * 100, 0)
      expect(await card(p).locator('.job-fresh').count()).toBe(0)
      await p.emulateMedia({ reducedMotion: 'reduce' })
      // Scrolled away from the card, the line says how far, and brings the card back.
      await expect.poll(async () => { await awayFromCard(p); return line(p).innerText() }, SEEN).toBe('Model downloads · 151 of 304.5 GB · 49%')
      await line(p).click()
      await expect.poll(() => card(p).evaluate((c) => { const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })).toBe(true)
      await expect.poll(() => line(p).innerText()).toBe('Model downloads')
      // No update from the job: amber, with the time of its last one, said once: on the card while it
      // is in view, on the line when it is not.
      await put('models', { state: 'stalled' })
      await expect.poll(() => card(p).getAttribute('class')).toContain('stalled')
      expect(await card(p).locator('.job-fresh').innerText()).toMatch(/^No update since \d{2}:\d{2}$/)
      expect(await line(p).innerText()).toBe('Model downloads')
      // Scrolled away again. The card is the newest message, so the jump left the chat at its end and following
      // it; a scroll by script that lands in the same frame as the card redrawing (its "No update since" line)
      // is read as layout and the end is put back (follow.ts keep(); only his own wheel, finger or keys detach).
      // So the script's scroll is repeated until the card is out of view.
      await expect.poll(async () => { await awayFromCard(p); return line(p).innerText() }, SEEN).toMatch(/· no update since \d{2}:\d{2}$/)
      // Back to running, then done: the line goes, the card says when and fills its bar.
      await put('models', { state: 'running', value: 304.5 })
      await put('models', { state: 'done' })
      await expect.poll(() => card(p).getAttribute('class')).toContain('done')
      expect(await card(p).locator('.job-fresh').innerText()).toMatch(/^Done at \d{2}:\d{2} · took \d+ s$/)
      await expect.poll(() => filled(p)).toBeCloseTo(100, 0)
      await expect.poll(() => line(p).count()).toBe(0)
    } finally {
      // Whatever happened above, the job ends here, so the next test's line has only its own job.
      await put('models', { state: 'done' })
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
    // No bar to move: its clock is its sign of life, with nothing about when it last reported.
    expect(await c.locator('.job-fresh').innerText()).toMatch(/^Running for \d+ s$/)
    await expect.poll(() => line(p).innerText()).toBe('Release build')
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
