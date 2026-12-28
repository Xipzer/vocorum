// A new hub's owner gets an agent from the app: Connect an agent among the first steps, the Machines
// row of Setup and health, and the line under a first message nobody can answer. It asks before it
// starts, says how far it is, and on another device names the computer to go to.
// FOLD_SHOTS=before|after takes stills of the three places instead.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { Client, GatewayIntentBits } from 'discord.js'
import { initHub } from '../src/config.ts'
import { promised } from '../src/connect-machine.ts'
import { memberDevice, pairedDevice, rewriteState } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { behaviour, engine, ready, shots, signedContext, stage, startEmptyFold, stills, stepsOpen } from './fold-kit.ts'

type Local = { computer: string; needs: { downloadMb: number; diskMb: number } | null; short?: { freeMb: number; needMb: number } | null; gotMb: number | null; saved: number | null; here: boolean; machine: string | null; state: string; byHand: boolean; general: string | null; stage: string | null; failed: string | null }
let f: Awaited<ReturnType<typeof startEmptyFold>>
let home = ''
let casey: Awaited<ReturnType<typeof memberDevice>> | undefined
beforeAll(async () => {
  if (!ready) return
  f = await startEmptyFold()
  await stepsOpen(f)
  home = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
  // This hub's own first word on it, which would come over the ones these tests give their pages.
  f.hub.sessions.checkMachines()
}, 90_000)
afterAll(async () => { await f?.stop() })

/** The hub's own events say the same of its agent as the state such a page reads: another word of theirs, sent whenever a computer is looked at, came over it. */
const answers = async <T>(agent: 'connected' | 'none', of: () => Promise<T>) => {
  const { sessions } = f.hub, own = sessions.computers
  if (agent !== 'none') sessions.computers = async () => ({ agent, states: { 'studio-pc': agent } })
  try { return await of() } finally { sessions.computers = own }
}

const machine = async (p: Page, first: Partial<Local>) => {
  const s = { local: { computer: 'studio-pc', needs: { downloadMb: 190, diskMb: 600 }, gotMb: null, saved: null, ofMb: 190, here: true, machine: null, state: 'none', byHand: false, general: home, stage: null, failed: null, ...first } as Local, posts: 0, cancels: 0 }
  await p.route('**/client/setup/machine', (r) => {
    if (r.request().method() === 'POST') { s.posts++; s.local = { ...s.local, state: 'setup', stage: 'install', machine: 'studio-pc' } }
    if (r.request().method() === 'DELETE') { s.cancels++; s.local = { ...s.local, state: 'none', stage: null, machine: null, gotMb: null, saved: null } }
    return r.fulfill({ status: r.request().method() === 'POST' ? 202 : 200, json: s.local })
  })
  await rewriteState(p, (state) => ({ ...state, local_machine: s.local }))
  return s
}

// The disk was full, and it said to check the internet connection.
test.skipIf(!behaviour)('a computer without room for the agent says so, before and after a try', async () => {
  for (const first of [{ short: { freeMb: 300, needMb: 790 } }, { short: { freeMb: 300, needMb: 790 }, stage: 'failed', failed: 'install', machine: 'studio-pc' }]) {
    const p = await f.page('desktop')
    try {
      await machine(p, first)
      await f.go(p, `#/c/${home}`)
      await expect.poll(() => p.locator('.welcome-connect').innerText()).toContain('There is not enough space on Studio-pc: your agent needs 790 MB, and 300 MB are free.')
      expect(await p.locator('.welcome-connect').innerText()).not.toContain('internet')
    } finally { await p.context().close() }
  }
})

// The hub goes on by itself with what broke off, and the page stood there with "Try again" until it was loaded anew.
test.skipIf(!behaviour)('a page that says a try failed sees by itself that the hub goes on with it', async () => {
  const p = await f.page('desktop')
  try {
    const s = await machine(p, { stage: 'failed', failed: 'install', machine: 'studio-pc' }), card = p.locator('.welcome-connect')
    await f.go(p, `#/c/${home}`)
    await card.getByRole('button', { name: 'Try again' }).waitFor()
    s.local = { ...s.local, stage: 'install', failed: null, gotMb: 38 }
    await expect.poll(() => card.innerText(), { timeout: 8_000 }).toContain('38 of 190 MB')
    expect(s.posts).toBe(0)
  } finally { await p.context().close() }
})

// The button came back as it was, and nothing said that it still downloads.
test.skipIf(!behaviour)('a Cancel the hub refused is said', async () => {
  const p = await f.page('desktop')
  try {
    await machine(p, { state: 'setup', stage: 'install', machine: 'studio-pc', gotMb: 84 })
    await p.route('**/client/setup/machine', (r) => r.request().method() === 'DELETE' ? r.fulfill({ status: 500, json: {} }) : r.fallback())
    await f.go(p, `#/c/${home}`)
    const cancel = p.locator('.welcome-connect').getByRole('button', { name: 'Cancel' })
    await cancel.click()
    await p.locator('.snackbar.bad', { hasText: 'It was not cancelled.' }).waitFor()
    await cancel.waitFor()
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('a press the hub refused is over once it goes on all the same', async () => {
  const p = await f.page('desktop')
  try {
    const s = await machine(p, {})
    await p.route('**/client/setup/machine', (r) => r.request().method() === 'POST' ? r.fulfill({ status: 500, json: {} }) : r.fallback())
    await f.go(p, `#/c/${home}`)
    const card = p.locator('.welcome-connect')
    await card.getByRole('button', { name: 'Connect this computer' }).click()
    await p.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click()
    await expect.poll(() => card.innerText()).toContain('The hub could not start this. Try again.')
    // Begun from another device; heard here when the line is back.
    s.local = { ...s.local, state: 'setup', stage: 'install', machine: 'studio-pc', gotMb: 60 }
    for (const socket of f.hub.events['sockets'].keys()) socket.terminate()
    await expect.poll(() => card.innerText(), { timeout: 20_000 }).toContain('60 of 190 MB')
    expect(await card.innerText()).not.toContain('could not start')
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('it asks first, shows each stage, and a failure can be tried again', async () => {
  const p = await f.page('desktop')
  try {
    const s = await machine(p, {})
    await f.go(p, `#/c/${home}`)
    const card = p.locator('.welcome-connect')
    // First in the list; the rest of the row still opens Setup and health.
    expect(await p.locator('.welcome-step b').first().innerText()).toBe('Connect an agent')
    expect(await p.locator('.start-steps').innerText()).not.toContain('Once Home is set up')
    // (The row's own button lies over its icon.)
    await card.locator('.welcome-icon').click({ force: true })
    await p.locator('[data-check="bots"]').waitFor()
    expect(s.posts).toBe(0)
    await p.keyboard.press('Escape')
    await p.locator('[data-check="bots"]').waitFor({ state: 'detached' })
    await card.getByRole('button', { name: 'Connect this computer' }).click()
    const ask = p.getByRole('dialog', { name: 'Connect studio-pc?' })
    expect(await ask.innerText()).toContain('It needs Kimaki, a free program: 190 MB to download, 600 MB on disk.')
    await p.keyboard.press('Escape')
    expect(s.posts).toBe(0)
    await card.getByRole('button', { name: 'Connect this computer' }).click()
    await p.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click()
    await expect.poll(() => card.innerText()).toContain('Downloading Kimaki')
    expect(s.posts).toBe(1)
    expect(await card.getByRole('button', { name: /Connect this|Try again/ }).count()).toBe(0)
    s.local = { ...s.local, gotMb: 84 }
    await expect.poll(() => card.innerText(), { timeout: 5_000 }).toContain('84 of 190 MB.')
    const [bar, filled] = await Promise.all(['.connect-progress', '.connect-progress > i'].map((at) => card.locator(at).evaluate((el) => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height } })))
    expect([bar!.height, filled!.height]).toEqual([4, 4])
    expect(filled!.width / bar!.width).toBeCloseTo(84 / 190, 1)
    // On Windows and a Mac its files are then saved one by one, which can take minutes.
    s.local = { ...s.local, gotMb: 190, saved: 0.426 }
    await expect.poll(() => card.innerText(), { timeout: 5_000 }).toContain('Kimaki is downloaded. Saving it on this computer: 42%.')
    expect(await card.innerText()).not.toContain('MB.')
    expect(await card.locator('.connect-progress').evaluate((el) => el.firstElementChild!.getBoundingClientRect().width / el.getBoundingClientRect().width)).toBeCloseTo(0.426, 1)
    // Cancelled, and as before; then again.
    await card.getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => card.innerText()).toContain('No agent is connected yet.')
    expect(s.cancels).toBe(1)
    await card.getByRole('button', { name: 'Connect this computer' }).click()
    await p.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click()
    await card.getByRole('button', { name: 'Cancel' }).waitFor()
    s.local = { ...s.local, stage: 'start' }
    await expect.poll(() => card.innerText(), { timeout: 5_000 }).toContain('starting for the first time')
    s.local = { ...s.local, stage: 'failed', failed: 'start' }
    await expect.poll(() => card.innerText(), { timeout: 5_000 }).toContain('did not finish')
    // Its bot is made by then, so the hub knows a machine: the way on stays, after a reload too.
    let agent = 'setup'
    await rewriteState(p, (state) => ({ ...state, machines: ['studio-pc'], agent }))
    await p.reload()
    await card.getByRole('button', { name: 'Try again' }).waitFor()
    // Connected once and stopped since: no first step any more, and started again from Setup and health.
    agent = 'away'
    s.local = { ...s.local, state: 'away', stage: 'ready', failed: null }
    await p.reload()
    await p.locator('.channel-start').waitFor()
    await expect.poll(() => card.count()).toBe(0)
    await p.goto(`${f.origin}/settings/setup`)
    const row = p.locator('[data-check="bots"]')
    await row.getByRole('button', { name: 'Start it' }).waitFor()
    s.local = { ...s.local, byHand: true, stage: null }
    await p.goto(`${f.origin}/settings/setup`)
    await expect.poll(() => row.innerText()).toContain('The agent on Studio-pc is not running. Start Kimaki the way you set it up there.')
    expect(await row.getByRole('button', { name: /Start it|Connect/ }).count()).toBe(0)
  } catch (error) { if (shots) await p.screenshot({ path: path.join(shots, 'fault.png') }); throw error
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a step that copies says so where it was pressed, and says when it could not', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size)
    try {
      // Of a hub that cannot do it itself yet.
      const { local } = await machine(p, { here: false })
      await rewriteState(p, (state) => ({ ...state, local_machine: local, features: state.features?.filter((x) => x !== 'discord-bring') }))
      await p.addInitScript(() => {
        const clipboard = { text: '', refuse: false }
        Object.assign(window, { clipboard })
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { if (clipboard.refuse) throw new Error('refused'); clipboard.text = text } } })
      })
      await f.go(p, `#/c/${home}`)
      const step = p.locator('.welcome-step', { hasText: 'Move from Discord' }), said = step.getByRole('status')
      const icon = () => step.locator('svg').last().innerHTML()
      const before = await icon(), height = (await step.boundingBox())!.height
      if (size === 'phone') await step.tap()
      else await step.click()
      await expect.poll(() => said.innerText()).toBe('Copied')
      expect(await icon()).not.toBe(before)
      expect((await step.boundingBox())!.height).toBe(height)
      expect(await p.evaluate(() => (window as unknown as { clipboard: { text: string } }).clipboard.text)).toContain('docs/migrate-from-discord.md')
      await expect.poll(() => said.innerText()).toBe('Copy instructions for your AI agent')
      expect(await icon()).toBe(before)
      await p.evaluate(() => { (window as unknown as { clipboard: { refuse: boolean } }).clipboard.refuse = true })
      if (size === 'phone') await step.tap()
      else await step.click()
      await p.getByText('Could not copy. Try again.').waitFor()
      expect(await said.innerText()).not.toBe('Copied')
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!behaviour)('the first steps have their full height from their first frame, and never go back to asking', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size)
    try {
      const { local } = await machine(p, { here: false })
      let states = 0
      await rewriteState(p, (state) => ({ ...state, local_machine: ++states > 1 ? undefined : local }))
      const late = async (ms: number) => new Promise((done) => setTimeout(done, ms))
      await p.route('**/client/setup/machine', async (r) => { await late(1500); await r.fallback() })
      await p.addInitScript(() => {
        const seen = new Set<string>()
        Object.assign(window, { seen })
        const look = () => {
          const steps = document.querySelector('.welcome-steps')
          if (steps) seen.add(`${Math.round(steps.getBoundingClientRect().height)} ${steps.querySelector('.welcome-connect [role=status]')?.textContent}`)
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      })
      await f.go(p, `#/c/${home}`)
      await p.locator('.welcome-steps').waitFor()
      // This hub has no Discord app: a bot of his own brings them over.
      expect(await p.locator('.welcome-step', { hasText: 'Move from Discord' }).innerText()).toContain('Bring your server over')
      expect(await p.locator('.welcome-steps').getByRole('switch').count()).toBe(0)
      const before = states
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.hub.options.config.guildId })
      await expect.poll(() => states).toBeGreaterThan(before)
      await p.waitForTimeout(500)
      const seen = await p.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen])
      expect(seen).toEqual([expect.stringContaining('No agent is connected yet. Open Vocorum on Studio-pc')])
    } finally { await p.context().close() }
  }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the list of what else is possible comes in one move, and stands there at once the next time: ${size}`, () => answers('connected', async () => {
  const other = (await f.hub.twin.simulateChannelCreate({ guildId: f.hub.options.config.guildId, name: `side-${size}`, type: 0 })).id
  const p = await f.page(size, {}, { motion: true })
  try {
    await rewriteState(p, (state) => ({ ...state, first_steps: true, agent: 'connected', machines: ['studio-pc'], general_agent: { channel_id: home, machine: 'studio-pc' }, local_machine: undefined }))
    let answer!: () => void
    const held = new Promise<void>((done) => { answer = done })
    await p.route('**/client/setup/extras', async (r) => { await held; await r.fulfill({ json: [{ id: 'talk', state: 'off', line: 'Speak to a thread, and hear its answers', gb: 1.1 }] }).catch(() => {}) })
    await f.go(p, `#/c/${home}`)
    await p.locator('.welcome-step').first().waitFor()
    await p.waitForTimeout(800)
    const talk = p.locator('.welcome-extras'), gaps = () => p.locator('.welcome-step').evaluateAll((all) => { const at = all.map((el) => el.getBoundingClientRect()); return at.slice(1).map((r, i) => Math.round(r.top - at[i]!.bottom)) })
    expect(await talk.count()).toBe(0)
    expect(new Set(await gaps())).toEqual(new Set([8]))
    await watchLeaps(p)
    // Where the first and the last step are drawn in each frame, and when: after a frame a busy computer held back it has made more of its way.
    await p.evaluate(() => {
      const tops: number[][] = []
      Object.assign(window, { tops })
      const look = () => { const all = [...document.querySelectorAll('.welcome-step')]; tops.push([...[all[0]!, all.at(-1)!].map((el) => el.getBoundingClientRect().top), Number(document.timeline.currentTime)]); requestAnimationFrame(look) }
      look()
    })
    answer()
    await talk.waitFor()
    await p.waitForTimeout(900)
    expect((await leaps(p)).found).toEqual([])
    const tops = await p.evaluate(() => (window as unknown as { tops: number[][] }).tops)
    const way = [0, 1].map((i) => Math.abs(tops.at(-1)![i]! - tops[0]![i]!)), step = [0, 1].map((i) => Math.max(...tops.slice(1).map((at, n) => Math.abs(at[i]! - tops[n]![i]!) / Math.max(1, (at[2]! - tops[n]![2]!) / 17))))
    expect(way[0]! + way[1]!).toBeGreaterThan(50)
    // Playwright's WebKit on Linux draws it in three or four frames, whose times do not say how long they stood.
    if (engine !== 'webkit') expect(Math.max(...step), `${way} in steps of up to ${step}`).toBeLessThan(Math.max(45, Math.max(...way) / 3))
    expect(new Set(await gaps())).toEqual(new Set([8]))
    if (shots) await p.screenshot({ path: path.join(shots, `extras-step-${size}.png`) })
    // Somewhere else and back, and nobody answers: it is known.
    await p.unroute('**/client/setup/extras')
    await p.route('**/client/setup/extras', () => {})
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, other)
    await p.locator('.welcome-step').first().waitFor({ state: 'detached' })
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, home)
    await p.locator('.welcome-step').first().waitFor()
    expect(await talk.count()).toBe(1)
  } finally { await p.context().close(); await f.hub.twin.prisma.channel.delete({ where: { id: other } }) }
}), 60_000)

// The computers are read a moment after the chat. What needs them pushed all that stands over it up in one frame, at every
// start: what changes in a chat's first second is there at once. What else the hub can do is read as late, and opened anew each time.
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the step for a project opens as the computers are read, and is there from the first frame the next time, with all else that was: ${size}`, () => answers('connected', async () => {
  const p = await f.page(size, {}, { motion: true }), { sessions } = f.hub, none = sessions.machines
  try {
    await rewriteState(p, (state) => ({ ...state, first_steps: true, agent: 'connected', machines: ['studio-pc'], general_agent: { channel_id: home, machine: 'studio-pc' }, local_machine: undefined }))
    await p.route('**/client/talk/setup', (r) => r.fulfill({ status: 404, json: {} }))
    let answer!: () => void, extras!: () => void
    const held = new Promise<void>((done) => { answer = done }), later = new Promise<void>((done) => { extras = done })
    await p.route('**/client/overview', async (r) => { await held; await r.fallback().catch(() => {}) })
    await p.route('**/client/setup/extras', async (r) => { await later; await r.fulfill({ json: [{ id: 'voice-notes', state: 'off', line: 'Written out on the hub’s computer', gb: 0.8 }, { id: 'backup', state: 'on', line: 'Every night' }] }).catch(() => {}) })
    const line = p.locator('.welcome-step', { hasText: 'New project' }), top = () => p.locator('.channel-start h2').evaluate((el) => el.getBoundingClientRect().top)
    await f.go(p, `#/c/${home}`)
    await p.locator('.welcome-step').first().waitFor()
    // Within the chat's first second, as it is on most lines.
    expect(await line.count()).toBe(0)
    const before = await top()
    await watchLeaps(p)
    // (Its events say the same from then on.)
    sessions.machines = async () => [{ name: 'studio-pc', online: true, waiting: 0, running: 0, failed: 0, features: ['projects'] }]
    answer()
    await line.waitFor()
    await p.waitForTimeout(700)
    expect((await leaps(p)).found).toEqual([])
    const between = await top()
    expect(before - between, 'it did not make room').toBeGreaterThan(25)
    if (shots) await p.screenshot({ path: path.join(shots, `project-line-${size}.png`) })
    extras()
    await p.locator('.welcome-extras').waitFor()
    await p.waitForTimeout(700)
    const after = await top()
    expect(between - after, 'it did not make room').toBeGreaterThan(50)
    // The app opened again, and nobody says anything of either: it is as it was last.
    for (const late of ['overview', 'setup/extras']) { await p.unroute(`**/client/${late}`); await p.route(`**/client/${late}`, () => {}) }
    await p.addInitScript(() => {
      const look = () => {
        const title = document.querySelector('.channel-start h2')
        if (title) Object.assign(window, { first: { top: title.getBoundingClientRect().top, line: [...document.querySelectorAll('.welcome-step b')].map((b) => b.textContent).join() } })
        else requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await p.reload()
    await p.locator('.welcome-step').first().waitFor()
    const first = await (await p.waitForFunction(() => (window as unknown as { first?: { top: number; line?: string } }).first)).jsonValue()
    expect(first!.line).toContain('New project')
    expect(Math.abs(first!.top - after), `${first!.top}, and ${after} before`).toBeLessThan(2)
  } finally { sessions.machines = none; await p.context().close() }
}), 60_000)

// All that changes in a chat's first second is there at once. What began to open in it goes on past it, and was taken for something
// that sets out then: the whole page sprang up by as much as was open by that time, and glided back.
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a step that opens as the chat has just come moves the page once: ${size}`, () => answers('connected', async () => {
  const p = await f.page(size, {}, { motion: true })
  try {
    await rewriteState(p, (state) => ({ ...state, first_steps: true, agent: 'connected', machines: ['studio-pc'], general_agent: { channel_id: home, machine: 'studio-pc' }, local_machine: undefined }))
    await p.route('**/client/setup/extras', (r) => r.fulfill({ json: [{ id: 'voice-notes', state: 'off', line: 'Written out on the hub’s computer', gb: 0.8 }] }))
    // It opens so slowly that the second ends on its way.
    await p.addInitScript(() => { addEventListener('DOMContentLoaded', () => { document.head.append(Object.assign(document.createElement('style'), { textContent: '.welcome-steps .fold-box { transition-duration: 2500ms !important }' })) }) })
    await f.go(p, `#/c/${home}`)
    const step = p.locator('.welcome-steps .fold-box[data-open]').first()
    await step.waitFor({ state: 'attached' })
    await watchLeaps(p)
    await expect.poll(() => step.evaluate((el) => el.getAnimations().length), { timeout: 10_000 }).toBe(0)
    await p.waitForTimeout(500)
    expect((await leaps(p)).found).toEqual([])
  } finally { await p.context().close() }
}), 60_000)

test.skipIf(!behaviour)('what the agent writes while it is still set up has its computer\'s name from the first moment', async () => {
  const owner = await pairedDevice(f.hub, 'desk')
  const greeting = (await owner.json(`/client/channels/${home}/messages`, { method: 'POST', json: { content: 'Hello, I am your agent.' } }) as { id: string }).id
  const p = await f.page('desktop')
  try {
    const s = await machine(p, {})
    await p.route(`**/client/channels/${home}/messages*`, async (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      const response = await r.fetch(), body = await response.json(), all = (Array.isArray(body) ? body : body.messages) as Array<{ id: string; author: Record<string, unknown> }>
      for (const m of all) if (m.id === greeting) m.author = { ...m.author, bot: true, username: 'Kimaki' }
      await r.fulfill({ response, json: body })
    })
    s.local = { ...s.local, state: 'setup', stage: 'start', machine: 'studio-pc' }
    await f.go(p, `#/c/${home}`)
    await expect.poll(() => p.locator(`#m-${greeting} .author`).first().innerText()).toBe('Studio-pc')
  } finally { await p.context().close(); await cleared() }
}, 60_000)

test.skipIf(!behaviour)('a chat stands still from its first frame, before, while and after the hub is asked who answers', async () => {
  const owner = await pairedDevice(f.hub, 'laptop')
  const sent: string[] = []
  for (const n of [1, 2, 3]) sent.push((await owner.json(`/client/channels/${home}/messages`, { method: 'POST', json: { content: `Note ${n}` } }) as { id: string }).id)
  const said: Partial<Local>[] = [{ here: false, computer: 'desk' }, { here: false, computer: 'a-computer-with-a-long-name' }, { here: true }, { here: true, state: 'away', machine: 'studio-pc' }, { here: false, state: 'away', machine: 'pc', byHand: true }]
  const cases = [...said.flatMap((local) => (['phone', 'desktop'] as const).flatMap((size) => (size === 'phone' ? [390, 440] : [390, 1280]).map((width) => ({ size, width, local, agent: 'none' as const })))),
    { size: 'phone' as const, width: 390, local: {}, agent: 'connected' as const }]
  for (const { size, width, local, agent } of cases) await answers(agent, async () => {
    const p = await f.page(size)
    try {
      await p.setViewportSize({ width, height: 844 })
      const s = await machine(p, local)
      if (agent !== 'none') await rewriteState(p, (state) => ({ ...state, agent, local_machine: undefined }))
      await p.route('**/client/setup/machine', async (r) => { await new Promise((done) => setTimeout(done, 250)); await r.fallback() })
      await p.addInitScript((id) => {
        const tops: number[] = []
        let since = 0
        const look = () => {
          const at = document.getElementById(`m-${id}`)
          // The place it is drawn at: an observer is told it after the page has put the frame right, a
          // plain measurement can fall before that.
          if (at) {
            since ||= performance.now()
            new IntersectionObserver(([seen], one) => { one.disconnect(); tops.push(Math.round(seen!.boundingClientRect.top)) }).observe(at)
          }
          if (since && performance.now() - since > 1000) Object.assign(window, { tops })
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }, sent[2]!)
      await f.go(p, `#/c/${home}`)
      await expect.poll(() => p.evaluate(() => (window as unknown as { tops?: number[] }).tops?.length ?? 0)).toBeGreaterThan(5)
      const tops = await p.evaluate(() => [...new Set((window as unknown as { tops: number[] }).tops)])
      expect({ size, width, ...local, agent, tops }).toEqual({ size, width, ...local, agent, tops: [tops[0]] })
      expect(await p.locator('.nobody-answers').count()).toBe(agent === 'none' ? 1 : 0)
      expect(s.posts).toBe(0)
    } finally { await p.context().close() }
  })
  await f.hub.twin.prisma.message.deleteMany({ where: { channelId: home } })
  fs.rmSync(path.join(f.hub.options.paths.root, 'promised.json'), { force: true })
}, 150_000)

test.skipIf(!behaviour)('the line under a first message starts with what the welcome card was told, at the hub computer in a narrow window too', async () => {
  const p = await f.page('phone')
  try {
    await machine(p, { here: true })
    let silent = false
    await p.route('**/client/setup/machine', async (r) => { if (!silent) await r.fallback() })
    await f.go(p, `#/c/${home}`)
    await p.locator('.welcome-connect').getByRole('button', { name: 'Connect this computer' }).waitFor()
    silent = true
    await p.locator('.composer textarea').fill('Is it you?')
    await p.getByRole('button', { name: 'Send' }).tap()
    const line = p.locator('.nobody-answers')
    await expect.poll(() => line.innerText()).toContain('Your message is answered once an agent is connected.')
    expect(await line.getByRole('button', { name: 'Connect this computer' }).count()).toBe(1)
  } finally { await p.context().close() }
  await f.hub.twin.prisma.message.deleteMany({ where: { channelId: home } })
  fs.rmSync(path.join(f.hub.options.paths.root, 'promised.json'), { force: true })
}, 60_000)

test.skipIf(!behaviour)('away from that computer it says where to go; a first message says why nothing answers', async () => {
  const p = await f.page('phone')
  try {
    const s = await machine(p, { here: false })
    await f.go(p, `#/c/${home}`)
    const card = p.locator('.welcome-connect')
    await expect.poll(() => card.innerText()).toContain('Open Vocorum on Studio-pc')
    expect(await card.getByRole('button', { name: 'Connect this computer' }).count()).toBe(0)
    expect(await p.locator('.nobody-answers').count()).toBe(0)
    await p.locator('.composer textarea').fill('Hello, can you help me?')
    await p.getByRole('button', { name: 'Send' }).tap()
    await expect.poll(async () => (await p.locator('.nobody-answers').innerText()).trim()).toBe('Your message is answered once an agent is connected. Open Vocorum on Studio-pc to connect it.')
    expect(promised(f.hub.options.paths).ids).toHaveLength(1)
    // Nor is an answer promised to words of long ago, or in a channel the first agent does not read.
    await f.hub.twin.prisma.message.updateMany({ where: { channelId: home }, data: { timestamp: new Date(Date.now() - 2 * 3_600_000) } })
    await p.reload()
    await expect.poll(async () => (await p.locator('.nobody-answers').innerText()).trim()).toBe('No agent is connected yet. Open Vocorum on Studio-pc to connect it.')
    await f.hub.twin.prisma.message.updateMany({ where: { channelId: home }, data: { timestamp: new Date() } })
    s.local = { ...s.local, general: '140000000000000099' }
    await p.reload()
    await expect.poll(async () => (await p.locator('.nobody-answers').innerText()).trim()).toBe('No agent is connected yet. Open Vocorum on Studio-pc to connect it.')
    s.local = { ...s.local, general: home }
    // All of it stands above the message box.
    await expect.poll(async () => (await p.locator('.nobody-answers').boundingBox())!.y + (await p.locator('.nobody-answers').boundingBox())!.height).toBeLessThanOrEqual((await p.locator('.composer').boundingBox())!.y)
    s.local = { ...s.local, stage: 'failed', failed: 'install' }
    await p.reload()
    await expect.poll(() => card.innerText()).toContain('Kimaki could not be downloaded. Open Vocorum on Studio-pc to try again.')
  } finally { await p.context().close() }
}, 60_000)

// The card's line went from one row to three and its bar came under it, all in one frame, and the start of the channel
// with it; the line under a first message came a moment after the message, and pushed it up once more.
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`from Connect to the end nothing jumps, and a first message comes with its line: ${size}`, async () => {
  await cleared()
  const p = await f.page(size, {}, { motion: true })
  const during = async (act: () => unknown, ms = 1000) => {
    await watchLeaps(p)
    await act()
    await p.waitForTimeout(ms)
    return (await leaps(p)).found
  }
  try {
    const s = await machine(p, {})
    await f.go(p, `#/c/${home}`)
    const card = p.locator('.welcome-connect'), under = p.locator('.nobody-answers')
    await card.waitFor()
    await p.waitForTimeout(800)
    // The bar's own way to its new length is a move, and hid what stood around it from the recorder.
    await p.addStyleTag({ content: '.connect-progress > i { transition: none !important }' })
    const press = async (at: typeof card, name: string) => {
      await at.getByRole('button', { name }).click()
      await p.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click()
    }
    const next = (now: Partial<Local>) => async () => { s.local = { ...s.local, ...now } }
    expect(await during(() => press(card, 'Connect this computer'))).toEqual([])
    for (const now of [{ gotMb: 84 }, { gotMb: 190, saved: 0.4 }, { stage: 'start', saved: null }, { stage: 'failed', failed: 'start' }]) expect(await during(next(now), 3000)).toEqual([])
    expect(await during(() => press(card, 'Try again'))).toEqual([])
    expect(await during(() => card.getByRole('button', { name: 'Cancel' }).click())).toEqual([])
    // His own message is there at once, as anywhere: one move, the line in it.
    const moves = await during(async () => {
      await p.locator('.composer textarea').fill('Hello')
      if (size === 'phone') await p.getByRole('button', { name: 'Send' }).tap()
      else await p.locator('.composer textarea').press('Enter')
      await under.waitFor()
    }, 2000)
    expect(moves.length).toBeLessThanOrEqual(1)
    await expect.poll(() => under.innerText()).toContain('Your message is answered once an agent is connected.')
    expect(await during(() => press(under, 'Connect this computer'))).toEqual([])
    // Where his own OpenCode is too old for it, that is said, with the way out.
    for (const now of [{ stage: 'start' }, { stage: 'failed', failed: 'start', old: { version: '2.0.10', needs: '2.0.29' } }]) expect(await during(next(now), 3000)).toEqual([])
    // The card says the same as the line, though it was the line that was pressed; and the button that came stands whole above the box.
    expect(await card.innerText()).toMatch(/OpenCode 2\.0\.10 on .+ is too old\. Run "opencode upgrade"/)
    const again = (await under.getByRole('button', { name: 'Try again' }).boundingBox())!, box = (await p.locator('.composer').boundingBox())!
    expect(again.y + again.height).toBeLessThanOrEqual(box.y)
  } finally { await p.context().close() }
}, 120_000)

// A window of someone who is not the owner.
async function caseys(size: 'desktop' | 'phone', theme = 'vocorum') {
  casey ??= await memberDevice(f.hub, 'casey')
  const context = await f.browser.newContext({ ...(size === 'phone' ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } }), reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': 'casey@example.test' } })
  await context.addInitScript((t) => localStorage.setItem('theme', t), theme)
  await signedContext(context, casey.device.cookie!, f.origin, 'casey@example.test')
  const p = await context.newPage()
  await p.goto(`${f.origin}/#/c/${home}`)
  await p.locator('.channel-start').waitFor()
  return p
}
const cleared = async () => {
  for (const m of await f.hub.twin.prisma.message.findMany({ where: { channelId: home } })) await f.hub.twin.prisma.message.delete({ where: { id: m.id } })
}
// A bot for the hub's computer, with a /login of its own, that says what `says` returns.
async function agent(says: () => string) {
  const minted = await f.hub.store.addBot('studio-pc')
  await f.hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${f.hub.localUrl}/api`, retries: 0 } })
  const threads: string[] = []
  bot.on('messageCreate', async (m) => {
    if (m.author.bot || !m.guild || m.channel.isThread()) return
    const thread = await m.startThread({ name: 'Help with my project' })
    await thread.send(says())
    threads.push(thread.id)
  })
  let logins = 0, models = 0
  bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    if (i.commandName === 'model') { models++; await i.reply({ flags: 64, content: 'Set Model Preference' }); return }
    if (i.commandName !== 'login') return
    logins++
    await i.reply({ flags: 64, content: 'Connect a provider. Credentials are stored by OpenCode, not Kimaki.', components: [{ type: 1, components: [{ type: 3, custom_id: 'login_provider:1', placeholder: 'Provider', options: [{ label: 'Anthropic', value: 'anthropic' }, { label: 'OpenAI', value: 'openai' }] }] }] } as never)
  })
  const online = new Promise((resolve) => bot.once('clientReady', resolve))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await online
  await bot.application!.commands.set([{ name: 'login', description: 'Connect an OpenCode provider', defaultMemberPermissions: '8' }, { name: 'model', description: 'Set the preferred model for this channel or session' }], f.hub.options.config.guildId)
  initHub(f.hub.options.paths, { generalAgent: { machine: 'studio-pc', channelId: home } })
  await f.hub.reload()
  const hello = async (features: string[]) => {
    const said = await fetch(`${f.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${minted.clientId}:${minted.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
    expect(said.status).toBe(200)
    f.hub.events.send('MACHINES_UPDATE', await f.hub.sessions.machines(), { hubOwner: true })
  }
  return { bot, threads, hello, logins: () => logins, models: () => models }
}

test.skipIf(!behaviour)('someone who is not the owner is told who can connect one, until there is one; the free model at its limit offers the sign-in', async () => {
  await cleared()
  const p = await caseys('desktop')
  const mine = await f.page('desktop')
  let a: Awaited<ReturnType<typeof agent>> | undefined
  try {
    expect(await p.locator('.nobody-answers').count()).toBe(0)
    await p.locator('.composer textarea').fill('Can somebody help me?')
    await p.locator('.composer textarea').press('Enter')
    await expect.poll(async () => (await p.locator('.nobody-answers').innerText()).trim()).toBe('No agent is connected yet. The owner can connect one.')
    // Nothing is promised to them; to the owner, who can connect it, his message is.
    await f.go(mine, `#/c/${home}`)
    await mine.locator('.composer textarea').fill('Hello, can you help me?')
    await mine.locator('.composer textarea').press('Enter')
    await expect.poll(() => mine.locator('.nobody-answers').innerText()).toContain('Your message is answered once an agent is connected.')
    await p.reload()
    a = await agent(() => '-# ✗ Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.')
    await p.locator('.nobody-answers').waitFor({ state: 'detached' })
    await expect.poll(() => a!.threads.length).toBe(1)
    // The owner signs in from the answer that failed.
    await f.go(mine, `#/c/${a.threads[0]}`)
    const row = mine.locator('.resume-row')
    await expect.poll(() => row.innerText()).toContain('The free model has reached its limit for now.')
    expect(await row.innerText()).not.toContain('OpenCode Go')
    await row.getByRole('button', { name: 'Sign in to your AI plan' }).click()
    await expect.poll(() => a!.logins()).toBe(1)
    await mine.getByText('Connect a provider.').first().waitFor()
    // Signed in, the chat goes on with the free model until it is switched.
    expect(await row.innerText()).toContain('switch this chat to its model')
    // An agent that does both by itself says so, and the way is shorter.
    await a.hello(['first-plan-goes-on'])
    await expect.poll(() => row.innerText()).toContain('Sign in to your own AI plan. Your question is then asked again.')
    // The list of providers opens by itself, a moment after the words.
    await mine.getByRole('dialog', { name: 'Provider' }).waitFor()
    await mine.keyboard.press('Escape')
    await mine.getByRole('dialog', { name: 'Provider' }).waitFor({ state: 'detached' })
    await row.getByRole('button', { name: 'Switch model' }).click()
    await expect.poll(() => a!.models()).toBe(1)
    // One with controls of its own keeps them, after the sign-in: resumed on the same model, it would stop there again.
    const chat = await a.bot.channels.fetch(a.threads[0]!)
    const control = (id: string, label: string, style: number) => ({ type: 2, custom_id: `run-resume:mjm1:${id}`, label, style })
    const last = mine.locator('.resume-row').last(), buttons = async () => (await last.getByRole('button').allInnerTexts()).map((text) => text.trim())
    if (chat?.isThread()) {
      await chat.send({ content: '-# ✗ Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.\n-# The account is out of credit or at its limit. Resume once it is topped up or has reset, or carry on with another model.', components: [{ type: 1, components: [control('account', 'Resume', 3)] }, { type: 1, components: [{ type: 3, custom_id: 'run-resume:mjm1:account:pick', placeholder: 'Switch model', options: [{ label: 'Another free one', value: 'opencode/other' }] }] }] } as never)
      await expect.poll(buttons).toEqual(['Sign in to your AI plan', 'Resume', 'Switch model'])
      expect(await last.innerText()).toContain('Your question is then asked again.')
      expect(await last.innerText()).not.toContain('once that has changed')
      expect(await last.locator('.button.success').allInnerTexts()).toEqual(['Sign in to your AI plan'])
      // Once a later run took it up, nothing is left to press there.
      await chat.send('-# ✗ Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.\n-# Resumed on DeepSeek V4 Pro by the new sign-in')
      await expect.poll(async () => (await last.innerText()).trim().split(/\n+/)).toEqual(['The free model has reached its limit for now.', 'Resumed on DeepSeek V4 Pro by the new sign-in'])
      // Where a sign-in has run out, it is one press too, and not a button that says how.
      await chat.send({ content: '-# ✗ Token refresh failed: 400 invalid_grant.\n-# The login expired. Log in again, then resume.', components: [{ type: 1, components: [control('login', 'How to log in', 2), control('network', 'Resume', 3)] }] } as never)
      await expect.poll(buttons).toEqual(['Sign in to your AI plan', 'Resume'])
    }
    // A key the provider refuses leads to the same place, in words instead of the provider's.
    const thread = await a.bot.channels.fetch(a.threads[0]!)
    if (thread?.isThread()) await thread.send('-# ✗ invalid x-api-key')
    await expect.poll(() => row.last().innerText()).toContain('The AI provider did not accept your key.')
    expect(await row.last().innerText()).toContain('Enter the key again, then ask again.')
    expect(await row.last().innerText()).not.toContain('x-api-key')
    await row.last().getByRole('button', { name: 'Sign in to your AI plan' }).click()
    await expect.poll(() => a!.logins()).toBe(2)
    // Its sign-in is gone, as after a move to another computer.
    if (thread?.isThread()) await thread.send('✗ Model unavailable: anthropic/claude-opus-5-6')
    await expect.poll(() => row.last().innerText()).toContain('This model is not available.\nSign in or switch to another model, then ask again.')
    await mine.getByRole('dialog', { name: 'Provider' }).waitFor()
    await mine.keyboard.press('Escape')
    await mine.getByRole('dialog', { name: 'Provider' }).waitFor({ state: 'detached' })
    // Where the agent writes the command, as in its greeting, it is one press too; nothing to press for who may not.
    if (thread?.isThread()) await thread.send('`/login` connects your own AI plan. `/loginctl` is a program.')
    const named = (page: typeof mine) => page.locator('.message', { hasText: 'connects your own AI plan' }).last()
    await named(mine).getByRole('button', { name: '/login', exact: true }).click()
    await expect.poll(() => a!.logins()).toBe(3)
    await expect.poll(() => named(mine).locator('code').allInnerTexts()).toEqual(['/login', '/loginctl'])
    // Only there: the hub cannot tell who is signed in already, so the start of #general does not ask.
    await f.go(mine, `#/c/${home}`)
    await mine.locator('.channel-start').waitFor()
    expect(await mine.locator('.channel-start').innerText()).not.toMatch(/sign in|login/i)
    // Someone who may not sign in is told who can.
    await p.goto(`${f.origin}/#/c/${a.threads[0]}`)
    await expect.poll(() => p.locator('.resume-row').first().innerText()).toContain('The owner can sign in to an AI plan')
    await named(p).waitFor()
    expect(await named(p).getByRole('button', { name: '/login', exact: true }).count()).toBe(0)
    // The agent's own controls are for everybody who may use it.
    expect(new Set((await p.locator('.resume-row button').allInnerTexts()).map((text) => text.trim()))).toEqual(new Set(['Resume', 'Switch model', 'How to log in']))
  } finally { await a?.bot.destroy(); await p.context().close(); await mine.context().close() }
}, 90_000)

// An agent on another computer; Home has none of its own.
test.skipIf(!behaviour)('a hub that has an agent never says it has none: not while it is away for a moment, and not in an empty server', async () => {
  const g = await startEmptyFold()
  await stepsOpen(g)
  const general = (await g.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
  const minted = await g.hub.store.addBot('laptop')
  await g.hub.reload()
  const connect = async () => {
    const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${g.hub.localUrl}/api`, retries: 0 } })
    const on = new Promise((resolve) => bot.once('clientReady', resolve))
    await bot.login(`${minted.clientId}:${minted.secret}`)
    await on
    return bot
  }
  let bot = await connect()
  const friend = await memberDevice(g.hub, 'casey')
  const context = await g.browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': 'casey@example.test' } })
  await signedContext(context, friend.device.cookie!, g.origin, 'casey@example.test')
  const [p, q] = [await g.page('desktop'), await context.newPage()]
  try {
    await bot.destroy()
    await expect.poll(async () => (await g.hub.sessions.computers()).agent).toBe('away')
    const say = async (page: Page, words: string) => {
      await page.locator('.composer textarea').fill(words)
      await page.locator('.composer textarea').press('Enter')
      await page.locator('.message', { hasText: words }).waitFor()
    }
    for (const [page, words] of [[q, 'Can somebody help me?'], [p, 'Hello?']] as const) {
      await page.goto(`${g.origin}/#/c/${general}`)
      await page.locator('.composer textarea').waitFor()
      await say(page, words)
      await page.waitForTimeout(600)
      expect(await page.locator('.nobody-answers').count()).toBe(0)
    }
    bot = await connect()
    await p.evaluate((id) => fetch(`/client/channels/${id}`, { method: 'DELETE' }), general)
    for (const [at, online] of [['connected', true], ['away', false]] as const) {
      if (!online) await bot.destroy()
      await expect.poll(async () => (await g.hub.sessions.computers()).agent).toBe(at)
      await p.goto(`${g.origin}/#/`)
      await p.reload()
      await p.locator('.welcome-step').first().waitFor()
      await p.waitForTimeout(400)
      expect(await p.locator('.welcome').innerText()).not.toMatch(/Connect an agent|No agent is connected/)
    }
  } finally { await bot.destroy(); await context.close(); await p.context().close(); await g.stop() }
}, 90_000)

test.skipIf(!stills)('stills: the three places', async () => {
  for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark'] as const) {
    const p = await f.page(size, { theme })
    try {
      // A phone is never at that computer.
      const s = await machine(p, { here: size === 'desktop' })
      const shot = (name: string) => p.screenshot({ path: path.join(shots, `${name}-${size}-${theme}-${stage}.png`), animations: 'disabled' })
      await f.go(p, `#/c/${home}`)
      await p.locator('.welcome-step').first().waitFor()
      await p.waitForTimeout(400)
      await p.locator('.start-steps').scrollIntoViewIfNeeded()
      await shot('1-first-steps')
      if (stage === 'after') {
        if (size === 'desktop') {
          await p.locator('.welcome-connect .button').click()
          await p.waitForTimeout(400)
          await shot('2-asks-first')
          await p.keyboard.press('Escape')
        }
        for (const [name, next] of [['2b-downloading', { stage: 'install', gotMb: 84 }], ['5-failed', { stage: 'failed', failed: 'install' }]] as const) {
          s.local = { ...s.local, ...next }
          await p.reload()
          await p.locator('.welcome-connect').waitFor()
          await p.waitForTimeout(600)
          await shot(name)
        }
        s.local = { ...s.local, stage: 'start' }
        await p.reload()
        await p.locator('.welcome-connect').waitFor()
        await p.waitForTimeout(600)
        await shot('3-working')
        s.local = { ...s.local, stage: null }
        await p.reload()
      }
      await p.locator('.composer textarea').fill('Hello, can you help me with my project?')
      await p.locator('.composer textarea').press('Enter')
      if (size === 'phone') await p.getByRole('button', { name: 'Send' }).tap({ timeout: 2_000 }).catch(() => {})
      await p.waitForTimeout(1200)
      await shot('4-first-message')
      for (const m of await f.hub.twin.prisma.message.findMany({ where: { channelId: home } })) await p.evaluate(([c, id]) => fetch(`/client/channels/${c}/messages/${id}`, { method: 'DELETE' }), [home, m.id])
    } finally { await p.context().close() }
  }
}, 240_000)

// A bot of the hub's own computer, connected for real: what was asked before it came is answered.
test.skipIf(!stills || stage !== 'after')('stills: someone who is not the owner, once it is connected, and the free model at its limit', async () => {
  await cleared()
  const SIZES = (['desktop', 'phone'] as const).flatMap((size) => (['vocorum', 'dark'] as const).map((theme) => ({ size, theme })))
  const shot = async (p: Page, name: string, { size, theme }: { size: string; theme: string }) => {
    await p.waitForTimeout(1500)
    await p.screenshot({ path: path.join(shots, `${name}-${size}-${theme}-${stage}.png`), animations: 'disabled' })
    await p.context().close()
  }
  const first = await caseys('desktop')
  await first.locator('.composer textarea').fill('Hello, can you help me with my project?')
  await first.locator('.composer textarea').press('Enter')
  await expect.poll(() => f.hub.twin.prisma.message.count({ where: { channelId: home } })).toBe(1)
  await first.context().close()
  for (const s of SIZES) await shot(await caseys(s.size, s.theme), '7-not-the-owner', s)
  await cleared()
  const p = await f.page('desktop')
  await f.go(p, `#/c/${home}`)
  await p.locator('.composer textarea').fill('Hello, can you help me with my project?')
  await p.locator('.composer textarea').press('Enter')
  // At the hub, not only on the page.
  await expect.poll(() => f.hub.twin.prisma.message.count({ where: { channelId: home } })).toBe(1)
  await expect.poll(() => promised(f.hub.options.paths).ids.length).toBe(1)
  await p.context().close()
  let words = 'Of course. What is the project, and where is it on this computer?'
  const a = await agent(() => words)
  try {
    await expect.poll(() => a.threads.length).toBe(1)
    const open = async (s: (typeof SIZES)[number], id: string) => { const p = await f.page(s.size, { theme: s.theme }); await f.go(p, `#/c/${id}`); return p }
    for (const s of SIZES) await shot(await open(s, home), '6-connected', s)
    words = '-# ✗ Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.'
    const q = await open(SIZES[0]!, home)
    await q.locator('.composer textarea').fill('What is in this folder?')
    await q.locator('.composer textarea').press('Enter')
    await expect.poll(() => a.threads.length).toBe(2)
    await q.context().close()
    const thread = await a.bot.channels.fetch(a.threads[1]!)
    if (thread?.isThread()) { await thread.send('And now?'); await thread.send('-# ✗ invalid x-api-key') }
    for (const s of SIZES) await shot(await open(s, a.threads[1]!), '8-free-limit', s)
  } finally { await a.bot.destroy() }
}, 180_000)
