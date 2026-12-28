// Two small motions, as Discord web's own code draws them: the status dot on a picture widens to 2.5 times
// while that person types (Avatar.tsx StatusDot), and a reaction that is refused shakes once (ReactionPill).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { memberDevice, pairedDevice } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let peer: Awaited<ReturnType<typeof memberDevice>>
let dm = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'messages')
  peer = await memberDevice(f.hub, 'robin')
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: peer.userId } })).id
  await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'First note' } })
}, 60_000)
afterAll(async () => { await f?.stop() })

// The dot's box in its holder's frame, on each frame from now until it rests.
const widths = (p: Page, at: string) => p.evaluate((at) => new Promise<number[]>((done) => {
  const seen: number[] = [], from = performance.now()
  const step = () => {
    seen.push(Math.round(document.querySelector(at)!.getBoundingClientRect().width * 10) / 10)
    if (performance.now() - from < 900) requestAnimationFrame(step); else done(seen)
  }
  step()
}), at)
const box = (p: Page, at: string) => p.locator(at).evaluate((el) => { const r = el.getBoundingClientRect(), h = el.parentElement!.getBoundingClientRect(); return { w: r.width, h: r.height, mid: r.left + r.width / 2 - h.right, low: r.bottom - h.bottom } })

for (const reduced of [false, true]) test.skipIf(!behaviour)(`the status dot widens while they type and is round again after, ${reduced ? 'at once with reduced motion' : 'moving'}`, async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  await p.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
  try {
    const events = await pairedEvents(f, p)
    await f.go(p, `#/c/${dm}`)
    for (const at of [`.dm-row[data-nav="${dm}"] .dm-avatar > .presence`, '.title-avatar > .presence']) {
      const dot = p.locator(at)
      await dot.waitFor()
      const rest = await box(p, at)
      await dot.evaluate((el) => { const w = window as unknown as { moved: string[]; holder: Element | null }; w.moved = []; w.holder = el.parentElement; w.holder!.addEventListener('transitionrun', (e) => { if (e.target === w.holder) w.moved.push((e as TransitionEvent).propertyName) }) })
      const coming = widths(p, at)
      await events.send(JSON.stringify({ t: 'TYPING_START', d: { channel_id: dm, user_id: peer.userId, expires_in_ms: 1600 } }))
      const grown = await coming
      expect(await dot.getAttribute('aria-label')).toBe('Typing')
      const typing = await box(p, at)
      // As wide as 2.5 dots, as high as one, about the same middle; three dots in it.
      expect(typing.w).toBeCloseTo(rest.w * 2.5, 1)
      expect(typing.h).toBeCloseTo(rest.h, 1)
      expect(typing.mid).toBeCloseTo(rest.mid, 1)
      expect(typing.low).toBeCloseTo(rest.low, 1)
      expect(await dot.locator('b').count()).toBe(3)
      const inside = await dot.locator('b').evaluateAll((all) => { const h = all[0]!.parentElement!.getBoundingClientRect(); return all.map((b) => { const r = b.getBoundingClientRect(); return Math.round(((r.left + r.right) / 2 - h.left) / h.width * 100) }) })
      expect(inside).toEqual([25, 50, 75])
      // It moves there (a busy machine can draw the whole of it in one frame, so the move itself is asked for), and never back.
      expect(await p.evaluate(() => (window as unknown as { moved: string[] }).moved.splice(0))).toEqual(reduced ? [] : ['--dot-wide'])
      expect(grown).toEqual([...grown].sort((a, b) => a - b))
      if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/typing-${reduced ? 'still' : 'moving'}.png`, clip: { x: 0, y: 0, width: 700, height: 300 } })
      await expect.poll(async () => (await box(p, at)).w, { timeout: 4000 }).toBe(rest.w)
      await expect.poll(() => dot.locator('b').count()).toBe(0)
    }
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a reaction the hub refuses shakes once; one that did not arrive does not, nor with reduced motion', async () => {
  const say = await f.demo.website.send('Ship it?')
  await say.react('👍')
  for (const [motion, answer, shakes] of [['full', 403, 1], ['full', 0, 0], ['reduce', 403, 0]] as const) {
    const p = await f.page('desktop', { theme: 'dark' })
    await p.emulateMedia({ reducedMotion: motion === 'reduce' ? 'reduce' : 'no-preference' })
    try {
      await p.route('**/reactions/**', (r) => (r.request().method() !== 'PUT' ? r.continue() : answer ? r.fulfill({ status: answer, json: { message: 'Missing Permissions' } }) : r.abort()))
      await f.go(p, `#/c/${f.demo.website.id}`)
      const pill = p.locator(`#m-${say.id} .reaction`).first()
      await pill.waitFor()
      await pill.evaluate((el) => { const w = window as unknown as { shook: string[] }; w.shook = []; el.addEventListener('animationstart', (e) => w.shook.push((e as AnimationEvent).animationName)) })
      await pill.click()
      // What came of it is said in the pill over the box.
      await p.getByRole('alert').filter({ hasText: 'was not added.' }).waitFor()
      await p.waitForTimeout(700)
      expect(await p.evaluate(() => (window as unknown as { shook: string[] }).shook.filter((n) => n === 'reaction-refused').length), `${motion} ${answer}`).toBe(shakes)
      if (shakes) expect(await pill.evaluate((el) => el.classList.contains('refused'))).toBe(false)
    } finally { await p.context().close() }
  }
}, 60_000)
