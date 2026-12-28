// Under a finger the Agents rows and the channel page's topic line answer 44pt, on a phone and on an
// iPad alike: a waiting or failed row's own line (36px on a phone, 20px on an iPad), "Open to answer"
// (18px on an iPad), Running's Select (37px wide), and "Show channel topic" (16px).
// Their reach was keyed on a phone's width or missing; it is the finger's now (52-accessibility.css).

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NOW = new Date().toISOString()
const machines = [{ name: 'Studio', online: true, running: 1, waiting: 1, failed: 1 }]
// The waiting one is a thread that exists, so "Open to answer" has somewhere to go.
const sessions = () => [
  { id: '8001', title: 'Fix the flaky gateway test', machine: 'Studio', state: 'busy', since: NOW },
  { id: f.demo.thread.id, title: 'Release notes for 2.4', machine: 'Studio', state: 'waiting', since: NOW, ask: { text: 'Which version name?', messageId: '101' } },
  { id: '8003', title: 'Move site to static hosting', machine: 'Studio', state: 'failed', since: NOW },
]

// The control 20px from its middle, each way: is the point its own? (20, as ipad-reach: a line of
// words is not always centred in its box to the pixel.)
// `also`: a neighbour that does the same thing, whose own reach may take the point.
const reach = (control: Locator, axis: 'y' | 'x' = 'y', also?: string) => control.evaluate((el, [axis, also]) => {
  // (What opens a row in two lines is the whole row.)
  const r = ((el.matches('.ov-main') && el.closest('.run-row')) || el).getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  return [-20, 0, 20].map((d) => {
    const hit = document.elementFromPoint(axis === 'x' ? x + d : x, axis === 'y' ? y + d : y)
    return el.contains(hit) || Boolean(also && hit?.closest(also))
  })
}, [axis, also] as const)
const whole = [true, true, true]
// The rule every reach meets (52-accessibility.css), walked px by px inside the control's own row: from its
// middle a control is its own up and down, over the row's own words that open nothing (a question's line), and
// stops only at its row's edge or at another control of the row. Gives each walk that stopped short of that.
// On whole px: a 44px reach has 22 one way from its rounded middle and 21 the other. The row's edge is its
// outermost px (a card's border), which is nobody's.
const short = (controls: Locator) => controls.evaluateAll((all) => all.flatMap((c) => {
  c.scrollIntoView({ block: 'center' })
  const row = c.closest('.ov-item, .run-row, .run-head') ?? c, edge = row.getBoundingClientRect(), r = c.getBoundingClientRect()
  const x = r.x + r.width / 2, y = Math.round(r.y + r.height / 2), name = (c.textContent ?? '').trim().slice(0, 24)
  // How far it is its own one way, and whether what ended it may: the row's edge, or another control of the row.
  const walk = (dir: number) => {
    for (let d = 1; d <= 22; d++) {
      const at = y + dir * d
      if (at < edge.top + 1 || at >= edge.bottom - 1) return { own: d - 1, ended: true, by: 'the edge' }
      const hit = document.elementFromPoint(x, at)
      if (hit && c.contains(hit)) continue
      const other = hit?.closest('button, a')
      return { own: d - 1, ended: Boolean(other && row.contains(other)), by: String(hit?.className) }
    }
    return { own: 22, ended: false, by: '' }
  }
  const up = walk(-1), down = walk(1), stopped: string[] = []
  if (!c.contains(document.elementFromPoint(x, y))) stopped.push(`"${name}": its middle is not its own`)
  for (const [way, w] of [['up', up], ['down', down]] as const) if (!w.ended && w.own < 21) stopped.push(`"${name}" ${way}: ${w.own} of 22, then ${w.by}`)
  if (!up.ended && !down.ended && up.own + down.own + 1 < 44) stopped.push(`"${name}": ${up.own + down.own + 1} of 44, with room both ways`)
  return stopped
}))
// The words inside a control whose own place (its middle) is not theirs: something lies over them.
const covered = (control: Locator) => control.evaluate((el) => [...el.querySelectorAll('*')].filter((w) => {
  const r = w.getBoundingClientRect()
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
  // (In a row of two lines the control's own reach is over its words.)
  return (w.textContent ?? '').trim() && r.width > 0 && !w.contains(hit) && !(hit === el && el.closest('.run-row'))
}).map((w) => w.className))

async function agents(p: Page, tab: RegExp) {
  const panel = p.locator('.agents-panel')
  if (!(await panel.isVisible())) await p.locator('.user-panel > .agents-button').tap()
  await panel.getByRole('tab', { name: tab }).tap()
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))))
  return panel
}

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: Agents rows and the channel topic line have a 44pt reach`, async () => {
    const open = async () => {
      const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
      await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines, sessions: sessions() } }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
      return p
    }
    let p = await open()
    try {
      const waiting = await agents(p, /^Waiting/)
      const line = waiting.locator('.ov-main').first(), answer = waiting.locator('.ov-open').first()
      await answer.waitFor()
      // Under the row's line stands "Open to answer", which opens the same thread: either may take the point.
      expect(['row', await reach(line, 'y', '.ov-open')]).toEqual(['row', whole])
      // The reach is round the line's words, not over them: its title and its age are each at their own place.
      expect(await line.locator('.ov-age').count()).toBe(1)
      expect(['row words', await covered(line)]).toEqual(['row words', []])
      expect(['Open to answer words', await covered(answer)]).toEqual(['Open to answer words', []])
      expect(['Open to answer', await reach(answer)]).toEqual(['Open to answer', whole])
      expect(['waiting row, walked', await short(waiting.locator('.ov-main, .ov-open'))]).toEqual(['waiting row, walked', []])
      // The reach is the link's own: a tap under its words opens the thread.
      const at = (await answer.boundingBox())!
      await p.touchscreen.tap(at.x + 40, at.y + at.height / 2 + 18)
      await expect.poll(() => p.evaluate(() => location.hash)).toContain(f.demo.thread.id)
    } finally { await p.context().close() }
    p = await open()
    try {
      const failed = await agents(p, /^Failed/)
      await failed.locator('.ov-main').first().waitFor()
      expect(['failed row', await reach(failed.locator('.ov-main').first())]).toEqual(['failed row', whole])
      expect(['failed row words', await covered(failed.locator('.ov-main').first())]).toEqual(['failed row words', []])
      expect(['failed row, walked', await short(failed.locator('.ov-main'))]).toEqual(['failed row, walked', []])
      const running = await agents(p, /^Running/)
      const select = running.locator('.run-select')
      await select.waitFor()
      expect(['Select, up and down', await reach(select)]).toEqual(['Select, up and down', whole])
      expect(['Select, side to side', await reach(select, 'x')]).toEqual(['Select, side to side', whole])
      expect(['running row words', await covered(running.locator('.ov-main').first())]).toEqual(['running row words', []])
      expect(['running rows, walked', await short(running.locator('.ov-main, .run-select'))]).toEqual(['running rows, walked', []])
    } finally { await p.context().close() }
    // Every list: a row with no place line is lower than 44px (40), one under the other with nothing between.
    // A row line's reach stays in its own row: the 4px at a row's lower and upper edge are that row's, never the
    // line of the row under or over it (a tap on the edge of one would open the other).
    p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      // Rows with no place line (no project, no machine named): one line each, the lowest a row gets.
      const bare = [...sessions(), { id: '8004', title: 'Rebuild the search index', state: 'failed', since: NOW }].map(({ machine: _, ...s }: { machine?: string } & Record<string, unknown>) => s)
      // And rows with room inside them: Waiting ones with a question over "Open to answer" under a place line,
      // with answer buttons, and with no question ("Open to answer" right under its line), and a running one.
      const roomy = [
        { id: '8005', title: 'Draft the changelog', machine: 'Studio', state: 'waiting', since: NOW, ask: { text: 'Which heading?', messageId: '102' } },
        { id: '8006', title: 'Publish the preview', state: 'waiting', since: NOW, ask: { text: 'Publish the preview now?', messageId: '103', choices: [{ customId: 'publish', label: 'Publish', style: 1 }] } },
        { id: '8007', title: 'Check the archive', state: 'waiting', since: NOW },
        // A running row with its model line (model, reasoning and Stop) under its line.
        { id: '8009', title: 'Run the nightly build', machine: 'Studio', state: 'busy', since: NOW, runStartedAt: Date.now() - 5000, model: { id: 'gpt-5', provider: 'openai', effort: 'high' }, lastStep: 'Checking the latest build' },
      ]
      await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines, sessions: [...bare, ...roomy] } }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
      for (const [tab, least] of [['Waiting', 3], ['Failed', 1], ['Running', 1]] as const) {
        const list = await agents(p, new RegExp(`^${tab}`))
        const rows = list.locator(':is(.ov-item, .run-row)')
        await list.locator(':is(.ov-item, .run-row)').nth(least - 1).waitFor()
        await p.waitForTimeout(300)
        const taken = await rows.evaluateAll((all) => all.flatMap((row) => {
          row.scrollIntoView({ block: 'center' })
          const r = row.getBoundingClientRect(), found = new Set<string>()
          for (let x = r.left + 2; x < r.right - 1; x += 6) for (const y of [r.top + 1, r.top + 3, r.bottom - 3, r.bottom - 1]) {
            const hit = document.elementFromPoint(x, y), other = hit && all.find((o) => o !== row && o.contains(hit))
            if (other) found.add(`${y < r.top + r.height / 2 ? 'top' : 'bottom'} of "${row.querySelector('.ov-title')?.textContent}" is "${other.querySelector('.ov-title')?.textContent}"`)
          }
          return [...found]
        }))
        expect(taken).toEqual([])
        // And each line still has its whole row: its middle is its own up and down to the row's edges.
        const whole = await rows.evaluateAll((all) => all.map((row) => {
          row.scrollIntoView({ block: 'center' })
          const line = row.querySelector('.ov-main')!, r = line.getBoundingClientRect(), edge = row.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
          const up = Math.min(20, Math.floor(y - edge.top) - 1), down = Math.min(20, Math.floor(edge.bottom - y) - 1)
          const own = (dy: number) => { const hit = document.elementFromPoint(x, y + dy); return line.contains(hit) || Boolean(hit?.closest('.ov-open')) }
          return own(-up) && own(0) && own(down)
        }))
        expect(whole.length).toBeGreaterThanOrEqual(tab === 'Running' ? 0 : least)
        expect(whole.every(Boolean)).toBe(true)
        // Staying in its row costs a reach nothing where the row has room: every line and every "Open to answer"
        // in the list, walked. (A row's edge is the row's to keep, not a distance counted from the control.)
        if (tab === 'Waiting') expect(await list.locator('.ov-open').count()).toBeGreaterThanOrEqual(3)
        expect([`${tab} rows, walked`, await short(list.locator(':is(.ov-item, .run-row) .ov-main, .ov-open'))]).toEqual([`${tab} rows, walked`, []])
        // And a reach stops at another control: no control of a row (a running row's Stop, the answer
        // buttons) loses a px of its own to another's reach. Each px is read with the reaches and again with every
        // reach out of the way (no ::before, ::after or .reach takes a finger): one it has without them and not
        // with them is taken by a reach. The row line and "Open to answer" open the same thread, so the one's reach
        // on the other is the same tap (as above, "either may take the point").
        if (tab === 'Running') expect(await list.locator('.run-row .run-tools button').count()).toBeGreaterThanOrEqual(1)
        // Per px of each control: whether it is the control's own, and which other control has it if not.
        const owners = () => list.locator(':is(.ov-item, .run-row)').evaluateAll((all) => all.flatMap((row) => {
          row.scrollIntoView({ block: 'center' })
          const name = (e: Element) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 24)
          return [...row.querySelectorAll<HTMLElement>('button, a[href]')].filter((c) => !c.matches('.hold-row-a11y') && c.offsetWidth > 0).flatMap((c) => {
            const r = c.getBoundingClientRect(), opens = c.matches('.ov-main, .ov-open'), px: Array<{ c: string; own: boolean; by: string }> = []
            // (Not the last px of a control that ends within it: what follows has that one.)
            for (let y = Math.ceil(r.top); y <= r.bottom - 1; y++) for (let x = Math.ceil(r.left); x <= r.right - 1; x += 2) {
              const hit = document.elementFromPoint(x, y), own = Boolean(hit && c.contains(hit)), other = own ? null : hit?.closest('button, a[href]')
              px.push({ c: name(c), own, by: !other || (opens && other.matches('.ov-main, .ov-open')) ? '' : name(other) })
            }
            return px
          })
        }))
        const withReach = await owners()
        const off = await p.addStyleTag({ content: '.reach, *::before, *::after { pointer-events: none !important }' })
        const without = await owners()
        await off.evaluate((el) => (el as Element).remove())
        expect(without.length).toBe(withReach.length)
        // (A px a control has only without the reaches; one outside its round corners is nobody's own.)
        const underReach = new Set(withReach.flatMap((w, i) => w.by && without[i]!.own ? [`"${w.c}" under the reach of "${w.by}"`] : []))
        expect(['controls, taken by a reach', [...underReach]]).toEqual(['controls, taken by a reach', []])
      }
      // A key's Actions box on a row lower than it is drawn whole: the row does not clip it while a keyboard has it.
      const low = (await agents(p, /^Failed/)).locator(':is(.ov-item, .run-row)').filter({ hasText: 'Move site to static hosting' })
      await low.locator('.hold-row-a11y').evaluate((el) => (el as HTMLElement).focus({ focusVisible: true } as FocusOptions))
      expect(['Actions box, cut by its row', await low.evaluate((row) => {
        const box = row.querySelector('.hold-row-a11y')!.getBoundingClientRect(), r = row.getBoundingClientRect()
        return getComputedStyle(row).overflowY === 'clip' && (box.top < r.top || box.bottom > r.bottom)
      })]).toEqual(['Actions box, cut by its row', false])
      // (Its box used to be 44 px on this lower row, so this also held it taller than the row. It is drawn
      // inside its row now, sized to the row's words (HoldRow --row-glyph), so the row has nothing of it to
      // cut: the check above is what stays.)
    } finally { await p.context().close() }
    p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').first().tap()
      const topic = p.locator('.channel-panel button.channel-page-topic')
      await topic.waitFor()
      expect(['topic', await reach(topic)]).toEqual(['topic', whole])
    } finally { await p.context().close() }
  }, 120_000)

// Every row's mark stands at one place, whichever tab it is in: a waiting row's stood 6px left of a running row's.
for (const [name, size, touch] of [['a phone', { width: 390, height: 844 }, true], ['an iPad', { width: 820, height: 1180 }, true], ['a computer', { width: 1280, height: 800 }, false]] as const)
  test.skipIf(!behaviour)(`${name}: the marks of Waiting, Failed and Running stand under each other, and so do the titles`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    try {
      await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines, sessions: sessions() } }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel > .agents-button').click()
      const panel = p.locator('.agents-panel'), at: Record<string, number[]> = {}
      for (const [tab, state] of [['Waiting', 'waiting'], ['Failed', 'failed'], ['Running', 'busy']] as const) {
        await panel.getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
        await p.mouse.move(2, 2)
        const row = panel.locator(':is(.ov-item, .run-row)', { has: p.locator(`.st.${state}`) }).first()
        await row.waitFor()
        await panel.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))))
        at[tab] = await row.evaluate((el) => { const left = el.closest('.side-panel')!.getBoundingClientRect().left; return ['.st', '.ov-title'].map((s) => Math.round((el.querySelector(s)!.getBoundingClientRect().left - left) * 10) / 10) })
      }
      expect([at['Waiting'], at['Failed']]).toEqual([at['Running'], at['Running']])
    } finally { await p.context().close() }
  }, 60_000)
