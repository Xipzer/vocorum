// One layout for a job wherever it stands: its card in the chat, its row in Jobs and its one line
// once it ended. Every state, with a name and words too long for the room, on every width: nothing
// leaves its box or lies on something else, cut words can be read in full, the name keeps room,
// and how far it is stays in one piece.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

const LONG = 'Fetching the quantised weights for the long evaluation run on both attic machines'
const WORD = 'evaluation_run_2026-12-21T21-04-05Z_qwen3.6-35b-a3b_gguf_q4_k_xl_attempt_000017'
const STATES: Array<[id: string, state: string, body: Record<string, unknown>]> = [
  ['measured', 'running', { value: 33.2, max: 304.5, unit: 'GB', detail: `${LONG}: 8 files` }],
  ['none-yet', 'running', { value: 0, max: 128 }],
  ['no-number', 'running', { detail: 'linking' }],
  ['counted', 'running', { value: 123456789, unit: 'files' }],
  ['waiting', 'waiting', { value: 0, max: 16, waiting: true, detail: 'Waiting for a free slot' }],
  ['cancellable', 'running', { value: 7, max: 16, cancellable: true }],
  ['stalled', 'stalled', { value: 12001, max: 98000, unit: 'segments', state: 'stalled' }],
  ['stalled-bare', 'stalled', { state: 'stalled' }],
  ['done', 'done', { value: 16, max: 16, state: 'done', detail: LONG }],
  ['failed', 'failed', { value: 3, max: 16, state: 'failed', error: `${WORD}: disk full\nsecond line of the error` }],
]

let f: Fold
let thread = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Every state of a job' })
  thread = t.id
  let at = 1
  for (const [id, , body] of STATES) {
    const message = await t.send(`Report ${id}`)
    const put = async (fields: Record<string, unknown>) => {
      const r = await fetch(`${f.origin}/hub/jobs/${t.id}/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify({ label: id === 'failed' || id === 'counted' ? WORD : LONG, message_id: message.id, run_id: `run_${message.id}`, at: at++, ...fields }) })
      expect(r.status, await r.clone().text()).toBe(200)
    }
    const { state, error, ...first } = body
    await put(first)
    if (state) await put({ state, ...(error !== undefined && { error }) })
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** What is wrong inside each element that matches, in words. */
const faults = (p: Page, selector: string) => p.evaluate((sel) => {
  const out: string[] = []
  for (const [n, box] of [...document.querySelectorAll<HTMLElement>(sel)].entries()) {
    const say = (what: string) => out.push(`${sel} ${n + 1}: ${what}`)
    const outer = box.getBoundingClientRect()
    if (!outer.width) continue
    const shown: Array<{ el: HTMLElement; r: DOMRect; words: string }> = []
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const el = t.parentElement!, words = t.textContent!.trim()
      if (!words || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
      const range = document.createRange()
      range.selectNodeContents(t)
      const r = range.getBoundingClientRect(), cut = el.getBoundingClientRect(), clips = getComputedStyle(el).overflowX !== 'visible'
      // An opened row's count is only heard: its report shows it.
      if (!r.width || el.clientWidth === 1) continue
      if (el.matches('.job-bar-head > .num') && r.height > 24) say(`"${words}" is broken over lines`)
      const seen = clips ? new DOMRect(Math.max(r.left, cut.left), r.top, Math.min(r.right, cut.right) - Math.max(r.left, cut.left), r.height) : r
      if (seen.left < outer.left - 1 || seen.right > outer.right + 1) say(`"${words.slice(0, 24)}" leaves its box`)
      const whole = el.classList.contains('job-label') && box.querySelector('[aria-expanded="true"]')
      if (clips && el.scrollWidth > el.clientWidth + 1 && (whole || !el.closest('[title]'))) say(`"${words.slice(0, 24)}" is cut and cannot be read in full`)
      if (el.classList.contains('job-label') && seen.width < Math.min(r.width, outer.width * 0.4) - 1) say(`the name has only ${Math.round(seen.width)} of ${Math.round(outer.width)}`)
      shown.push({ el, r: seen, words })
    }
    // Its last words or bar stand as far from its lower edge in every state, a Cancel's reach or not.
    const under = Math.round(outer.bottom - Math.max(...shown.map((x) => x.r.bottom), ...[...box.querySelectorAll('.job-track')].map((x) => x.getBoundingClientRect().bottom)))
    if (sel === '.job-card' && !box.matches('.job-outcome:not(:has(> [open]))') && Math.abs(under - parseFloat(getComputedStyle(box).paddingBottom)) > 6) say(`${under}px under what it ends with`)
    for (const [i, a] of shown.entries()) for (const b of shown.slice(i + 1)) {
      if (a.el === b.el) continue
      if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 3) say(`"${a.words.slice(0, 20)}" lies on "${b.words.slice(0, 20)}"`)
    }
  }
  return out
}, selector)

const SIZES = [['desktop', 'desktop', {}], ['phone', 'phone', { touch: true, ios: true }], ['narrow phone', { width: 320, height: 640 }, { touch: true }], ['iPad', { width: 1024, height: 768 }, { touch: true, ios: true, tablet: true }]] as const
for (const [name, size, app] of SIZES)
  test.skipIf(!ready)(`every state of a job with long words: ${name}`, async () => {
    const p = await f.page(size, {}, app)
    try {
      await f.go(p, `#/c/${thread}`)
      await p.locator('.job-card').nth(STATES.length - 1).waitFor()
      const capture = async (phase: string) => {
        if (!stage) return
        for (const theme of ['vocorum', 'dark']) {
          await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
          await p.screenshot({ path: `${shots}/${stage}-jobs-${name.replace(' ', '-')}-${phase}-${theme}.png`, animations: 'disabled' })
        }
      }
      const wrong = await faults(p, '.job-card')
      await capture('cards')
      for (const summary of await p.locator('.job-outcome summary').all()) await summary.click()
      wrong.push(...(await faults(p, '.job-card')).map((w) => `open, ${w}`))
      await capture('cards-open')
      await p.locator('.strip-count').click()
      await p.locator('.waiting-jobs .job-row').first().waitFor()
      await p.waitForTimeout(400)
      wrong.push(...await faults(p, '.waiting-jobs .job-row'))
      await capture('rows')
      // What can be done with a row comes in the place of its time, and lies on none of its words.
      if (name === 'desktop') for (const row of await p.locator('.waiting-jobs .job-row').all()) {
        await row.hover()
        await expect.poll(() => row.locator('.job-jump').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
        wrong.push(...(await faults(p, '.waiting-jobs .job-row')).map((w) => `under the pointer, ${w}`))
      }
      // Nothing else is in the list, so there is nothing to fold, and every name starts on one line.
      expect(await p.locator('.waiting-jobs .wait-heading button').count()).toBe(0)
      const lefts = await p.locator('.waiting-jobs .job-label').evaluateAll((all) => all.map((el) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getBoundingClientRect().left) }))
      expect(lefts.length).toBeGreaterThan(1)
      expect(new Set(lefts).size).toBe(1)
      // And every bar ends in one line, beside a button to cancel or not.
      expect(new Set(await p.locator('.waiting-jobs .job-track').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().right)))).size).toBe(1)
      // One is open at a time: its first line stays where it was, its time and all that can be done with it on it.
      const rows = p.locator('.waiting-jobs .job-row')
      const middles = (i: number) => rows.nth(i).evaluate((row) => ['.job-label', '.work-age [aria-hidden]:not(svg)', '.job-jump', '.job-stop', '.hold-row-quick svg'].flatMap((s) => {
        const el = row.querySelector(s), words = document.createRange()
        if (!el?.checkVisibility()) return []
        words.selectNodeContents(el)
        const r = el.matches('svg') ? el.getBoundingClientRect() : words.getClientRects()[0]!
        return [Math.round(r.top + r.height / 2 - row.getBoundingClientRect().top)]
      }))
      for (let i = 0; i < await rows.count(); i++) {
        const [stood] = await middles(i)
        await rows.nth(i).locator('.job-line').click()
        await p.waitForTimeout(250)
        wrong.push(...(await faults(p, '.waiting-jobs .job-row')).map((w) => `open, ${w}`))
        const stands = await middles(i)
        if (stands.some((at) => Math.abs(at - stood!) > 2)) wrong.push(`open, row ${i + 1}: its name stood at ${stood}, now its first line has ${stands.join(', ')}`)
        await capture(`rows-open-${i + 1}`)
      }
      expect(wrong).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)
