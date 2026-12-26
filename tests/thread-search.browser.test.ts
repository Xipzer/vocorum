import { expect, test, vi } from 'vitest'
import { ready, startFold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

const first = 'Mica Orchard Ledger', middle = 'Mica Lantern Keeper', current = 'Mica Grove Planner'

test.skipIf(!ready)('two renames keep earlier titles searchable as one current destination after reload', async () => {
  const f = await startFold()
  try {
    const parent = f.demo.website
    const thread = await parent.threads.create({ name: first })
    await thread.setName(middle)
    await thread.send('Side question: what colour is the gate?')
    const note = await thread.send('Loam sample from the north bed')
    await thread.setName(current)
    const p = await f.page('desktop')
    await f.go(p, `#/c/${parent.id}`)
    await p.reload()
    const side = p.getByLabel('Search sessions')
    const row = p.locator(`.sidebar [data-nav="${thread.id}"]`)
    for (const q of ['orchard ledger', 'LANTERN keeper', 'Mica']) {
      await side.fill(q)
      expect.soft(await row.locator('.channel-name').allInnerTexts()).toEqual([current])
    }
    await side.fill('')
    await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
    await p.getByLabel('Search thread names').fill('orchard ledger')
    expect.soft(await p.locator(`.panel-thread[data-thread="${thread.id}"]`).count()).toBe(1)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+f')
    const field = p.locator('.search-page-field input')
    await field.fill(middle)
    await p.getByRole('tab', { name: 'Threads' }).click()
    expect.soft(await p.locator('.search-body .search-place b').allTextContents()).toEqual([current])
    await field.fill('Loam in:orchard')
    const suggestion = p.locator('.search-suggest .search-place', { hasText: current })
    expect.soft(await suggestion.count()).toBe(1)
    if (await suggestion.count()) {
      await suggestion.click()
      await p.locator('.search-panel .result', { hasText: 'north bed' }).waitFor()
    }
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+k')
    const box = p.locator('.switcher input')
    await box.fill(first)
    expect(await p.locator('.switcher-label').allInnerTexts()).toEqual([current])
    await box.press('Enter')
    await p.locator(`#m-${note.id}`).waitFor()
    expect(await p.locator('.chat-title').first().getAttribute('title')).toBe(`was: ${first}`)
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready)('an older search response shows the new title, and a newer query owns the results', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const thread = await f.demo.website.threads.create({ name: first })
    await thread.send('Loam sample')
    await f.demo.website.send('Potting compost')
    const p = await f.page('desktop')
    let fetched = false
    await p.route('**/client/search?*', async route => {
      const query = new URL(route.request().url()).searchParams.get('q')
      if (query !== 'Loam') return route.continue()
      const response = await route.fetch()
      fetched = true
      await held
      await route.fulfill({ response })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+f')
    const field = p.locator('.search-page-field input')
    await field.fill('Loam')
    await expect.poll(() => fetched).toBe(true)
    await thread.setName(middle)
    await p.getByLabel('Search sessions').fill('lantern')
    await p.locator(`.sidebar [data-nav="${thread.id}"]`).waitFor()
    release()
    const label = p.locator('.result-where b:not(.outlines *)')
    await label.waitFor()
    expect.soft(await label.innerText()).toBe(middle)
    await thread.setName(current)
    await expect.poll(() => label.innerText()).toBe(current)
    await field.fill('compost')
    // What the last words found stays until the next is here, then none of it.
    await p.locator('.search-panel .result', { hasText: 'Potting' }).waitFor()
    expect(await label.allInnerTexts()).toEqual(['website'])
  } finally { release(); await f.stop() }
}, 40_000)

test.skipIf(!ready)('a withdrawn keyboard choice never opens the thread that replaced it', async () => {
  const f = await startFold()
  try {
    const parent = f.demo.website
    await parent.threads.create({ name: 'Grove inspection' })
    const picked = await parent.threads.create({ name: 'Mica Grove' })
    await parent.threads.create({ name: 'Seagrove' })
    const p = await f.page('desktop')
    await f.go(p, `#/c/${parent.id}`)
    await p.keyboard.press('Control+k')
    const box = p.locator('.switcher input')
    await box.fill('grove')
    await box.press('ArrowDown')
    expect(await p.locator('.switcher-item.picked .switcher-label').innerText()).toBe('Mica Grove')
    await picked.delete()
    await p.locator('.switcher-label', { hasText: 'Mica Grove' }).waitFor({ state: 'detached' })
    await box.press('Enter')
    expect(new URL(p.url()).hash).toBe(`#/c/${parent.id}`)
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!ready)('a revoked destination leaves the picker immediately and its directed search leaves Recent', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const thread = await f.demo.website.threads.create({ name: first })
    await thread.setName(current)
    await thread.send('Loam sample')
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('gardening')
    await field.press('Enter')
    await field.fill(`Loam in:"${first}"`)
    await p.locator('.search-panel .result', { hasText: 'sample' }).waitFor()
    await field.press('Enter')
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+k')
    await p.locator('.switcher input').fill(current)
    const option = p.locator('.switcher-item', { hasText: current })
    await option.waitFor()
    // Withdraw just this thread from the disposable viewer's access snapshot.
    const view = f.hub.access.view.bind(f.hub.access)
    vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
      const before = await view(user)
      if (user !== f.owner) return before
      const channels = new Map(before.channels), listed = new Map(before.listed)
      channels.delete(thread.id)
      listed.delete(thread.id)
      return { ...before, channels, listed }
    })
    let waiting = false
    await p.route('**/client/state*', async route => {
      const response = await wholeState(route)
      waiting = true
      await held
      await route.fulfill({ response })
    }, { times: 1 })
    f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId }, { guildId: thread.guildId })
    await expect.poll(() => waiting).toBe(true)
    expect.soft(await option.count()).toBe(0)
    const refreshed = p.waitForResponse(r => r.url().includes('/client/state'))
    release()
    await refreshed
    await option.waitFor({ state: 'detached' })
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+Shift+F')
    await field.waitFor()
    expect(await p.locator('.search-recent-text > span').allTextContents()).toEqual(['gardening'])
  } finally { release(); vi.restoreAllMocks(); await f.stop() }
}, 40_000)
