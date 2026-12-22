// A Board opens as an ordinary document of its thread's Workspace: its typed blocks as lists, tables and
// code, under the link Boards always had (?p=board), listed once, its message not in the chat. A new
// version of it is the document's next version; an agent's `open: true` marks the Workspace button
// (fold-01-board-asks). BOARD_SHOTS=<folder> keeps a still of each.
import path from 'node:path'
import type { Message, ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const shots = process.env['BOARD_SHOTS']
const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
const board = (v: number) => ({ name: 'board.panel.md', attachment: Buffer.from(`---\npanel: board\ntitle: Release check\nv: ${v}\n---\n` + [
  '## Now', fence('step', { id: 'now', label: `Reading the code, pass ${v}`, state: 'running' }),
  '## Steps', fence('steps', { items: [{ label: 'Build the web app', outcome: 'done', started: '2026-12-01T10:00:00Z', ended: '2026-12-01T10:02:05Z' }, { label: 'Run the browser tests', active: true }, { label: 'Hand over' }] }),
  '## State', fence('status', { items: [{ label: 'Branch', value: 'main' }, { label: 'Disk', value: '91%', tone: 'warn' }] }),
  fence('progress', { items: [{ label: 'Files', value: 135, max: 270 }] }),
  '## Results', fence('table', { columns: ['Suite', 'Engine', 'Files', 'Passed', 'Failed', 'Skipped', 'Seconds', 'Notes'], rows: [['stale-rows', 'chromium', 1, 12, 0, 0, 41.2, 'first run on the new hold'], ['stale-rows', 'webkit', 1, 12, 0, 0, 52.9, 'the same, in the iPhone engine']] }),
  fence('tests', { passed: 1372, failed: 1, skipped: 4, command: 'vitest run', failures: [{ name: 'every box is named', message: 'expected [] to equal [".voice"]' }] }),
  fence('diff', { path: 'web/src/a.ts', patch: '@@ -1 +1 @@\n-const a = 1\n+const a = 2' }),
  '## Waiting on you', fence('actions', { id: 'ask', prompt: 'Ship it?', options: [{ id: 'ship', label: 'Ship', send: 'Ship it.' }, { id: 'hold', label: 'Hold', send: 'Hold it.' }] }),
].join('\n') + '\n') })

let f: Fold, thread: ThreadChannel, carrier: Message, version = 1
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  thread = await f.demo.kimaki.threads.create({ name: 'Release check' })
  await thread.send('Starting the release check.')
  carrier = await thread.send({ content: 'Board updated', files: [board(1)] })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size] of [['desktop', 'desktop'], ['tablet', { width: 834, height: 1194 }], ['phone', 'phone']] as const) {
  test.skipIf(!behaviour)(`${name}: a Board opens from its old link as a document, whole, and a new version is the next one`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: name !== 'desktop' })
    try {
      await f.go(p, `#/c/${thread.id}?p=board`)
      const pop = p.locator('.workspace-pop'), doc = pop.locator('.look-doc')
      await doc.getByText(`Reading the code, pass ${version}`).waitFor({ timeout: 15_000 })
      expect(await pop.locator('.wsp-title').innerText()).toContain('Release check')
      const said = await doc.innerText()
      expect(said).not.toContain('board:')
      expect(said).not.toContain('{')
      for (const words of ['Build the web app: Done, 2m 5s', 'Branch: main', 'Files: 135 of 270', '1372 passed, 1 failed, 4 skipped', 'Ship it?']) expect(said).toContain(words)
      expect(await doc.locator('table').count()).toBe(1)
      expect(await doc.locator('.diff-hunk').count()).toBe(1)
      // Nothing scrolls sideways but the wide table and code, inside themselves.
      expect(await pop.evaluate((el) => [el, ...el.querySelectorAll<HTMLElement>('*')].filter((x) => x.scrollWidth > x.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(x).overflowX) && !x.closest('.md-table-wrap, pre')).map((x) => x.className))).toEqual([])
      if (shots) await p.screenshot({ path: path.join(shots, `board-document-${name}-${engine}.png`) })

      await pop.locator('.wsp-title').click()
      const menu = p.locator('.sheet[role=menu]')
      await menu.waitFor()
      const rows = await menu.locator('.sheet-item').allInnerTexts()
      expect(rows.filter((row) => /release check|board/i.test(row))).toHaveLength(1)
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      expect(await p.locator('.chat-history').getByText('Board updated').count()).toBe(0)

      version++
      await carrier.edit({ attachments: [], files: [board(version)] })
      await f.hub.events.flush()
      await f.go(p, `#/c/${thread.id}?w=board`)
      await doc.getByText(`Reading the code, pass ${version}`).waitFor()
    } finally {
      await p.context().close()
    }
  }, 60_000)
}
