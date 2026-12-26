// The button on a film that opens it in the viewer, under a finger: 44 to press though drawn 32, and clear of Apple's own
// controls, which have their mute in the same corner once the film has begun (WebKit's inline-media-controls: 6 from the
// edges, 26 by 19; a bar 31 tall 6 from the foot). Needs `pnpm build:web`, a Playwright browser and ffmpeg.
import { execFileSync, spawnSync } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0
let f: Fold
const rows: Record<string, string> = {}
beforeAll(async () => {
  if (!behaviour || !ffmpeg) return
  f = await startFold()
  for (const [name, size] of [['film', '640x360'], ['low film', '640x176']] as const) {
    const film = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10`, '-t', '1', '-c:v', 'libvpx', '-threads', '1', '-f', 'webm', 'pipe:1'])
    rows[name] = (await f.demo.website.send({ content: name, files: [{ attachment: film, name: `${name.replace(' ', '-')}.webm` }] })).id
  }
}, 120_000)
afterAll(() => f?.stop())

for (const [name, size] of [['an iPad', { width: 1376, height: 1032 }], ['a phone', { width: 402, height: 874 }]] as const)
  test.skipIf(!behaviour || !ffmpeg)(`${name}: the film's button is 44 to a finger, in the corner before the first play and beside Apple's mute after it`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      // No engine here has Apple's touch layout: the rules it alone takes are put in force.
      const applied = await p.evaluate(() => {
        let n = 0
        const walk = (of: CSSStyleSheet | CSSGroupingRule) => {
          for (let i = 0; i < of.cssRules.length; i++) {
            const rule = of.cssRules[i]!
            if (rule instanceof CSSSupportsRule && /^\(-webkit-touch-callout: ?none\)$/.test(rule.conditionText)) {
              const own = [...rule.cssRules].map((r) => r.cssText).join('\n')
              of.deleteRule(i); of.insertRule(`@supports (display: block) { ${own} }`, i); n++
            } else if (rule instanceof CSSGroupingRule) walk(rule)
          }
        }
        for (const sheet of document.styleSheets) walk(sheet)
        return n
      })
      for (const what of ['film', 'low film']) {
        const tile = p.locator(`#m-${rows[what]} .video-attachment`)
        await tile.locator('.video-expand').waitFor()
        await tile.scrollIntoViewIfNeeded()
        // The Workspace's mark for the same, not the one that leaves for the browser.
        expect(await tile.locator('.video-expand path').first().getAttribute('d')).toMatch(/^M4\.5 9\.5v-5h5/)
        const look = () => tile.evaluate((el) => {
          const t = el.getBoundingClientRect(), b = el.querySelector('.video-expand')!.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2
          const button = (x: number, y: number) => Boolean(document.elementFromPoint(x, y)?.closest('.video-expand'))
          return {
            drawn: [b.width, b.height], corner: Math.round(t.right - b.right) === 6 && Math.round(b.top - t.top) === 6,
            reach: [[-21, 0], [21, 0], [0, -21], [0, 21], [-21, -21], [21, 21]].every(([dx, dy]) => button(x + dx!, y + dy!)),
            mute: [[7, 7], [20, 15], [31, 24]].every(([right, top]) => !button(t.right - right!, t.top + top!)),
            bar: !button(t.right - 20, t.bottom - 36),
          }
        })
        expect(await look(), `${what}, before`).toMatchObject({ drawn: [32, 32], corner: true, reach: true })
        await tile.locator('video').evaluate((el) => el.dispatchEvent(new Event('play')))
        await expect.poll(look, { message: `${what}, begun`, timeout: 3000 }).toEqual({ drawn: [32, 32], corner: false, reach: true, mute: true, bar: true })
      }
      expect(applied).toBeGreaterThan(0)
    } finally { await p.context().close() }
  }, 60_000)
