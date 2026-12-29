// A long job's live card (idea 26 A, docs/live-jobs.md): the machine's bot PUTs the job's progress to
// the hub, and the chat draws the card in the place of the bot's text bar for it, kept current with
// no reload and no model turn; while it runs, a line above the message box says how far, and a
// click on it goes to the card. A running card does not say how fresh it is: its bar moves from one
// report to the next in the time the job took between them. Stalled is amber, Done and Failed close
// it. FOLD_SHOTS takes the card and the line in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, shots, stage, startFold, still, stills, type Fold } from './fold-kit.ts'
import { heardText, shownText } from './helpers.ts'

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
const line = (p: Page) => p.locator('.status-line .strip-count')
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
      expect(await shownText(card(p).locator('.job-bar-head'))).toMatch(/^Model downloads\s+33\.2 of 304\.5 GB · 10%$/)
      expect(await card(p).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('33.2')
      expect(await card(p).locator('.job-detail').innerText()).toBe('8 files')
      // Live, so not a word about how fresh it is, now or a few seconds on.
      expect(await card(p).locator('.job-fresh').count()).toBe(0)
      expect(await card(p).innerText()).not.toMatch(/ago|updated/i)
      // The bar stands where the job is, to less than a whole percent.
      expect(await filled(p)).toBeCloseTo((33.2 / 304.5) * 100, 0)
      await expect.poll(() => heardText(line(p))).toBe('1 running')
      // Reduced motion paints immediately. With motion, the initial fill still starts at
      // its reported position, and later updates must not take a report interval to land.
      expect(await moveMs(p)).toBe(0)
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await p.reload()
      await card(p).waitFor()
      expect(await filled(p)).toBeCloseTo((33.2 / 304.5) * 100, 0)
      await line(p).click()
      await p.locator('.waiting-jobs').waitFor()
      await p.waitForTimeout(1500)
      const second = await put('models', { value: 151, detail: '4 of 8 files' })
      await expect.poll(async () => (await card(p).locator('.job-bar-head .num').innerText()).trim()).toBe('151 of 304.5 GB · 49%')
      const gap = heard(second) - heard(first)
      expect(gap).toBeGreaterThan(1500)
      expect(await p.locator('.waiting-jobs .job-line').innerText()).toContain('151 done · 153.5 left')
      const duration = await moveMs(p)
      await p.waitForTimeout(200)
      const position = await filled(p)
      console.log('Job fill', { gap, duration, position })
      expect(duration).toBeLessThanOrEqual(150)
      expect(position).toBeCloseTo((151 / 304.5) * 100, 0)
      await line(p).click()
      await p.locator('.wait-panel').waitFor({ state: 'detached' })
      expect(await card(p).locator('.job-fresh').count()).toBe(0)
      await p.emulateMedia({ reducedMotion: 'reduce' })
      // Scrolled away from the card, the line says how far, and brings the card back.
      await awayFromCard(p)
      await line(p).click()
      const job = p.locator('.wait-panel .job-line')
      expect(await job.innerText()).toContain('151 done · 153.5 left')
      // The row opens in place; only Jump brings the card back.
      await job.click()
      expect(await job.getAttribute('aria-expanded')).toBe('true')
      await p.locator('.wait-panel').getByRole('button', { name: 'Jump to job in chat' }).click()
      await expect.poll(() => card(p).evaluate((c) => { const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })).toBe(true)
      await expect.poll(() => heardText(line(p))).toBe('1 running')
      await put('models', { state: 'stalled' })
      await expect.poll(() => card(p).getAttribute('class')).toContain('stalled')
      expect(await card(p).locator('.job-fresh').innerText()).toMatch(/^No update since \d{2}:\d{2}$/)
      await line(p).click()
      expect(await job.innerText()).toContain('Stalled')
      // Finishing the only job closes the panel and leaves an expandable history entry.
      await put('models', { state: 'running', value: 304.5 })
      await put('models', { state: 'done' })
      await expect.poll(() => card(p).getAttribute('class')).toContain('done')
      expect(await card(p).getByRole('progressbar').count()).toBe(0)
      expect(await card(p).locator('summary').innerText()).toContain('Done')
      await card(p).locator('summary').click()
      expect(await card(p).locator('.job-fresh').innerText()).toMatch(/^Done at \d{2}:\d{2} · took \d+s$/)
      expect(await filled(p)).toBeCloseTo(100)
      expect(await card(p).innerText()).toContain('304.5 of 304.5 GB · 100%')
      expect(await card(p).locator('.job-detail').innerText()).toBe('4 of 8 files')
      expect(await p.locator('.wait-panel').count()).toBe(0)
      await expect.poll(() => line(p).count()).toBe(0)
    } finally {
      // Whatever happened above, the job ends here, so the next test's line has only its own job.
      await put('models', { state: 'done' })
      await p.context().close()
    }
  }, 60_000)

test.skipIf(!behaviour)('old text-only failures keep zero progress and the full multiline error', async () => {
  const text = '✗ **Windows test** · 0 of 1 stages · 0% ▱▱▱▱▱▱▱▱▱▱ · isolated profile · failed after 11m 39s: Check windows log\nMissing files: a · b'
  const id = (await f.demo.thread.send(text)).id
  const p = await open('phone', 'vocorum', { touch: true, ios: true })
  try {
    const entry = p.locator(`#m-${id} .job-outcome`)
    await entry.waitFor()
    expect(await entry.innerText()).toMatch(/Windows test\s+Failed\s+Check windows log/)
    expect(await entry.innerText()).not.toContain('0%')
    await entry.locator('summary').tap()
    expect(await entry.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0')
    expect(await entry.innerText()).toContain('0 of 1 stages · 0%')
    expect(await entry.innerText()).toContain('Check windows log\nMissing files: a · b')
    expect(await entry.innerText()).not.toMatch(/[✗▱*]/)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('reusing a job id keeps the first compact card’s progress live and after reload', async () => {
  const first = (await f.demo.thread.send('✓ **Checks** · done')).id
  const next = (await f.demo.thread.send('✗ **Checks** · failed: Missing input')).id
  const report = (message_id: string, update: Record<string, unknown>) => put('checks', { label: 'Checks', message_id, ...update })
  await report(first, { state: 'done', value: 4, max: 4, detail: 'Six files' })
  const p = await open('phone', 'vocorum', { ios: true, touch: true })
  try {
    const original = p.locator(`#m-${first} .job-card`)
    const retry = p.locator(`#m-${next} .job-card`)
    await original.getByText('Six files').waitFor({ state: 'attached' })
    await original.locator('summary').tap()
    await original.getByText('Six files').waitFor()
    await report(next, { state: 'running', value: 1, max: 3 })
    await retry.getByRole('progressbar').waitFor()
    expect(await original.innerText()).toContain('4 of 4 · 100%')
    await report(next, { state: 'failed', error: 'Missing input\nCheck the selected folder' })
    await retry.locator('summary').waitFor()
    await p.reload()
    await original.getByText('Six files').waitFor({ state: 'attached' })
    await original.locator('summary').tap()
    await original.getByText('Six files').waitFor()
    await retry.locator('summary').tap()
    expect(await original.innerText()).toContain('4 of 4 · 100%')
    expect(await retry.innerText()).toContain('1 of 3 · 33%')
    expect(await retry.innerText()).toContain('Check the selected folder')
    await report(next, { state: 'running', value: 0, max: 2 })
    await retry.locator('summary').waitFor({ state: 'detached' })
    await report(next, { state: 'done', value: 2 })
    await expect.poll(() => retry.locator('summary').innerText()).toContain('Done')
    await retry.locator('summary').tap()
    expect(await retry.innerText()).toContain('2 of 2 · 100%')
    expect(await original.innerText()).toContain('4 of 4 · 100%')
  } finally { await p.context().close() }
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
    expect(await c.locator('.job-fresh').innerText()).toMatch(/^Running for \d+s$/)
    await expect.poll(() => heardText(line(p))).toBe('1 running')
    await put('build', { state: 'failed', error: 'out of disk space' })
    await expect.poll(() => c.locator('summary .job-error').innerText().catch(() => '')).toBe('out of disk space')
    await p.reload()
    await c.waitFor()
    expect(await c.getAttribute('class')).toContain('failed')
    await c.locator('summary').click()
    expect(await c.locator('.job-fresh').innerText()).toMatch(/^Failed at \d{2}:\d{2}$/)
    expect(await c.innerText()).toContain('out of disk space')
  } finally {
    await p.context().close()
  }
  }, 60_000)

test.skipIf(!ready)('phone app: historical and compact summaries expand as job cards after reload', async () => {
  const old = (await f.demo.thread.send('✓ **Pages: order** · 4 of 4 stages · 100% ▰▰▰▰▰▰▰▰▰▰ · Running 6 test files · 76s · done in 1m 37s')).id
  const compact = (await f.demo.thread.send('✓ **Package** · done')).id
  const failed = (await f.demo.thread.send('✗ **Build** · failed: Not enough space')).id
  const p = await open('phone', 'vocorum', { touch: true, ios: true })
  try {
    await p.reload()
    const entry = p.locator(`#m-${old} .job-outcome`)
    await entry.waitFor()
    // Its ground is a layer of its own, which goes along as it opens (.fold-frame).
    const background = await entry.evaluate(el => getComputedStyle(el, '::after').backgroundColor)
    for (const expanded of [false, true]) {
      if (expanded) await entry.locator('summary').tap()
      if (stage) for (const theme of ['vocorum', 'dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await entry.screenshot({ path: `${shots}/outcome-${stage}-${theme}-${expanded ? 'open' : 'closed'}.png`, animations: 'disabled' })
      }
    }
    expect(background).not.toBe('rgba(0, 0, 0, 0)')
    expect(await entry.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('4')
    expect(await entry.innerText()).toContain('4 of 4 stages · 100%')
    expect(await entry.innerText()).toContain('Running 6 test files · 76s')
    expect(await entry.innerText()).toContain('1m 37s')
    expect(await entry.innerText()).not.toMatch(/[✓▰*]/)
    const pack = p.locator(`#m-${compact} .job-outcome`)
    await pack.locator('summary').tap()
    expect(await pack.innerText()).toContain('100%')
    const error = p.locator(`#m-${failed} .job-outcome`)
    await error.locator('summary').tap()
    expect(await error.innerText()).toContain('Not enough space')
    expect(await error.getByRole('progressbar').count()).toBe(0)
  } finally { await p.context().close() }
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

// A job with a number to reach that has not begun (a "Desktop build" at 0 of 5):
// the card showed no bar and no count while the Jobs dock showed the same job as an empty bar,
// "0 done · 5 left". One reading for both (jobs.ts): a job with a max draws its track and its count,
// the track empty at 0; only a job with no max keeps the clock. Waiting is the bot's word alone
// (Job.waiting, `kimaki job set --waiting`): a detail that speaks of waiting is not read for it.
test.skipIf(!behaviour)('a job at 0 of 5 draws its empty track and its count on the card and in the dock alike', async () => {
  const msg = (await f.demo.thread.send('**Desktop build** · 0 of 5 · 0% ▱▱▱▱▱▱▱▱▱▱')).id
  await put('zero', { label: 'Desktop build', value: 0, max: 5, message_id: msg, state: 'running' })
  const p = await open()
  try {
    const c = p.locator(`#m-${msg} .job-card`)
    await c.waitFor()
    const cardTrack = c.getByRole('progressbar')
    expect(await cardTrack.count(), 'the card draws its track').toBe(1)
    expect(await cardTrack.getAttribute('aria-valuenow')).toBe('0')
    expect(await cardTrack.getAttribute('aria-valuemax')).toBe('5')
    expect((await c.locator('.job-bar-head .num').innerText()).trim()).toBe('0 of 5')
    expect(await c.locator('.job-fresh').count(), 'a job with a number has no clock').toBe(0)
    await line(p).click()
    const row = p.locator('.waiting-jobs .job-line', { hasText: 'Desktop build' })
    await row.waitFor()
    expect(await row.locator('.job-track').count(), 'the dock draws its track').toBe(1)
    expect(await row.innerText()).toContain('0 done · 5 left')
    // Both tracks are drawn empty: nothing of their fill stands inside them.
    const shown = (track: Element) => Math.max(0, Math.round(Math.min(track.firstElementChild!.getBoundingClientRect().right, track.getBoundingClientRect().right) - track.getBoundingClientRect().left))
    expect(await c.locator('.job-track').evaluate(shown)).toBe(0)
    expect(await row.locator('.job-track').evaluate(shown)).toBe(0)
    expect(await c.locator('.job-track').evaluate((t) => t.getBoundingClientRect().width)).toBeGreaterThan(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a detail that speaks of waiting is not read as the job waiting: only the bot says so', async () => {
  const msg = (await f.demo.thread.send('**Queued build** · running')).id
  await put('queued', { label: 'Queued build', detail: 'waiting for a build slot', message_id: msg, state: 'running' })
  const p = await open()
  try {
    const c = p.locator(`#m-${msg} .job-card`)
    await c.waitFor()
    expect(await c.locator('.job-fresh').innerText()).toMatch(/^Running for \d+s$/)
    await line(p).click()
    const row = p.locator('.waiting-jobs .job-line', { hasText: 'Queued build' })
    await row.waitFor()
    // A running job without a number says how long it runs, in the column of times.
    expect(await row.locator('.work-age [aria-hidden]').innerText()).toMatch(/^\d+ (secs|mins?)$/)
    expect(await heardText(row)).toMatch(/^Queued build Running for \d+ (seconds|minutes?)$/)
    expect(await row.innerText()).not.toContain('Waiting')
  } finally {
    await p.context().close()
  }
}, 60_000)
