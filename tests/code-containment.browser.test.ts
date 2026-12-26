// A code sample in a draft must not change the metrics of the surrounding
// prose. Check the native editor, its paint layer and the posted message.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })
const fence = '`'.repeat(3)
const lead = 'Will it still fit in this little line?'
const code = 'const sky = "blue"\n\n  // https://example.invalid/inside'
const block = [fence + 'ts', code, fence].join('\n')

for (const theme of ['vocorum', 'dark']) for (const phone of [false, true]) {
  const label = `${theme}-${phone ? '320' : 'desktop'}`
  test.skipIf(!behaviour)(`Backticks keep prose metrics during native drafting and edits, ${label}`, async () => {
    const t = await f.demo.kimaki.threads.create({ name: 'Review the illustration' })
    const stable = await t.send(lead), edit = await t.send('Initial sample')
    const p = await f.page(phone ? { width: 320, height: 640 } : 'desktop', { theme }, { touch: phone, ios: phone })
    if (engine === 'webkit') await pairedEvents(f, p)
    const folder = process.env['CODE_PAIR']
    const box = p.locator('.composer textarea').first(), ink = p.locator('.composer .slash-backdrop')
    const neighbour = p.locator(`#m-${stable.id} .paragraph`).first(), row = p.locator(`#m-${edit.id} .message-body`)
    const measure = () => box.evaluate((el: HTMLTextAreaElement, sample) => {
      const font = (node: Element) => {
        const s = getComputedStyle(node)
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
        return { family: s.fontFamily.split(',')[0], size: s.fontSize, line: s.lineHeight, width: Math.round(ctx.measureText(sample).width * 10) / 10 }
      }
      const paint = el.parentElement!.querySelector('.slash-backdrop')
      return { native: font(el), paint: paint ? font(paint) : null, height: el.scrollHeight, raw: el.value, ink: paint?.textContent?.replace(/\u200b$/, '') }
    }, lead)
    const normal = () => neighbour.evaluate(el => {
      const s = getComputedStyle(el)
      return [s.fontFamily, s.fontSize, s.lineHeight, el.getBoundingClientRect().height]
    })
    try {
      await f.go(p, `#/c/${t.id}`)
      await neighbour.waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => {}))
      const original = await normal()
      await box.fill(lead + '\n')
      const before = await measure()
      const checks: Record<string, Awaited<ReturnType<typeof measure>>> = {}
      const check = async (part: string, expected: string) => {
        const v = checks[part] = await measure()
        expect(v.raw).toBe(expected)
        expect.soft(v.native, part).toEqual(before.native)
        if (v.paint) {
          expect.soft(v.paint, part).toEqual(before.native)
          expect(v.ink).toBe(expected)
          expect(await ink.getAttribute('aria-hidden')).toBe('true')
        }
        expect(await normal()).toEqual(original)
      }
      for (let i = 1; i <= 3; i++) {
        await p.keyboard.type('`')
        await check(`tick-${i}`, lead + '\n' + '`'.repeat(i))
      }
      expect.soft(checks['tick-3']!.height).toBe(checks['tick-2']!.height)
      await box.fill(`${lead}\n${fence}ts\n${code}\n`)
      await p.keyboard.type(fence)
      await check('closed', `${lead}\n${block}`)
      const draft = `${lead}\n${block}\nAfter \`blue\` and \`blue\`.\n${block}\nLast line: https://example.invalid/after`
      await box.fill(draft)
      await check('duplicate', draft)
      expect(await ink.locator('.draft-url').allTextContents()).toEqual(['https://example.invalid/after'])
      if (folder) {
        fs.writeFileSync(`${folder}/${label}.json`, JSON.stringify({ before, checks }, null, 2))
        await p.locator('.composer').first().screenshot({ path: `${folder}/${label}.png` })
      }
      await box.fill(`${lead} \`blue\` ${lead}`)
      await check('inline', `${lead} \`blue\` ${lead}`)
      await box.fill(draft)
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 16))
      await ink.waitFor({ state: 'hidden' })
      expect(await box.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(draft.slice(2, 16))
      await box.press('End')
      await ink.waitFor()
      await box.dispatchEvent('compositionstart')
      await ink.waitFor({ state: 'hidden' })
      await box.dispatchEvent('compositionend')
      await ink.waitFor()

      // An unfinished block, its closing update, a second identical block,
      // then a plain replacement. No duplicate content between revisions.
      const source = `${lead}\n${block}\nAfter \`blue\` and \`blue\`.`
      await edit.edit(`${lead}\n${fence}ts\nconst sky`)
      await row.getByText(/const sky/).first().waitFor()
      await edit.edit(source)
      await expect.poll(() => row.locator('.codeblock pre code').allTextContents()).toEqual([code])
      await edit.edit(`${source}\n${block}\nLast paragraph. ||Hidden detail||`)
      await expect.poll(() => row.locator('.codeblock pre code').allTextContents()).toEqual([code, code])
      expect(await row.locator('.paragraph code').allTextContents()).toEqual(['blue', 'blue'])
      expect(await row.locator('.codeblock a').count()).toBe(0)
      expect(await row.getByRole('button', { name: 'Copy code' }).count()).toBe(2)
      expect(await row.getByRole('button', { name: 'Show spoiler' }).count()).toBe(1)
      expect(await row.locator('.spoiler.shown').count()).toBe(0)
      expect(await row.locator('pre code').first().evaluate(el => getComputedStyle(el).fontFamily)).toContain('monospace')
      // (The room a finger has for Copy reaches past the card, into the row's own margin.)
      expect(await row.evaluate(el => [...el.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).length)).toBe(0)
      expect(await row.evaluate(el => { const list = el.closest('.messages')!; return list.scrollWidth - list.clientWidth })).toBe(0)
      expect(await row.locator('.paragraph').last().evaluate(el => [getComputedStyle(el).fontFamily, getComputedStyle(el).fontSize, getComputedStyle(el).lineHeight])).toEqual(original.slice(0, 3))
      await edit.edit('Finished sample')
      await row.getByText('Finished sample', { exact: true }).waitFor()
      expect(await row.locator('code').count()).toBe(0)
      expect(await normal()).toEqual(original)
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  }, 40_000)
}
