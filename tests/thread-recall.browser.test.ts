// Find a thread by a remembered name (idea 3), end to end in one window: a raw first title, a
// coined "<Hook> <Role>" name, a side question that must not rename it, a second rename that keeps
// the hook, a reload, the role line and lifecycle as the directory reports them, then access loss.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let hidden = new Set<string>()
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const view = f.hub.access.view.bind(f.hub.access)
  vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
    const before = await view(user)
    if (user !== f.owner || !hidden.size) return before
    const channels = new Map(before.channels), listed = new Map(before.listed)
    for (const id of hidden) { channels.delete(id); listed.delete(id) }
    return { ...before, channels, listed }
  })
}, 25_000)
afterAll(async () => { vi.restoreAllMocks(); await f?.stop() })

const meta = (thread: string, body: object) => fetch(`${f.hub.localUrl}/hub/threads/${thread}/meta`, {
  method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const stateOf = (p: Page, id: string) => p.evaluate(async id => {
  const s = await (await fetch('/client/state')).json() as { threads: Array<{ id: string; name: string; original_title: string | null; role_line: string | null; lifecycle: string | null }> }
  return s.threads.find(t => t.id === id) ?? null
}, id)

test.skipIf(!ready)('a thread is found by every name it had, agrees everywhere, and goes with access', async () => {
  const first = 'check the greenhouse sensors and tell me what drifted'
  const coined = 'Greenhouse Sensor Watcher', current = 'Greenhouse Sensor Reviewer'
  const role = 'Reads the greenhouse sensors each hour'
  const thread = await f.demo.kimaki.threads.create({ name: first })
  await thread.setName(coined)
  await meta(thread.id, { role_line: role, routine: true })
  // An unrelated side question: never a rename.
  await thread.send('Side question: what colour should the shed door be?')
  const p = await f.page('desktop', {}, { windows: true })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    expect((await stateOf(p, thread.id))?.name).toBe(coined)
    await thread.setName(current)
    await p.reload()
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    const wire = await stateOf(p, thread.id)
    expect(wire).toMatchObject({ name: current, original_title: first, role_line: role, lifecycle: 'routine' })

    const queries = ['greenhouse sensors and tell', 'SENSOR WATCHER', 'greenhouse', current]
    const sidebar = p.getByLabel('Search sessions')
    const row = p.locator(`.sidebar .channel-list [data-nav="${thread.id}"]`)
    const look = async () => {
      const out: Record<string, unknown> = {}
      for (const q of queries) {
        await sidebar.fill(q)
        await p.waitForTimeout(150)
        out[`sidebar:${q}`] = await row.count() ? [await row.locator('.channel-name').innerText(), await row.locator('.channel-role').innerText().catch(() => null), await row.getByRole('img', { name: 'Routine' }).count()] : null
      }
      await sidebar.fill('')
      await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
      const dir = p.getByLabel('Search thread names')
      const card = p.locator(`.panel-thread[data-thread="${thread.id}"]`)
      for (const q of queries) {
        await dir.fill(q)
        await p.waitForTimeout(150)
        out[`directory:${q}`] = await card.count() ? [await card.locator('.thread-open b').innerText(), await card.locator('.thread-role').innerText().catch(() => null), (await card.locator('.life').innerText().catch(() => '')).toLowerCase() || null] : null
      }
      await p.keyboard.press('Escape')
      await p.keyboard.press('Control+k')
      const box = p.locator('.switcher input')
      for (const q of queries) {
        await box.fill(q)
        await p.waitForTimeout(150)
        out[`switcher:${q}`] = (await p.locator('.switcher-label').allInnerTexts()).filter(t => t.includes('Greenhouse'))
      }
      await p.keyboard.press('Escape')
      await p.keyboard.press('Control+f')
      const field = p.locator('.search-page-field input')
      for (const q of queries) {
        await field.fill(q)
        await p.getByRole('tab', { name: 'Threads' }).click()
        await p.waitForTimeout(300)
        out[`search:${q}`] = (await p.locator('.search-body .search-place b').allInnerTexts()).filter(t => t.includes('Greenhouse'))
      }
      await p.keyboard.press('Escape')
      return out
    }
    const named = await look()
    console.log('measure', engine, 'named', JSON.stringify(named))
    for (const q of queries) {
      expect.soft(named[`sidebar:${q}`], q).toEqual([current, role, 1])
      expect.soft(named[`directory:${q}`], q).toEqual([current, role, 'routine'])
      expect.soft(named[`switcher:${q}`], q).toEqual([current])
      expect.soft(named[`search:${q}`], q).toEqual([current])
    }

    // Live while its agent works, as the directory says. The list keeps the mark: the routine that started it does not change.
    await thread.send('Reading the sensors now')
    await thread.sendTyping()
    await expect.poll(async () => (await stateOf(p, thread.id))?.lifecycle, { timeout: 8000 }).toBe('live')
    await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
    const card = p.locator(`.panel-thread[data-thread="${thread.id}"]`)
    await expect.poll(() => card.locator('.life').innerText().then(t => t.toLowerCase()).catch(() => null)).toBe('live')
    await p.keyboard.press('Escape')
    await sidebar.fill('greenhouse')
    expect.soft(await row.getByRole('img', { name: 'Routine' }).count()).toBe(1)
    await sidebar.fill('')

    // Messages are found through the first title as a scope too.
    await f.hub.search.flush()
    const scoped = async () => {
      await p.keyboard.press('Control+f')
      const field = p.locator('.search-page-field input')
      await field.fill(`shed in:"${first}"`)
      await p.waitForTimeout(600)
      const hits = await p.locator('.search-panel .result', { hasText: 'shed door' }).count()
      await p.keyboard.press('Escape')
      return hits
    }
    expect.soft(await scoped()).toBe(1)

    // Done once archived: the directory files it under Archived, and the hub agrees.
    await thread.setArchived(true)
    await expect.poll(async () => (await stateOf(p, thread.id))?.lifecycle, { timeout: 8000 }).toBe('done')
    await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
    await expect.poll(() => card.locator('.life').innerText().then(t => t.toLowerCase()).catch(() => null)).toBe('done')
    const section = await card.evaluate(el => el.closest('.thread-group')?.previousElementSibling?.textContent ?? '')
    expect.soft(section).toMatch(/^Archived/)
    await p.keyboard.press('Escape')
    console.log('measure', engine, 'lifecycle', JSON.stringify({ section }))

    // Access goes: every surface forgets it, under every name.
    hidden.add(thread.id)
    const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId }, { guildId: thread.guildId })
    await reply
    await p.waitForTimeout(400)
    const gone = await look()
    console.log('measure', engine, 'gone', JSON.stringify(gone))
    for (const [key, value] of Object.entries(gone)) expect.soft(Array.isArray(value) && !key.startsWith('sidebar') && !key.startsWith('directory') ? value.length : value, key).toEqual(Array.isArray(value) && !key.startsWith('sidebar') && !key.startsWith('directory') ? 0 : null)
    expect(await p.locator('.thread-peek-was').count()).toBe(0)
    expect.soft(await scoped()).toBe(0)
  } finally { hidden.clear(); await p.context().close() }
}, 90_000)
