// One fact, one answer: what an agent does stands in many places of one page, and they say the same of it at the same
// moment, in the same words. Whoever adds a place that shows it adds it here. The words are those of state-words.ts.
import type { Locator, Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { SessionSummary } from '../src/sessions.ts'
import { behaviour, ready, startFold, type Fold, type Size } from './fold-kit.ts'
import { pairedDevice, rewriteState, waitFor } from './helpers.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

let f: Fold, home: ThreadChannel
/** What each does, and what every place calls it. */
const KINDS = {
  form: ['Left a form', 'Needs you'],
  ask: ['Asks while it works', 'Needs you'],
  retry: ['Tries again by itself', 'Waiting to retry'],
  back: ['Works in the background', 'In the background'],
  work: ['At work', 'Working'],
} as const
type Kind = keyof typeof KINDS
const kinds = Object.keys(KINDS) as Kind[], WORDS = Object.fromEntries(kinds.map((k) => [k, KINDS[k][1]]))
const at = {} as Record<Kind, ThreadChannel>
const FOOT = '-# *kimaki ⋅ main ⋅ 2m 10s ⋅ 31%*'
const feed = () => f.hub.sessions.activity as unknown as { hello: (machine: string) => string; report: (machine: string, told: object) => void; limits: { quiet: number; gone: number } }
/** What its computer tells the hub of them, as it does again after a restart of either. */
const report = () => {
  feed().limits.quiet = feed().limits.gone = 3_600_000
  const startedAt = Date.now() - 134_000, no = { running: false, workers: false, waiting: false }
  feed().report(f.hub.sessions.summaryOf(home.id)!.machine!, { epoch: feed().hello(f.hub.sessions.summaryOf(home.id)!.machine!), seq: 1, threads: [
    { ...no, id: at.ask.id, running: true, waiting: true, startedAt }, { ...no, id: at.work.id, running: true, startedAt }, { ...no, id: at.back.id, background: 2 },
    ...[home, at.form, at.retry].map(({ id }) => ({ ...no, id })),
  ] })
}
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  const { kimaki } = f.demo
  for (const kind of kinds) {
    at[kind] = await kimaki.threads.create({ name: KINDS[kind][0] }) as ThreadChannel
    await at[kind].send(`Begun.\n${FOOT}`)
  }
  home = await kimaki.threads.create({ name: 'Home' }) as ThreadChannel
  await home.send(`With ${kinds.map((k) => `<#${at[k].id}>`).join(' ')}.\n${FOOT}`)
  await waitFor(() => kinds.every((k) => f.hub.sessions.summaryOf(at[k].id)?.machine))
  report()
}, 120_000)
afterAll(async () => { await f?.stop() })

async function open(size: Size, id: string) {
  const p = await f.page(size, {}, size === 'desktop' ? {} : { touch: true })
  await p.route('**/client/overview*', async (route) => {
    const response = await route.fetch(), body = await response.json() as { sessions: SessionSummary[] }
    const as: Record<string, Partial<SessionSummary>> = { [at.ask.id]: { state: 'waiting', ask: { text: 'Which lamp first?' } as never }, [at.retry.id]: { state: 'failed', retrying: true, error: 'No room' } }
    await route.fulfill({ response, json: { ...body, sessions: body.sessions.map((s) => ({ ...s, ...as[s.id] })) } })
  })
  await rewriteState(p, (s) => ({ ...s, forms: [{ thread_id: at.form.id, id: 'q', title: 'Seven questions', machine: 'workstation', v: 1, asks: 7, owed: 7, at: new Date(Date.now() - 60_000).toISOString() }] as never }))
  await f.go(p, `#/c/${id}`)
  await p.reload()
  await p.locator('.app > .chat .message').first().waitFor()
  return p
}
/** One place, for each of them: what it says, without what else stands beside it there. */
const places = async (read: (kind: Kind) => Promise<string | null>) => Object.fromEntries(await Promise.all(kinds.map(async (k) => [k, await read(k)] as const)))
/** The same of a list that draws the first four of them. */
const four = async (rows: (kind: Kind) => Locator, read: (row: Locator) => Promise<string | null>) => {
  const said = await places(async (k) => (await rows(k).count() ? first(await read(rows(k))) : null)), drawn = kinds.filter((k) => said[k] !== null)
  expect(drawn).toHaveLength(4)
  return Object.fromEntries(kinds.map((k) => [k, said[k] ?? WORDS[k]]))
}
const first = (text: string | null | undefined) => text?.split(/[,\n]| for /)[0]?.replace(/^./, (c) => c.toUpperCase()) ?? null
const row = (p: Page, kind: Kind) => p.locator(`.sidebar .channel[data-nav="${at[kind].id}"]`)

test.skipIf(!behaviour)('a computer: the list, its cards, the threads, the linked ones and the switcher say the same of an agent', async () => {
  const p = await open('desktop', home.id)
  try {
    await expect.poll(() => places(async (k) => first(await row(p, k).getAttribute('aria-description'))), { message: 'rows of the list' }).toEqual(WORDS)
    const cards: Record<string, string | null> = {}
    for (const k of kinds) {
      await row(p, k).hover()
      const card = p.locator('.thread-peek', { hasText: KINDS[k][0] })
      await card.waitFor()
      cards[k] = await card.locator('.thread-peek-chip').innerText()
    }
    expect(cards, 'the card beside a row').toEqual(WORDS)
    await p.mouse.move(900, 400)
    await p.locator('.link-chip').hover()
    await p.locator('.linked-peek').waitFor()
    expect(await four((k) => p.locator(`.linked-peek [data-opens="${at[k].id}"]`), (r) => r.locator('.st').getAttribute('aria-label', { timeout: 1000 }).catch(() => 'no mark')), 'the pop-up of linked sessions').toEqual(WORDS)
    await p.mouse.move(900, 400)
    await p.keyboard.press('Control+k')
    await p.locator('.switcher-item').first().waitFor()
    expect(await places((k) => p.locator('.switcher-item', { hasText: KINDS[k][0] }).locator('.st').getAttribute('aria-label')), 'the switcher').toEqual(WORDS)
    expect(await p.locator('.switcher-item', { hasText: KINDS.form[0] }).locator('.switcher-why').innerText()).toBe('Seven questions')
    await p.keyboard.press('Escape')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header button[aria-label="Threads"]').click()
    await p.locator('.panel-thread').first().waitFor()
    expect(await places(async (k) => first(await p.locator(`.panel-thread[data-thread="${at[k].id}"] .thread-open`).getAttribute('aria-description'))), 'Threads').toEqual(WORDS)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('the list shows one that waits with a form where only those that need him are shown', async () => {
  const p = await open('desktop', home.id)
  try {
    await row(p, 'form').waitFor()
    await p.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('thread-filter:')) localStorage.removeItem(key) })
    await p.getByRole('button', { name: /filter/i }).first().click()
    const only = p.getByRole('menuitemcheckbox').or(p.getByRole('checkbox'))
    for (const name of ['Working', 'Failed', 'Unread', 'Quiet']) await only.filter({ hasText: name }).first().click()
    await expect.poll(() => p.locator('.sidebar .tree .channel[data-thread-row][data-nav]:not(.active)').evaluateAll((all) => all.map((el) => el.getAttribute('data-nav')))).toEqual(expect.arrayContaining([at.form.id, at.ask.id]))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: the agent\'s own page and the linked sessions say the same as its row', async () => {
  const p = await open('phone', home.id)
  try {
    const own: Record<string, string | null> = {}
    for (const k of kinds) {
      await f.go(p, `#/c/${at[k].id}`)
      await p.locator('.chat-header .chat-title', { hasText: KINDS[k][0] }).tap()
      await p.locator('.agent-now').waitFor()
      own[k] = first(await p.locator('.agent-now b').innerText())
    }
    expect(own, 'its own page').toEqual(WORDS)
    await f.go(p, `#/c/${home.id}`)
    await p.locator('.chat-header .chat-title', { hasText: 'Home' }).tap()
    await p.locator('.agent-row').first().waitFor()
    await expect.poll(() => four((k) => p.locator('.agent-row', { hasText: KINDS[k][0] }), (r) => r.locator('.agent-value').innerText()), { message: 'whom it works with' }).toEqual(WORDS)
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-item', { hasText: 'Linked sessions' }).tap()
    await p.locator('.link-item').first().waitFor()
    // Its heading, and the line under the name where the heading says less.
    const under = await p.locator('.links-body').evaluate((body) => { let head = ''; const out: Record<string, string> = {}; for (const el of body.querySelectorAll('.panel-section, .link-item')) { if (el.matches('.panel-section')) head = el.firstChild!.textContent!.trim(); else out[el.querySelector('b')!.textContent!] = head } return out })
    expect(under).toEqual({ [KINDS.form[0]]: 'Needs you', [KINDS.ask[0]]: 'Needs you', [KINDS.retry[0]]: 'Needs you', [KINDS.back[0]]: 'In the background', [KINDS.work[0]]: 'Working' })
    expect(await p.locator('.link-item', { has: p.locator('.link-title', { hasText: KINDS.form[0] }) }).locator('.link-status').innerText()).toMatch(/^Waiting on you for .*: Seven questions$/)
    // The member list, of an agent at work that no longer types, and of one that rests.
    for (const [k, note] of [['work', 1], ['form', 0]] as const) {
      await f.go(p, `#/c/${at[k].id}`)
      await p.locator('.chat-header .chat-title', { hasText: KINDS[k][0] }).tap()
      await p.getByRole('tab', { name: 'Members' }).tap()
      await p.locator('.member').first().waitFor()
      await expect.poll(() => p.locator('.member', { hasText: 'working here' }).count(), { message: `members of ${k}` }).toBe(note)
    }
  } finally { await p.context().close() }
}, 120_000)

/** Every name of its writer that the page draws, where it stands, but for the words of the messages themselves and a user name. */
const names = (p: Page, those: string[]) => p.evaluate((those) => {
  const out = new Set<string>(), walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement!, said = those.find((name) => walk.currentNode.textContent!.includes(name))
    if (!said || el.matches('.dm-start-user') || !el.checkVisibility() || el.closest('.content')?.closest('.message') && !el.closest('.mention')) continue
    const place = el.closest('.mention, .reply-preview, .system, .message-head, .notif, .cm-row, .member, .chat-header, .channel, .result, .notice') ?? el
    out.add(`${place.className.toString().split(' ')[0]}: ${said}`)
  }
  return [...out].sort()
}, those)

test.skipIf(!behaviour)('a person who takes another name has it everywhere at once, in what they wrote before as well', async () => {
  const owner = await pairedDevice(f.hub, 'names-desk'), guild = f.hub.options.config.guildId
  const { user } = await owner.json(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
  const dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: user.id } })).id as string
  const says = (channelId: string, content: string) => f.hub.twin.simulateUserMessage({ channelId, userId: user.id, content })
  const room = f.demo.kimaki.id, first = await says(room, 'The lamps are here.')
  await f.hub.twin.simulateUserMessage({ channelId: room, userId: f.owner, content: `Thanks <@${user.id}>.`, messageReference: { message_id: first.id } } as never)
  await says(room, `<@${f.owner}> where to?`)
  await says(dm, 'And the rope?')
  const p = await open('desktop', room)
  const was = 'robin', is = 'Robin of the Pier'
  try {
    const looks = async (name: string) => {
      const seen: string[] = []
      const look = async (what: string) => { await p.waitForTimeout(400); seen.push(...(await names(p, [is, was])).map((s) => `${what}: ${s}`)) }
      await f.go(p, `#/c/${room}`); await p.locator('.app > .chat .mention', { hasText: name }).waitFor(); await look('chat')
      await p.locator('.user-panel button[aria-label^="Inbox"], .title-bar button[aria-label^="Inbox"], button[aria-label^="Inbox"]').first().click(); await p.locator('.side-panel').waitFor(); await look('Inbox')
      await p.keyboard.press('Escape')
      await f.go(p, `#/c/${dm}`); await p.locator('.app > .chat .message', { hasText: 'And the rope?' }).waitFor(); await look('direct message')
      return seen
    }
    const before = await looks(was)
    // Told once; nothing of what the page holds is read again for it.
    f.hub.events.send('USER_UPDATE', { ...user, username: was, global_name: is })
    const after = await looks(is)
    expect(before.length).toBeGreaterThan(6)
    expect(after).toEqual(before.map((s) => s.replace(/: robin$/, `: ${is}`)))
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a computer that gets another colour has it in the chat that is open as well', async () => {
  const p = await open('desktop', home.id)
  try {
    const colour = () => p.locator('.app > .chat .message .author').first().evaluate((el) => getComputedStyle(el).color)
    const machine = f.hub.sessions.summaryOf(home.id)!.machine!, bot = await p.evaluate(() => 0).then(async () => Object.entries(await f.hub.mirror.machineBots()).find(([name]) => name === machine)?.[1])
    f.hub.events.send('MACHINE_BOTS_UPDATE', { machine, discord_user_id: bot?.discord_user_id ?? '1', name: bot?.name ?? 'Workstation', color: 0x22d3ee })
    await expect.poll(colour).toBe('rgb(34, 211, 238)')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a muted chat has news nowhere, and all of them have it as the mute runs out', async () => {
  const quiet = await f.demo.kimaki.threads.create({ name: 'Quiet corner' }) as ThreadChannel
  await quiet.send('Begun.')
  const p = await open('desktop', f.demo.kimaki.id)
  try {
    const row = p.locator(`.sidebar .channel[data-nav="${quiet.id}"]`)
    await row.click()
    await p.locator('.app > .chat .message', { hasText: 'Begun.' }).waitFor()
    await f.go(p, `#/c/${home.id}`)
    await p.evaluate(({ id, until }) => fetch(`/client/notifications/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ muted_until: until }) }).then((r) => { if (!r.ok) throw new Error(String(r.status)) }), { id: quiet.id, until: Date.now() + 14_000 })
    await quiet.send('Somebody there?')
    const seen = async () => {
      const said: Record<string, boolean> = { list: await row.evaluate((el) => el.classList.contains('unread')) }
      await p.keyboard.press('Control+k')
      said['switcher'] = await p.locator('.switcher-item', { hasText: 'Quiet corner' }).evaluate((el) => el.classList.contains('unread'))
      await p.keyboard.press('Escape')
      await p.locator('button[aria-label^="Inbox"]').first().click()
      await p.getByRole('tab', { name: /^Unreads/ }).click()
      await p.waitForTimeout(300)
      said['Unreads'] = await p.locator('.side-panel .unread-chat', { hasText: 'Quiet corner' }).count() > 0
      await p.keyboard.press('Escape')
      return said
    }
    await p.waitForTimeout(700)
    expect(await seen()).toEqual({ list: false, switcher: false, Unreads: false })
    await expect.poll(() => row.evaluate((el) => el.classList.contains('unread')), { timeout: 20_000 }).toBe(true)
    expect(await seen()).toEqual({ list: true, switcher: true, Unreads: true })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a phone: the button back to the lists counts what the app\'s own number counts, but for this chat', async () => {
  const p = await open('phone', home.id)
  try {
    const total = async () => Number(/^\((\d+)\)/.exec(await p.title())?.[1] ?? 0), back = async () => Number(await p.locator('.back-badge').innerText().catch(() => '0'))
    await expect.poll(total).toBeGreaterThan(2)
    expect(await back()).toBe(await total())
    // The one with a form waits for him: in it, that one is here and not elsewhere.
    await f.go(p, `#/c/${at.form.id}`)
    await expect.poll(async () => await total() - await back()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat\'s list of links has one that is posted while it is open', async () => {
  const p = await open('phone', at.work.id)
  try {
    await p.locator('.chat-header .chat-title', { hasText: KINDS.work[0] }).tap()
    await p.getByRole('tab', { name: 'Links' }).tap()
    await p.getByText('No links').or(p.locator('.side-panel .panel-body a')).first().waitFor()
    await at.work.send('The plan: https://example.com/harbour-plan')
    await p.locator('.side-panel', { hasText: 'example.com' }).waitFor({ timeout: 6_000 })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a tablet: after a restart of the hub a page that stayed open and a new one say the same, in every list', async () => {
  const tablet = { width: 1376, height: 1032 }, lists = async (p: Page) => {
    await expect.poll(() => places(async (k) => first(await row(p, k).getAttribute('aria-description'))), { message: 'rows of the list', timeout: 20_000 }).toEqual(WORDS)
    await f.go(p, `#/c/${at.work.id}`)
    await p.locator('.chat-header .chat-title', { hasText: KINDS.work[0] }).waitFor()
    expect(await p.locator('.app > .chat').getByText(/working/i).count(), 'the line over the box').toBeGreaterThan(0)
    await f.go(p, `#/c/${home.id}`)
    await p.locator('.chat-header .chat-title', { hasText: 'Home' }).waitFor()
    await p.keyboard.press('Control+k')
    await p.locator('.switcher-item').first().waitFor()
    expect(await places((k) => p.locator('.switcher-item', { hasText: KINDS[k][0] }).locator('.st').getAttribute('aria-label')), 'the switcher').toEqual(WORDS)
    await p.keyboard.press('Escape')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (!await p.getByRole('tab', { name: 'Threads' }).isVisible()) await p.locator('.chat-header .chat-title', { hasText: 'kimaki' }).tap()
    await p.getByRole('tab', { name: 'Threads' }).tap()
    await p.locator('.panel-thread').first().waitFor()
    expect(await places(async (k) => first(await p.locator(`.panel-thread[data-thread="${at[k].id}"] .thread-open`).getAttribute('aria-description'))), 'Threads').toEqual(WORDS)
  }
  const old = await open(tablet, home.id)
  try {
    await lists(old)
    const back = await f.restart()
    await back()
    await waitFor(() => kinds.every((k) => f.hub.sessions.summaryOf(at[k].id)?.machine))
    report()
    await lists(old)
    const fresh = await open(tablet, home.id)
    try { await lists(fresh) } finally { await fresh.context().close() }
  } finally { await old.context().close() }
}, 180_000)

test.skipIf(!behaviour)('an agent\'s model, its reasoning and how full its context is: the same in every place, after a switch, a compaction and a restart', async () => {
  await kimakiModel(f.demo)
  const { work } = at, says = async (...lines: string[]) => { for (const line of lines) await work.send(line) }
  await says('-# *main ⋅ 2m 10s ⋅ 71% ⋅ claude-opus-5-5#high*')
  const desk = await open('desktop', work.id), phone = await open('phone', work.id)
  const menu = async () => {
    const item = (name: string) => desk.locator('.sheet-item, [role^="menuitem"]').filter({ hasText: new RegExp(`^${name}`) }).first()
    await item('Model').waitFor()
    const said = await Promise.all(['Model', 'Reasoning', 'Context'].map(async (name) => (await item(name).count() ? (await item(name).innerText()).replace(name, '').replace(/[\s›]+/g, ' ').trim() : null)))
    await desk.keyboard.press('Escape')
    return said
  }
  const look = async (is: string[]) => {
    await expect.poll(async () => Promise.all(['Model', 'Reasoning', 'Context'].map(async (name) => (await phone.locator('.agent-row', { has: phone.locator('.agent-name', { hasText: name }) }).locator('.agent-value').innerText()).trim())), { message: 'its page on a phone', timeout: 10_000 }).toEqual(is)
    const row = desk.locator(`.sidebar .channel[data-nav="${work.id}"]`)
    await row.hover()
    const card = desk.locator('.thread-peek:not(.out)', { hasText: KINDS.work[0] })
    await card.waitFor()
    expect([await card.locator('.thread-peek-model-name').innerText(), await card.locator('.thread-peek-level').innerText()], 'the card beside its row').toEqual(is.slice(0, 2))
    await row.click({ button: 'right' })
    expect((await menu()).slice(0, 2), 'the menu of its row').toEqual(is.slice(0, 2))
    await desk.locator('.chat-header').getByRole('button', { name: /^(More|Thread options|More options)/ }).last().click()
    expect(await menu(), 'the menu of its chat').toEqual(is)
    await openDashboardTab(desk, 'Running')
    const run = desk.locator('.run-row', { hasText: KINDS.work[0] })
    await run.waitFor()
    expect((await run.innerText()).split('\n').map((s) => s.trim()), 'Running').toEqual(expect.arrayContaining(is.slice(0, 2)))
    await f.go(desk, `#/c/${work.id}`)
    await desk.locator('.app > .chat .message').first().waitFor()
  }
  try {
    await phone.locator('.chat-header .chat-title', { hasText: KINDS.work[0] }).tap()
    await look(['Claude Opus 5.5', 'High', '71% used'])
    // Compacted in the middle of a run: its end is still to come.
    await says('Going on.\n-# context compacted to 31k tokens (16%)')
    await look(['Claude Opus 5.5', 'High', '16% used'])
    await says('-# Compacting the session context')
    await look(['Claude Opus 5.5', 'High', 'Compacted'])
    await says('-# Switched model to Claude Sonnet 5 (low)', '-# *main ⋅ 4s ⋅ 9% ⋅ claude-opus-5-5#high*')
    await look(['Claude Sonnet 5', 'Low', '9% used'])
    const back = await f.restart()
    await back()
    await waitFor(() => kinds.every((k) => f.hub.sessions.summaryOf(at[k].id)?.machine))
    report()
    await desk.reload()
    await desk.locator('.app > .chat .message').first().waitFor()
    await look(['Claude Sonnet 5', 'Low', '9% used'])
  } finally { await desk.context().close(); await phone.context().close() }
}, 180_000)

test.skipIf(!behaviour)('a login: Machines and the page of its limits say the same of it, in numbers, state and time', async () => {
  const H = 3_600_000, now = Date.now(), bot = await f.hub.store.addBot('beta')
  await f.hub.reload()
  const login = (who: string, used: number, more: object = {}, resets_at = now + 3 * H) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.test`, status: 'ok', active: false, threads: [], read_at: now - H,
    limits: [{ id: 'five_hour', label: '5-hour limit', used, window: 5 * H, resets_at }], ...more })
  const told = await fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts: [
    login('slept', 96, {}, now - H / 2), login('ended', 20, { active: true, ends_at: now - H / 2 }), login('nearly', 99.6), login('refused', 98, { status: 'limited', since: now - H, until: now - H / 2 }), login('well', 30, { ends_at: now + 2 * H }),
  ] }) })
  expect(told.status).toBe(200)
  const p = await open('desktop', home.id)
  try {
    const panel = await openDashboardTab(p, 'Usage'), who = ['slept', 'ended', 'nearly', 'refused', 'well']
    const line = (name: string) => panel.locator('.db-account').filter({ hasText: name })
    await line('well').waitFor()
    const short = Object.fromEntries(await Promise.all(who.map(async (name) => [name, [await line(name).locator('.db-account-num').textContent({ timeout: 500 }).catch(() => null), await line(name).locator('.db-account-when').textContent()]])))
    const room = (await panel.innerText()).match(/(\d+) with room/)?.[1]
    await f.go(p, '#/x/usage')
    const account = (name: string) => p.locator('.pl-account').filter({ hasText: new RegExp(`^\\s*${name}`) })
    await account('well').waitFor()
    const long = Object.fromEntries(await Promise.all(who.map(async (name) => [name, (await account(name).innerText()).replace(/\s+/g, ' ')])))
    expect(short['slept']).toEqual([null, 'Reset'])
    expect(long['slept']).toMatch(/Reset · read/)
    expect(long['slept']).not.toMatch(/%/)
    expect(short['ended']![1]).toBe('Sign in again')
    expect(long['ended']).toMatch(/Sign in again|Signed out/)
    expect(long['ended']).not.toMatch(/Fine/)
    expect(short['nearly']![0]).toBe('99%')
    expect(long['nearly']).toMatch(/99% used · 1% left/)
    // Two hours can lead into the next day.
    expect(short['well']![1]).toMatch(/^Ends (\d\d:\d\d|tomorrow)$/)
    expect(long['well']).toMatch(/Ends (tomorrow )?\d\d:\d\d/)
    // Not the one that is signed out, nor the one refused at its last reading.
    expect(room).toBe('3')
    expect(await p.locator('.pl-headline').textContent()).toMatch(/^3 of (your )?5 accounts have room/)
  } finally { await p.context().close() }
}, 90_000)
