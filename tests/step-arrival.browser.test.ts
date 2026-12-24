// A snapshot after reconnect misses the live rows that replace each other
// while a thread stays open. Observe the first frame as well as the handoff.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const title = 'Review the tide chart'
const line = `-# ┣ shell _${title}_`
for (const theme of ['vocorum', 'dark']) for (const mode of ['desktop', 'touch', 'compact']) {
  test.skipIf(!behaviour)(`Tool type stays stable from the first live frame to the saved step, ${theme} ${mode}`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: 'Survey charts' })
    const mixed = await thread.send(`Earlier survey\n${line}\nThe harbour is clear.`)
    await thread.send('-# ┣ read _Find the records_\n-# ┣ read _Compare the charts_')
    const p = await f.page({ width: 1440, height: 900 }, {
      theme, chatFont: mode === 'compact' ? '20' : '16', messageDisplay: mode === 'compact' ? 'compact' : 'default',
    }, { windows: true, touch: mode === 'touch' })
    if (engine === 'webkit') await pairedEvents(f, p)
    const tool = (id: string, title: string, name = 'shell') => ({ id, title, name, status: 'running' })
    const first = tool('chart', title)
    const three = [first, tool('port', 'Prepare the harbour survey'), tool('tide', 'Read the tide gauge', 'read')]
    const view = { thread_id: thread.id, run: 'survey', seq: 1, reasoning: null, tools: [] as typeof three }
    const push = async (tools: typeof three) => {
      view.tools = tools
      view.seq++
      f.hub.events.send('THREAD_LIVE', { ...view }, { channelId: thread.id })
      await f.hub.events.flush()
    }
    try {
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: [], sessions: [{ id: thread.id, state: 'busy', since: new Date().toISOString(), title: 'Survey charts', lastStep: title }] } }))
      await p.route(`**/client/threads/${thread.id}/live`, r => r.fulfill({ json: view }))
      await f.go(p, `#/c/${thread.id}`)
      const group = p.locator('.steps').last(), live = p.locator('.steps-live')
      const editor = p.locator('.composer textarea').first()
      await group.waitFor()
      await editor.fill('Keep this draft')
      await p.evaluate(() => document.fonts.ready.then(() => {}))
      const reference = p.locator(`#m-${mixed.id} .step-line`)
      await reference.waitFor()
      // Arm before each update. No waiting for a settled selector before the first sample.
      const arm = (selector: string, count: number) => p.evaluate(({ selector, count }) => {
        const sample = (row: Element) => {
          const measure = (s: string) => {
            const el = row.querySelector(s)!, css = getComputedStyle(el), rect = el.getBoundingClientRect()
            return { size: css.fontSize, line: css.lineHeight, style: css.fontStyle, width: rect.width, height: rect.height }
          }
          return { glyph: measure('.step-glyph'), label: measure('.step-tool'), description: measure('em'), height: row.getBoundingClientRect().height }
        }
        const frames: ReturnType<typeof sample>[][] = []
        const capture = () => {
          const rows = [...document.querySelectorAll(selector)]
          if (rows.length === count && rows.every(el => el.getBoundingClientRect().height > 0)) frames.push(rows.map(sample))
          if (frames.length < 3) requestAnimationFrame(capture)
        }
        Object.assign(window, { toolFrames: frames })
        requestAnimationFrame(capture)
        return frames
      }, { selector, count })
      type Capturing = Window & { toolFrames: Awaited<ReturnType<typeof arm>> }
      const read = async () => {
        await p.waitForFunction(() => (window as unknown as Capturing).toolFrames.length === 3)
        return p.evaluate(() => (window as unknown as Capturing).toolFrames)
      }
      await arm(`#m-${mixed.id} .step-line`, 1)
      const normal = (await read())[0]![0]!
      const arrivals = '.steps-live .live-tool .step-line'
      await arm(arrivals, 1)
      await push([first])
      const one = await read()
      await arm(arrivals, 3)
      await push(three)
      const many = await read()
      const out = process.env['STEP_CAPTURE']
      if (out) await live.screenshot({ path: `${out}/${theme}-${mode}-running.png` })
      // Opened, what runs stays where it is, under the steps before it.
      await arm('.unfolds + .steps-live .live-tool .step-line', 3)
      await group.click()
      const expanded = await read()
      await group.click()
      await thread.send(`-# ┣ read _Read the tide gauge_\n-# ┣ shell _Prepare the harbour survey_\n${line}`)
      await expect.poll(() => group.innerText()).toContain('4 steps')
      await arm('.steps-live .tool-shell:not(.live-tool .tool-shell)', 1)
      await push([])
      const done = await read()
      expect(await live.locator('.step-tool').allTextContents()).toEqual(['shell'])
      if (out) await live.screenshot({ path: `${out}/${theme}-${mode}-saved.png` })
      await group.click()
      await arm('.steps-list .step-line, .steps-live .step-line', 5)
      const grouped = await read()
      const display = await p.evaluate(() => ({ touch: matchMedia('(pointer: coarse)').matches, message: document.documentElement.dataset.messages, regular: getComputedStyle(document.querySelector('.message-body .paragraph')!).fontSize }))
      if (out) fs.writeFileSync(`${out}/${theme}-${mode}.json`, JSON.stringify({ display, normal, one, many, expanded, done, grouped }))
      expect(display.touch).toBe(mode === 'touch')
      expect(display.regular).toBe(mode === 'compact' ? '20px' : '16px')
      if (mode === 'compact') expect(display.message).toBe('compact')
      expect(normal.description.style).toBe('italic')
      for (const frames of [one, many, expanded, done, grouped]) for (const frame of frames) {
        expect(frame[frames === grouped ? frame.length - 1 : 0]).toEqual(normal)
        for (const row of frame) expect([row.glyph.size, row.label.size, row.description.size, row.height]).toEqual([normal.glyph.size, normal.label.size, normal.description.size, normal.height])
      }
      expect(await editor.inputValue()).toBe('Keep this draft')
    } finally { await p.context().close() }
  }, 30_000)
}
