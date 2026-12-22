// A closed thread leaves its channel's list, as on Discord. It stood under "N older" as before, so closing
// made his list no shorter. A search still finds it, and it is listed while he has it open, or unread.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { snowflakeAt } from './journeys-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('closing a quiet thread takes it off the list; a search finds it, and open it is listed', async () => {
  const old = Date.now() - 30 * 86_400_000
  const names = ['Tidy the exports', 'Rename the services', 'Site copy']
  const ids = names.map((_, i) => snowflakeAt(old + i * 1000))
  for (const [i, id] of ids.entries()) await f.hub.twin.prisma.channel.create({ data: { id, guildId: f.demo.website.guild.id, type: 11, name: names[i]!, parentId: f.demo.website.id, ownerId: f.owner, createdAt: new Date(old), lastMessageId: id } })
  await f.hub.store.setRead(f.owner, ids.map((id) => [id, id]))
  f.hub.access.invalidate()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const older = p.locator('.channel-list .channel.older[aria-label*="#website"]'), row = p.locator(`.channel-list [data-nav="${ids[0]}"]`)
    await expect.poll(() => older.textContent()).toBe('3 older')
    await f.hub.twin.simulateThreadArchive({ channelId: ids[0]!, archived: true })
    await expect.poll(() => older.textContent()).toBe('2 older')
    await p.reload()
    await expect.poll(() => older.textContent()).toBe('2 older')
    await older.click()
    await p.locator(`.channel-list [data-nav="${ids[1]}"]`).waitFor()
    expect(await row.count()).toBe(0)
    await p.getByRole('textbox', { name: 'Search sessions' }).fill('Tidy')
    await row.click()
    await p.getByRole('textbox', { name: 'Search sessions' }).fill('')
    await expect.poll(() => row.getAttribute('aria-current')).toBe('page')
    // Left again, it goes: the pointer is off the list, which holds its rows still under it.
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.kimaki.id)
    await p.mouse.move(1000, 500)
    await row.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a closed thread he has not read stays in the list itself; read, it goes once the pointer has left', async () => {
  const thread = await f.demo.website.threads.create({ name: 'Not read yet' }), id = thread.id
  await thread.send('Two of the exports were renamed.')
  await f.hub.twin.simulateThreadArchive({ channelId: id, archived: true })
  f.hub.access.invalidate()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator(`.channel-list [data-nav="${id}"]`)
    // Not behind "N older": he is told of it where he looks.
    await row.waitFor()
    await row.click()
    await expect.poll(() => row.getAttribute('aria-current')).toBe('page')
    // Read, and he goes on to another row: this one keeps its place while the pointer rests on the list.
    await p.locator(`.channel-list [data-nav="${f.demo.kimaki.id}"]`).click()
    await expect.poll(() => row.getAttribute('aria-current')).toBe(null)
    await p.waitForTimeout(400)
    expect(await row.count()).toBe(1)
    await p.mouse.move(1000, 500)
    await row.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
