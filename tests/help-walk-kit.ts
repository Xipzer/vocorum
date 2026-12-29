// Goes a walkthrough of Help as a person would: it reads the bubble, does what its first word says at the place the ring is, and
// notes whatever is not as told. Nothing here knows a selector of the app: only the words and the ring.
import type { BrowserContext, Page } from 'playwright-core'
import { rewriteState } from './helpers.ts'
import { fingerDown } from './hold-kit.ts'

/** Not switched on for a new hub, and the topics that are about it. */
const NOT_YET: Record<string, string[]> = { 'guests-v1': ['share'], 'connect-v1': ['connect', 'friend-agents'], 'passes-v1': ['pass'] }
/** What this hub would only have with a relay, a second device or a bot of Discord's: told to the page as such a hub tells it.
 *  `topic`: only what a new hub has, and what this topic is about. */
export async function hasAll(context: BrowserContext, topic?: string) {
  const more = Object.keys(NOT_YET).filter((one) => !topic || NOT_YET[one]!.includes(topic))
  await rewriteState(context, (s) => ({ ...s, features: [...new Set([...(s.features ?? []), 'asks', ...more, 'discord-bring', 'close-local-access', 'machine-stats', 'machine-log', 'plan-usage', 'terminal'])] }))
  await context.route('**/client/setup/bring', (r) => r.fulfill({ json: { offered: true, agent: null, stage: 'token', link: null, failed: null, servers: [] } }))
  await context.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: [
    { id: 'hub', group: 'hub', state: 'done', title: 'Hub running', line: 'Answers in 18 ms.' },
    { id: 'service', group: 'hub', state: 'todo', title: 'After a restart', line: 'The hub does not come back by itself.' },
    { id: 'security-level', group: 'security', state: 'todo', title: 'Security level', line: 'Level 2 of 4.', run: { id: 'close-local-access', label: 'Ask every browser to pair' } },
  ] } }))
  await context.route('**/client/setup/local-access', (r) => r.fulfill({ json: { state: 'open', restarts: true, here: true, device: { name: 'iPhone' } } }))
}

export type Gone = { id: string; wrong: string[]; trail: string[] }
export type Card = { ends: boolean; place: string; box: { x: number; y: number; w: number; h: number } | null; text: string; names: string[]; keys: string[]; over: boolean; ring: { x: number; y: number } | null; said: string[]; covers: string }

// Read in one go. As text: a bundler's helpers are not there in the page.
export const CARD = `(() => {
  const card = document.querySelector('.walk-card'), ring = document.querySelector('.walk-ring')
  if (!card || getComputedStyle(card).visibility === 'hidden') return null
  const r = ring && ring.getBoundingClientRect(), at = r && { x: r.left + r.width / 2, y: r.top + r.height / 2 }, c = card.getBoundingClientRect()
  const said = []
  // Whatever has the ring's own size, from what lies in its middle outwards.
  for (let e = at && document.elementFromPoint(at.x, at.y); e && e !== document.body; e = e.parentElement) {
    const b = e.getBoundingClientRect()
    said.push(e.getAttribute('aria-label') ?? '', (e.textContent ?? '').replace(/\\s+/g, ' ').trim())
    if (b.width >= r.width - 12 && b.height >= r.height - 12) break
  }
  // And what only draws there, taking no press of its own: the choices over a held Send.
  if (r) for (const e of document.querySelectorAll('body *')) {
    const b = e.getBoundingClientRect()
    if (Math.abs(b.left - r.left) < 12 && Math.abs(b.top - r.top) < 12 && Math.abs(b.right - r.right) < 12 && Math.abs(b.bottom - r.bottom) < 12 && !e.closest('.walk-ring')) said.push(e.getAttribute('aria-label') ?? '', (e.textContent ?? '').replace(/\\s+/g, ' ').trim())
  }
  const all = (s) => [...card.querySelectorAll('p ' + s)].map((e) => e.textContent)
  const covers = at && at.x > c.left && at.x < c.right && at.y > c.top && at.y < c.bottom ? 'the middle of its own control' : c.left < 0 || c.top < 0 || c.right > innerWidth + 1 || c.bottom > innerHeight + 1 ? 'the edge of the window' : ''
  return { ends: document.documentElement.dataset.walk === 'ends', text: card.querySelector('p').textContent, names: all('b'), keys: all('kbd'), over: Boolean(card.querySelector('button')), ring: at, box: r && { x: r.left, y: r.top, w: r.width, h: r.height }, said, covers, place: r && [r.left, r.top, c.left, c.top].map(Math.round).join() }
})()`
// All that can be read or heard on the screen now, as whole texts.
const SCREEN = `[...document.querySelectorAll('button, a, input, select, textarea, label, h1, h2, h3, h4, legend, summary, [role], [class*=title], [class*=head], [class*=label], b, strong')]
  .filter((e) => e.getClientRects().length && !e.closest('.help, .walk-card, [data-covered], [inert], [data-gone=true]')).flatMap((e) => [e.getAttribute('aria-label') ?? '', e.getAttribute('placeholder') ?? '', (e.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 80)]).filter(Boolean)`

export async function goThrough(p: Page, id: string, { touch, names, shot }: { touch: boolean; names: string[]; shot?: (n: number) => Promise<unknown> }): Promise<Gone> {
  const wrong: string[] = [], trail: string[] = [], seen = new Set<string>()
  const read = async () => { for (const t of await p.evaluate(SCREEN) as string[]) seen.add(t) }
  await p.locator('.help-show').waitFor()
  await (touch ? p.locator('.help-show').tap() : p.locator('.help-show').click())
  await p.waitForTimeout(150)
  const missing = await p.locator('.help-missing').textContent({ timeout: 200 }).catch(() => null)
  if (missing) return { id, wrong: [`cannot begin: ${missing}`], trail }
  const view = p.viewportSize()!
  let finger: Awaited<ReturnType<typeof fingerDown>> | null = null, was = '', ends = false, ended = false
  for (let n = 1; n <= 9; n++) {
    // The next words, once they and the ring have come to rest.
    let card: Card | null = null, place = '', still = 0
    const until = Date.now() + 9000
    for (;;) {
      const now = await p.evaluate(CARD) as Card | null
      still = now && now.place === place ? still + 1 : 0
      // At rest, and what it names is where it points: a page that still fills moves its controls on.
      const apart = now?.names.some((name) => !now.said.some((s) => s.startsWith(name)))
      if (now && now.text !== was && still >= (apart ? 12 : 2)) { card = now; break }
      if (Date.now() > until) break
      place = now ? now.place : ''
      await p.waitForTimeout(140)
    }
    if (!card) { if (await p.evaluate(`!document.querySelector('.walk-card')`)) break; wrong.push(`stays at “${was}”`); break }
    was = card.text
    ends = card.ends
    trail.push(card.text)
    await read()
    await shot?.(n)
    if (card.text === 'That is not here now.' || (card.over && !card.ring)) { wrong.push(`nothing to point at: ${card.text}`); break }
    if (card.ring && (card.ring.y > view.height || card.ring.y < 0)) { wrong.push(`“${was}” points outside the window`); break }
    if (card.covers) wrong.push(`“${card.text}” covers ${card.covers}`)
    for (const name of card.names) if (!card.said.some((s) => s.startsWith(name))) wrong.push(`“${name}” is not what the ring is around: ${card.said.filter(Boolean).slice(0, 3).join(' / ').slice(0, 120)}`)
    if (card.over) { ended = true; break }
    const at = card.ring!, say = card.text
    if (/^Right-click /.test(say)) await p.mouse.click(at.x, at.y, { button: 'right' })
    else if (/^Hold Ctrl and press /.test(say)) { await p.keyboard.down('Control'); await p.mouse.click(at.x, at.y); await p.keyboard.up('Control') }
    else if (/^Hold Send/.test(say)) { finger = await fingerDown(p, at); await p.waitForTimeout(700) }
    else if (/^Slide up /.test(say)) { await finger!.to(at); await p.waitForTimeout(150); await finger!.up() }
    else if (/^Hold /.test(say)) { const f = await fingerDown(p, at); await p.waitForTimeout(700); await f.up() }
    else if (/^Write /.test(say)) { await (touch ? p.touchscreen.tap(at.x, at.y) : p.mouse.click(at.x, at.y)); await p.waitForTimeout(250); await p.keyboard.type(card.keys[0] ? (card.keys[0].length > 1 ? `${card.keys[0]} test` : card.keys[0]) : /few letters/.test(say) ? 'vo' : 'plan-b', { delay: 15 }) }
    else if (card.keys[0] && /^Press /.test(say)) await p.keyboard.press(card.keys[0].replace('Ctrl', 'Control'))
    else if (/(^|\. )(Press|Tap) /.test(say)) await (touch ? p.touchscreen.tap(at.x, at.y) : p.mouse.click(at.x, at.y))
    else { wrong.push(`“${say}” begins with no word for what to do`); break }
  }
  // One with last words has said them: a walkthrough that is lost on the way is gone too.
  if (ends && !wrong.length && !ended) wrong.push(`is gone before its last words, after “${was}”`)
  await p.waitForTimeout(300)
  await read()
  const has = (name: string) => [...seen].some((t) => t === name || t.startsWith(name))
  for (const name of names) if (!has(name)) wrong.push(`the page names “${name}”, which was nowhere on the way`)
  return { id, wrong, trail }
}
