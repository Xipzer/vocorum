// The Workspace and the history: Back closes a Workspace opened with the header's button, Forward
// brings it back, and an address to another thread while one is open goes to that thread. Plain
// Markdown files, nothing of the board.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, first: ThreadChannel, second: ThreadChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  first = await f.demo.kimaki.threads.create({ name: 'First place' })
  await first.send('Notes follow.')
  await first.send({ content: 'notes', files: [{ name: 'notes.md', attachment: Buffer.from('# Notes\nHello there.\n') }] })
  second = await f.demo.kimaki.threads.create({ name: 'Second place' })
  await second.send('Other notes follow.')
  await second.send({ content: 'other', files: [{ name: 'other.md', attachment: Buffer.from('# Other\nSecond file.\n') }] })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('Back closes a Workspace opened with the header button, and Forward opens it again', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${first.id}`)
    await p.locator('.composer textarea').waitFor()
    const pop = p.locator('.workspace-pop')
    await p.getByRole('button', { name: 'Workspace', exact: true }).click()
    await pop.getByText('Hello there.').waitFor()
    await p.goBack()
    await pop.waitFor({ state: 'detached', timeout: 5000 })
    expect(await p.evaluate(() => location.hash)).toBe(`#/c/${first.id}`)
    await p.goForward()
    await pop.getByText('Hello there.').waitFor({ timeout: 5000 })
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('an address to another thread while the Workspace is open goes to that thread and its file', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${first.id}?w=`)
    await p.locator('.workspace-pop').getByText('Hello there.').waitFor()
    await p.goto(p.url().replace(/#.*/, `#/c/${second.id}?w=`))
    await p.locator('.chat-header').getByText('Second place').first().waitFor({ timeout: 5000 })
    await p.locator('.workspace-pop').getByText('Second file.').waitFor({ timeout: 5000 })
    expect(await p.evaluate(() => location.hash)).toMatch(new RegExp(`^#/c/${second.id}\\?w=`))
  } finally {
    await p.context().close()
  }
}, 60_000)
