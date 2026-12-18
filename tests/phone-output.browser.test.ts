import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, id: string
const lead = '**A brighter sky above the northern lighthouse.**\nThe harbour survey used the `chart` entry. The earlier map used different colours.\n\nAt noon, we photographed the outer breakwater. Water levels were 14.26% higher than last March. By the time we reached the old pier, we could see the outlines of three small boats.'
const caution = 'Check the new sounding marks before entering the inner basin. The wooden steps are only visible at low water. Read the sailing notes in `west/foreshore.md` before approaching the sandbank.'
const path = '~/charts/gulf-water/bay/measurements02.csv'
const ending = `The final two surveys covered the western beach and the inlet. All observations are archived.\n\nSurvey evidence: \`${path}\` and \`observations.json\`.`
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  id = (await f.demo.kimaki.send('Field report')).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const width of [440, 320]) {
  test.skipIf(!behaviour)(`phone output: line breaks, callout and file references, ${theme} ${width}`, async () => {
    const p = await f.page({ width, height: width === 440 ? 956 : 720 }, { theme, chatFont: width === 440 ? '16' : '20' }, { ios: true, touch: true })
    if (engine === 'webkit') await pairedEvents(f, p)
    const channel = f.demo.kimaki.id
    try {
      await p.route(`**/client/channels/${channel}/messages?*`, async r => {
        const response = await r.fetch(), data = await response.json()
        const post = data.messages?.find((m: { id: string }) => m.id === id)
        if (post) Object.assign(post, { flags: 32768, content: '', components: [
          { type: 10, content: lead }, { type: 17, accent_color: 0xedaa44, components: [{ type: 10, content: caution }] },
          { type: 10, content: ending }, { type: 10, content: '-# _Survey complete_' },
        ] })
        await r.fulfill({ json: data })
      })
      await f.go(p, `#/c/${channel}`)
      const row = p.locator(`#m-${id} .message-body`)
      await row.locator('.container').waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => {}))
      const sample = await row.evaluate(el => {
        const a = el.querySelector<HTMLElement>('.paragraph')!, card = el.querySelector<HTMLElement>('.container')!
        const parts = [...el.querySelectorAll<HTMLElement>('.paragraph')]
        const style = (b: HTMLElement) => {
          const s = getComputedStyle(b), r = b.getBoundingClientRect()
          return { x: r.x, w: r.width, h: r.height, y: r.top - a.getBoundingClientRect().top, line: s.lineHeight, size: s.fontSize, weight: s.fontWeight, font: s.fontFamily.split(',')[0], space: s.letterSpacing, wrap: s.whiteSpace, overflow: b.scrollWidth - b.clientWidth }
        }
        const codes = [...el.querySelectorAll('code')].map(c => {
          const range = document.createRange(); range.selectNodeContents(c)
          const copied = range.toString()
          return { ...style(c), text: c.textContent, copied, boxes: [...c.getClientRects()].map(r => [r.x, r.width, r.height]), pitch: [...range.getClientRects()].reduce((n, r) => n + r.width, 0) / c.textContent!.length }
        })
        return { parts: parts.map(style), strong: style(a.querySelector('strong')!), card: style(card), codes, afterCard: parts[2]!.getBoundingClientRect().top - card.getBoundingClientRect().bottom, text: parts.map(e => e.innerText), overflow: el.scrollWidth - el.clientWidth }
      })
      const folder = process.env['FORMAT_PROOF']
      if (folder) {
        const out = `${folder}/${theme}-${width}`
        fs.writeFileSync(out + '.json', JSON.stringify(sample, null, 2))
        if (width === 440) await row.screenshot({ path: out + '.png', animations: 'disabled' })
      }
      expect(sample.overflow).toBeLessThanOrEqual(1)
      expect(sample.text).toEqual([lead.replace(/\*\*|`/g, ''), caution.replace(/`/g, ''), ending.replace(/`/g, '')])
      expect(sample.codes.map(c => c.copied)).toEqual(['chart', 'west/foreshore.md', path, 'observations.json'])
      expect(sample.parts.every(b => b.overflow <= 1)).toBe(true)
      if (width === 440) {
        const [, , file, other] = sample.codes
        expect(sample.parts[0]).toMatchObject({ x: 68, w: 356, size: '16px', line: '21px' })
        expect.soft(sample.parts[0]!.h).toBe(8 * 21)
        expect.soft(file!.boxes[0]![1]).toBeGreaterThan(200)
        expect.soft(file!.boxes).toHaveLength(2)
        expect.soft(Math.abs(other!.y - file!.y - 21)).toBeLessThan(1)
        expect.soft(sample.parts[2]!.h).toBe(5 * 21)
      }
    } finally { await p.context().close() }
  }, 30_000)
}
