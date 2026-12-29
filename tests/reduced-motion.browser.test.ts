// Reduced motion comes from the system's setting or from the switch in Accessibility. Whichever asks,
// the app is the same: the same lengths, the same marks that still hold and fade, the same rest.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Every length and named motion the app's root gives, and how the marks rest that have a rule of their own.
const looks = (p: Page) => p.evaluate(() => {
  const root = getComputedStyle(document.documentElement), names = new Set<string>()
  const walk = (rules: CSSRuleList) => {
    for (const r of rules) {
      if (r instanceof CSSStyleRule) for (const n of r.style) if (n.startsWith('--')) names.add(n)
      if ('cssRules' in r) walk((r as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of document.styleSheets) walk(sheet.cssRules)
  const lengths = Object.fromEntries([...names].sort().map((n) => [n, root.getPropertyValue(n).trim()] as const).filter(([n, v]) => /^-?[\d.]+m?s$/.test(v) || n === '--highlight-motion'))
  const stage = document.createElement('div')
  stage.innerHTML = `<div class="chat-history">
    <div class="message highlight" role="article"></div>
    <div class="message last-read" role="article"></div><div class="new-divider"></div></div>
    <div class="working-dots"><i></i></div><span class="send-mark pending"><svg></svg></span><div class="mark"></div><div class="job-card"><div class="job-track"><i></i></div></div>`
  document.body.append(stage)
  const rest = (sel: string, pseudo?: string) => { const s = getComputedStyle(stage.querySelector(sel)!, pseudo); return [sel, s.animationName, s.animationDuration, s.transitionDuration, s.transitionDelay, s.opacity].join(' | ') }
  const marks = [rest('.message.highlight', '::before'), rest('.last-read', '::after'), rest('.working-dots i'), rest('.send-mark > svg'), rest('.mark'), rest('.job-track > i')]
  stage.remove()
  return { lengths, marks }
})

const opened = async (system: boolean, chosen: boolean) => {
  const p = await f.page('desktop', chosen ? { 'reduce-motion': 'on' } : {})
  await p.emulateMedia({ reducedMotion: system ? 'reduce' : 'no-preference' })
  await f.go(p, `#/c/${f.demo.website.id}`)
  return p
}

test.skipIf(!behaviour)('the switch in Accessibility and the system setting reduce motion alike', async () => {
  const system = await opened(true, false), chosen = await opened(false, true), free = await opened(false, false)
  try {
    const want = await looks(system)
    expect(await looks(chosen)).toEqual(want)
    // The mark on the message jumped to, and on the last one read, hold long enough to be seen.
    for (const [i, name] of ['highlight', 'last-read'].entries()) expect(parseFloat(want.marks[i]!.split(' | ')[2]!), name).toBeGreaterThan(1)
    expect(await looks(free)).not.toEqual(want)
    // A change of the system's setting is taken up while the app is open.
    await free.emulateMedia({ reducedMotion: 'reduce' })
    await free.waitForFunction(() => document.documentElement.dataset['motion'] === 'reduce')
    expect(await looks(free)).toEqual(want)
  } finally {
    for (const p of [system, chosen, free]) await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('reduced motion holds from the first paint', async () => {
  for (const chosen of [true, false]) {
    const p = await opened(!chosen, chosen)
    try {
      // The app's own script never runs: only what the page does before it draws.
      await p.route('**/assets/*.js', (r) => r.abort())
      await p.reload({ waitUntil: 'domcontentloaded' })
      expect(await p.evaluate(() => document.documentElement.dataset['motion'])).toBe('reduce')
    } finally {
      await p.unrouteAll({ behavior: 'ignoreErrors' })
      await p.context().close()
    }
  }
}, 60_000)

// Given back their way in, the pages that were open came in once more: all of Settings rose from the foot of the phone as he switched it off.
test.skipIf(!behaviour)('where motion is allowed again, what is open does not come in once more', async () => {
  const p = await f.page('phone', {}, { motion: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-list').getByRole('button', { name: 'Accessibility' }).tap()
    const reduces = p.getByRole('switch', { name: 'Reduce motion' })
    await reduces.waitFor()
    const comes = () => p.evaluate(async () => { await Promise.allSettled(document.getAnimations().filter((a) => a.effect!.getComputedTiming().endTime !== Infinity).map((a) => a.finished)) })
    await comes()
    // Where the switch is drawn in each picture from here on, and what goes on without end.
    const stands = async (act: () => Promise<unknown>) => {
      await reduces.evaluate((el) => {
        const w = window as unknown as { read: () => object }, at = new Set<string>()
        let on = true
        const each = () => requestAnimationFrame(() => { const { left, top } = el.getBoundingClientRect(); at.add(`${left} ${top}`); if (on) each() })
        each()
        w.read = () => { on = false; return { places: at.size, reduced: document.documentElement.dataset['motion'] === 'reduce' } }
      })
      await act()
      await p.waitForTimeout(600)
      return p.evaluate(() => (window as unknown as { read: () => object }).read())
    }
    expect(await stands(() => reduces.tap()), 'on').toEqual({ places: 1, reduced: true })
    expect(await stands(() => reduces.tap()), 'off').toEqual({ places: 1, reduced: false })
    expect(await stands(() => p.emulateMedia({ reducedMotion: 'reduce' })), 'asked for by the system').toEqual({ places: 1, reduced: true })
    // What never ends goes on, and a way in that is still to come is one.
    await p.evaluate(() => {
      const css = document.createElement('style')
      css.textContent = "@keyframes a-way { from { translate: 0 9px } } html:not([data-motion='reduce']) .a-way { animation: a-way 9s } html:not([data-motion='reduce']) .a-pulse { animation: a-way 9s infinite }"
      document.head.append(css)
      for (const name of ['a-way', 'a-pulse']) document.body.append(Object.assign(document.createElement('i'), { className: name, id: name }))
    })
    expect(await stands(() => p.emulateMedia({ reducedMotion: 'no-preference' })), 'and no longer').toEqual({ places: 1, reduced: false })
    const runs = () => p.evaluate(() => document.getAnimations().flatMap((a) => (a instanceof CSSAnimation && a.animationName === 'a-way' && a.playState === 'running' ? [((a.effect as KeyframeEffect).target as Element).id] : [])))
    expect(await runs()).toEqual(['a-pulse'])
    await p.evaluate(() => { document.body.append(Object.assign(document.createElement('i'), { className: 'a-way', id: 'new' })) })
    expect(await runs()).toEqual(['a-pulse', 'new'])
  } finally { await p.context().close() }
}, 60_000)
