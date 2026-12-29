// A message a jump lands on is lit for two seconds of his seeing it: counted from when the list is at
// rest on it (the scroll to it ended, the chat's arrival slide done), not from when the jump began,
// so a smooth scroll or a slow device does not spend the light before the message stands still.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, home = '', there = '', far = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const guild = f.demo.kimaki.guild, parent = f.demo.kimaki.parentId
  const a = await guild.channels.create({ name: 'saltmarsh', parent }), b = await guild.channels.create({ name: 'dunes', parent })
  await a.send('Godwit count, start')
  far = (await b.send('Natterjack chorus at dusk')).id
  for (let i = 0; i < 80; i++) await b.send(`Marram ${i}`)
  home = a.id
  there = b.id
}, 90_000)
afterAll(async () => { await f?.stop() })

// From the page: when the lit row is first at rest (the list still for three frames, and nothing moving
// it: no slide of the chat around it, no ghost of the chat it replaced; a colour fading in the sidebar or
// a bar popping in does not move it), how far its light had played by then, and when the light goes.
// On the page's clock.
const watch = (p: Page, id: string) => p.evaluate((id) => {
  const w = window as unknown as { lit?: { rest?: number; out?: number; played?: number } }
  w.lit = {}
  const own = (row: Element) => row.getAnimations({ subtree: true })
  // `moved`: when it was last seen to move. On a busy machine three frames are a fifth of a second, and none of it is the light's.
  let last = NaN, still = 0, moved = 0
  const frame = () => {
    const row = document.getElementById(`m-${id}`), list = row?.closest('.chat-history')
    if (row?.classList.contains('highlight') && list) {
      const mine = own(row)
      const moving = document.getAnimations().some((a) => {
        const el = a.playState === 'running' && !mine.includes(a) ? (a.effect as KeyframeEffect | null)?.target : null
        return !!el && (el.contains(list) || el.classList.contains('chat-ghost'))
      })
      if (moving || list.scrollTop !== last) { moved = performance.now(); still = 0 } else still++
      last = list.scrollTop
      if (still >= 3 && w.lit!.rest === undefined) {
        w.lit!.rest = moved
        w.lit!.played = Math.max(0, ...mine.map((a) => Number(a.currentTime ?? 0) - (performance.now() - moved)))
      }
    } else if (w.lit!.rest !== undefined && w.lit!.out === undefined) { w.lit!.out = performance.now(); return }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}, id)
const litAtRest = (p: Page) => p.evaluate(() => {
  const l = (window as unknown as { lit: { rest?: number; out?: number } }).lit
  return l.out !== undefined && l.rest !== undefined ? l.out - l.rest : null
})

for (const size of ['phone', 'desktop'] as const)
  test.skipIf(!behaviour)(`${size}: a message opened from Search is lit for two seconds once the list is at rest on it`, async () => {
    const p = await f.page(size)
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      // A slower device (Chromium can be slowed; WebKit runs as it is): the travel takes longer there.
      await p.context().newCDPSession(p).then((c) => c.send('Emulation.setCPUThrottlingRate', { rate: 4 }), () => {})
      await f.go(p, `#/c/${home}`)
      await p.locator('.chat-history .message').first().waitFor()
      await p.keyboard.press('Control+Shift+F')
      await p.locator('.search-page-field input').fill('Natterjack')
      await p.locator(`[data-result="${far}"]`).waitFor()
      await watch(p, far)
      await p.locator(`[data-result="${far}"]`).click()
      await expect.poll(() => litAtRest(p), { timeout: 8000 }).not.toBeNull()
      // Its two seconds, pulses first, are his to see: nothing of them spent while it travelled.
      expect.soft(await p.evaluate(() => (window as unknown as { lit: { played: number } }).lit.played)).toBeLessThan(50)
      expect(await litAtRest(p)).toBeGreaterThanOrEqual(1900)
    } finally { await p.context().close() }
  }, 60_000)
