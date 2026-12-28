// A finished job's card opens and closes with the chat's motion (web/src/unfold.ts): at the first moment of it all that is
// seen stands where it stood, with the chat at its end and in one too short to scroll, though the card has more room
// round its words when it is open.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

for (const [chat, rows] of [['a chat at its end', 14], ['a chat too short to scroll', 3]] as const) for (const which of [0, 1]) {
  test.skipIf(!behaviour)(`a job's card opens from where it stood: ${chat}, the ${which ? 'last' : 'last but one'}`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Harbour jobs ${rows} ${which}` })
    for (let i = 0; i < rows; i++) await thread.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i}.`)
    for (const [name, why] of [['Deploy', 'out of disk space'], ['Copy the charts', 'the shelf is full']]) await thread.send(`✗ **${name}** · failed: ${why}`)
    const p = await f.page('desktop')
    try {
      await f.go(p, `#/c/${thread.id}`)
      await p.locator('.job-outcome').nth(1).waitFor()
      await p.waitForTimeout(700)
      for (const way of ['opens', 'closes']) {
        const { before, first, moving } = await p.evaluate(async (which) => {
          const pane = document.querySelector<HTMLElement>('.app > .chat .chat-history')!, card = pane.querySelectorAll('.job-outcome')[which]!
          const seen = [...pane.querySelectorAll('.message-body p, .job-outcome summary')]
          const where = () => {
            // Its outline, which is a piece of its own on the way (web/src/parts-go.ts).
            const at = card.getBoundingClientRect(), { top, bottom } = getComputedStyle(card, '::after'), piece = card.querySelector(':scope > .moving-ground')
            const edges = piece ? [piece.firstElementChild!.getBoundingClientRect().top, piece.getBoundingClientRect().bottom] : [at.top + parseFloat(top), at.bottom - parseFloat(bottom)]
            return [...seen.map((e) => e.getBoundingClientRect().top), ...edges].map(Math.round)
          }
          const view = pane.getBoundingClientRect(), before = where(), shown = before.map((y) => y > view.top && y < view.bottom)
          card.querySelector('summary')!.click()
          const runs = pane.getAnimations({ subtree: true })
          for (const run of runs) { run.pause(); run.currentTime = 0 }
          const first = where()
          for (const run of runs) run.play()
          return { before: before.filter((_, i) => shown[i]), first: first.filter((_, i) => shown[i]), moving: runs.length }
        }, which)
        expect(moving, way).toBeGreaterThan(0)
        for (const [i, y] of first.entries()) expect.soft(Math.abs(y - before[i]!), `${way}: part ${i} from ${before[i]} to ${y}`).toBeLessThanOrEqual(1)
        await p.waitForTimeout(700)
        expect(await p.locator('.job-outcome').nth(which).locator('.job-report').isVisible()).toBe(way === 'opens')
      }
    } finally { await p.context().close() }
  }, 60_000)
}
