// A pick in Search's Members filters by author (from:). A bot shared by several machines is one author,
// so it is one row under its own name, not a row per machine that would search every machine's
// messages under one machine's name; a bot on one machine keeps that machine's name (channel-tabs).
// Synthetic presence on a test hub; the phone opened as the iPhone app, Discord Dark, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

type Named = { username: string; global_name?: string | null }
const shown = (u: Named) => u.global_name ?? u.username
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' })

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('Line of the deploy')
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)("a phone: a bot on two machines is one row in Search's Members, and its pick searches that bot", async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    // WebKit gets the hub's live events through the paired socket (paired-events.ts).
    if (engine === 'webkit') await pairedEvents(f, p)
    // The hub lists people as they came; here the last name is first.
    await rewriteState(p, (state) => ({ ...state, users: [...state.users].sort((a: Named, b: Named) => byName(shown(b), shown(a))) }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    const bot = await p.evaluate(() => fetch('/client/state').then((r) => r.json()).then((s: { users: Array<{ id: string; username: string; bot?: boolean; global_name?: string | null }> }) => s.users.find((u) => u.bot && u.username.toLowerCase() === 'kimaki')!))
    const machines = [{ machine: 'workstation', online: true, activity: null }, { machine: 'laptop', online: true, activity: null }]
    f.hub.events.send('PRESENCE_UPDATE', { user_id: bot.id, status: 'online', machines })
    await p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap()
    // Search opens on Recent, as Discord's: Members is picked.
    await p.locator('.search-panel .search-tab', { hasText: 'Members' }).first().tap()
    await p.locator('.search-panel .search-head', { hasText: /^Online — \d+$/ }).waitFor()
    const rows = () => p.locator('.search-panel .member-card .member .member-line > b').filter({ visible: true }).allInnerTexts()
    const name = bot.global_name ?? bot.username
    await expect.poll(rows).toContain(name)
    const listed = await rows()
    expect(listed.filter((n) => /workstation|laptop/i.test(n))).toEqual([])
    expect(listed.filter((n) => n === name)).toHaveLength(1)
    // Those who are here by the names they are shown with, as in the list of a chat's members.
    expect(listed.length).toBeGreaterThan(1)
    const here = await p.locator('.search-panel .member-card').filter({ visible: true }).first().locator('.member .member-line > b').allInnerTexts()
    expect(here).toEqual([...here].sort(byName))
    await p.locator('.search-panel .member-card .member', { hasText: name }).first().tap()
    expect(await p.locator('.search-panel input').first().inputValue()).toBe(`from:${bot.username} `)
  } finally { await p.context().close() }
}, 60_000)
