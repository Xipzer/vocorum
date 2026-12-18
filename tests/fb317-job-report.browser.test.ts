// A job row's report lies under its button: selectable, a group named by the job, outside the
// button's name. The button still takes the whole row, and pressing the report does not fold it.
// GEOMETRY_TO appends where things are drawn, to compare with the build before.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const DETAIL = 'Checking the licence notices of every vendored package'

for (const touch of [false, true]) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`the report is its own selectable text under the row (${theme}, ${touch ? 'phone' : 'desktop'})`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Report ${theme} ${touch}` })
    const message = await thread.send('Packing the public tree')
    const response = await fetch(`${f.origin}/hub/jobs/${thread.id}/directory`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Vocorum public source checks', message_id: message.id, value: 1, max: 5, unit: 'checks', detail: DETAIL }),
    })
    expect(response.ok).toBe(true)
    const p = await f.page(touch ? 'phone' : 'desktop', { theme }, touch ? { ios: true, touch: true } : {})
    try {
      await f.go(p, `#/c/${thread.id}`)
      await p.locator(`#m-${message.id} .job-card`).waitFor()
      await p.locator('.strip-count').click()
      const jobs = p.locator('.waiting-jobs')
      const line = jobs.locator('.job-line')
      await line.waitFor()
      const row = await jobs.locator('.job-row').boundingBox()
      const closed = (await line.boundingBox())!
      await (touch ? line.tap() : line.click())
      await jobs.getByText(DETAIL).waitFor()
      const report = jobs.getByRole('group', { name: 'Vocorum public source checks' })
      await p.waitForTimeout(400)
      const geometry = {
        engine, theme, touch, row, button: closed,
        report: await jobs.locator('.job-report > *').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)] })),
        buttonTop: (await line.boundingBox())!.y,
      }
      const log = process.env['GEOMETRY_TO']
      if (log) fs.appendFileSync(log, JSON.stringify(geometry) + '\n')
      const shots = process.env['SHOTS_TO']
      if (shots) {
        fs.mkdirSync(shots, { recursive: true })
        if (!touch) await line.hover()
        await p.locator('.wait-panel').screenshot({ path: path.join(shots, `report-${process.env['STAGE'] ?? 'after'}-${touch ? 'phone' : 'desktop'}-${theme}.png`), animations: 'disabled' })
      }
      // Not part of the button: its name is the job and how far it is.
      expect(await line.locator('.job-report').count()).toBe(0)
      expect(await line.getAttribute('aria-controls')).toBe(await report.getAttribute('id'))
      const name = await line.evaluate(el => el.textContent ?? '')
      expect(name).toContain('1 done · 4 left')
      expect(name).not.toContain(DETAIL)
      // The button still spans the row's surface, at the height it had folded. (On touch, Jump
      // joins the row beside it once it is open, as before.)
      const open = (await line.boundingBox())!
      const surface = (await jobs.locator('.job-entry').boundingBox())!
      expect(Math.abs(open.width - surface.width)).toBeLessThan(1)
      if (!touch) expect(Math.abs(open.width - closed.width)).toBeLessThan(1)
      expect(Math.abs(open.height - closed.height)).toBeLessThan(1)
      if (touch) expect(open.height).toBeGreaterThanOrEqual(44)
      // The words can be selected, and pressing them leaves the report open.
      const words = report.getByText(DETAIL)
      const box = (await words.boundingBox())!
      if (touch) await words.tap()
      else {
        await p.mouse.move(box.x + 2, box.y + box.height / 2)
        await p.mouse.down()
        await p.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 })
        await p.mouse.up()
        expect(await p.evaluate(() => getSelection()?.toString() ?? '')).toContain('licence notices')
      }
      expect(await line.getAttribute('aria-expanded')).toBe('true')
      expect(await report.evaluate(el => getComputedStyle(el.querySelector('.job-detail')!).userSelect)).not.toBe('none')
      // The button folds it.
      await (touch ? line.tap() : line.click())
      await report.getByText(DETAIL).waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 40_000)
}
