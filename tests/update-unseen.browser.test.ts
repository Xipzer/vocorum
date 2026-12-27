// Updates can restart the hub several times a day: nobody may see it. What is known
// at the stop is carried to the start (src/carried.ts) and stands until each bot has spoken for itself.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { openSqlite } from '../src/sqlite.ts'
import { behaviour, engine, startFold, webDir, type Fold } from './fold-kit.ts'
import { NO_CHAT, pairedDevice, waitFor } from './helpers.ts'
import { openDashboardTab } from './dashboard-tab.ts'

let f: Fold, hub: Hub, seq = 0, epoch = ''
const t = {} as Record<'works' | 'sleeps' | 'waits' | 'job' | 'types' | 'finished' | 'other' | 'rests', ThreadChannel>
const FEATURES = ['delivery', 'delivery-add', 'activity-v1', 'live', 'jobs']
const fromBot = async (route: string, method: string, body: unknown) => {
  const r = await fetch(`${hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) as any }
}
/** What a Kimaki says as it connects: hello, its queues and sleeps, and who runs. */
const began = Date.now() - 95_000, wakes = Date.now() + 3_600_000
const speaks = async (runs = true) => {
  await waitFor(async () => {
    const said = await fromBot('/hub/hello', 'POST', { features: FEATURES })
    epoch = said.body?.activityEpoch ?? said.body?.activity_epoch ?? said.body?.activity?.epoch ?? epoch
    return said.status === 200
  }, { timeout: 60_000 })
  expect((await fromBot('/hub/queues', 'PUT', { threads: [{ thread: t.sleeps.id, seq: ++seq, items: [], left: [], sleep: { until: wakes, reason: 'The build' } }] })).status).toBe(200)
  await reports(runs)
}
const reports = async (runs = true) => {
  const run = (id: string) => ({ id, running: true, workers: false, waiting: false, startedAt: began })
  const said = await fromBot('/hub/activity', 'PUT', { epoch, seq: ++seq, threads: runs ? [run(t.works.id), run(t.job.id), { id: t.rests.id, running: false, workers: true, waiting: false, background: 2 }] : [], ended: [{ id: t.finished.id, how: 'finished', at: began }] })
  expect(said).toMatchObject({ status: 200 })
}
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  hub = f.hub
  for (const [key, name] of Object.entries({ works: 'Trim the wick', sleeps: 'Wait for the build', waits: 'Pick a lens', job: 'Copy the charts', types: 'Paint the door', finished: 'Oil the hinge', other: 'Sweep the stairs', rests: 'Dry the sails' })) t[key as keyof typeof t] = await f.demo.kimaki.threads.create({ name })
  for (const thread of Object.values(t)) await thread.send('On it.')
  await t.works.send('-# ┣ bash _Measure the wick_')
  await t.works.send('-# thinking · 12s · The wick is too long')
  await t.waits.send({ content: '**Question:** Which lens?', components: [{ type: 1, components: [{ type: 2, custom_id: 'a', label: 'The wide one', style: 1 }, { type: 2, custom_id: 'b', label: 'The long one', style: 2 }] }] as never })
  await speaks()
  await fromBot(`/hub/threads/${t.job.id}/jobs/copy`, 'PUT', { state: 'running', label: 'Charts', value: 40, max: 100, unit: '%' })
}, 120_000)
afterAll(async () => { if (f) { if (hub !== f.hub) await hub.stop(); await f.stop().catch(() => {}) } })

/** The hub stops and another one starts on the same data and port, as an update does. */
const restart = async ({ away = 1500, holdMs, meanwhile }: { away?: number; holdMs?: number; meanwhile?: () => unknown } = {}) => {
  const port = hub.port, { paths, config } = hub.options
  await hub.stop()
  await meanwhile?.()
  await new Promise((r) => setTimeout(r, away))
  hub = new Hub({ paths, config, port, webDir, ...(holdMs && { holdMs, silence: { quiet: holdMs, gone: holdMs * 2 } }) })
  await hub.start()
}

type Seen = { at: number; where: string; what: string }
/** Every change of what is drawn, with when: words, classes, elements that come and go. */
const watch = (p: Page) => p.evaluate(() => {
  const w = window as any, seen: unknown[] = (w.seen = []), t0 = performance.now()
  const name = (n: Node | null): string => {
    const e = (n instanceof Element ? n : n?.parentElement) as Element | null
    const parts: string[] = []
    for (let x = e; x && x !== document.body && parts.length < 4; x = x.parentElement) parts.unshift(x.tagName.toLowerCase() + (typeof x.className === 'string' && x.className ? '.' + x.className.trim().split(/\s+/).join('.') : ''))
    const row = e?.closest('a, [role=treeitem], .channel, .member')
    return parts.join(' > ') + (row ? ` {${(row.textContent ?? '').slice(0, 24)}}` : '')
  }
  const brief = (n: Node) => (n instanceof Element ? n.outerHTML : n.textContent ?? '').slice(0, 160)
  w.watcher?.disconnect()
  w.watcher = new MutationObserver((all) => {
    const at = Math.round(performance.now() - t0)
    for (const m of all) {
      if (m.type === 'attributes') {
        const now = (m.target as Element).getAttribute(m.attributeName!)
        if (now !== m.oldValue) seen.push({ at, where: name(m.target), what: `${m.attributeName}: ${m.oldValue} > ${now}` })
      } else if (m.type === 'characterData') { if (m.oldValue !== m.target.textContent) seen.push({ at, where: name(m.target), what: `words: ${m.oldValue} > ${m.target.textContent}` }) }
      else for (const [sign, list] of [['+', m.addedNodes], ['-', m.removedNodes]] as const) for (const n of list) seen.push({ at, where: name(m.target), what: `${sign} ${brief(n)}` })
    }
  })
  w.watcher.observe(document.body, { subtree: true, childList: true, characterData: true, characterDataOldValue: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'aria-label', 'title', 'data-state', 'hidden', 'aria-hidden'] })
})
const seen = (p: Page) => p.evaluate(() => (window as any).seen as Seen[])

/** What moves with time alone, or is never drawn: clocks and ages, a box measured out of sight, a face loaded behind its letters. */
const still = (all: Seen[]) => all.filter((s) => !/working-for|\bage\b|<textarea[^>]*aria-hidden|<img hidden/.test(`${s.where} ${s.what}`) && !/^words: .*\d+ ?(s|m|min)\b.* > .*\d+ ?(s|m|min)\b/.test(s.what)).map((s) => `${s.at} ${s.where} ${s.what}`)

test.skipIf(!behaviour)('the hub restarts, and no dot, line, count or light changes while each bot is on its way back', async () => {
  const pages: Array<[string, Page]> = []
  const open = async (name: string, size: 'desktop' | 'phone', hash: string) => {
    const p = await f.page(size)
    await f.go(p, hash)
    pages.push([name, p])
    return p
  }
  await open('works', 'desktop', `#/c/${t.works.id}`)
  await open('types', 'desktop', `#/c/${t.types.id}`)
  await open('sleeps', 'desktop', `#/c/${t.sleeps.id}`)
  await open('waits', 'desktop', `#/c/${t.waits.id}`)
  await open('phone', 'phone', `#/c/${t.job.id}`)
  // Its agent rests, its work goes on: the ring in the lists, and the words and the count over the box.
  const rests = await open('rests', 'desktop', `#/c/${t.rests.id}`)
  await openDashboardTab(await open('running', 'desktop', NO_CHAT), 'Running')
  await reports()
  const steps = { run: 'r1', reasoning: { block: 'b1', offset: 0, text: 'The wick is too long by a third.' }, tools: [{ id: 't1', name: 'bash', title: 'Measure the wick', status: 'running' }] }
  expect((await fromBot(`/hub/live/${t.works.id}`, 'PUT', { seq: 1, ...steps })).status).toBe(200)
  await pages[0]![1].getByText('Measure the wick').first().waitFor({ state: 'attached' })
  await rests.getByText('In the background').first().waitFor()
  await t.types.sendTyping()
  await pages[0]![1].waitForTimeout(3000)
  for (const [, p] of pages) await watch(p)
  await restart()
  await pages[0]![1].waitForTimeout(3000)
  await speaks()
  // The run goes on where it was: its next words follow those the last hub had.
  expect((await fromBot(`/hub/live/${t.works.id}`, 'PUT', { seq: 2, run: 'r1', reasoning: { block: 'b1', offset: steps.reasoning.text.length, text: '' } })).body).toMatchObject({ seq: 2, length: steps.reasoning.text.length })
  await t.types.sendTyping()
  await pages[0]![1].waitForTimeout(2500)
  for (const [name, p] of pages) expect.soft(still(await seen(p)), name).toEqual([])
  for (const [, p] of pages) await p.close()
}, 200_000)

// On a poor line the page may not hear that the hub restarts, or it takes long. The line over the box stands on what the
// agent last wrote, so its time has to stand too.
test.skipIf(!behaviour)('the hub is away for longer than the page keeps quiet, and the time of a run never falls', async () => {
  const p = await f.page('desktop')
  await reports()
  await f.go(p, `#/c/${t.works.id}`)
  await fromBot(`/hub/live/${t.works.id}`, 'PUT', { seq: 900, run: 'r9', reasoning: { block: 'b9', offset: 0, text: 'The wick is still too long.' }, tools: [{ id: 't9', name: 'bash', title: 'Measure it again', status: 'running' }] })
  await p.locator('.working-for').waitFor()
  await p.evaluate(() => {
    const w = window as any
    w.times = []
    const each = () => {
      const said = document.querySelector('.working-for')?.textContent ?? '', [, m, s] = /(?:(\d+)m)?\s*(?:(\d+)s)?$/.exec(said)!
      if (said) w.times.push(Number(m ?? 0) * 60 + Number(s ?? 0))
      requestAnimationFrame(each)
    }
    each()
  })
  await restart({ away: 12_000 })
  await speaks()
  await p.waitForTimeout(2500)
  const times = await p.evaluate(() => (window as any).times as number[])
  expect(times[0]).toBeGreaterThanOrEqual(95)
  expect(times.filter((x, i) => x < times[i - 1]!)).toEqual([])
  expect(times.at(-1)! - times[0]!).toBeGreaterThanOrEqual(12)
  await p.close()
}, 90_000)

// The nightly import ends with one for every server, and each change of a role or a channel sends one.
test.skipIf(!behaviour)('the rights in a server are read again, and no dot, line, count or time changes for the owner', async () => {
  const pages: Array<[string, Page]> = []
  for (const [name, size, id] of [['works', 'desktop', t.works.id], ['sleeps', 'desktop', t.sleeps.id], ['rests', 'desktop', t.rests.id], ['phone', 'phone', t.job.id]] as const) {
    const p = await f.page(size)
    await f.go(p, `#/c/${id}`)
    // His hub needs most of a second for the whole of it.
    await p.route(/\/client\/(state|overview)/, async (route) => { await new Promise((r) => setTimeout(r, 600)); await route.continue() })
    pages.push([name, p])
  }
  await reports()
  const [, works] = pages[0]!
  await works.locator('.working-for').waitFor()
  await works.waitForTimeout(2500)
  for (const [, p] of pages) await watch(p)
  await works.evaluate(() => {
    const w = window as any
    w.times = []
    const each = () => { w.times.push(document.querySelector('.working-for')?.textContent ?? 'gone'); requestAnimationFrame(each) }
    each()
  })
  for (let i = 0; i < 2; i++) {
    // The server's name says under a pointer that it asks: nothing he sees.
    hub.events.send('ACCESS_CHANGED', { guild_id: hub.options.config.guildId }, { guildId: hub.options.config.guildId! })
    await works.waitForTimeout(2500)
  }
  for (const [name, p] of pages) expect.soft(still(await seen(p)).filter((x) => !x.includes('Checking server access…')), name).toEqual([])
  const times = await works.evaluate(() => (window as any).times as string[])
  expect([...new Set(times)].filter((x) => !/^ · \d+m( \d+s)?$/.test(x))).toEqual([])
  for (const [, p] of pages) await p.close()
}, 120_000)

test.skipIf(!behaviour)('a run in a chat the owner may no longer read goes, and comes again with the right', async () => {
  const p = await f.page('desktop')
  await reports()
  await f.go(p, `#/c/${t.works.id}`)
  let may = true
  await p.route(`**/client/threads/${t.works.id}/live`, (r) => (may ? r.continue() : r.fulfill({ status: 403, json: { error: 'Missing access' } })))
  const says = async (run: string, title: string) => expect((await fromBot(`/hub/live/${t.works.id}`, 'PUT', { seq: ++live, run, reasoning: { block: run, offset: 0, text: 'The wick again.' }, tools: [{ id: run, name: 'bash', title, status: 'running' }] })).status).toBe(200)
  const rights = () => hub.events.send('ACCESS_CHANGED', { guild_id: hub.options.config.guildId }, { guildId: hub.options.config.guildId! })
  let live = 100
  await says('r7', 'Weigh the wax')
  const row = (title: string) => p.getByText(title).first()
  await row('Weigh the wax').waitFor({ state: 'attached' })
  may = false
  rights()
  await row('Weigh the wax').waitFor({ state: 'detached', timeout: 10_000 })
  may = true
  rights()
  await row('Weigh the wax').waitFor({ state: 'attached', timeout: 10_000 })
  await says('r8', 'Pour the wax')
  await row('Pour the wax').waitFor({ state: 'attached', timeout: 10_000 })
  await p.close()
}, 60_000)

test.skipIf(!behaviour)('a message sent to the queue meanwhile waits for the word of the bot', async () => {
  await reports()
  await restart({ away: 200 })
  const me = await pairedDevice(hub, 'sender')
  const send = () => me.fetch(`/client/channels/${t.works.id}/messages`, { method: 'POST', json: { content: 'Then the south light', delivery: 'queue' } })
  let answered = false
  const sent = send().then((r) => { answered = true; return r.status })
  await new Promise((r) => setTimeout(r, 1500))
  expect(answered).toBe(false)
  await speaks()
  expect(await sent).toBe(200)
}, 60_000)

test.skipIf(!behaviour)('nothing is queued for a bot that comes back and takes none now', async () => {
  await speaks()
  await restart({ away: 200 })
  const me = await pairedDevice(hub, 'asker')
  await waitFor(() => hub.twin.connectedGatewayTokens().size > 0, { timeout: 60_000 })
  const sent = me.fetch(`/client/channels/${t.works.id}/messages`, { method: 'POST', json: { content: 'And the north light', delivery: 'queue' } }).then((r) => r.status)
  await new Promise((r) => setTimeout(r, 1000))
  expect((await fromBot('/hub/hello', 'POST', { features: ['activity-v1'] })).status).toBe(200)
  expect(await sent).toBe(409)
  await speaks()
}, 90_000)

test.skipIf(!behaviour)('a computer that does not come back is shown gone, and its agents out of reach', async () => {
  const p = await f.page('desktop')
  await reports()
  await f.go(p, `#/c/${t.works.id}`)
  const line = p.locator('.footer-line[data-state="busy"]'), light = p.locator('.user-panel .system-light')
  await line.waitFor()
  // Its bot is let in no more: to the hub that is a computer that never comes back.
  await restart({ holdMs: 4000, meanwhile: async () => {
    // The hub's own SQLite: a second one in the same program lets go of the file only later, and takes the next hub's log with it.
    const db = openSqlite(hub.options.paths.hubDb)
    await db.execute("UPDATE bots SET secret_hash = 'another'")
    db.close()
  } })
  await p.waitForTimeout(1500)
  expect(await line.count()).toBe(1)
  await line.waitFor({ state: 'detached', timeout: 15_000 })
  // Out of reach, which is not the same as stopped.
  await p.locator('.status-line').getByText('is offline').waitFor()
  await expect.poll(() => light.getAttribute('aria-label'), { timeout: 10_000 }).toBe('Workstation offline')
  expect(fs.existsSync(path.join(hub.options.paths.root, 'carried.json'))).toBe(false)
  await p.close()
}, 90_000)

// Alone in a room for two hours, he no longer holds the update (VoiceRooms.holding).
test.skipIf(!behaviour || engine !== 'chromium')('a voice room he was alone in is open again after the restart, by itself, with its clock and his choice', async () => {
  const me = await pairedDevice(hub, 'maker')
  const room = await me.json(`/client/guilds/${hub.options.config.guildId}/channels`, { method: 'POST', json: { name: 'Lounge', type: 2 } })
  const p = await f.page('desktop', {})
  await f.go(p, `#/c/${room.id}`)
  await p.getByRole('button', { name: 'Join voice' }).click()
  const clock = p.locator('.voice-strip [role=timer]')
  await clock.waitFor()
  await expect.poll(() => clock.textContent()).toBe('0:04')
  expect(hub.voice.peopleIn(room.id)).toHaveLength(1)
  await p.evaluate(() => {
    const w = window as any
    w.gone = 0
    new MutationObserver(() => { if (!document.querySelector('.voice-strip [role=timer]')) w.gone++ }).observe(document.body, { subtree: true, childList: true })
  })
  await restart()
  await waitFor(() => hub.voice.peopleIn(room.id).length === 1, { timeout: 20_000 })
  expect(await p.evaluate(() => (window as any).gone)).toBe(0)
  await expect.poll(async () => Number((await clock.textContent())!.split(':')[1])).toBeGreaterThan(5)
  await p.getByRole('button', { name: /^(Leave|Disconnect)/ }).first().click()
  await waitFor(() => hub.voice.peopleIn(room.id).length === 0)
  await p.close()
}, 100_000)
