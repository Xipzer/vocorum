// A command he is filling in is kept with the box, as the words of a message are: a change of chat or a restart takes
// neither its words nor what he picked in it (web/src/command-draft.ts).
import type { Interaction } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { plainText } from '../web/src/command-text.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

type Page = Awaited<ReturnType<Fold['page']>>
let f: Fold, other = ''
const ran: Array<{ note: string; who: string | undefined }> = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const { client, guildId } = f.demo.kimaki
  await client.application!.commands.create({ name: 'pass', description: 'pass it on', options: [
    { type: 6, name: 'who', description: 'to whom', required: true }, { type: 3, name: 'note', description: 'the note', required: true }] }, guildId)
  // The demo's bot answers each command itself.
  client.on('interactionCreate', (i: Interaction) => {
    if (!i.isChatInputCommand() || i.commandName !== 'pass') return
    ran.push({ note: i.options.getString('note', true), who: i.options.getUser('who', true).id })
  })
  other = (await f.demo.kimaki.threads.create({ name: 'Another chat' })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const go = async (p: Page, id: string) => {
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, id)
  await expect.poll(() => p.evaluate(() => document.querySelector('.composer textarea')?.getAttribute('placeholder'))).toContain(id === other ? 'Another chat' : 'Room')
}
const fill = async (p: Page, note: string) => {
  await box(p).focus()
  await box(p).pressSequentially('/pass')
  await p.getByRole('option', { name: /\/pass/ }).first().click()
  await p.locator('.slash-choices').getByRole('option').first().click()
  await box(p).press('Control+End')
  if (!(await box(p).inputValue()).includes('note:')) await p.locator('.slash-pill', { hasText: 'note' }).first().click()
  await box(p).pressSequentially(note)
  return box(p).inputValue()
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a command half filled in is there again after another chat and after a restart, and runs with what he picked`, async () => {
  const room = await f.demo.kimaki.threads.create({ name: `Room ${size}` }), p = await f.page(size)
  try {
    await f.go(p, `#/c/${room.id}`)
    await box(p).waitFor()
    const words = await fill(p, 'half of')
    expect(plainText(words)).toMatch(/^\/pass who: .+ note: half of$/)
    await go(p, other)
    expect(await box(p).inputValue()).toBe('')
    await go(p, room.id)
    await expect.poll(() => box(p).inputValue()).toBe(words)
    const header = p.locator('.slash-command')
    await header.waitFor()
    await p.reload()
    await expect.poll(() => box(p).inputValue()).toBe(words)
    await header.waitFor()
    expect(await p.getByText('may have run').count()).toBe(0)
    await box(p).press('Control+End')
    await box(p).pressSequentially(' it')
    const before = ran.length
    if (size === 'phone') await p.getByRole('button', { name: 'Run command' }).click()
    else await box(p).press('Enter')
    await expect.poll(() => ran.slice(before)).toEqual([{ note: 'half of it', who: expect.any(String) }])
    await expect.poll(() => box(p).inputValue()).toBe('')
    // It ran, or he took it away: it does not come back.
    for (const how of ['ran', 'taken away']) {
      if (how === 'taken away') { await fill(p, 'no more'); await box(p).press('Escape'); await expect.poll(() => box(p).inputValue()).toBe('') }
      await go(p, other)
      await go(p, room.id)
      await p.waitForTimeout(300)
      expect([how, await box(p).inputValue(), await header.count()]).toEqual([how, '', 0])
    }
    expect(ran.length).toBe(before + 1)
    expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => /^(draft|command):/.test(k)))).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

for (const kept of [false, true]) test.skipIf(!behaviour)(`a command that may have run is asked about, not filled in again${kept ? ', also one that was kept and run as it stood' : ''}`, async () => {
  const room = await f.demo.kimaki.threads.create({ name: `Room of an answer lost ${kept}` }), p = await f.page('desktop')
  try {
    await p.route('**/client/commands', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await r.fetch(); await r.abort() })
    await f.go(p, `#/c/${room.id}`)
    await box(p).waitFor()
    const words = await fill(p, 'once'), before = ran.length
    if (kept) {
      await p.reload()
      await p.locator('.slash-command').waitFor()
      expect(await box(p).inputValue()).toBe(words)
      await box(p).focus()
    }
    await box(p).press('Enter')
    await expect.poll(() => ran.length).toBe(before + 1)
    await p.locator('.slash-command .slash-error').first().waitFor()
    await go(p, other)
    await go(p, room.id)
    await p.getByText('/pass may have run').or(p.getByText('/pass is still working')).waitFor()
    expect(await box(p).inputValue()).toBe('')
    expect(ran.length).toBe(before + 1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a command still running in another chat takes nothing of the one kept here', async () => {
  const [a, b] = [await f.demo.kimaki.threads.create({ name: 'Room that waits' }), await f.demo.kimaki.threads.create({ name: 'Room beside it' })], p = await f.page('desktop')
  let answer = () => {}
  try {
    await p.route('**/client/commands', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await new Promise<void>((done) => { answer = done }); await r.fallback() })
    await f.go(p, `#/c/${b.id}`)
    await box(p).waitFor()
    const words = await fill(p, 'half of')
    await go(p, a.id)
    await fill(p, 'slow')
    const before = ran.length
    await box(p).press('Enter')
    await p.waitForTimeout(300)
    await go(p, b.id)
    await expect.poll(() => box(p).inputValue()).toBe(words)
    await p.waitForTimeout(300)
    expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => /^(draft|command):/.test(k)).length)).toBe(2)
    answer()
    await expect.poll(() => ran.length).toBe(before + 1)
    expect(await box(p).inputValue()).toBe(words)
  } finally { answer(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one that was changed after a run without an answer still says so when it is there again', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Room of a changed one' }), p = await f.page('desktop')
  try {
    await p.route('**/client/commands', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await r.fetch(); await r.abort() })
    await f.go(p, `#/c/${room.id}`)
    await box(p).waitFor()
    const words = await fill(p, 'once'), before = ran.length
    await box(p).press('Enter')
    await expect.poll(() => ran.length).toBe(before + 1)
    await p.locator('.slash-command .slash-error').first().waitFor()
    // In its value: that chip has ended, and what is typed behind it is his next draft.
    await box(p).evaluate((el: HTMLTextAreaElement, at) => el.setSelectionRange(at, at), words.length)
    await box(p).pressSequentially('!')
    await p.waitForTimeout(200)
    await go(p, other)
    await go(p, room.id)
    await expect.poll(async () => (await box(p).inputValue()).trimEnd()).toBe(`${words}!`)
    await expect.poll(() => p.getByText(/may have run/).count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('it is there again as the command after the bot has registered its commands anew, as it does at each start', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Room of a bot that starts again' }), p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${room.id}`)
    await box(p).waitFor()
    const words = await fill(p, 'half of')
    await go(p, other)
    const all = f.demo.kimaki.client.application!.commands, { guildId } = f.demo.kimaki
    const ids = async () => (await all.fetch({ guildId, force: true })).map((c) => `${c.name} ${c.id}`).sort()
    const were = await ids()
    await all.set([...(await all.fetch({ guildId })).values()].map((c) => c.toJSON() as import('discord.js').ApplicationCommandDataResolvable), guildId)
    expect(await ids()).toEqual(were)
    await p.reload()
    await go(p, room.id)
    await p.locator('.slash-command').waitFor()
    expect(await box(p).inputValue()).toBe(words)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the words of a command that the bot has no more are not posted as a message without a word', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Room of a command that went' }), p = await f.page('desktop')
  const all = f.demo.kimaki.client.application!.commands, { guildId } = f.demo.kimaki
  const mine = async () => (await room.messages.fetch({ limit: 20 })).filter((m) => m.content.startsWith('/pass')).size
  try {
    await f.go(p, `#/c/${room.id}`)
    await box(p).waitFor()
    const words = await fill(p, 'half of')
    await go(p, other)
    await all.delete((await all.fetch({ guildId, force: true })).find((c) => c.name === 'pass')!.id, guildId)
    await p.reload()
    await go(p, room.id)
    await expect.poll(() => box(p).inputValue()).toBe(words)
    await box(p).press('Enter')
    await p.getByText('No command is called /pass here. Send again to post it as a message.').waitFor()
    expect([await box(p).inputValue(), await mine()]).toEqual([words, 0])
    await box(p).press('Enter')
    await expect.poll(mine).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
