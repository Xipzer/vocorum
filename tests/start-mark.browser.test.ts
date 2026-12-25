// The V a page starts with stands in index.html before any script runs, and the app draws its own over it, and once more
// as the hub answers: one V to whoever looks, drawn once and turning on.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Look = { of: number; left: number; turns: number | null; x: number; y: number }
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the V of a start is drawn once and stays in its place, ${size}`, async () => {
  const p = await f.page(size, {}, { motion: true })
  try {
    await p.route((u) => /^\/client\/(auth\/status|state)$/.test(u.pathname), async (r) => { await new Promise((d) => setTimeout(d, 1200)); await r.continue().catch(() => {}) })
    await p.addInitScript(() => {
      const looks: Look[] = [], marks: Element[] = []
      Object.assign(window, { looks })
      const look = () => {
        const path = document.querySelector('.splash .mark-v')
        if (path) {
          if (!marks.includes(path)) marks.push(path)
          // Its place without the turn it is in.
          const svg = path.closest('svg')!, turned = svg.getAnimations()
          const at = turned.map((a) => a.effect!)
          for (const a of turned) a.effect = null
          const box = svg.getBoundingClientRect()
          turned.forEach((a, i) => { a.effect = at[i]! })
          looks.push({ of: marks.indexOf(path), left: parseFloat(getComputedStyle(path).strokeDashoffset), turns: (path.closest('svg')!.getAnimations()[0]?.startTime ?? null) as number | null, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) })
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat .messages').first().waitFor()
    const looks = await p.evaluate(() => (window as unknown as { looks: Look[] }).looks)
    expect(new Set(looks.map((l) => l.of)).size).toBeGreaterThan(1)
    expect(looks.filter((l, i) => i && l.left > looks[i - 1]!.left + 0.5)).toEqual([])
    // One turn too: each goes on from where the one before it was.
    const turns = looks.map((l) => l.turns).filter((t) => t !== null)
    expect(Math.max(...turns) - Math.min(...turns)).toBeLessThan(1)
    expect(new Set(looks.map((l) => `${l.x},${l.y}`)).size).toBe(1)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)
