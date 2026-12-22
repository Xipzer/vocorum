// An agent's answer that begins like an old job report keeps its words and its buttons.
import { ButtonStyle, ComponentType } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`an answer that looks like a job report is shown whole, with its buttons: ${size}`, async () => {
  const told = (await f.demo.thread.send('✗ **Build** · failed: The linker ran out of space.\n\nI freed 4 GB. Shall I start it again?')).id
  const asked = (await f.demo.thread.send({ content: '✗ **Build** · failed: Not enough space', components: [{ type: ComponentType.ActionRow, components: [{ type: ComponentType.Button, style: ButtonStyle.Primary, label: 'Start again', customId: `again-${size}` }] }] })).id
  const report = (await f.demo.thread.send('✗ **Build** · failed: Not enough space')).id
  const p = await f.page(size)
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator(`#m-${report} .job-outcome`).waitFor()
    expect(await p.locator(`#m-${told}`).innerText()).toContain('Shall I start it again?')
    expect(await p.locator(`#m-${asked}`).getByRole('button', { name: 'Start again' }).count()).toBe(1)
    expect(await p.locator(`#m-${told} .job-outcome, #m-${asked} .job-outcome`).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
