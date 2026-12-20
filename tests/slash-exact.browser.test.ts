// An exact command name sent (Enter, or Send on a phone) runs the command; it never goes as a message. On a fresh install
// (20 Dec) "/login" and Enter was posted to the thread as text: the bot's commands had not reached the
// app yet, so the name matched nothing and the box sent it. While the list has not come, the send is
// held with a line that says so, and the command runs when the list comes. With the list here, the
// name typed and the list put away (Escape) still runs it. A name no command has is said so, and
// only the same send again posts it.
import type { Page, Request } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

// What the page asked of the hub: messages posted in the thread, and commands run.
function watch(p: Page, thread: string) {
  const posted: string[] = [], ran: string[] = []
  p.on('request', (r: Request) => {
    if (r.method() !== 'POST') return
    if (r.url().includes(`/client/channels/${thread}/messages`)) posted.push(String(r.postDataJSON()?.content ?? ''))
    if (r.url().endsWith('/client/commands')) ran.push(String(r.postDataJSON()?.name ?? ''))
  })
  return { posted, ran }
}

// Enter on a computer; on a phone Enter is a new line, so Send.
const send = (p: Page, size: 'phone' | 'desktop') =>
  size === 'phone' ? p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).first().tap() : p.locator('.composer textarea').first().press('Enter')

// The command runs: on a computer at once; on a phone it is taken into the box first, as Discord's
// phone app does, and Run runs it. Never a message either way.
async function runs(p: Page, size: 'phone' | 'desktop', seen: { posted: string[]; ran: string[] }) {
  if (size === 'phone') {
    await expect.poll(() => p.locator('.composer textarea').first().inputValue()).toBe('/accounts ')
    expect(seen.ran).toEqual([])
    await p.locator('.composer').getByRole('button', { name: 'Run command' }).tap()
  }
  await expect.poll(() => seen.ran).toEqual(['accounts'])
  expect(seen.posted).toEqual([])
}

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: an exact command name and Send, before the bot's commands have come, waits for them and runs; never a message`, async () => {
    const thread = f.demo.thread.id
    const p = await f.page(size, {}, { touch: size === 'phone' })
    let empty = true
    await p.route('**/client/state', async (r) => {
      const response = await r.fetch({ headers: { ...(await r.request().allHeaders()), 'x-vocorum-state': '' } })
      const state = await response.json()
      delete state.checkpoint
      if (empty) { state.commands = []; state.guildCommands = {} }
      await r.fulfill({ response, json: state })
    })
    const seen = watch(p, thread), { posted, ran } = seen
    try {
      await f.go(p, `#/c/${thread}`)
      const box = p.locator('.composer textarea').first()
      await box.waitFor()
      await box.fill('/accounts')
      await send(p, size)
      const line = p.getByRole('status').filter({ hasText: 'Commands are loading' })
      await line.waitFor()
      await p.waitForTimeout(1200)
      expect(posted).toEqual([])
      expect(ran).toEqual([])
      expect(await box.inputValue()).toBe('/accounts')
      // The list comes: the held command runs, the line goes, the box is empty.
      empty = false
      const refreshed = p.waitForResponse('**/client/state')
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.kimaki.guildId })
      await refreshed
      await line.waitFor({ state: 'detached' })
      await runs(p, size, seen)
      await expect.poll(() => box.inputValue()).toBe('')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a bot's commands registered after the page loaded reach the list live, with no reload`, async () => {
    const thread = f.demo.thread.id
    const guild = f.demo.kimaki.guildId
    const p = await f.page(size, {}, { touch: size === 'phone' })
    // Every state load here is without commands: only the hub's event can bring them.
    await p.route('**/client/state', async (r) => {
      const response = await r.fetch({ headers: { ...(await r.request().allHeaders()), 'x-vocorum-state': '' } })
      const state = await response.json()
      delete state.checkpoint
      state.commands = []; state.guildCommands = {}
      await r.fulfill({ response, json: state })
    })
    const seen = watch(p, thread)
    try {
      await f.go(p, `#/c/${thread}`)
      const box = p.locator('.composer textarea').first()
      await box.waitFor()
      await box.fill('/accounts')
      await send(p, size)
      await p.getByRole('status').filter({ hasText: 'Commands are loading' }).waitFor()
      const commands = await f.hub.twin.getRegisteredCommands({ guildId: guild })
      expect(commands.some((c) => c.name === 'accounts')).toBe(true)
      f.hub.events.send('GUILD_APPLICATION_COMMANDS_UPDATE', { guild_id: guild, commands }, { guildId: guild })
      await runs(p, size, seen)
      await box.fill('/acc')
      await expect.poll(() => p.locator('.palette.commands').textContent().catch(() => '')).toContain('accounts')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a name no command has is said so, and goes as a message only when sent again`, async () => {
    const thread = f.demo.thread.id
    const p = await f.page(size, {}, { touch: size === 'phone' })
    const seen = watch(p, thread)
    try {
      await f.go(p, `#/c/${thread}`)
      const box = p.locator('.composer textarea').first()
      await box.waitFor()
      await box.fill('/nosuchcommand')
      await send(p, size)
      await p.getByRole('status').filter({ hasText: 'No command is called /nosuchcommand here' }).waitFor()
      await p.waitForTimeout(600)
      expect(seen.posted).toEqual([])
      expect(seen.ran).toEqual([])
      await send(p, size)
      await expect.poll(() => seen.posted).toEqual(['/nosuchcommand'])
      expect(seen.ran).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: with the commands here, an exact name typed and the list put away still runs on Send`, async () => {
    const thread = f.demo.thread.id
    const p = await f.page(size, {}, { touch: size === 'phone' })
    const seen = watch(p, thread)
    try {
      await f.go(p, `#/c/${thread}`)
      const box = p.locator('.composer textarea').first()
      await box.waitFor()
      await box.fill('/accounts')
      await p.locator('.palette.commands').waitFor()
      await box.press('Escape')
      await p.locator('.palette.commands').waitFor({ state: 'detached' })
      await send(p, size)
      await runs(p, size, seen)
    } finally { await p.context().close() }
  }, 60_000)
}
