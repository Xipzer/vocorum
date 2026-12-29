// The chat with a friend from the side of who writes there: what it offers can be done, by both, until one of the two
// disconnects; and the friend has a name everywhere, never the number their Vocorum goes by.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { backToList, ready, startFold, type Fold } from './fold-kit.ts'
import { side, type Side } from './connect-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders(), files = fs.mkdtempSync(path.join(os.tmpdir(), 'friend-chat-'))
let f: Fold, relay: Awaited<ReturnType<typeof fakeRelay>>, robin: Side, mine: TestDevice, chat: string
beforeAll(async () => {
  if (!ready) return
  relay = await fakeRelay()
  f = await startFold()
  f.hub.options.config.connect = { relays: [relay.url] }
  f.hub.friends.program = async () => folders.dir
  await f.hub.friends.start()
  await f.hub.twin.prisma.user.update({ where: { id: f.owner }, data: { globalName: 'Alex' } })
  robin = await side('Robin', relay.url, folders.dir)
  mine = await pairedDevice(f.hub, 'kitchen')
  chat = await join()
}, 90_000)
afterAll(async () => { await f?.stop(); await robin?.t.cleanup(); await relay?.stop(); folders.clean(); fs.rmSync(files, { recursive: true, force: true }) })
const join = async (who = robin) => {
  const { link } = await who.device.json('/client/friends/link', { method: 'POST', json: {} })
  return (await mine.json('/client/friends', { method: 'POST', json: { link } })).channel_id as string
}

test.skipIf(!ready)('what it offers can be done, also once they disconnected and are back', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  const box = p.locator('.composer textarea').last(), row = (words: string) => p.locator('.chat-history .message', { hasText: words }).last()
  const menu = async (words: string) => {
    await row(words).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Text' }).waitFor()
    const labels = await p.getByRole('menuitem').allInnerTexts()
    await p.keyboard.press('Escape')
    await p.getByRole('menuitem', { name: 'Copy Text' }).waitFor({ state: 'detached' })
    return labels.map((t) => t.split('\n')[0]!)
  }
  try {
    await f.go(p, `#/c/${chat}`)
    await robin.say('Is the kettle on?')
    await row('Is the kettle on?').waitFor({ timeout: 20_000 })
    await box.fill('Since noon'); await box.press('Enter')
    await expect.poll(() => robin.chat(), { timeout: 20_000 }).toContain('friend: Since noon')

    // Two alone: no word for everyone. The friend by name alone, there and in his own line.
    await box.click(); await p.keyboard.type('@')
    await p.locator('.suggest').getByText('Robin').waitFor()
    expect(await p.locator('.suggest').innerText()).not.toMatch(/Friend [0-9a-f]|everyone|here/)
    await p.keyboard.type('Rob'); await p.keyboard.press('Enter'); await p.keyboard.type('two cups'); await p.keyboard.press('Enter')
    await expect.poll(() => row('two cups').innerText(), { timeout: 10_000 }).toContain('@Robin two cups')

    const theirs = await menu('Is the kettle on?')
    expect(theirs).toEqual(expect.arrayContaining(['Reply', 'Pin Message']))
    expect(theirs).not.toContain('Delete Message')
    expect(await menu('Since noon')).toEqual(expect.arrayContaining(['Edit Message', 'Pin Message', 'Delete Message']))
    await row('Is the kettle on?').click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Pin Message' }).click()
    await p.getByRole('alertdialog').getByRole('button', { name: /^(Pin|Oh yeah|Yes)/ }).click()
    await p.getByText('pinned a message').waitFor({ timeout: 10_000 })

    // Too large for them: said as it is picked, before any of it goes up.
    const big = path.join(files, 'film.bin')
    fs.closeSync(fs.openSync(big, 'w')); fs.truncateSync(big, 500_000_001)
    await p.locator('.composer input[type=file]').first().setInputFiles(big)
    await p.getByText('A file for a friend can have up to 500 MB').first().waitFor()
    expect(await p.getByText('film.bin').count()).toBe(0)

    await robin.device.json(`/client/friends/${robin.friend().id}`, { method: 'DELETE' })
    await p.getByText('Robin disconnected.').waitFor({ timeout: 20_000 })
    await expect.poll(() => menu('Since noon'), { timeout: 10_000 }).not.toContain('Edit Message')
    expect(await menu('Since noon')).toContain('Delete Message')
    for (const words of ['Since noon', 'Is the kettle on?']) {
      const labels = await menu(words)
      expect(labels).not.toContain('Add Reaction')
      expect(labels).not.toContain('Pin Message')
    }

    await join()
    await box.waitFor({ timeout: 20_000 })
    await expect.poll(() => menu('Since noon'), { timeout: 10_000 }).toEqual(expect.arrayContaining(['Add Reaction', 'Edit Message', 'Pin Message']))
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready)('a friend who comes while the window stands open has a name at once, and what may be done ends with them', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true }), kim = await side('Kim', relay.url, folders.dir)
  const row = p.locator('.chat-history .message', { hasText: 'Milk is out' }).last(), offered = async (what: string) => {
    await row.click({ button: 'right' })
    await p.locator('.sheet').getByText('Copy Text').waitFor()
    const there = await p.locator('.sheet').getByText(what, { exact: true }).count()
    await p.keyboard.press('Escape')
    await p.locator('.sheet').waitFor({ state: 'detached' })
    return there
  }
  try {
    await f.go(p, `#/c/${chat}`)
    await backToList(p)
    const theirs = await join(kim)
    await kim.say('Milk is out')
    await expect.poll(() => p.locator('.dm-last').first().innerText(), { timeout: 20_000 }).toBe('Kim: Milk is out')
    await p.reload()
    await expect.poll(() => p.locator('.dm-last').first().innerText(), { timeout: 20_000 }).toBe('Kim: Milk is out')
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, theirs)
    await row.waitFor()
    expect(await offered('Pin Message')).toBe(1)
    await kim.device.json(`/client/friends/${kim.friend().id}`, { method: 'DELETE' })
    await p.getByText('Kim disconnected.').waitFor({ timeout: 20_000 })
    await expect.poll(() => offered('Pin Message'), { timeout: 10_000 }).toBe(0)
  } finally { await p.context().close(); await kim.t.cleanup() }
}, 90_000)

test.skipIf(!ready)('an emoji of this hub’s own is no answer to a friend: it says so, and does not stand there', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true })
  await p.addInitScript(() => localStorage.setItem('emoji:double-tap', '<:party:123456789012345678>'))
  try {
    await f.go(p, `#/c/${chat}`)
    await robin.say('Tea is ready')
    const row = p.locator('.chat-history .message', { hasText: 'Tea is ready' }).last()
    await row.waitFor({ timeout: 20_000 })
    // Both in one go: a busy computer takes longer between two taps than a double tap may.
    await row.getByText('Tea is ready').evaluate((el) => { for (const _ of [1, 2]) el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 200 })) })
    await p.getByText('Their Vocorum does not have this emoji. Choose another one.').waitFor()
    expect(await p.getByRole('button', { name: 'Retry' }).count()).toBe(0)
    await expect.poll(() => row.locator('.reaction').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
