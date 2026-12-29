// Without the right for it, what the hub would refuse is not offered first: a reaction, a vote, a file, a voice note,
// a voice channel. His own reaction he can still take off.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold, said = '', poll = '', room = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const channel = f.demo.website
  said = (await channel.send('The tide turns at noon')).id
  await f.hub.twin.simulateUserReaction({ channelId: channel.id, messageId: said, userId: f.owner, emoji: '👍' })
  poll = (await channel.send({ poll: { question: { text: 'Which harbour?' }, answers: [{ text: 'North' }, { text: 'South' }], duration: 24, allowMultiselect: false } })).id
  room = (await channel.guild.channels.create({ name: 'Quay', type: 2 })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const READS = P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY | P.SEND_MESSAGES
const ALL = READS | P.ADD_REACTIONS | P.ATTACH_FILES | P.CONNECT | P.SPEAK
const view = async (size: 'desktop' | 'phone', may: boolean) => {
  const p = await f.page(size, {}, size === 'phone' ? { touch: true } : {})
  await rewriteState(p, (state) => ({ ...state, channels: state.channels.map((c) => c.id === f.demo.website.id || c.id === room ? { ...c, permissions: String(may ? ALL : READS) } : c) }))
  return p
}
const shot = (p: Page, name: string) => process.env['HUB_SCREENSHOTS'] ? p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/${name}.png`, animations: 'disabled' }) : undefined

for (const may of [true, false]) test.skipIf(!behaviour)(`a computer, ${may ? 'with' : 'without'} the rights`, async () => {
  const p = await view('desktop', may)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${said}`)
    await row.hover()
    const bar = row.getByRole('toolbar')
    await bar.waitFor()
    expect(await bar.getByRole('button', { name: /^(React |Add Reaction)/ }).count() > 0).toBe(may)
    await row.focus()
    await p.keyboard.press('+')
    await p.waitForTimeout(300)
    expect(await p.locator('.emoji-picker').count()).toBe(may ? 1 : 0)
    if (may) await p.keyboard.press('Escape')
    await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Text' }).waitFor()
    expect(await p.locator('.sheet-quick').count() > 0).toBe(may)
    expect(await p.getByRole('menuitem', { name: 'Add Reaction' }).count()).toBe(may ? 1 : 0)
    await p.keyboard.press('Escape')

    const card = p.locator(`#m-${poll} .poll`)
    await card.waitFor()
    expect(await card.locator('.poll-hint').innerText()).toBe(may ? 'Select one answer' : 'You can’t vote here')
    expect(await card.locator('.poll-answers button').first().isEnabled()).toBe(may)

    expect(await p.locator('.composer .mic').count()).toBe(may ? 1 : 0)
    await p.locator('.composer .attach').click()
    const upload = p.getByRole('menuitem', { name: /^Upload a File/ })
    await upload.waitFor()
    expect(await upload.isEnabled()).toBe(may)
    await shot(p, `rights-${may}`)
    await p.keyboard.press('Escape')
    await p.locator('.composer textarea').evaluate((box) => {
      const data = new DataTransfer()
      data.items.add(new File(['tide'], 'tide.txt', { type: 'text/plain' }))
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    if (may) await p.locator('.composer-box .upload-tile').waitFor()
    else await p.getByText('You can’t attach files here', { exact: true }).waitFor()

    await p.evaluate((id) => { location.hash = `#/c/${id}` }, room)
    const join = p.locator('.voice-join')
    await join.waitFor()
    expect([await join.innerText(), await join.isEnabled()]).toEqual(may ? ['Join Voice', true] : ['You can’t join here', false])
    await shot(p, `room-${may}`)
  } finally { await p.context().close() }
}, 90_000)

for (const may of [true, false]) test.skipIf(!behaviour)(`a phone, ${may ? 'with' : 'without'} the rights`, async () => {
  const p = await view('phone', may)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.composer .attach').click()
    if (may) await p.locator('.attach-sheet').waitFor()
    else {
      const upload = p.locator('.sheet-item', { hasText: 'Upload a file' })
      await upload.waitFor()
      expect(await upload.isEnabled()).toBe(false)
      expect(await upload.innerText()).toContain('You can’t attach files here')
      expect(await p.locator('.attach-sheet').count()).toBe(0)
    }
    await shot(p, `phone-${may}`)
  } finally { await p.context().close() }
}, 60_000)
