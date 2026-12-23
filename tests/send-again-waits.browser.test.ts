// "Send again" on a message lost in a restart puts its words back in the box. With a command or a recording in the box it
// did nothing and said nothing: it says what is in the way, and touches neither.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const WORDS = 'Run the full suite once more before you stop'
let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  await f.hub.telemetry.set(false)
  await f.demo.bot.application!.commands.create({ name: 'file-report', description: 'File a report', options: [{ type: 3, name: 'title', description: 'A short title', required: true }] }, f.hub.options.config.guildId)
  const lost = await f.hub.twin.simulateUserMessage({ channelId: f.demo.thread.id, userId: f.hub.options.config.ownerUserId, content: WORDS })
  await f.hub.twin.prisma.message.update({ where: { id: lost.id }, data: { extra: JSON.stringify({ delivery: 'queue', delivery_outcome: 'dropped' }) } })
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('Send again with a command in the box says so, and works once it is gone', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea'), again = p.getByRole('button', { name: 'Send again' })
    await box.click()
    await p.keyboard.type('/file-report')
    await p.locator('.commands-list').getByText('File a report').first().waitFor()
    await p.keyboard.press('Enter')
    await p.locator('.slash-head').waitFor()
    const held = await box.inputValue()
    await again.click()
    await p.getByText('Send or remove /file-report in the box first.').waitFor()
    expect(await box.inputValue()).toBe(held)
    await box.fill('')
    await again.click()
    await expect.poll(() => box.inputValue()).toBe(WORDS)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine === 'webkit')('Send again during a recording says so, and leaves it running', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.getByRole('button', { name: 'Record a voice message' }).click()
    await p.locator('.recording-label').waitFor()
    await p.getByRole('button', { name: 'Send again' }).click()
    await p.getByText('Finish the recording in the box first.').waitFor()
    expect(await p.locator('.recording-label').count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
