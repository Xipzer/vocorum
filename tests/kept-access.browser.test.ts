// Lists that are there at once because the device or the app kept them (last-read.ts, known.ts), met by a change of what he
// may see and a late answer: a chat that was taken from him is in none of them once the hub's state says so, however long
// the list's own answer takes.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, type ThreadChannel } from 'discord.js'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
const hidden = new Set<string>(), wordless = new Set<string>()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const view = f.hub.access.view.bind(f.hub.access)
  vi.spyOn(f.hub.access, 'view').mockImplementation(async (user) => {
    const before = await view(user)
    if (user !== f.owner || !(hidden.size + wordless.size)) return before
    const channels = new Map(before.channels), listed = new Map(before.listed)
    for (const id of hidden) { channels.delete(id); listed.delete(id) }
    for (const id of wordless) for (const of of [channels, listed]) of.set(id, PermissionFlagsBits.ViewChannel)
    return { ...before, channels, listed }
  })
}, 60_000)
afterEach(() => { hidden.clear(); wordless.clear() })
afterAll(async () => { vi.restoreAllMocks(); await f?.stop() })

let n = 0
/** A thread that asks him something, and mentions him with it. */
async function asking(words: string) {
  const thread = await f.demo.website.threads.create({ name: `Closed door ${++n}` }) as ThreadChannel
  await thread.send({ content: `<@${f.owner}> ${words}`, components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`k${n}`).setLabel('Go on').setStyle(ButtonStyle.Success))] })
  await f.hub.events.flush()
  await f.hub.search.flush()
  await vi.waitFor(() => expect(f.hub.sessions.summaryOf(thread.id)?.state).toBe('waiting'), 10_000)
  return thread
}
/** He may no longer read it, and the hub says so. */
async function taken(p: Page, id: string) {
  hidden.add(id)
  const guildId = f.demo.website.guildId
  const state = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
  f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
  await (await state).finished()
}
async function hold(p: Page, url: RegExp) {
  const open: Array<() => void> = []
  let holding = true
  await p.route(url, async (r) => {
    if (holding) await new Promise<void>((done) => open.push(done))
    await r.fallback().catch(() => {})
  })
  return { asked: () => open.length, release: () => { holding = false; for (const go of open.splice(0)) go() } }
}
/** Access is checked once more, for something else, and the hub is slow to say. */
async function checking(p: Page, seen: () => Promise<void>) {
  const state = await hold(p, /\/client\/state/)
  try {
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId }, { guildId: f.demo.website.guildId })
    await expect.poll(state.asked).toBeGreaterThan(0)
    await p.waitForTimeout(300)
    await seen()
  } finally { state.release() }
}
const text = (p: Page) => p.locator('body').innerText()

for (const size of ['desktop', 'phone'] as const) {
  const phone = size === 'phone'
  const start = async (p: Page) => {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (phone) await p.locator('.chat-header .menu').first().tap()
  }

  test.skipIf(!behaviour)(`${size}: Agents names no chat that was taken from him, while its answer is on its way`, async () => {
    const thread = await asking(`may I open the closed door on a ${size}?`)
    const p = await f.page(size)
    let held: Awaited<ReturnType<typeof hold>> | undefined
    try {
      await start(p)
      // Kept as the app is put away; the next start begins with it.
      await openDashboardTab(p, 'Waiting', phone)
      await p.locator('.agents-panel').getByText(thread.name).first().waitFor()
      await p.reload()
      await start(p)
      await openDashboardTab(p, 'Waiting', phone)
      await p.locator('.agents-panel').getByText(thread.name).first().waitFor()
      held = await hold(p, /\/client\/overview/)
      await taken(p, thread.id)
      await expect.poll(() => held!.asked()).toBeGreaterThan(0)
      await p.waitForTimeout(500)
      expect(await text(p)).not.toContain(thread.name)
      expect(await text(p)).not.toContain(`open the closed door on a ${size}`)
      await checking(p, async () => {
        expect(await text(p)).not.toContain(thread.name)
        expect(await text(p)).not.toContain(`open the closed door on a ${size}`)
      })
      held.release()
      await p.waitForTimeout(500)
      expect(await text(p)).not.toContain(thread.name)
    } finally { held?.release(); await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: Agents opened after a start names no chat that was taken while the app was closed`, async () => {
    const thread = await asking(`may I paint the closed door on a ${size}?`)
    const p = await f.page(size)
    let held: Awaited<ReturnType<typeof hold>> | undefined
    try {
      await start(p)
      await openDashboardTab(p, 'Waiting', phone)
      await p.locator('.agents-panel').getByText(thread.name).first().waitFor()
      hidden.add(thread.id)
      held = await hold(p, /\/client\/overview/)
      const state = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
      await p.reload()
      await (await state).finished()
      await start(p)
      await openDashboardTab(p, 'Waiting', phone)
      await p.locator('.agents-panel').waitFor()
      await p.waitForTimeout(500)
      expect(await text(p)).not.toContain(thread.name)
      expect(await text(p)).not.toContain(`paint the closed door on a ${size}`)
    } finally { held?.release(); await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a chat whose messages he may no longer read keeps no words of them in Agents`, async () => {
    const thread = await asking(`may I air the closed door on a ${size}?`)
    const p = await f.page(size)
    let held: Awaited<ReturnType<typeof hold>> | undefined
    try {
      const hub = await hubGap(f, p)
      await start(p)
      await openDashboardTab(p, 'Waiting', phone)
      await p.locator('.agents-panel').getByText(`air the closed door on a ${size}`).first().waitFor()
      await hub.away()
      await p.locator('.offline-notice').first().waitFor({ state: 'attached' })
      wordless.add(thread.id)
      held = await hold(p, /\/client\/(inbox|overview)/)
      await hub.back()
      await p.locator('.offline-notice').first().waitFor({ state: 'detached' })
      await p.waitForTimeout(1200)
      expect(await p.locator('.agents-panel').innerText()).not.toContain(`air the closed door on a ${size}`)
    } finally { held?.release(); await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: the Inbox shows no mention from a chat taken while the hub was away`, async () => {
    const thread = await asking(`shall I lock the closed door on a ${size}?`)
    const p = await f.page(size)
    let held: Awaited<ReturnType<typeof hold>> | undefined
    try {
      const hub = await hubGap(f, p)
      await start(p)
      await p.locator('.user-panel .inbox-button').click()
      if (!phone) await p.getByRole('tab', { name: /^Mentions/ }).click()
      await p.getByText(`lock the closed door on a ${size}`).first().waitFor()
      await hub.away()
      await p.locator('.offline-notice').first().waitFor({ state: 'attached' })
      hidden.add(thread.id)
      held = await hold(p, /\/client\/(inbox|overview)/)
      await hub.back()
      await p.locator('.offline-notice').first().waitFor({ state: 'detached' })
      await p.waitForTimeout(1200)
      expect(await text(p)).not.toContain(`lock the closed door on a ${size}`)
      await checking(p, async () => expect(await text(p)).not.toContain(`lock the closed door on a ${size}`))
    } finally { held?.release(); await p.context().close() }
  }, 60_000)

  for (const right of ['the chat', 'its history'] as const) test.skipIf(!behaviour)(`${size}: Bookmarks and Reminders say nothing of a message once ${right} was taken, while their answers are on their way`, async () => {
    const thread = await asking(`what did he save, with ${right} to go, on a ${size}?`), words = `what did he save, with ${right} to go, on a ${size}`
    const message = (await thread.messages.fetch()).first()!
    const p = await f.page(size)
    let held: Awaited<ReturnType<typeof hold>> | undefined
    try {
      await start(p)
      const made = await p.evaluate(async ([c, m]) => {
        const kept = await fetch(`/client/bookmarks/${c}/${m}`, { method: 'PUT' })
        const set = await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'reminder', channel_id: c, message_id: m, at: Date.now() + 3_600_000 }) })
        return [kept.ok, set.ok]
      }, [thread.id, message.id] as const)
      expect(made).toEqual([true, true])
      await p.locator('.user-panel .inbox-button').click()
      const list = async (name: 'Bookmarks' | 'Reminders') => {
        if (!phone) return p.getByRole('tab', { name: new RegExp(`^${name}`) }).click()
        const back = p.locator('.inbox-panel .panel-back')
        if (!await p.locator('.inbox-panel').getByRole('button', { name, exact: true }).count()) await back.tap()
        await p.locator('.inbox-panel').getByRole('button', { name, exact: true }).tap()
      }
      const saved = p.locator('.inbox-panel').getByText(words)
      for (const name of ['Reminders', 'Bookmarks'] as const) { await list(name); await saved.first().waitFor() }
      held = await hold(p, /\/client\/(bookmarks|schedules)/)
      const state = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
      if (right === 'the chat') hidden.add(thread.id)
      else wordless.add(thread.id)
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId }, { guildId: f.demo.website.guildId })
      await (await state).finished()
      await expect.poll(() => held!.asked()).toBeGreaterThan(0)
      await p.waitForTimeout(500)
      expect.soft(await saved.count(), 'Bookmarks').toBe(0)
      await list('Reminders')
      await p.waitForTimeout(500)
      expect.soft(await saved.count(), 'Reminders').toBe(0)
      held.release()
      await p.waitForTimeout(500)
      expect.soft(await saved.count(), 'answered').toBe(0)
      // With the right back they are his again.
      hidden.clear(); wordless.clear()
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId }, { guildId: f.demo.website.guildId })
      await saved.first().waitFor()
      await list('Bookmarks')
      await saved.first().waitFor()
    } finally { held?.release(); await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a reminder says nothing of a message in a chat that was taken while he was in it`, async () => {
    const thread = await asking(`what did I read as it closed on a ${size}?`), words = `what did I read as it closed on a ${size}`
    const message = (await thread.messages.fetch()).first()!
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${thread.id}`)
      await p.locator('.app > .chat .message').getByText(words).waitFor()
      expect(await p.evaluate(async ([c, m]) => (await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'reminder', channel_id: c, message_id: m, at: Date.now() + 3_600_000 }) })).ok, [thread.id, message.id] as const)).toBe(true)
      await taken(p, thread.id)
      await expect.poll(() => p.locator('.app > .chat .message').getByText(words).count()).toBe(0)
      // It closed to the channel it was in, which slides in on a phone.
      await p.waitForTimeout(1000)
      if (phone) await p.locator('.chat-header .menu').first().tap()
      await p.locator('.user-panel .inbox-button').click()
      if (phone) await p.locator('.inbox-panel').getByRole('button', { name: 'Reminders', exact: true }).tap()
      else await p.getByRole('tab', { name: /^Reminders/ }).click()
      await p.waitForTimeout(1500)
      expect(await p.locator('.inbox-panel').getByText(words).count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

  for (const heard of ['at once', 'after a lost connection'] as const) test.skipIf(!behaviour)(`${size}: what he had read in a chat goes as he leaves it once he may no longer read back, heard of ${heard}, and his draft stays`, async () => {
    const thread = await asking(`what was said on a ${size} ${heard}?`), guildId = f.demo.website.guildId
    const said = () => p.locator('.app > .chat .message').getByText(`what was said on a ${size} ${heard}`)
    const to = async (id: string) => { await p.evaluate((h) => { location.hash = h }, `#/c/${id}`); await p.waitForTimeout(800) }
    const told = async () => {
      const state = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
      await (await state).finished()
    }
    const p = await f.page(size)
    try {
      const hub = await hubGap(f, p)
      await f.go(p, `#/c/${thread.id}`)
      await said().waitFor()
      await p.locator('.app > .chat textarea').first().fill('A draft of mine')
      if (heard === 'at once') { wordless.add(thread.id); await told() }
      else {
        await hub.away()
        await p.locator('.offline-notice').first().waitFor({ state: 'attached' })
        wordless.add(thread.id)
        await hub.back()
        await p.locator('.offline-notice').first().waitFor({ state: 'detached' })
      }
      await p.locator('.app > .chat textarea').waitFor({ state: 'detached' })
      expect(await said().count()).toBe(1)
      await to(f.demo.kimaki.id)
      await thread.send('Said while he was elsewhere')
      await f.hub.events.flush()
      // Here before he opens the chat: later it would be said to him live, and may show.
      await p.waitForTimeout(600)
      await to(thread.id)
      expect(await said().count()).toBe(0)
      expect(await text(p)).not.toContain('Said while he was elsewhere')
      // Nor from what the device kept of it.
      await p.reload()
      await p.locator('.app > .chat .chat-header').waitFor()
      await p.waitForTimeout(1200)
      expect(await said().count()).toBe(0)
      await to(f.demo.kimaki.id)
      wordless.clear()
      await told()
      await to(thread.id)
      await said().waitFor()
      await p.locator('.app > .chat .message').getByText('Said while he was elsewhere').waitFor()
      expect(await p.locator('.app > .chat textarea').first().inputValue()).toBe('A draft of mine')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: the app opened on a chat whose history was taken while it was closed shows nothing the device kept of it`, async () => {
    const thread = await asking(`what the closed app kept on a ${size}?`)
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${thread.id}`)
      const said = p.locator('.app > .chat .message').getByText(`what the closed app kept on a ${size}`)
      await said.waitFor()
      await p.waitForTimeout(2500)
      wordless.add(thread.id)
      await p.reload()
      await p.locator('.app > .chat .chat-header').waitFor()
      const seen: number[] = []
      for (let i = 0; i < 25; i++) { seen.push(await said.count()); await p.waitForTimeout(100) }
      expect(seen).toEqual(seen.map(() => 0))
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a chat the hub refuses to read, with no word that access changed, is asked about, and what the device kept of it goes`, async () => {
    const thread = await asking(`what nobody told on a ${size}?`)
    const p = await f.page(size)
    const said = p.locator('.app > .chat .message').getByText(`what nobody told on a ${size}`)
    const to = async (id: string) => { await p.evaluate((h) => { location.hash = h }, `#/c/${id}`); await p.waitForTimeout(800) }
    try {
      await f.go(p, `#/c/${thread.id}`)
      await said.waitFor()
      await p.waitForTimeout(2500)
      // The app starts anew elsewhere: only the device holds what was said.
      await to(f.demo.kimaki.id)
      await p.reload()
      await p.locator('.app > .chat .message').first().waitFor()
      await p.waitForTimeout(1500)
      wordless.add(thread.id)
      let states = 0, refused = 0
      p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/state') states++ })
      p.on('response', (r) => { if (r.url().includes(`/channels/${thread.id}/messages`) && r.status() === 403) refused++ })
      await to(thread.id)
      await p.locator('.app > .chat textarea').waitFor({ state: 'detached' })
      expect(refused).toBeGreaterThan(0)
      await p.waitForTimeout(3000)
      expect(await said.count()).toBe(0)
      await p.locator('.app > .chat').getByText("Couldn't load the messages.").waitFor()
      await to(f.demo.kimaki.id)
      await to(thread.id)
      expect(await said.count()).toBe(0)
      expect(states).toBeLessThanOrEqual(2)
      // Given back, and heard of: it is read again by itself.
      wordless.clear()
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId }, { guildId: f.demo.website.guildId })
      await said.waitFor()
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a chat the hub refuses to read and no longer lists, with no word of it, leaves the screen`, async () => {
    const thread = await asking(`what left unsaid on a ${size}?`)
    const p = await f.page(size)
    const said = p.locator('.app .message').getByText(`what left unsaid on a ${size}`)
    const to = async (id: string) => { await p.evaluate((h) => { location.hash = h }, `#/c/${id}`); await p.waitForTimeout(800) }
    try {
      await f.go(p, `#/c/${thread.id}`)
      await said.waitFor()
      await p.waitForTimeout(2500)
      await to(f.demo.kimaki.id)
      await p.reload()
      await p.locator('.app > .chat .message').first().waitFor()
      await p.waitForTimeout(1500)
      hidden.add(thread.id)
      let states = 0
      p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/state') states++ })
      await to(thread.id)
      await p.waitForTimeout(3000)
      expect(await said.count()).toBe(0)
      expect(await p.locator('.app > .chat textarea').count()).toBe(0)
      await p.getByRole('button', { name: 'Try again' }).waitFor()
      expect(states).toBe(1)
      // Back, and heard of: "Try again" opens it with what was said.
      hidden.clear()
      await p.getByRole('button', { name: 'Try again' }).click()
      await said.waitFor()
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a chat he is known to have no history of is opened without reading the state for it`, async () => {
    const thread = await asking(`what was always shut on a ${size}?`)
    wordless.add(thread.id)
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.app > .chat .message').first().waitFor()
      await p.waitForTimeout(2000)
      let states = 0
      p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/state') states++ })
      await p.evaluate((h) => { location.hash = h }, `#/c/${thread.id}`)
      await p.locator('.app > .chat').getByText("Couldn't load the messages.").waitFor()
      await p.waitForTimeout(1500)
      expect(states).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a chat refused in passing keeps what the device kept of it`, async () => {
    const thread = await asking(`what a slip refused on a ${size}?`)
    const p = await f.page(size)
    const said = p.locator('.app > .chat .message').getByText(`what a slip refused on a ${size}`)
    try {
      await f.go(p, `#/c/${thread.id}`)
      await said.waitFor()
      await p.waitForTimeout(2500)
      await p.evaluate((h) => { location.hash = h }, `#/c/${f.demo.kimaki.id}`)
      await p.waitForTimeout(800)
      await p.reload()
      await p.locator('.app > .chat .message').first().waitFor()
      await p.waitForTimeout(1500)
      let refused = 0, states = 0
      await p.route(`**/channels/${thread.id}/messages*`, (r) => { refused++; return r.fulfill({ status: 403, json: { error: 'Not now' } }) })
      p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/state') states++ })
      await p.evaluate((h) => { location.hash = h }, `#/c/${thread.id}`)
      await said.waitFor()
      await p.waitForTimeout(3500)
      expect(refused).toBeGreaterThan(0)
      expect(states).toBe(1)
      expect(await said.count()).toBe(1)
      expect(await p.locator('.app > .chat textarea').count()).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: pins and links that arrive after the chat was taken are not shown, and not kept`, async () => {
    const thread = await asking('is this the closed door?')
    await (await thread.send('Behind it: https://example.com/behind')).pin()
    await f.hub.search.flush()
    const p = await f.page(size)
    const held = await hold(p, /\/pins|\/client\/search/)
    try {
      await start(p)
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, thread.id)
      const head = p.locator('.app > .chat .chat-header')
      if (phone) {
        await head.locator('.chat-title').tap()
        await p.locator('.channel-panel').getByRole('tab', { name: 'Links' }).tap()
      } else await head.getByRole('button', { name: 'Pinned Messages' }).click()
      await expect.poll(() => held.asked()).toBeGreaterThan(0)
      await taken(p, thread.id)
      held.release()
      await p.waitForTimeout(800)
      expect(await p.locator('.pin, .find-row').count()).toBe(0)
      expect(await text(p)).not.toContain('example.com/behind')
    } finally { held.release(); await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('desktop: a card in Unreads shows no words that arrive after its chat was taken', async () => {
  const thread = await asking('is anything unread behind it?')
  const p = await f.page('desktop')
  const held = await hold(p, new RegExp(`/channels/${thread.id}/messages`))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.user-panel .inbox-button').click()
    await p.getByRole('tab', { name: /^Unreads/ }).click()
    await expect.poll(() => held.asked()).toBeGreaterThan(0)
    await taken(p, thread.id)
    held.release()
    await p.waitForTimeout(800)
    expect(await text(p)).not.toContain('anything unread behind it')
    expect(await text(p)).not.toContain(thread.name)
  } finally { held.release(); await p.context().close() }
}, 60_000)
