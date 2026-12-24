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
