// The agent's board in the Workspace popover is drawn as the Board tool promises: its typed blocks
// (board:step, board:steps, board:table, board:tests, board:actions) as components, through the one
// renderer (AgentBoard, BoardBlocks), not as code blocks of JSON. The live "now" step changes in place
// as the agent reports. Laid out for the popover's width: on a 390 phone sheet nothing scrolls
// sideways but a wide table, inside itself. A desktop, an iPad width and a phone; both engines.
// BOARD_SHOTS=<folder> keeps a still of each.
import path from 'node:path'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const shots = process.env['BOARD_SHOTS']
const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
const COLUMNS = ['Suite', 'Engine', 'Files', 'Passed', 'Failed', 'Skipped', 'Seconds', 'Notes']
const board = () => Buffer.from(`---\npanel: board\ntitle: Release check\nv: 1\n---\n` + [
  '## Now', fence('step', { id: 'now', label: 'Reading the code', state: 'running', started: new Date(Date.now() - 4000).toISOString() }),
  '## Steps', fence('steps', { id: 'plan', items: [{ label: 'Build the web app', outcome: 'done' }, { label: 'Run the browser tests', active: true }, { label: 'Hand over' }] }),
  '## Results', fence('table', { id: 'runs', columns: COLUMNS, rows: [['stale-rows', 'chromium', 1, 12, 0, 0, 41.2, 'first run on the new hold'], ['stale-rows', 'webkit', 1, 12, 0, 0, 52.9, 'the same, in the iPhone engine']] }),
  fence('tests', { id: 'unit', passed: 1372, failed: 1, skipped: 4, command: 'vitest run', failures: [{ name: 'truncation: every box sized by its content is named', message: 'expected [] to equal [".voice-message.compact"]' }] }),
  '## Waiting on you', fence('actions', { id: 'ask', prompt: 'Ship it?', options: [{ id: 'ship', label: 'Ship', send: 'Ship it.', style: 'primary' }, { id: 'hold', label: 'Hold', send: 'Hold it.' }] }),
].join('\n') + '\n')

let f: Fold
let thread: ThreadChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  thread = await f.demo.kimaki.threads.create({ name: 'Release check' })
  await thread.send('Starting the release check.')
  await thread.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: board() }] })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const live = (label: string) => fetch(`${f.hub.localUrl}/api/v10/channels/${thread.id}/board/blocks/now`, {
  method: 'PUT', headers: { authorization: `Bot ${f.demo.bot.token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ v: 1, block: { kind: 'step', id: 'now', label, state: 'running', started: new Date().toISOString() } }),
})
const sideways = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.workspace-pop, .workspace-pop *')]
  .filter((el) => el.scrollWidth > el.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && !el.closest('.bb-table, .md-table-wrap, pre'))
  .map((el) => el.className))

const SIZES = [['desktop', 'desktop'], ['834', { width: 834, height: 1194 }], ['390', 'phone']] as const
for (const [name, size] of SIZES) {
  test.skipIf(!behaviour)(`${name}: the board opens drawn as blocks, its now step live, nothing sideways but a wide table`, async () => {
    // Each starts from the board as published: the step an earlier one moved is put back.
    expect((await live('Reading the code')).status).toBe(200)
    const p = await f.page(size, { theme: 'dark' }, { touch: name !== 'desktop' })
    try {
      await f.go(p, `#/c/${thread.id}?w=board`)
      const pop = p.locator('.workspace-pop')
      const reg = pop.getByRole('region', { name: 'Agent board' })
      await reg.waitFor({ timeout: 15_000 })
      for (const kind of ['step', 'steps', 'table', 'tests', 'actions']) expect(await reg.locator(`.board-block[data-kind="${kind}"]`).count(), kind).toBe(1)
      // Components, not the fences' JSON.
      expect(await pop.innerText()).not.toContain('board:')
      expect(await pop.innerText()).not.toContain('"columns"')
      await reg.getByText('Reading the code').waitFor()
      await reg.getByRole('button', { name: 'Ship', exact: true }).waitFor()
      // The agent reports: the now step changes in place.
      expect((await live('Running the browser tests')).status).toBe(200)
      await reg.getByText('Running the browser tests').waitFor()
      expect(await reg.getByText('Reading the code').count()).toBe(0)
      // For the popover's width: nothing scrolls sideways but the wide table, inside itself.
      expect(await sideways(p)).toEqual([])
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const table = reg.locator('.board-block[data-kind="table"]')
      // Every block inside the pane, clear of its edges: none cut off by it.
      const outside = await reg.evaluate((board) => {
        const pane = board.closest('.wsp-body')!.getBoundingClientRect()
        return [...board.querySelectorAll<HTMLElement>('.board-block')].filter((b) => { const r = b.getBoundingClientRect(); return r.left < pane.left + 4 || r.right > pane.right - 4 }).map((b) => b.dataset['kind'])
      })
      expect(outside).toEqual([])
      // The pane scrolls down to what waits on him.
      const ship = reg.getByRole('button', { name: 'Ship', exact: true })
      await ship.scrollIntoViewIfNeeded()
      expect(await ship.evaluate((el) => { const r = el.getBoundingClientRect(), pane = el.closest('.wsp-body')!.getBoundingClientRect(); return r.top >= pane.top && r.bottom <= pane.bottom })).toBe(true)
      if (name === '390') {
        const inner = await table.evaluate((el) => { const s = [...el.querySelectorAll<HTMLElement>('*')].find((c) => c.scrollWidth > c.clientWidth + 1); return s ? getComputedStyle(s).overflowX : 'none' })
        expect(['auto', 'scroll']).toContain(inner)
      }
      if (shots) {
        await live('Reading the code')
        await reg.getByText('Reading the code').waitFor()
        await reg.evaluate((el) => { el.closest('.wsp-body')!.scrollTop = 0 })
        await p.waitForTimeout(300)
        await p.screenshot({ path: path.join(shots, `board-${name}-${engine}.png`) })
      }
    } finally {
      await p.context().close()
    }
  }, 90_000)
}
