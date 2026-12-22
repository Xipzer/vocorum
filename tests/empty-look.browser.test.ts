// Every screen with nothing on it has one look (Xipz, 22 Dec): a lit sign with three sparks, which comes in
// once and then stands still; with Reduce motion it is there at once.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const reduced of [false, true])
  test.skipIf(!behaviour)(`it comes in once, and then nothing moves${reduced ? '; not at all with Reduce motion' : ''}`, async () => {
    const p = await f.page('desktop', { theme: 'dark' })
    try {
      await p.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.evaluate(() => {
        const seen: string[] = []; Object.assign(window, { seen })
        document.addEventListener('animationstart', (e) => { if ((e.target as Element).closest('.lit-icon')) seen.push(e.animationName) })
      })
      await p.getByRole('button', { name: /pinned/i }).first().click()
      const sign = p.locator('.empty .lit-icon')
      await sign.waitFor()
      await p.waitForTimeout(1200)
      expect(await p.evaluate(() => (window as unknown as { seen: string[] }).seen.sort())).toEqual(reduced ? [] : ['lit-sign', 'lit-spark', 'lit-spark', 'lit-spark'])
      const at = await sign.evaluate((el) => ({ size: el.getBoundingClientRect().width, moving: el.getAnimations({ subtree: true }).length, sparks: [...el.querySelectorAll('i')].map((i) => { const s = getComputedStyle(i), r = i.getBoundingClientRect(), o = el.getBoundingClientRect(); return s.opacity === '1' && s.scale === 'none' && (r.left < o.left || r.right > o.right) }) }))
      expect(at).toEqual({ size: 72, moving: 0, sparks: [true, true, true] })
    } finally { await p.context().close() }
  }, 60_000)

test('no screen draws an empty look of its own', () => {
  const root = path.resolve(import.meta.dirname, '../web/src')
  const own = fs.readdirSync(root).filter((f) => f.endsWith('.tsx') && f !== 'Empty.tsx').flatMap((f) => {
    const text = fs.readFileSync(path.join(root, f), 'utf8')
    return [...text.matchAll(/className="(?:empty|[\w-]+-empty)">\s*<Icon\b/g)].map(() => f)
  })
  expect(own).toEqual([])
})
