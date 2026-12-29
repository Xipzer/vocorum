// Every surface of the app with made-up things on it, and the way to each, for a rule that must hold on all of them
// (every-surface.browser.test.ts). A new card, page, panel or dialog gets its line in SURFACES.

import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder, ChannelType, type TextChannel, type ThreadChannel } from 'discord.js'
import type { Locator, Page, WebSocketRoute } from 'playwright-core'
import type { TodayReply, TodayRun } from '../src/today-types.ts'
import type { Schedule, ServiceEvent, StartedProgram } from '../web/src/api.ts'
import type { Pass, PassList, PassQuestion } from '../web/src/pass-list.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { change, dock, fake, list, mac, samsMac, standIn } from './dock-kit.ts'
import { atRest, backToList, IOS_APP_FEATURES, type Fold } from './fold-kit.ts'
import { friendly } from './friends-kit.ts'
import { films } from './help-films-kit.ts'
import { rewriteState, waitFor } from './helpers.ts'
import { hubGap } from './hub-gap.ts'
import { pdf } from './pdf-kit.ts'
import { allOfIt } from './thread-menu.ts'
import { seedUsage } from './usage-fixture.ts'

export type Screen = 'computer' | 'iPad' | 'phone'
export const SCREENS: Record<Screen, { width: number; height: number }> = { computer: { width: 1440, height: 900 }, iPad: { width: 1194, height: 834 }, phone: { width: 440, height: 956 } }

export const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR
/** The hour the made-up things are told by: now, or the one a walk holds for two builds to be laid beside each other (look.browser.test.ts). */
export const HELD: { at: number | null } = { at: null }
const clock = () => HELD.at ?? Date.now()
export const ago = (ms: number) => new Date(clock() - ms).toISOString(), midnight = () => new Date(clock()).setHours(0, 0, 0, 0)
export const PICTURE = path.resolve(import.meta.dirname, '../web/public/icon-192.png')
const SAM = '900000000000000001'
const button = (custom_id: string, label: string, style = 2) => ({ type: 2, style, label, custom_id })
const row = (...components: object[]) => ({ type: 1, components })

/** What the surfaces show, written once. */
export async function fillSurfaces(f: Fold) {
  const { hub, demo, owner } = f, { kimaki, website } = demo, guild = kimaki.guild
  const said = (channelId: string, content: string) => hub.twin.simulateUserMessage({ channelId, userId: owner, content })
  const tell = async (method: string, route: string, body: string | object, headers: Record<string, string> = {}) => {
    const r = await fetch(`${hub.localUrl}/hub/${route}`, { method, headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
    if (!r.ok) throw new Error(`${route}: ${r.status} ${await r.text()}`)
    // Lists go by the hour a thing was made: two made at once stand now in this order, now in the other.
    if (HELD.at) await new Promise((done) => setTimeout(done, 40))
  }
  // A minute after its start the hub looks for a newer version by itself: in the middle of a walk that took the place of what a page was given to show.
  hub.updates.stop()
  await tell('POST', 'hello', { features: ['delivery'] })
  const kept = [...(await guild.commands.fetch()).values()].map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, { name: 'compact', description: 'Compact the session context' }])

  // Every kind of card an agent and a bot put in a chat.
  const cards = await kimaki.threads.create({ name: 'Every card' }) as ThreadChannel
  await cards.send('-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*')
  await waitFor(() => hub.sessions.summaryOf(cards.id)?.machine)
  const show = (id: string, kind: string, title: string, type: string, body: string | object) => tell('PUT', `workspace/${cards.id}/items/${id}`, body, { 'content-type': type, 'x-ws-kind': kind, 'x-ws-title': encodeURIComponent(title), 'x-ws-show': '1' })
  await show('timetable', 'html', 'Harbour timetable', 'text/html', '<!doctype html><title>Harbour timetable</title><h1>Harbour timetable</h1>')
  await show('timetable', 'html', 'Harbour timetable', 'text/html', '<!doctype html><title>Harbour timetable</title><h1>Harbour timetable, second cut</h1>')
  await show('notes', 'doc', 'Release notes', 'text/markdown', '# Release notes\n\nOut on Monday.')
  await show('order', 'email', 'Order 4417', 'application/json', { hash: '1'.padStart(64, 'b'), mailbox: 'outlook', from: 'sam@example.com', to: [{ address: 'orders@harbour-books.example', name: 'Harbour Books', new: true }], subject: 'Order 4417, two copies missing', text: 'Dear Mrs Harbour,\n\nTwo of the five copies were not in it.\n\nKind regards,\nSam Example', why: 'I am not sure of the day.' })
  await show('stand', 'briefing', 'Where things stand', 'application/json', { title: 'Where things stand', sections: [{ title: 'Needs you', items: [{ id: 'colour', title: 'Which blue?', text: ['Two are drawn.'], choices: [{ label: 'The dark one', primary: true }, { label: 'The light one' }] }] }] })
  // A live site: this hub has no address to show one at, so what it knows of it is made up.
  const site = (id: string) => ({ status: id === 'docs' ? 'stopped' : 'running', port: 5173, path: '/', url: 'http://127.0.0.1:49152/', checked_at: ago(MIN) }) as const
  Object.assign(hub.workspace.sites, { publish: async (_: string, id: string) => site(id), of: async (_: string, id: string) => site(id) })
  await show('shop', 'site', 'Shop preview', 'application/json', { port: 5173 })
  await show('docs', 'site', 'Docs preview', 'application/json', { port: 5174 })
  await tell('PUT', `jobs/${cards.id}/models`, { label: 'Model downloads', value: 33.2, max: 304.5, unit: 'GB', cancel: true, stale_after_s: 86_400, message_id: (await cards.send('**Model downloads** · 33.2 of 304.5 GB')).id })
  await tell('PUT', `jobs/${cards.id}/deploy`, { label: 'Deploy', detail: 'uploading', message_id: (await cards.send('**Deploy** · uploading')).id })
  await tell('PUT', `jobs/${cards.id}/deploy`, { state: 'failed', error: 'out of disk space' })
  const text = Array.from({ length: 60 }, (_, i) => `export const value${i} = await load('item-${i}')`).join('\n')
  await cards.send({ content: 'The files', files: [new AttachmentBuilder(Buffer.from(text), { name: 'loader.ts' }), new AttachmentBuilder(Buffer.alloc(48_213, 7), { name: 'release-build.zip' }), new AttachmentBuilder(pdf(2), { name: 'delivery-note.pdf' }), new AttachmentBuilder(PICTURE, { name: 'harbour.png', description: 'The harbour at dawn' })] })
  await cards.send({ content: 'To read and to watch', files: [new AttachmentBuilder(Buffer.from('# Release notes\n\nOut on Monday.'), { name: 'notes.md' }), new AttachmentBuilder(Buffer.alloc(64), { name: 'harbour.webm' })] })
  const link = 'https://example.org/reading'
  await hub.twin.simulateUserMessage({ channelId: cards.id, userId: owner, content: `A useful link ${link}`, embeds: [{ title: 'Reading list', description: 'Suggestions for the weekend', url: link }] })
  // A friend's agent on Trusted, answered and at work (friends/FriendLine.tsx).
  for (const job of [{ id: 'f1', state: 'ended', question: true, answer: 'At half past six, before the tide turns.' }, { id: 'f2', state: 'open' }]) await hub.twin.simulateUserMessage({ channelId: cards.id, userId: owner, content: 'A friend’s agent', extra: { friend_job: { name: 'harbour', line: true, side: 'gives', what: 'When does the first boat leave?', why: null, ...job } } })
  await cards.send(`\`\`\`ts\n${text}\n\`\`\``)
  await cards.send({ embeds: [{ title: 'Deploy 42 finished', url: 'https://example.com/deploys/42', description: 'Shipped to the hub.', color: 0x00d2ff }], components: [row({ type: 2, style: 5, label: 'Look at it', url: 'https://example.com/deploys/42' })] } as never)
  await cards.send({ flags: 32768, components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 9, components: [{ type: 10, content: 'The preview is up.' }], accessory: button('preview', 'Open the preview') }, row(button('keep', 'Keep it', 3), button('throw', 'Throw it away', 4))] }] } as never)
  await cards.send({ content: 'Which days suit you?', poll: { question: { text: 'Which days suit you?' }, answers: [{ text: 'Monday' }, { text: 'Friday' }], duration: 24, allowMultiselect: false } } as never).catch(() => {})
  await cards.send({ content: '-# ✗ ECONNREFUSED: Unable to connect. Is the computer able to access the url?', components: [row(button('run-resume:a7:network', 'Resume', 1))] } as never)
  await cards.send({ content: '-# ✗ The provider blocked this response under its usage policy (cyber).', components: [row(button('run-resume:b2:blocked:openai/gpt-6', 'Resume on GPT-6', 1), button('run-resume:b2:blocked:google/gemini-4-pro', 'Resume on Gemini 4 Pro', 1))] } as never)
  await cards.send({ content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum devices revoke laptop`', components: [row(button('permission_once:x', 'Accept', 3), button('permission_always:x', 'Accept Always', 3), button('permission_reject:x', 'Deny'))] } as never)
  await cards.send({ content: '**Question:** Which parts go out?', components: [row({ type: 3, custom_id: 'parts', placeholder: 'Pick the parts', min_values: 1, max_values: 3, options: ['Reader', 'Writer', 'Table'].map((label) => ({ label, value: label })) }), row(button('commit', 'Commit changes', 3), button('other', 'Other…'))] } as never)
  const { id: ask } = await fetch(`${hub.localUrl}/hub/secret-asks`, { method: 'POST', headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ thread: cards.id, names: ['RENDER_API_KEY', 'RENDER_SERVICE_ID'], for: 'to deploy the shop', new: true }) }).then((r) => r.json()) as { id: string }

  // A thread's own page: its agent, what it works with, its pages.
  const pier = await kimaki.threads.create({ name: 'Pier' }) as ThreadChannel, mill = await kimaki.threads.create({ name: 'The old mill at the far end of the harbour' })
  await mill.send('-# *harbour ⋅ main ⋅ 12s ⋅ 4% ⋅ claude-opus-5-6#high ⋅ build*')
  await pier.send(`The lamps are done, <#${mill.id}> has the rest.`)
  await pier.send('All lit.\n-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*')
  await waitFor(() => hub.sessions.summaryOf(pier.id)?.machine)
  for (let n = 1; n < 10; n++) await tell('PUT', `workspace/${pier.id}/items/plan-${n}`, `<!doctype html><title>Plan ${n}</title><h1>Plan ${n}</h1>`, { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': `Plan ${n}` })

  // What waits for a busy agent.
  const queue = await kimaki.threads.create({ name: 'Import the archive' }) as ThreadChannel
  await queue.send('Batch 1 is in.')
  await waitFor(() => hub.sessions.summaryOf(queue.id)?.sendChoice)
  const now = clock(), from = { kind: 'agent', name: 'Relay' }
  await tell('PUT', `queues/${queue.id}`, { seq: 1, left: [], sleep: null, merge_auto: true, items: [{ id: 'q1', from, text: 'Run the import again once the settings have landed', queuedAt: now - 4 * MIN }, { id: 'q2', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the full test suite', queuedAt: now - 3 * MIN }, { id: 'q3', from, text: 'Post the timings in this thread', queuedAt: now - 2 * MIN, undelivered: 'the machine was offline' }] })

  const locked = await kimaki.threads.create({ name: 'Shut for the winter' }) as ThreadChannel
  await locked.send('Until spring.')
  await locked.setLocked(true)
  await tell('PUT', 'usage/plans', { accounts: [{ id: 'claude:key:shop', provider: 'Claude', kind: 'key', name: 'Shop key', hint: 'sk-…4f2a', status: 'ok', active: false, limits: [], threads: [], spend: { today: 1.2, month: 18.4 } }] })

  // Text of his own to act on, a pin, a reminder's and a scheduled message's channel, places of every kind.
  const mine = await said(website.id, 'Track the importer rollout')
  await website.send(`<@${owner}> the deploy needs your login`)
  await (await website.send('The harbour is open on Friday')).pin()
  const lounge = await guild.channels.create({ name: 'lounge', type: ChannelType.GuildVoice })
  const forum = await guild.channels.create({ name: 'ideas', type: ChannelType.GuildForum, availableTags: [{ name: 'bug', emoji: { id: null, name: '🐛' } }, { name: 'docs' }] })
  await forum.threads.create({ name: 'Dark mode for the docs', message: { content: 'Too bright at night.' } })
  const quiet = await guild.channels.create({ name: 'quiet', type: ChannelType.GuildText, parent: kimaki.parentId! }) as TextChannel

  // Names and words of people who are not English, so that every walk has them: from right to left, marks above and below, no
  // spaces, one word wider than a phone, emoji alone. All of an app's words in one such script: other-scripts-walk.
  const abroad = await guild.channels.create({ name: 'تقرير-المرفأ', type: ChannelType.GuildText, parent: kimaki.parentId! }) as TextChannel
  const sara = await hub.twin.createUser({ username: 'sara', globalName: 'שרה כהן' })
  await hub.twin.addGuildMember({ guildId: guild.id, userId: sara })
  await hub.twin.simulateUserMessage({ channelId: abroad.id, userId: sara, content: 'راجع الملف `main.ts` قبل الإصدار 2.0، شكرا!\n- الجِسْر\n- المنارة' })
  await abroad.send({ content: 'ไฟที่ท่าเรือติดแล้ว ผู้ใหญ่อยู่ที่นั่น', files: [new AttachmentBuilder(pdf(1), { name: 'تقرير المرفأ.pdf' })] })
  const threads = []
  for (const name of ['港口报告和码头的时间表', 'ผู้ใหญ่ที่ท่าเรือ ญี่ปุ่น', 'Donaudampfschifffahrtsgesellschaftskapitänsmütze', '👨‍👩‍👧‍👦 🇯🇵']) threads.push(await abroad.threads.create({ name }))
  await threads[0]!.send('港口报告已经发布，请看时间表。\n-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*')
  await abroad.send(`التقرير في ${threads.map((t) => `<#${t.id}>`).join(' و')}`)
  await seedUsage(f)
  await hub.search.flush()
  await hub.events.flush()
  return { cards, pier, mill, queue, locked, mine, lounge, forum, quiet, abroad, ask }
}
export type Filled = Awaited<ReturnType<typeof fillSurfaces>>

/** One page on its way through a surface: `look` is called wherever there is something to read. */
export type Walk = { p: Page; f: Fold; s: Filled; screen: Screen; touch: boolean; press: (at: Locator) => Promise<void>; look: (where: string) => Promise<void> }
export type Surface = { name: string; on?: Screen[]; /** What this device has kept. */ kept?: Record<string, string>; /** In a browser, not the app. */ browser?: true; walk: (at: Walk) => Promise<unknown> }

export const chat = async ({ p, f }: Walk, id: string) => {
  await f.go(p, `#/c/${id}`)
  await p.locator('.app > .chat .message').last().waitFor()
}
export const channels = async (at: Walk, id = at.f.demo.website.id) => {
  await chat(at, id)
  if (at.screen === 'phone') { await backToList(at.p); await at.p.locator('.sidebar.open').waitFor() }
}
/** A row's menu, with all of it, and one of its lines. */
export const menu = async ({ p, touch }: Walk, on: Locator) => {
  await on.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await (touch ? on.dispatchEvent('contextmenu') : on.click({ button: 'right' }))
  await allOfIt(p)
}
/** A row of the open menu, or what an open question does. */
export const pick = async (at: Walk, name: string | RegExp) => { await atRest(at.p); await at.p.getByRole('menuitem', { name }).or(at.p.getByRole('alertdialog').getByRole('button', { name })).first().dispatchEvent('click') }
export const message = ({ p }: Walk, text: string) => p.locator('.app > .chat .message', { hasText: text }).last()
const shut = async ({ p }: Walk, what: Locator) => { await p.keyboard.press('Escape'); await what.waitFor({ state: 'detached' }) }
export const dialog = ({ p }: Walk, name: string | RegExp) => p.getByRole('dialog', { name }).or(p.getByRole('alertdialog', { name })).last()

export const settings = async (at: Walk) => {
  await channels(at)
  if (at.screen === 'computer') { await at.press(at.p.locator('.user-panel').getByRole('button', { name: 'Settings', exact: true })); await at.press(at.p.getByRole('button', { name: 'User settings' })) }
  else { await at.press(at.p.locator('.user-panel-me')); await at.press(at.p.locator('.profile-dock button').first()) }
}
/** A row with a page behind it, where the page it stands on is too narrow for all it can do (SettingsKit.tsx, Behind). */
const OPENS = '.settings-item.opens:not([aria-haspopup]):has(> .settings-item-text ~ svg)'
/** The pages behind the rows of the one he is on, and behind theirs. Of a card with many, the first four. */
const behindRows = async (at: Walk, where: string, page: Locator, depth = 0): Promise<void> => {
  const { p, press, look } = at, cards = page.locator('.settings-group')
  for (let card = 0, all = await cards.count(); card < all; card++) {
    const rows = cards.nth(card).locator(OPENS)
    for (let i = 0, n = Math.min(await rows.count(), 4); i < n; i++) {
      const name = `${where}, ${(await rows.nth(i).locator('.settings-label').innerText()).split('\n')[0]!.trim()}`, next = p.locator('.settings-behind > .behind').nth(depth)
      await press(rows.nth(i))
      await next.waitFor()
      await look(name)
      if (!depth) await behindRows(at, name, next, 1)
      await atRest(p)
      await p.getByRole('button', { name: 'Back', exact: true }).last().tap()
      await next.waitFor({ state: 'detached' })
    }
  }
}
/** Every page of a settings window, one after the other. */
const pages = async (at: Walk, title: string, inPage: Record<string, (body: Locator) => Promise<unknown>> = {}) => {
  const { p, screen, press, look } = at, phone = screen === 'phone'
  const rows = p.locator(phone ? '.settings-phone-row' : '.settings-nav-item').filter({ hasNotText: /^(Log Out|Delete|Help)/ })
  await rows.first().waitFor()
  await look(title)
  for (let i = 0, n = await rows.count(); i < n; i++) {
    const name = (await rows.nth(i).innerText()).split('\n')[0]!
    await press(rows.nth(i))
    const body = p.locator(phone ? '.settings-push.page .settings-content' : '.settings-content').last()
    await body.locator('.settings-group, .settings-item, .settings-profile').first().waitFor()
    await look(`${title}, ${name}`)
    if (phone) await behindRows(at, `${title}, ${name}`, body)
    await inPage[name]?.(body)
    // What was opened on the page is one step back, the list one more.
    for (let step = 0; phone && step < 3 && !(await rows.first().isVisible()); step++) { await atRest(p); await p.getByRole('button', { name: 'Back', exact: true }).last().tap(); await p.waitForTimeout(500) }
  }
}

export const service = (name: string, more: object = {}) => ({ unit: `${name}.service`, kind: 'service', description: '', status: 'running', sub: 'running', pid: 41, since: ago(5 * HOUR), restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null, schedule: null, project: null, lastRun: null, memory: null, ...more })
const machines = ['workstation', 'studio', 'laptop']
/** What the hub says of machines, agents, services and logs. */
export const fleet = async ({ p, f, s }: Walk, more: { confirm_on?: Array<{ id: string; name: string }> } = {}) => {
  const session = (id: string, title: string, state: string, more: object = {}) => ({ id, title, state, since: ago(3 * MIN), machine: 'studio', project: 'library', projectId: null, lastMessageId: '101', ...more })
  const sessions = [
    session(f.demo.thread.id, 'Review the cover', 'waiting', { ask: { text: 'Which cover should we use?', messageId: '101', choices: [{ customId: 'a', label: 'The dark one', style: 1 }, { customId: 'b', label: 'The light one, with the rest of this week as it was', style: 2 }] } }),
    session(f.demo.website.id, 'Publish the preview', 'waiting', { ask: { text: 'Publish it now?', messageId: '102', form: true } }),
    session(s.pier.id, 'Sort the pictures', 'busy', { runStartedAt: clock() - MIN, model: { id: 'claude-opus-5-6', provider: 'anthropic', effort: 'high' } }),
    session(s.mill.id, 'Tidy the changelog', 'failed', { error: 'The provider did not answer', lastMessageId: '103' }),
    session(s.quiet.id, 'Site speed', 'done', { since: new Date(midnight() - HOUR).toISOString() }),
  ]
  // The day has the same in it whatever the time is.
  const runs: TodayRun[] = [{ at: clock(), text: 'The lamps along the pier are lit from dusk on, and the one at its end is new', state: 'live' }, { at: clock(), text: 'The posts stand', state: 'landed' }]
  await p.route('**/client/today*', (r) => r.fulfill({ json: { since: midnight(), threads: [{ ...runs[0]!, id: s.pier.id, title: 'Pier', project: null, machine: null, runs: 2 }], jobs: {} } satisfies TodayReply }))
  await p.route('**/client/today/*', (r) => r.fulfill({ json: { runs } }))
  await rewriteState(p, (state) => ({ ...state, features: [...new Set([...(state.features ?? []), 'machine-stats', 'machine-log', 'plan-usage', 'terminal', 'asks', 'project-registration', 'passes'])], machines, hub_owner: true, ...more }))
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: machines.map((name) => ({ name, online: name !== 'laptop', waiting: 1, running: 1, failed: 0 })), sessions, server_time_ms: clock() } }))
  await p.route('**/client/machines/live', (r) => r.fulfill({ json: { machines: machines.slice(0, 2).map((name) => ({ name, cpu: [20, 40], mem: { used: 18e9, total: 64e9 }, disk: { used: 40e9, total: 64e9 }, at: clock() })) } }))
  await p.route('**/client/machines/*/log', (r) => r.fulfill({ json: { lines: [{ at: clock() - 5000, level: 'info', text: '[EVENTS] run started' }, { at: clock() - 4000, level: 'error', text: '[HUB] connect ECONNREFUSED 127.0.0.1:5432' }] } }))
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, host: { machine: 'workstation', memory: 62e9 }, services: [service('price-feed', { status: 'failed', project: 'trading', threads: [f.demo.thread.id], lastRun: { at: ago(MIN), ok: false, error: 'connect ECONNREFUSED 127.0.0.1:5432' } }), service('bench', { status: 'failed', transient: true, enabled: false }), service('shop-api', { project: 'shop', memory: 4e8 }), service('shop-web', { project: 'shop', status: 'stopped', since: null })] } }))
  await p.route('**/client/services/programs', (r) => r.fulfill({ json: { programs: [{ id: 'p1', name: 'node server.js', age: 2 * DAY / SEC, memory: 2e8, port: 5173, thread: f.demo.thread.id, stops: true }] satisfies StartedProgram[] } }))
  await p.route('**/client/services/*/*', (r) => r.fulfill({ json: { lines: [], events: [] as ServiceEvent[], usage: { memory: null, cpu: 0 } } }))
  await p.route('**/client/machines/*/services', (r) => r.fulfill({ json: { services: [] } }))
  await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: clock(), routines: [{ id: 'r1', prompt: 'Post the morning summary', schedule: '0 9 * * 1-5 (UTC)', channel_id: f.demo.website.id, thread_id: null, agent: 'build', model: null, next_run: ago(-DAY), status: 'active' }] }] } }))
  await p.route('**/client/asks**', (r) => r.fulfill({ json: { missing: [], asks: (['waiting-you', 'open', 'doing', 'done'] as const).map((state, i) => ({ id: `s1:${i}`, machine: 'workstation', thread: f.demo.thread.id, title: 'Review the cover', message_id: '103', words: 'The date belongs on the right', state, at: clock() - HOUR, changed: clock() - MIN, note: 'Pick one of them' })) } }))
  await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: clock(), rows: [{ id: 'service', group: 'hub', state: 'todo', title: 'Starts with the computer', line: 'The hub does not start by itself after a restart.', fix: 'Repair' }, { id: 'devices', group: 'security', state: 'todo', title: 'Your devices', line: 'No phone is paired yet.', open: { section: 'devices', label: 'Add a device' } }, { id: 'discord-import', group: 'discord', state: 'problem', title: 'Discord history', line: '2 channels with missing messages.' }] } }))
  await p.route('**/client/machines/*/terminal', (r) => r.fulfill({ json: { hub_on: true, machine_on: !r.request().url().includes('laptop'), switches: true, online: true, session: null } }))
  await p.route('**/client/machines/*/terminal/history', (r) => r.fulfill({ json: { entries: [{ session: '1', kind: 'command', text: 'df -h', device: 'desktop', at: clock() - MIN }] } }))
}
export const panel = async (at: Walk, tab: Parameters<typeof openDashboardTab>[1]) => {
  await fleet(at)
  await channels(at)
  return openDashboardTab(at.p, tab, at.touch)
}

/** What he keeps for later: a message to be sent, one that did not go, reminders and a bookmark. */
export const kept = async ({ p, f, s }: Walk) => {
  const at = { cron: null, message_id: null, last_run_at: null, created_at: clock() - DAY }, schedules = [
    { ...at, id: '701', kind: 'message', channel_id: f.demo.website.id, content: 'The harbour opens at nine', next_at: clock() + HOUR, status: 'pending' },
    { ...at, id: '702', kind: 'message', channel_id: s.pier.id, content: 'Light the lamps', next_at: null, status: 'failed', last_result: 'The hub was off' },
    { ...at, id: '703', kind: 'reminder', channel_id: s.pier.id, content: 'Ask for the posts', next_at: clock() + HOUR, status: 'pending' },
    { ...at, id: '704', kind: 'reminder', channel_id: f.demo.website.id, content: 'Look at the timetable', next_at: null, last_run_at: clock() - MIN, status: 'done' },
  ] satisfies Schedule[]
  await p.route('**/client/schedules', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { schedules } }) : r.fallback())
  await p.route('**/client/bookmarks', async (r) => {
    const said = await (await fetch(`${f.hub.localUrl}/api/v10/channels/${f.demo.website.id}/messages?limit=1`, { headers: { authorization: `Bot ${f.demo.credential}` } })).json() as object[]
    await r.fulfill({ json: { bookmarks: said.map((message) => ({ message, channel: { id: f.demo.website.id, name: 'website', type: 0, guild_id: f.demo.kimaki.guild.id }, saved_at: ago(HOUR) })) } })
  })
}

/** Friends, guests and computers, as the hub says of them. */
export const people = async ({ p, f }: Walk) => {
  const hub = await friendly(p, ['guests-v1', 'full-access-v1', 'add-computer-v1'], { hub_owner: true, full_access: [{ id: SAM, name: 'Sam', devices: 2 }], computers: { line: null, added: [{ name: 'laptop', system: 'Windows', at: clock(), connected: true, news: true }] } })
  await p.route('**/client/computers**', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { line: null, added: [{ name: 'laptop', system: 'Windows', at: clock(), connected: true, news: true }], reach: true, tailscale: true, page: 'http://100.64.0.9:47080/add', again: [], confirm: false } })
    : r.request().url().endsWith('/line') ? r.fulfill({ json: { id: 'l1', code: 'K7MPQ4', expires_at: clock() + 30 * MIN, unix: 'sh install.sh --join 100.64.0.9:47080/3f9a', windows: 'install.ps1 -Join 100.64.0.9:47080/3f9a' } }) : r.fulfill({ status: 204 }))
  const share = (id: string, more: object) => ({ id, kind: 'thread', guild_id: '1', name: id, in: null, count: null, of: null, from: clock(), files: false, ...more })
  await p.route(/\/client\/(people|shares)(\/|\?|$)/, (r) => {
    const { pathname } = new URL(r.request().url())
    if (pathname.endsWith('/readers')) return r.fulfill({ json: { [f.demo.thread.id]: [{ user_id: SAM, name: 'Sam', share: 's3' }] } })
    if (pathname.endsWith('/look')) return r.fulfill({ json: { people: [{ id: SAM, name: 'Sam', guest: true, sees: false }], refused: [], items: [{ id: f.demo.thread.id, name: 'Fix footer on short turns', threads: null, messages: 48, files: 9 }] } })
    if (pathname.endsWith('/found')) return r.fulfill({ json: { items: [{ id: f.demo.thread.id, keys: 2, places: 3, friends: 2, names: ['Robin'] }] } })
    if (r.request().method() === 'POST') return r.fulfill({ json: { shares: ['s1'], person: { id: SAM, name: 'Robin', code: 'ABCD-EFGH', expires_at: clock() + DAY } } })
    return r.fulfill({ json: { id: SAM, name: 'Sam', guest: true, devices: [{}], last_seen: clock() - MIN, shares: [share('s1', { kind: 'category', name: 'Garden', count: 2, of: 3 }), share('s4', { name: '3 threads', in: 'pictures', from: null, files: true, items: [{ id: 't1', name: 'Autumn labels' }, { id: 't2', name: 'Winter labels' }] })], later: [{ id: 'n1', name: 'Wick orders', in: 'shop', kind: 'thread' }] } })
  })
  return hub
}

/** Passes to and from friends, and what a friend's agent asked: it waits for him, or his agent's answer does. */
const passes = async ({ p, s }: Walk) => {
  const now = clock()
  const asked = (id: string, more: Partial<PassQuestion>): PassQuestion => ({ id, text: 'How long does the sign-in link live?', state: 'waits', answer: null, asked_at: now - MIN, ended_at: null, ...more })
  const pass = (id: string, more: Partial<Pass>): Pass => ({ id, thread: s.pier.id, name: 'Pier', calls: 'Robin', from: null, made_at: now - HOUR, unused_until: now + DAY, ends_at: now + DAY, used_at: now - MIN, ended_at: null, why: null, log: [], questions: [], ...more })
  await rewriteState(p, (state) => ({ ...state, features: [...(state.features ?? []), 'passes-v1'] }))
  await p.route('**/client/passes', (r) => r.fulfill({ json: {
    on: true, switched: true, able: true, why: null, lends: { name: 'the big model', minutes: 30 },
    passes: [pass('p1', { questions: [asked('q1', {}), asked('q2', { state: 'draft', answer: 'One hour.' })] }), pass('p2', { thread: s.mill.id, name: 'The old mill', ended_at: now, why: 'you' })],
    friends: [{ id: 'f1', name: 'Garden page', owner: 'Robin', state: 'open', why: null, chats: [s.pier.id], made_at: now - HOUR, ends_at: now + DAY, ended_at: null, open: null }],
  } satisfies PassList }))
}

/** A hub no computer has an agent on yet. */
export const noAgent = async ({ p }: Walk, local: object = {}) => {
  const machine = { computer: 'studio', needs: { downloadMb: 190, diskMb: 600 }, gotMb: null, saved: null, ofMb: 190, here: true, machine: null, state: 'none', byHand: false, general: null, stage: null, failed: null, ...local }
  await p.route('**/client/setup/machine', (r) => r.fulfill({ json: machine }))
  await rewriteState(p, (state) => ({ ...state, hub_owner: true, agent: 'none', features: [...new Set([...(state.features ?? []), 'machine-setup', 'setup-health'])], local_machine: machine, tips: true }))
}

/** The app with docked chats, standing in (dock-kit.ts). */
export const docked = async ({ p, f, touch }: Walk, over: Parameters<typeof fake>[0]) => {
  await p.context().addInitScript(standIn(fake(over)))
  await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.97', platform: touch ? 'ios' : 'macos', paired: true, signedOut: false, origin: f.origin, device: 'laptop', pendingLink: null, features: ['dock', 'step-up', ...(touch ? IOS_APP_FEATURES : [])] } }))
  await p.route('**/client/docks/asks', (r) => r.fulfill({ json: { asks: [] } }))
}

export const SURFACES: Surface[] = [
  // --- a chat and its cards
  { name: 'cards', walk: async (at) => {
    const { p, press, look, s } = at
    await chat(at, s.cards.id)
    await p.locator('.secret-ask').waitFor()
    await look('Chat, every card')
    await press(message(at, 'Which parts go out?').locator('.select-trigger'))
    await p.locator('.choice-foot').waitFor()
    await look('Chat, a choice of several')
    await shut(at, p.locator('.choice-foot'))
    await press(message(at, 'Which parts go out?').getByRole('button', { name: 'Other…' }))
    await dialog(at, 'Your answer').waitFor()
    await look('Dialog, a bot’s form')
  } },
  { name: 'a chat in other languages', walk: async (at) => {
    await chat(at, at.s.abroad.id); await message(at, 'التقرير في').waitFor(); await at.look('Chat, in other languages')
  } },
  { name: 'delete a message', walk: async (at) => {
    await chat(at, at.f.demo.website.id)
    await menu(at, message(at, 'Track the importer rollout').locator('.markdown').first()); await pick(at, /^Delete( Message)?$/)
    await at.p.locator('.confirm-card, .sheet').first().waitFor(); await at.look('Delete a message')
  } },
  { name: 'message', walk: async (at) => {
    const { p, look, f } = at, his = () => message(at, 'Track the importer rollout').locator('.markdown').first()
    await chat(at, f.demo.website.id)
    await menu(at, his()); await pick(at, /^Edit Message$/)
    await p.locator('.message textarea').or(p.getByText('Editing message')).first().waitFor(); await look('Edit a message')
    await p.keyboard.press('Escape'); await p.waitForTimeout(400)
    await menu(at, his()); await pick(at, /^Forward$/)
    await dialog(at, /^Forward/).waitFor(); await look('Dialog, Forward')
    await p.keyboard.press('Escape'); await p.waitForTimeout(400)
    await menu(at, his()); await pick(at, /^Create Reminder$/)
    await p.waitForTimeout(300); await look('Remind me')
    const own = p.getByRole('menuitem', { name: /^(Pick a Time|Custom|Another time|Choose)/ }).first()
    if (await own.count()) { await own.dispatchEvent('click'); await p.getByRole('dialog').last().waitFor(); await look('Dialog, a time of his own') }
    await p.keyboard.press('Escape'); await p.waitForTimeout(400); await p.keyboard.press('Escape'); await p.waitForTimeout(400)
    await menu(at, his()); await pick(at, /^Select Messages$/)
    await p.locator('.pick-row').first().waitFor(); await look('Select messages')
  } },
  { name: 'an answer to a message', walk: async (at) => {
    const { p, look, screen } = at, box = p.locator('.app > .chat .composer textarea').first()
    await chat(at, at.f.demo.website.id)
    await menu(at, message(at, 'Track the importer rollout').locator('.markdown').first()); await pick(at, /^Reply$/)
    await p.getByRole('button', { name: 'Cancel reply' }).waitFor(); await look('An answer to a message')
    if (screen !== 'computer') return
    await box.fill('The harbour is open'); await box.press('Control+a')
    await p.locator('.format-bar').waitFor(); await look('Words picked to format')
  } },
  { name: 'a thread beside its channel', on: ['computer'], walk: async (at) => {
    const { p, press, look } = at
    await chat(at, at.f.demo.kimaki.id)
    await press(p.locator('.thread-card', { hasText: 'Fix footer on short turns' }).first())
    await p.locator('.split-panel .message').first().waitFor(); await look('A thread beside its channel')
  } },
  { name: 'queue', walk: async (at) => {
    const { p, press, look, s } = at
    await chat(at, s.queue.id)
    await press(p.locator('.send-strip .strip-count'))
    await p.locator('.wait-panel[data-open] .queue-row').first().waitFor()
    await look('Waiting for the agent')
  } },
  { name: 'secret in the message box', walk: async (at) => {
    const { p, look, f } = at, box = p.locator('.app > .chat .composer textarea').first()
    await chat(at, f.demo.website.id)
    await box.fill(`set this up please ANTHROPIC_KEY=${['sk', 'ant', 'api03'].join('-')}-${'Q7mZx2Lp9VtR4wYc8NbD1fHs6KjE3gAu'}0001abcdEFGH`)
    await box.press('Enter')
    await p.locator('.secret-bar').waitFor(); await look('A secret in the message box')
    await p.locator('.secret-bar').getByRole('button', { name: /Secrets|vault|Save/i }).first().dispatchEvent('click')
    await p.waitForTimeout(300); await look('A secret, its name')
  } },
  { name: 'files', walk: async (at) => {
    const { p, press, look, f, s, touch } = at
    await chat(at, f.demo.website.id)
    await p.locator('input[type=file]').first().setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('one line') }, { name: 'harbour.png', mimeType: 'image/png', buffer: fs.readFileSync(PICTURE) }])
    await p.locator('.upload-tile, .upload-thumb').nth(1).waitFor(); await look('Files in the message box')
    if (touch) { await press(p.locator('.upload-thumb-open').last()); await pick(at, 'Edit Image') }
    else { await press(p.locator('.upload-tile').last().getByRole('button', { name: 'Modify Attachment' })); await look('Dialog, a file of the message'); await press(p.getByRole('button', { name: 'Edit image' })) }
    await dialog(at, 'Edit Image').waitFor(); await p.waitForTimeout(400); await look('Picture editor')
    await press(dialog(at, 'Edit Image').getByRole('button', { name: /^Draw/ }).or(dialog(at, 'Edit Image').getByRole('tab', { name: /^Draw/ })).first()); await look('Picture editor, drawing')
    await chat(at, s.cards.id)
    await press(p.locator('.app > .chat img[alt="The harbour at dawn"]').first())
    await p.locator('.lightbox').waitFor(); await look('Picture viewer')
    if (!touch) return
    await chat(at, f.demo.website.id)
    await press(p.locator('.app > .chat .composer').getByRole('button', { name: 'Add to message' }))
    await p.locator('.sheet-layer .sheet, .attach-sheet').first().waitFor(); await look('Attach')
  } },
  { name: 'a PDF', walk: async (at) => {
    const { p, press, look, s } = at
    await chat(at, s.cards.id)
    await press(p.locator('.app > .chat').getByRole('button', { name: /delivery-note\.pdf/ }).first())
    await p.locator('.pdf-pager').waitFor(); await look('Workspace, a PDF')
  } },
  { name: 'emoji', walk: async (at) => {
    const { p, press, look, f } = at
    await chat(at, f.demo.website.id)
    await press(p.locator('.app > .chat .composer .emoji-button').first())
    await p.locator('.emoji-picker').waitFor(); await look('Emoji')
  } },
  { name: 'commands', walk: async (at) => {
    const { p, look, f } = at, box = p.locator('.app > .chat .composer textarea').first(), option = p.getByRole('listbox', { name: 'Commands' }).getByRole('option')
    await chat(at, f.demo.website.id)
    for (const name of ['theme', 'status', 'pins', 'inbox', 'mute', 'threads', 'members']) {
      await box.fill(`/${name}`); await option.first().waitFor(); await box.press('Enter')
      await p.waitForTimeout(500); await look(`Command, ${name}`)
      await p.keyboard.press('Escape'); await p.waitForTimeout(300)
    }
  } },
  { name: 'a command that failed', walk: async (at) => {
    const { p, look, s } = at, box = p.locator('.app > .chat .composer textarea').first()
    await p.route('**/client/commands', (r) => r.request().method() === 'POST' ? r.fulfill({ status: 503, json: { error: 'The bot did not answer' } }) : r.fallback())
    await chat(at, s.pier.id)
    await box.fill('/compact'); await p.getByRole('option').first().waitFor(); await box.press('Enter'); await p.waitForTimeout(400)
    const said = p.locator('.error-row, .command-receipt, .command-working').first()
    if (!(await said.count())) await box.press('Enter')
    await said.waitFor(); await look('A command that did not go')
  } },
  { name: 'a message that waits', kept: { 'send:hold': '1' }, walk: async (at) => {
    const { p, look, f, touch } = at, box = p.locator('.app > .chat .composer textarea').first()
    await p.route('**/client/channels/*/messages', (r) => r.request().method() === 'POST' ? r.abort() : r.fallback())
    await chat(at, f.demo.website.id)
    await box.fill('Is the harbour open?')
    await (touch ? p.locator('.composer .send').first().tap() : box.press('Enter'))
    await message(at, 'Is the harbour open?').getByText('Waiting to send').waitFor({ timeout: 25_000 }); await look('A message that waits to be sent')
  } },
  { name: 'a locked thread', walk: async (at) => { await chat(at, at.s.locked.id); await at.p.locator('.locked-banner').waitFor(); await at.look('A locked thread') } },
  { name: 'passes', walk: async (at) => {
    const { p, press, look, s } = at, card = p.getByRole('region', { name: 'A question from Robin' })
    await passes(at)
    await chat(at, s.pier.id)
    await card.first().waitFor(); await look('Chat, what a friend’s agent asks')
    await press(card.first().getByRole('button', { name: 'Answer myself' })); await look('Chat, his own answer to it')
  } },
  { name: 'give', walk: async (at) => {
    const { p, look, f, touch } = at, row = p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).first()
    await channels(at, f.demo.website.id)
    // What is done most stands in the menu's first page, which "More" would leave.
    await (touch ? row.dispatchEvent('contextmenu') : row.click({ button: 'right' })); await pick(at, 'Give to My Agent…')
    await dialog(at, 'Give to my agent').waitFor(); await look('Dialog, give to my agent')
  } },
  { name: 'channels', walk: async (at) => {
    await channels(at); await at.look('Channels')
    await at.p.getByLabel('Search sessions').fill('harbour'); await at.look('Channels, a search')
  } },
  { name: 'several threads', walk: async (at) => {
    const { p, press, look, f, touch } = at, rows = p.locator('.sidebar [data-thread-row][data-nav]')
    await channels(at, f.demo.kimaki.id)
    if (touch) { await menu(at, rows.first()); await pick(at, 'Select') } else await rows.nth(1).click({ modifiers: ['Control'] })
    await p.locator('.bulk-bar').waitFor(); await look('Several threads picked')
    if (touch) await press(rows.first())
  } },
  { name: 'new channel', walk: async (at) => {
    await at.f.go(at.p, `#/c/${at.s.quiet.id}`)
    await at.p.locator('.channel-start').waitFor(); await at.look('Start of a channel')
  } },
  { name: 'first steps', walk: async (at) => {
    const { p, look, f, s } = at
    await noAgent(at)
    await f.go(p, `#/c/${s.quiet.id}`)
    await p.locator('.welcome-connect').getByRole('button', { name: 'Connect this computer' }).waitFor(); await look('First steps')
    await at.press(p.locator('.welcome-connect').getByRole('button', { name: 'Connect this computer' })); await p.getByRole('dialog').last().waitFor(); await look('Dialog, connect this computer')
  } },
  { name: 'first steps that failed', walk: async (at) => {
    await noAgent(at, { stage: 'failed', failed: 'install', machine: 'studio', state: 'setup' })
    await at.f.go(at.p, `#/c/${at.s.quiet.id}`)
    await at.p.locator('.welcome-connect').waitFor(); await at.look('First steps, one that failed')
  } },
  { name: 'forum', walk: async (at) => {
    const { p, press, look, s } = at
    await at.f.go(p, `#/c/${s.forum.id}`)
    await p.locator('.forum-post').first().waitFor(); await look('Forum')
    await press(p.getByRole('button', { name: 'New post' }).first()); await p.waitForTimeout(300); await look('Forum, a new post')
  } },
  { name: 'voice', walk: async (at) => {
    const { p, press, look, s, touch } = at
    await p.routeWebSocket(/\/client\/voice/, () => {})
    await at.f.go(p, `#/c/${s.lounge.id}`)
    // The app has a call's line itself: it opens here too, and nobody speaks on it. (One that does not open the page gives up after 15 s.)
    if (touch) await p.evaluate(() => {
      const app = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: { channel: { onmessage: (said: object) => void } }) => Promise<unknown> } }).__TAURI_INTERNALS__, { invoke } = app
      app.invoke = async (cmd, args) => (cmd === 'voice_open' ? args.channel.onmessage({ __voice: 'open' }) : invoke(cmd, args))
    })
    const join = p.getByRole('button', { name: 'Join voice' })
    await join.waitFor(); await look('Voice room')
    await press(join); await p.locator('.voice-controls').first().waitFor(); await look('In a call')
    await press(p.getByRole('button', { name: 'Show chat' }).first()); await p.waitForTimeout(400); await look('In a call, its chat')
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, at.f.demo.website.id)
    await p.locator('.voice-strip, .call-pill').first().waitFor(); await look('In a call, another chat')
  } },
  // A talk to a thread, from the circle to why it ended. In a browser: the app's own call has its line there, not on a socket.
  { name: 'a talk', browser: true, kept: { 'voice:mute': '0' }, walk: async (at) => {
    const { p, f, press, look } = at, voice = '123456789012345678'
    const thread = await f.demo.kimaki.threads.create({ name: 'The winter timetable of the harbour and all its ferries' }) as ThreadChannel
    await thread.send('Which boats are you asking about?')
    let line: WebSocketRoute | undefined
    const tell = (op: string, more: object = {}) => line!.send(JSON.stringify({ op, ...more }))
    // On the prototype: WebKit makes `navigator.mediaDevices` anew, without what was put on it.
    await p.context().addInitScript(() => { MediaDevices.prototype.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream })
    await p.routeWebSocket(/\/client\/voice/, (ws) => { line = ws; ws.onMessage(() => {}) })
    await rewriteState(p, (state) => ({ ...state, talk: voice }))
    await chat(at, thread.id)
    await press(p.locator('.talk-button')); await waitFor(() => line)
    const face = p.locator('.call-bubble-face')
    await face.waitFor(); await look('A talk, its circle')
    await press(face); await p.locator('.call-bubble[data-open]').waitFor(); await p.waitForTimeout(500); await look('A talk, its buttons')
    // They fold by themselves after some idle seconds, and a look can take longer.
    if (!await p.locator('.call-bubble[data-open]').count()) { await press(face); await p.locator('.call-bubble[data-open]').waitFor() }
    await press(face); await p.locator('.talk-screen').waitFor(); await p.waitForTimeout(500)
    const says = async (label: string, where: string) => { await p.locator('.talk-stage-state b', { hasText: label }).waitFor(); await look(`A talk, ${where}`) }
    tell('speed', { rate: 1.25, hold_rate: 1.75, hold: false }); await says('Listening', 'listening')
    tell('open', { text: 'Move the first boat of the morning up by half an hour, and then I think we' }); tell('error', { message: 'The voice was gone for a moment.' }); await p.getByRole('button', { name: 'Hold', exact: true }).waitFor(); await look('A talk, what he says')
    await press(p.getByRole('button', { name: 'Hold', exact: true })); await says('On hold', 'on hold')
    await press(p.getByRole('button', { name: 'Resume', exact: true })); tell('open', { text: '' })
    await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: 'Move the first boat of the morning up by half an hour, and tell the others.', extra: { talk: true } }); await says('Thinking', 'before the answer')
    await thread.send('┣ read _timetable.md_'); await says('Working', 'at work')
    await thread.send(Array.from({ length: 6 }, () => 'The first boat now leaves at half past six, and the others keep their hours.').join(' '))
    tell('speaking', { user_id: voice, speaking: true }); await says('Speaking', 'the answer')
    tell('speaking', { user_id: voice, speaking: false }); await thread.send('-# *harbour ⋅ main ⋅ 9s ⋅ 12% ⋅ claude-opus-5-6 ⋅ build*')
    await press(p.locator('.talk-screen-control').nth(0)); await says('Muted', 'muted')
    await press(p.locator('.talk-screen-control').nth(1)); await says('Speaker off', 'without sound')
    tell('error', { message: 'Your voice does not reach the hub.' }); await p.getByText('Your voice does not reach the hub.').waitFor(); await look('A talk, what went wrong')
    await press(p.getByRole('button', { name: 'Minimise' })); await face.waitFor()
    await line!.close({ code: 4001, reason: '' }); await p.locator('.talk-ended').waitFor(); await look('A talk that ended')
  } },
  { name: 'a talk without a microphone', browser: true, walk: async (at) => {
    const { p, f, press, look } = at
    await p.context().addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError')) })
    await p.routeWebSocket(/\/client\/voice/, (ws) => { ws.onMessage(() => {}) })
    await rewriteState(p, (state) => ({ ...state, talk: '123456789012345678' }))
    await chat(at, at.s.pier.id)
    await press(p.locator('.talk-button')); await press(p.locator('.call-bubble-face')); await press(p.locator('.call-bubble-face'))
    await p.locator('.talk-stage-state b', { hasText: 'No microphone' }).waitFor(); await p.waitForTimeout(500); await look('A talk without a microphone')
  } },
  { name: 'out of reach', walk: async (at) => {
    const { p, look, f, touch } = at, gap = await hubGap(f, p, touch, { refuse: true })
    await chat(at, f.demo.website.id)
    // An emoji that was not in yet stays an empty box while the hub is away. What is out of sight is not asked for.
    await p.waitForFunction(() => [...document.images].every((one) => { const { top, bottom } = one.getBoundingClientRect(); return one.complete || bottom <= 0 || top >= innerHeight }))
    await gap.away()
    await p.locator('.offline-notice').waitFor(); await look('The hub does not answer')
  } },
  { name: 'refused', walk: async (at) => {
    const { p, look, f, touch } = at, box = p.locator('.app > .chat .composer textarea').first()
    await p.route('**/client/channels/*/messages', (r) => r.request().method() === 'POST' ? r.fulfill({ status: 403, json: { message: 'You cannot write there' } }) : r.fallback())
    await chat(at, f.demo.website.id)
    await box.fill('Is the harbour open?')
    await (touch ? p.locator('.composer .send').first().tap() : box.press('Enter'))
    await p.locator('.send-failed, .upload-line-act').first().waitFor(); await look('A message that did not go')
  } },
  // --- a thread's page and the Workspace
  { name: 'page of a thread', walk: async (at) => {
    const { p, press, look, s, screen, f } = at
    await chat(at, s.pier.id)
    if (screen === 'computer') {
      await press(p.locator('.chat-header').getByRole('button', { name: 'More', exact: true })); await look('Menu of a thread, its agent')
      await press(p.getByRole('menuitem', { name: /^Context/ })); await p.locator('.sheet-fly .sheet-title').waitFor(); await look('Menu of a thread, asked before its context is compacted')
      await p.keyboard.press('Escape'); await shut(at, p.locator('.sheet'))
      await press(p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true })); await p.locator('.members-panel .member').first().waitFor()
    } else {
      await press(p.locator('.chat-header .chat-title')); await p.locator('.agent-card').first().waitFor(); await look('Page of a thread, its agent')
      await press(p.locator('.channel-panel').getByRole('tab', { name: 'Members' })); await p.locator('.agent-card').first().waitFor({ state: 'detached' })
    }
    await look('Page of a thread, its members')
    await chat(at, f.demo.website.id)
    if (screen === 'computer') {
      for (const name of ['Threads', 'Pinned Messages', 'Members']) { await press(p.locator('.chat-header').getByRole('button', { name, exact: true })); await p.waitForTimeout(300); await look(name) }
      return
    }
    await press(p.locator('.chat-header .chat-title'))
    const tabs = p.locator('.channel-panel').getByRole('tab')
    await tabs.first().waitFor()
    for (let i = 0, n = await tabs.count(); i < n; i++) { await press(tabs.nth(i)); await p.waitForTimeout(300); await look(`Page of a channel, ${(await tabs.nth(i).innerText()).trim()}`) }
  } },
  { name: 'workspace', walk: async (at) => {
    const { p, press, look, s, f, screen } = at, pane = p.locator('.workspace-pop')
    await p.route('**/kit/**', (r) => r.continue())
    for (const item of ['timetable', 'notes', 'order', 'stand', 'shop', 'docs']) {
      await f.go(p, `#/c/${s.cards.id}?w=${item}`)
      await pane.waitFor(); await p.waitForTimeout(700); await look(`Workspace, ${item}`)
    }
    await f.go(p, `#/c/${s.cards.id}?w=timetable`); await pane.waitFor()
    await press(pane.locator('.wsp-title')); await p.waitForTimeout(400); await look('Workspace, its list')
    await p.keyboard.press('Escape')
    await f.go(p, `#/c/${s.pier.id}?w=plan-1`); await pane.waitFor()
    await press(pane.locator('.wsp-title')); await p.getByLabel('Search the Workspace').fill('Plan'); await p.waitForTimeout(300); await look('Workspace, a search in its list')
    await p.keyboard.press('Escape')
    await f.go(p, `#/c/${s.cards.id}?w=timetable&v=1`); await pane.waitFor(); await p.waitForTimeout(500); await look('Workspace, an older version')
    await f.go(p, `#/c/${s.cards.id}?w=order`); await press(pane.getByRole('button', { name: 'Ask for a change' })); await p.waitForTimeout(300); await look('Workspace, an email asked back')
    if (screen !== 'phone') { await f.go(p, `#/c/${s.mill.id}`); await press(p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true })); await pane.locator('.wsp-empty > .empty').waitFor(); await look('Workspace, nothing in it') }
  } },
  // --- panels
  { name: 'agents', walk: async (at) => {
    const { p, press, look, touch } = at
    await kept(at)
    for (const tab of ['Today', 'Asked', 'Running', 'Waiting', 'Failed', 'Scheduled'] as const) {
      await (tab === 'Today' ? panel(at, tab) : openDashboardTab(p, tab, touch)); await p.waitForTimeout(400); await look(`Agents, ${tab}`)
      if (tab === 'Today') { await press(p.locator('.today .today-more').first()); await p.waitForTimeout(300); await look('Agents, the rest of a day') }
      if (tab === 'Running') {
        await press(p.locator('.run-select')); await press(p.getByRole('checkbox', { name: /^Select .* group$/ }).first())
        await p.locator('.run-bar').waitFor(); await look('Agents, runs picked')
        await press(p.locator('.run-select'))
      }
    }
  } },
  { name: 'machines', walk: async (at) => {
    const { p, press, look, touch } = at
    for (const tab of ['Stats', 'Services', 'Logs', 'Usage'] as const) {
      await (tab === 'Stats' ? panel(at, tab) : openDashboardTab(p, tab, touch)); await p.waitForTimeout(500); await look(`Machines, ${tab}`)
      if (tab === 'Services') { await press(p.locator('.machines-panel .service-row').first()); await p.waitForTimeout(400); await look('Machines, one service'); await p.locator('.machines-panel').getByRole('button', { name: /^Back/ }).first().dispatchEvent('click').catch(() => {}) }
      if (tab === 'Logs') { await press(p.locator('.machines-panel .log-row').first()); await p.waitForTimeout(300); await look('Machines, a line of a log'); await p.locator('.log-tools input').fill('run'); await p.waitForTimeout(300); await look('Machines, a search in a log') }
    }
  } },
  { name: 'usage and terminal', walk: async (at) => {
    await fleet(at)
    for (const [page, title] of [['terminal', 'Terminal'], ['usage', 'Usage']] as const) { await at.f.go(at.p, `#/x/${page}`); await at.p.waitForTimeout(800); await at.look(`${title}, its page`) }
    const since = midnight() - DAY, used = [{ from: since + 9 * HOUR, to: since + 10 * HOUR }]
    await at.p.route(/\/client\/telemetry\/timeline(\/\w+)?(\?|$)/, (r) => r.fulfill({ json: r.request().url().includes('/day') ? { since, lanes: [{ id: 'd1', name: 'pocket phone', minutes: 60, used, offline: [{ from: since + 9.2 * HOUR, to: since + 9.3 * HOUR }], slow: [{ from: since + 9.6 * HOUR, to: since + 9.7 * HOUR }], wrong: [since + 9.8 * HOUR] }], most: [{ what: 'a chat', n: 12 }, { what: 'Settings', n: 3 }], again: [] }
      : r.request().url().includes('/lines') ? { lines: [{ at: used[0]!.from, text: 'Opened a chat' }], total: 40 } : { days: Array.from({ length: 30 }, (_, i) => ({ since: since - (28 - i) * DAY, devices: [{ name: 'pocket phone', minutes: 60 }] })) } }))
    await at.press(at.p.locator('.usage').getByRole('tab', { name: 'Timeline' })); await at.p.locator('.tl-strip').waitFor()
    await at.press(at.p.getByRole('button', { name: 'Day before' })); await at.p.locator('.tl-used').first().dispatchEvent('click'); await at.p.waitForTimeout(400); await at.look('Usage, a day')
  } },
  { name: 'a terminal another device opens', walk: async (at) => {
    await fleet(at, { confirm_on: [{ id: 'd9', name: 'pocket phone' }] })
    await at.f.go(at.p, '#/x/terminal'); await at.p.locator('.tm-setup .confirm-elsewhere').waitFor(); await at.look('Terminal, for another device')
  } },
  // The app has a socket of its own, which nothing stands in for here.
  { name: 'a live shell', browser: true, kept: { 'open-shells': '["studio"]' }, walk: async (at) => {
    const { p, look } = at
    await fleet(at)
    await p.route('**/client/machines/studio/terminal', (r) => r.fulfill({ json: { hub_on: true, machine_on: true, switches: true, online: true, session: { left: true } } }))
    await p.route('**/client/machines/studio/terminal/back', (r) => r.fulfill({ json: { session: '1', token: 'made-up', open_ms: MIN } }))
    await p.routeWebSocket(/\/client\/terminal/, (ws) => { ws.send(JSON.stringify({ t: 'live' })); ws.send(Buffer.from('$ ')) })
    await chat(at, at.f.demo.website.id)
    await p.locator('.shell-mark-where').first().waitFor({ state: 'attached' }); await look('A live shell, elsewhere')
    await at.f.go(p, '#/x/terminal'); await p.locator('.terminal-page .tm-end').first().waitFor(); await look('A live shell')
  } },
  { name: 'inbox', walk: async (at) => {
    const { p, press, look, f, touch } = at
    await kept(at)
    await channels(at)
    await press(p.locator('.inbox-button').first())
    const inbox = p.locator('.inbox-panel')
    await inbox.waitFor(); await p.waitForTimeout(500); await look('Inbox')
    const tabs = inbox.getByRole('tab')
    for (let i = 0, n = await tabs.count(); i < n; i++) { await press(tabs.nth(i)); await p.waitForTimeout(400); await look(`Inbox, ${(await tabs.nth(i).innerText()).trim().split('\n')[0]}`) }
    if (touch) for (const name of ['Bookmarks', 'Reminders']) { await press(inbox.getByRole('button', { name, exact: true })); await p.waitForTimeout(600); await look(`Inbox, ${name}`); await press(p.locator('.panel-back').last()); await p.waitForTimeout(500) }
    await f.go(p, '#/inbox'); await p.waitForTimeout(500); await look('Mentions')
  } },
  { name: 'search', walk: async (at) => {
    const { p, press, look, screen } = at
    await chat(at, at.f.demo.website.id)
    if (screen === 'computer') await p.keyboard.press('Control+f'); else await press(p.locator('.chat-header [aria-label="Search messages"]:visible').first())
    await p.locator('.search-panel').waitFor(); await look('Search')
    await p.getByRole('textbox', { name: 'Search messages' }).first().fill('harbour'); await p.waitForTimeout(800); await look('Search, what it found')
    const filters = p.locator('.search-panel').getByRole('button', { name: 'Filters', exact: true })
    if (await filters.count()) { await press(filters); await p.waitForTimeout(400); await press(p.getByRole('button', { name: 'Add date' })); await look('Search, its filters') }
  } },
  { name: 'profile', walk: async (at) => {
    const { p, press, look, f } = at
    await chat(at, f.demo.thread.id)
    await press(p.locator('.app > .chat .message .author').last())
    await p.locator('.profile, .profile-sheet').first().waitFor(); await look('Profile of a bot')
  } },
  { name: 'his own card', walk: async (at) => {
    const { p, press, look } = at
    await channels(at)
    await press(p.locator('.user-panel-me')); await p.locator('.self-card, .profile-dock').first().waitFor(); await look('His own card')
    if (at.screen === 'computer') { await press(p.getByRole('button', { name: /^Status:/ })); await pick(at, 'Set Custom Status') } else await press(p.getByRole('button', { name: 'Set Custom Status' }))
    await p.waitForTimeout(400); await look('Dialog, a status of his own')
  } },
  { name: 'direct messages', walk: async (at) => {
    const { p, press, look } = at
    await channels(at)
    await press(p.getByRole('button', { name: 'Direct messages' }).first())
    await p.getByText('No direct messages yet').first().waitFor(); await look('Direct messages')
    const start = p.getByRole('button', { name: 'Find or start a conversation' }).first()
    if (await start.count()) { await press(start); await p.waitForTimeout(300); await look('Quick switcher') }
  } },
  // --- settings
  { name: 'settings', walk: async (at) => {
    const { p, press, look } = at
    // An update waits on the hub, with more in it than its page shows at once. Of his devices with the app one is up to date, one is closed and one is too old.
    const ui = { seq: 12, commit: 'c'.repeat(40) }, since = clock()
    const app = (name: string, platform: string, version: string, at = since, more: object = {}) => ({ id: `app-${name}`, name, created_at: since - 40 * DAY, last_seen_at: at, current: false, online: at === since, push: true, kind: 'app', app: { version, build: null, platform, ui: { ...ui, source: 'bundle' }, at }, ...more })
    await p.route('**/client/devices', async (r) => {
      const response = await r.fetch(), { devices } = await response.json() as { devices: object[] }
      await r.fulfill({ response, json: { devices: [...devices, app('Studio', 'macos', '0.2.114', since, { loaded: { ...ui, at: since } }), app('Kitchen iPad', 'ios', '0.2.114', since - 3 * DAY), app('Attic', 'windows', '0.2.50')] } })
    })
    const change = (n: number, title: string, day = 29) => ({ commit: String(n).repeat(40), date: `2026-11-${day}T10:00:00Z`, title, notes: [] })
    const available = [change(1, 'A clearer voice', 30), change(2, 'The tide table opens at the hour it is now, also on a phone that was asleep since the day before', 30), change(3, 'Boats go by the day they were last out'), change(4, 'Pier notes can be searched'), change(5, 'The lamps can be dimmed', 28)]
    await p.route('**/client/hub/update', (r) => r.fulfill({ json: { reach: { pages: true, apps: 'bundles', ui: { ...ui, least: '0.2.100' } }, mode: 'notify', run: null, checked: { supported: true, checked_at: clock() - 240_000, current: change(9, 'Queued messages wait their turn', 27), target: '1'.repeat(40), available, blocked: null } } }))
    const strength = { recommended: false, off: null, download_gb: 1.1, memory_gb: 2.5 }
    await p.route('**/client/talk/setup', (r) => r.fulfill({ json: { state: 'on', strength: 'light', voice: 'af_heart', options: [{ ...strength, id: 'best', recommended: true, card_gb: 2.8 }, { ...strength, id: 'light' }] } }))
    await p.route('**/client/secrets', (r) => r.fulfill({ json: { secrets: [{ name: 'HARBOUR_TOKEN', machines: ['studio'], created_at: clock() - 9 * DAY, updated_at: clock() - 9 * DAY, last_used: null }] } }))
    await fleet(at)
    await passes(at)
    await settings(at)
    await pages(at, 'Settings', {
      Devices: async (body) => {
        if (at.screen === 'phone') await press(body.getByRole('button', { name: 'Add a device' }))
        await press(p.getByRole('button', { name: 'Make a code', exact: true }).first()); await p.waitForTimeout(400); await look('Settings, Devices, a new one')
        // His other devices can connect from now on, and the page has a code that they read.
        await p.route('**/client/devices/pair', (r) => r.fulfill({ json: { id: 'a', places: 1, taken: [], code: 'K7M2QX', expires_at: clock() + 600_000, hub: { name: 'lighthouse.example.com', short: 'lighthouse' }, qr: `http://203.0.113.7:47080/?code=ABCDEFGHJK&h=lighthouse.example.com&p=47443&fp=${'ab12'.repeat(16)}`, app_link: 'vocorum://pair?code=ABCDEFGHJK', downloads: [] } }))
        await p.route('**/client/setup/reach', (r) => r.fulfill({ json: { state: 'open', network: 'tailscale', again: false, failed: null, browser: null } }))
        await p.getByRole('img', { name: 'Pairing QR code' }).waitFor(); await look('Settings, Devices, a code')
        await press(p.getByRole('button', { name: 'Advanced setup' })); await p.waitForTimeout(400); await look('Settings, Devices, a code, Advanced setup')
      },
      Secrets: async (body) => { await body.locator('input, .settings-item').first().waitFor().catch(() => {}); await look('Settings, Secrets') },
      Appearance: async (body) => {
        if (at.screen === 'phone') await press(body.getByRole('button', { name: /^Wallpaper/ }))
        await body.getByLabel('Wallpaper picture').setInputFiles(PICTURE); await body.locator('.wallpaper-preview').waitFor(); await look('Settings, Appearance, a wallpaper')
        await press(body.getByRole('button', { name: 'Remove', exact: true })); await body.locator('.wallpaper-preview').waitFor({ state: 'detached' })
      },
      Updates: async (body) => {
        if (at.screen === 'phone') return
        for (const fold of ['.changelog-more', '.update-auto summary', '.update-devices summary']) await press(body.locator(fold).first())
        await p.waitForTimeout(400); await look('Settings, Updates, unfolded')
      },
    })
  } },
  // Its row in Settings leads out of them, to a page.
  { name: 'help', walk: async (at) => {
    const { p, screen, press, look } = at, phone = screen === 'phone'
    await films(p)
    await at.f.go(p, '#/x/help'); await p.locator('.help-cards .help-card').first().waitFor(); await look('Help')
    const search = p.getByRole('searchbox', { name: 'Search in Help' })
    await search.fill('voice'); await p.locator('.help-hit').first().waitFor(); await look('Help, what a search found')
    await search.fill('zzqx'); await p.locator('.help-none').waitFor(); await look('Help, nothing found'); await search.fill('')
    if (phone) { await press(p.locator('.help-groups .settings-phone-row').first()); await p.locator('.help-groups.one').waitFor(); await look('Help, one group') }
    const row = (title: string) => p.locator('.help-row', { hasText: title }).first()
    await press(row('Draw on a picture it made')); await p.locator('.help-needs').waitFor(); await look('Help, a topic that needs something')
    await press(row('Give an agent a job')); await p.locator('.help-needs').waitFor({ state: 'detached' }); await look('Help, a topic')
    await press(p.getByRole('button', { name: 'Show me' })); await p.locator('.walk-card').waitFor(); await p.waitForTimeout(400); await look('Help, Show me')
  } },
  { name: 'server settings', walk: async (at) => {
    const { p, press, look } = at
    await channels(at)
    await press(p.locator('.side-title')); await pick(at, 'Server Settings')
    await pages(at, 'Server Settings', {
      Members: async (body) => { await press(body.getByRole('button', { name: 'Invite a person' })); await p.waitForTimeout(300); await look('Server settings, Members, an invite') },
      Roles: async (body) => { const add = body.getByRole('button', { name: /^(Create|New|Add)/ }).first(); if (await add.count()) { await press(add); await p.waitForTimeout(400); await look('Server settings, Roles, one role') } if (at.screen === 'phone') { await press(body.getByRole('button', { name: /^Role Colour/ })); await p.waitForTimeout(400); await look('Server settings, Roles, its colour') } },
      Channels: async (body) => {
        if (at.screen !== 'phone') return
        await menu(at, body.locator('.settings-item[data-row]').first()); await look('Menu, a channel in Server settings'); await shut(at, p.locator('.sheet-layer'))
      },
    })
  } },
  { name: 'channel settings', walk: async (at) => {
    await channels(at)
    await menu(at, at.p.locator('.sidebar .channel', { hasText: 'website' }).first()); await pick(at, /^Edit Channel$/i)
    await pages(at, 'Channel Settings', {
      // Its Save stands beside the field once there is something to save.
      Overview: async (body) => {
        const field = body.locator('.settings-field-row input, .settings-field-row textarea').first(), was = await field.inputValue()
        await field.fill('harbour'); await body.locator('.settings-field-row .button').first().waitFor()
        await at.look('Channel settings, a name not saved'); await field.fill(was)
      },
    })
  } },
  { name: 'settings of a forum', walk: async (at) => {
    await channels(at)
    await menu(at, at.p.locator('.sidebar .channel', { hasText: 'ideas' }).first()); await pick(at, /^Edit (Channel|Forum)$/i)
    await pages(at, 'Forum settings')
  } },
  // --- dialogs
  { name: 'dialogs of the server', walk: async (at) => {
    const { p, press, look } = at
    const from = async (item: string | RegExp, name: string | RegExp) => {
      await press(p.locator('.side-title')); await allOfIt(p); await pick(at, item)
      await dialog(at, name).waitFor(); await look(`Dialog, ${item}`)
      await shut(at, p.getByRole('dialog'))
    }
    await fleet(at)
    await channels(at)
    await from('Create Channel', 'Create Channel')
    await from('Create Category', 'Create Category')
    await from('Manage Threads', /Threads/)
  } },
  { name: 'new project', on: ['computer'], walk: async (at) => {
    await fleet(at)
    await channels(at)
    await at.p.locator('.category-add').first().dispatchEvent('click')
    await at.p.getByRole('dialog').last().waitFor(); await at.look('Dialog, a new project')
  } },
  { name: 'dialogs of a thread', walk: async (at) => {
    const { p, look } = at, one = p.locator('.sidebar [data-thread-row]').first()
    await channels(at, at.f.demo.kimaki.id)
    await menu(at, one); await pick(at, /^(Rename|Edit Thread)$/); await p.waitForTimeout(400)
    await look('Rename a thread')
  } },
  { name: 'sign out', walk: async (at) => {
    const { p, press, look } = at
    await settings(at)
    const out = p.locator('.settings-nav-item, .settings-phone-row, .settings-phone-group button', { hasText: 'Log Out' }).first()
    await press(out); await p.waitForTimeout(400); await look('Dialog, Log Out')
  } },
  { name: 'add a server', walk: async (at) => {
    const { p, press } = at
    await channels(at)
    await press(p.locator('.rail').getByRole('button', { name: 'Add a Server' })); await dialog(at, 'Create Your Server').waitFor(); await at.look('Dialog, a server of his own')
  } },
  { name: 'shortcuts', on: ['computer'], walk: async (at) => { await chat(at, at.f.demo.website.id); await at.p.keyboard.press('Control+/'); await at.p.getByRole('dialog').waitFor(); await at.look('Keyboard shortcuts') } },
  { name: 'friends', walk: async (at) => {
    const { p, press, look, f } = at
    await people(at)
    await channels(at, f.demo.thread.id)
    await p.locator('.access-line').waitFor(); await look('Full access, its line')
    await press(p.locator('.access-line').getByRole('button').first()); await p.waitForTimeout(400); await look('Full access')
  } },
  { name: 'a reader', walk: async (at) => {
    const { p, press, look, f } = at
    await people(at)
    await chat(at, f.demo.thread.id)
    await press(p.getByRole('button', { name: 'Sam reads this' })); await p.getByRole('menuitem').filter({ hasNotText: 'Stop' }).first().dispatchEvent('click')
    await p.locator('.person-page').waitFor(); await p.waitForTimeout(400); await look('Dialog, what is shared with Sam')
  } },
  { name: 'share', walk: async (at) => {
    const { p, press, look, f } = at
    await people(at)
    await channels(at, f.demo.thread.id)
    await menu(at, p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`)); await pick(at, 'Share with…')
    const ask = dialog(at, /^Share/)
    await ask.locator('.modal-footer').waitFor(); await ask.getByRole('radio', { name: 'Everything so far' }).dispatchEvent('click'); await p.waitForTimeout(400); await look('Dialog, Share with')
    await press(ask.getByRole('button', { name: 'Look' })); await dialog(at, /^What is in/).waitFor(); await look('Dialog, what is in it')
    await press(dialog(at, /^What is in/).getByRole('button', { name: 'Done' })); await p.waitForTimeout(400)
    await ask.getByRole('radio', { name: 'Someone new' }).dispatchEvent('click'); await ask.getByLabel('Name').fill('Robin')
    await press(ask.locator('button[type=submit]')); await dialog(at, /^Code for/).waitFor(); await look('Dialog, a code')
  } },
  { name: 'add a computer', walk: async (at) => {
    const { p, press, look, touch } = at
    // An iPhone and an iPad can hand the line to another app.
    if (touch) await p.addInitScript(() => Object.defineProperty(navigator, 'share', { configurable: true, value: async () => {} }))
    await people(at)
    await channels(at)
    await openDashboardTab(p, 'Stats', touch); await look('Machines, a new computer')
    await press(p.locator('.machines-panel').getByRole('button', { name: 'Add a computer' })); await dialog(at, 'Add a computer').waitFor(); await look('Dialog, add a computer')
    await press(dialog(at, 'Add a computer').getByRole('button', { name: 'Get a code' })); await dialog(at, 'Add a computer').getByLabel('Code', { exact: true }).waitFor(); await p.waitForTimeout(400); await look('Dialog, add a computer, its code')
  } },
  { name: 'docked chats', walk: async (at) => {
    const { p, press, look, f } = at
    await docked(at, { open: false })
    await f.go(p, '#/x/docked')
    await p.getByText('Docked chats are locked').waitFor(); await look('Docked chats, locked')
    await press(p.getByRole('button', { name: 'Unlock' })); await p.locator('.dock-step').waitFor(); await look('Docked chats, none')
    await press(p.locator('.dock-step').getByRole('button', { name: 'Invite someone' })); await dialog(at, /./).waitFor(); await look('Dialog, invite to a docked chat')
    await press(p.getByRole('button', { name: 'Make a link' })); await p.waitForTimeout(300); await look('Dialog, invite to a docked chat, its link')
  } },
  { name: 'a docked chat', walk: async (at) => {
    const { p, press, look } = at
    const sam = (one: Parameters<typeof dock>[0]) => list([dock({ label: 'Sam', devices: [mac, samsMac], ...one })])
    const now = async (one: Parameters<typeof dock>[0], where: string, seen: string) => { await change(p, { list: sam(one) }); await p.getByText(seen).first().waitFor(); await look(where) }
    await docked(at, { list: sam({ compared: false, state: 'waiting for the code', devices: [], compare: { step: 'compare', emoji: [0, 47, 22, 5, 61, 20, 36], decimals: [4821, 7310, 2956] } }), said: { 'dock-sam': { messages: [{ id: 'm1', device: samsMac.id, mine: false, text: 'Did the keys arrive?', at: clock() - HOUR, copiedFrom: null }], lines: [], more: false } } })
    await channels(at)
    await press(p.getByRole('button', { name: 'Direct messages' }).first())
    await p.locator('.dock-list .channel', { hasText: 'Sam' }).waitFor(); await look('Docked chats, their list')
    await press(p.locator('.dock-list .channel', { hasText: 'Sam' })); await p.getByText('They match').waitFor(); await look('Docked chat, the code')
    await now({}, 'Docked chat, who reads it', 'Start writing')
    await press(p.getByRole('button', { name: 'Start writing' })); await p.getByPlaceholder('Message Sam').waitFor(); await look('Docked chat')
    await now({ fault: { by: samsMac.id, code: 'out-of-step', repair: true } }, 'Docked chat, out of step', 'Make it anew')
    await now({ state: 'undocked', devices: [] }, 'Docked chat, undocked', 'Delete chat')
  } },
  // --- before the app
  { name: 'sign in', walk: async (at) => {
    const { p, f, look } = at
    await p.context().clearCookies()
    await p.goto(`${f.origin}/`)
    await p.getByRole('button').first().waitFor(); await look('Sign in')
  } },
  { name: 'sign in, the app', walk: async (at) => {
    const { p, f, look, press, touch } = at
    await p.context().clearCookies()
    if (!touch) await p.addInitScript('window.__TAURI_INTERNALS__ = { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async () => null }')
    await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.97', platform: touch ? 'ios' : 'linux', paired: false, signedOut: false, origin: null, device: null, pendingLink: null, features: [...(touch ? ['scan'] : []), 'pair-code', 'pair-advanced'] } }))
    await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
    await p.goto(`${f.origin}/`)
    await p.getByRole('button', { name: 'Enter code' }).waitFor(); await look('Sign in, the app')
    await press(p.getByRole('button', { name: 'Enter code' })); await p.getByRole('button', { name: 'Add this device' }).waitFor(); await look('Sign in, a code')
    await p.goto(`${f.origin}/`)
    await press(p.getByRole('button', { name: 'Advanced setup' })); await p.getByRole('button', { name: 'Add this device' }).waitFor(); await look('Sign in, advanced setup')
  } },
  { name: 'unreachable', walk: async (at) => { await at.p.route('**/client/auth/status', (r) => r.abort()); await at.p.goto(`${at.f.origin}/`); await at.p.getByRole('heading', { name: "Can't reach the hub" }).waitFor(); await at.look('The hub is not there') } },
]

export type Drawn = {
  /** `icon`: only an icon, whatever its class. `link`: words to press that stand by themselves, not in a sentence. */ kind: 'button' | 'icon' | 'link'; words: string; name: string; width: number; height: number; font: number; glyph: number
  /** The one button of a dialog's foot, or as wide as its form. */ alone: boolean; /** Stands in one of the places asked for. */ own: boolean; /** How many lines its words take. */ lines: number
  /** Where a finger has less than 44 of it, though neither a neighbour nor an edge is in the way. */ short: string
  /** A neighbour whose reach, which nobody sees, lies over what is drawn here. */ under: string
}
/** Every button drawn now, with words or an icon, as it is drawn and as a finger finds it; of a link only what the finger finds. */
export const drawnButtons = (p: Page, places: string): Promise<Drawn[]> => p.evaluate((places) => {
  // Tools a mouse brings up are read as well; under a finger they never come.
  const touch = matchMedia('(pointer: coarse)').matches
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: touch }) && el.getBoundingClientRect().width > 0
  const px = (v: string) => parseFloat(v) || 0
  const called = (el: Element) => `${el.localName}.${[...el.classList].join('.')}`
  const on = (r: DOMRect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  const at = (x: number, y: number) => document.elementFromPoint(x, y)
  // What hides what runs over its edge: a reach ends there as it does at the window's.
  const cuts = (el: Element) => { const s = getComputedStyle(el); return s.overflowX !== 'visible' || s.overflowY !== 'visible' }
  const past = (el: Element, x: number, y: number) => { for (let up = el.parentElement; up; up = up.parentElement) { const r = up.getBoundingClientRect(); if (cuts(up) && !on(new DOMRect(r.x + 1.5, r.y + 1.5, r.width - 3, r.height - 3), x, y)) return true } return !on(new DOMRect(0, 0, innerWidth, innerHeight), x, y) }
  const out = []
  for (const el of document.querySelectorAll<HTMLElement>('button, a[href], [role=button], .button')) {
    if (!shown(el) || el.matches('.visually-hidden, [role=tab], [role=radio], [role=checkbox], [role=switch], [role=option], [role^=menuitem]')) continue
    const s = getComputedStyle(el), words = el.innerText.trim().replace(/\s+/g, ' ').slice(0, 40), svg = el.querySelector('svg:not(.avatar svg)'), r = el.getBoundingClientRect()
    const kind = el.matches('.button') && words ? 'button' : el.matches('.icon-button, .button') || (!words && svg && r.width <= 64 && r.height <= 64) ? 'icon' : el.matches('.link-button') && s.display !== 'inline-block' ? 'link' : null
    if (!kind) continue
    const line = px(s.lineHeight) || px(s.fontSize) * 1.3, range = document.createRange()
    range.selectNodeContents(el)
    const middles = [...range.getClientRects()].filter((c) => c.width > 1 && c.height > 6).map((c) => (c.top + c.bottom) / 2).sort((a, b) => a - b)
    const x = r.left + r.width / 2, y = r.top + r.height / 2, mine = (hit: Element | null) => Boolean(hit && (hit === el || el.contains(hit)))
    let short = '', under = ''
    if (touch && mine(at(x, y))) {
      const far = (dx: number, dy: number, most: number) => { let n = 0; while (n < most && mine(at(x + dx * (n + 0.5), y + dy * (n + 0.5)))) n++; return n }
      for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
        if (mine(at(x - dx * 21.5, y - dy * 21.5)) && mine(at(x + dx * 21.5, y + dy * 21.5))) continue
        const there = far(dx, dy, 44), back = far(-dx, -dy, 44 - there)
        // A button that begins between two pixels gives a hair of it away.
        if (there + back >= 43) continue
        // Its own ground is in the way, not a neighbour: the reach could be larger.
        const loose = [[there, 1], [back, -1]].filter(([n, way]) => { const [a, b] = [x + dx * way! * (n! + 0.5), y + dy * way! * (n! + 0.5)], hit = at(a, b); return n! < 22 && hit?.contains(el) && !past(el, a, b) })
        if (loose.length) short = `${there + back} ${dx ? 'across' : 'up and down'}`
      }
      for (const [px, py] of [[x, r.top + 1], [r.right - 1, y], [x, r.bottom - 1], [r.left + 1, y]] as const) {
        const other = at(px, py)?.closest('.button, .icon-button, button, a[href]')
        if (other && other !== el && !other.contains(el) && !el.contains(other) && !on(other.getBoundingClientRect(), px, py)) under = called(other)
      }
    }
    out.push({
      kind: kind as Drawn['kind'], words: words || el.getAttribute('aria-label') || '', name: called(el), width: el.offsetWidth, height: el.offsetHeight, font: px(s.fontSize), glyph: svg ? Math.round(svg.getBoundingClientRect().height * 10) / 10 : 0,
      alone: Boolean(el.closest('.modal-footer')) || el.matches('.wide'), own: Boolean(el.closest(places)), lines: words ? 1 + middles.filter((m, i) => i > 0 && m - middles[i - 1]! > line * 0.6).length : 0, short, under,
    })
  }
  return out
}, places)

/** The system's own spring and glide, as the app asks for them on an iPhone and an iPad. Before the page is opened. */
export const apple = (p: Page) => p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })

/** Every surface on one screen, a few at a time: `read` is called on each. What could not be reached is said by name, for it was not read. */
export async function walkSurfaces(f: Fold, s: Filled, screen: Screen, read: (p: Page, where: string, surface: string) => Promise<unknown>, only = process.env['SURFACES'] ? new RegExp(process.env['SURFACES']) : null, size = SCREENS[screen], surfaces = SURFACES, first?: /** Before anything is opened on a page. */ (p: Page) => Promise<unknown>, atOnce = 3) {
  const touch = screen !== 'computer', again: Surface[] = []
  const left = surfaces.filter((one) => (!one.on || one.on.includes(screen)) && (!only || only.test(one.name)))
  const walk = async (one: Surface) => {
    const p = await f.page(size, { theme: 'dark', ...one.kept }, { touch, ios: touch && !one.browser })
    await first?.(p)
    let last = 'its start'
    const look = async (where: string) => { await atRest(p, '.app, .sheet, [role="dialog"], .side-panel, .wait-panel'); await read(p, where, one.name); last = where }
    // A mouse that stays where it pressed would bring up the card of what comes to lie under it.
    const press = async (at: Locator) => { await at.waitFor(); await atRest(p); await (touch ? at.tap() : at.click()); if (!touch) await p.mouse.move(SCREENS[screen].width / 2, 2) }
    try { await one.walk({ p, f, s, screen, touch, press, look }) } catch (error) { return `${one.name}, after ${last}: ${String(error).split('\n')[0]}` } finally { await p.context().close() }
    return null
  }
  const next = async () => { for (let one = left.shift(); one; one = left.shift()) if (await walk(one)) again.push(one) }
  await Promise.all(Array.from({ length: atOnce }, next))
  // On a busy computer a press can come to nothing: what was missed is walked once more, alone.
  const missed: string[] = []
  for (const one of again) { const why = await walk(one); if (why) missed.push(why) }
  return missed
}
