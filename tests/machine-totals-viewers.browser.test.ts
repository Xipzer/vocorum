import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, TestDevice } from './helpers.ts'

// Two real viewers of one machine: the owner sees both sessions, the member one.
// Changing only the hidden session must leave every member count, label and detail alone.
let f: Fold, owner: TestDevice, member: TestDevice, user: string
const login = 'reader@example.test'

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // The hidden session stays busy until the test answers for its agent.
  f.demo.bot.removeAllListeners('messageCreate')
  owner = await pairedDevice(f.hub)
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  user = invite.user.id
  await f.hub.store.setProfile(user, { tailscaleLogin: login })
  await f.hub.refreshLogins()
  member = new TestDevice(f.hub, { 'tailscale-user-login': login })
  await member.pair(invite.code)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function memberPage() {
  const ctx = await f.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
  const cookie = member.cookie!, k = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, k), value: cookie.slice(k + 1), url: member.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await ctx.addInitScript(() => localStorage.setItem('timeFormat', '24'))
  const p = await ctx.newPage()
  p.setDefaultTimeout(10_000)
  const frames: { t: string; d: { id?: string } }[] = []
  p.on('websocket', socket => socket.on('framereceived', ({ payload }) => { try { frames.push(JSON.parse(String(payload))) } catch {} }))
  return { p, frames }
}

// Everything a viewer reads about counts: rail labels, the Dashboard and the open Machines panel.
const read = (p: Page) => p.evaluate(() => {
  const q = (s: string) => [...document.querySelectorAll(s)]
  const text = (n: Element | null | undefined) => n?.textContent?.replace(/\s+/g, ' ').trim() ?? null
  return {
    marks: q('.agents-button, .machines-button').map(n => [n.getAttribute('aria-label'), n.getAttribute('title'), text(n.querySelector('.count-badge'))]),
    sub: q('.chat.overview .chat-sub').map(text),
    sentence: q('.db-sentence').map(text),
    tiles: q('.db-tile').map(n => `${n.className}: ${text(n)}`),
    machines: q('.db-machine').map(n => `${n.className}: ${text(n.querySelector('.db-machine-state'))}`),
    heads: q('.db-h').map(text),
    tabs: q('[role=tab]').map(text).filter(t => /Waiting|Running/.test(t ?? '')),
    services: q('.service-counts').map(n => n.getAttribute('aria-label')),
  }
})

// The agent's typing keeps a run working, as Kimaki renews it.
let typing: ReturnType<typeof setInterval> | undefined
const quiet = () => { clearInterval(typing); typing = undefined }
const question = () => (quiet(), f.demo.thread.send({
  content: '**Question:** Ship the sample change?',
  components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('commit').setLabel('Ship').setStyle(ButtonStyle.Success))],
}))
const answer = () => (quiet(), f.demo.thread.send('Shipped the sample.\n-# *kimaki ⋅ main ⋅ <1s ⋅ 12% ⋅ claude-opus-5-5*'))
const prompt = async (content: string) => {
  await owner.json(`/client/channels/${f.demo.thread.id}/messages`, { method: 'POST', json: { content } })
  quiet()
  await f.demo.thread.sendTyping()
  typing = setInterval(() => void f.demo.thread.sendTyping().catch(() => {}), 4000)
}
const hiddenState = () => f.hub.sessions.summaryOf(f.demo.thread.id)?.state

test.skipIf(!ready)('hidden waiting and running on a shared machine never move the member counts, before or after revocation', async () => {
  const { kimaki, website, thread } = f.demo
  const starter = await website.send('A shared task')
  const shared = await starter.startThread({ name: 'Shared task' })
  await shared.send('Done for now.\n-# *kimaki ⋅ main ⋅ 2s ⋅ 12% ⋅ claude-opus-5-5*')
  await expect.poll(hiddenState).toBe('waiting')
  const ownerPage = await f.page('desktop')
  const { p, frames } = await memberPage()
  const ownerMachine = ownerPage.locator('.chat.overview .db-machine-state')
  let barrier = 0, revokedAt = 0
  // Events reach one socket in order: once the member draws this name, earlier frames are drawn too.
  const settle = async () => {
    const name = `Barrier ${++barrier}`
    f.hub.events.send('GUILD_UPDATE', { id: thread.guildId, name })
    await p.getByText(name, { exact: true }).first().waitFor({ state: 'attached' })
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  }
  const open = async (page: Page) => {
    await f.go(page, '#/overview')
    await page.locator('.machines-button').first().click()
    await page.locator('.machines-panel .db-machine').first().waitFor()
  }
  const records: { step: string; member: unknown; owner: unknown }[] = []
  const check = async (step: string, expected: Awaited<ReturnType<typeof read>>) => {
    await settle()
    const now = await read(p)
    records.push({ step, member: now, owner: await ownerMachine.allInnerTexts() })
    expect.soft(now, step).toEqual(expected)
  }
  try {
    await open(ownerPage)
    await expect.poll(() => ownerMachine.allInnerTexts()).toEqual(['1 waiting'])
    await open(p)
    // Before revocation the member can read both, and the hidden-to-be session counts.
    await expect.poll(async () => (await read(p)).machines).toEqual(['db-machine warn: 1 waiting', 'db-machine warn: 1 waiting'])
    const shared0 = await read(p)
    records.push({ step: 'both visible', member: shared0, owner: await ownerMachine.allInnerTexts() })

    revokedAt = frames.length
    await owner.json(`/client/channels/${kimaki.id}/permissions/${user}`, { method: 'PUT', json: { type: 1, deny: String(P.VIEW_CHANNEL), allow: '0' } })
    // Late: the hidden session changes while the member is still re-reading its lists.
    await prompt('Late change during revocation')
    await expect.poll(async () => (await read(p)).machines).toEqual(['db-machine ok: Idle', 'db-machine ok: Idle'])
    const restricted = await read(p)
    records.push({ step: 'revoked', member: restricted, owner: await ownerMachine.allInnerTexts() })
    expect(restricted.marks.map(([label, , badge]) => [label, badge])).toEqual([['Agents', null], ['Machines', null]])

    await expect.poll(() => ownerMachine.allInnerTexts()).toEqual(['1 running'])
    await check('hidden running', restricted)
    await answer()
    await expect.poll(() => ownerMachine.allInnerTexts()).toEqual(['Idle'])
    await check('hidden done', restricted)
    await question()
    await expect.poll(() => ownerMachine.allInnerTexts()).toEqual(['1 waiting'])
    await check('hidden waiting', restricted)
    await prompt('Running again')
    await expect.poll(() => ownerMachine.allInnerTexts()).toEqual(['1 running'])
    await check('hidden running again', restricted)

    // A fresh snapshot read while the hidden session runs, answered late, after it went back to waiting.
    const held = Promise.withResolvers<void>()
    let holding = false
    await p.route('**/client/overview', async r => {
      const response = await r.fetch()
      holding = true
      await held.promise
      await r.fulfill({ response })
    }, { times: 1 })
    await p.reload()
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    await expect.poll(() => holding).toBe(true)
    await question()
    await expect.poll(() => ownerMachine.allInnerTexts()).toEqual(['1 waiting'])
    held.resolve()
    await p.locator('.machines-button').first().click()
    await p.locator('.machines-panel .db-machine').first().waitFor()
    await check('late snapshot', restricted)

    // Fan-out that should never have reached the member: the owner's fleet totals and the hidden thread.
    f.hub.events.send('MACHINES_UPDATE', [{ name: 'workstation', online: true, running: 3, waiting: 2, failed: 1 }])
    f.hub.events.send('SESSION_STATE', { id: thread.id, title: thread.name, machine: 'workstation', state: 'busy', since: new Date().toISOString(), server_time_ms: Date.now() })
    await check('late owner frames', restricted)

    // The member's own session still counts, so the panel is live and not frozen.
    await shared.send({
      content: '**Question:** Keep the shared change?',
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('commit').setLabel('Keep').setStyle(ButtonStyle.Success))],
    })
    await expect.poll(async () => (await read(p)).machines).toEqual(['db-machine warn: 1 waiting', 'db-machine warn: 1 waiting'])
    const live = await read(p)
    records.push({ step: 'visible waiting', member: live, owner: await ownerMachine.allInnerTexts() })
    await prompt('Hidden running beside a visible ask')
    await expect.poll(() => ownerMachine.allInnerTexts()).toEqual(['1 running'])
    await check('hidden running beside visible ask', live)
    await answer()
    await check('hidden done beside visible ask', live)

    // A second member window that never had the hidden thread.
    const second = await memberPage()
    try {
      await open(second.p)
      await expect.poll(async () => (await read(second.p)).machines).toEqual(live.machines)
      expect(await read(second.p)).toEqual(live)
      for (const [step, change, shown] of [['fresh hidden waiting', question, '2 waiting'], ['fresh hidden running', () => prompt('Fresh window run'), '1 running'], ['fresh hidden done', answer, '1 waiting']] as const) {
        await change()
        await expect.poll(() => ownerMachine.allInnerTexts()).toEqual([shown])
        await check(step, live)
        expect.soft(await read(second.p), step).toEqual(live)
      }
    } finally { await second.p.context().close() }
    records.push({ step: 'hidden frames after revocation', member: frames.slice(revokedAt).filter(frame => frame.t === 'SESSION_STATE' && frame.d.id === thread.id).length, owner: null })
  } finally {
    quiet()
    if (process.env['MEASURE']) await import('node:fs').then(fs => fs.writeFileSync(`../${process.env['MEASURE']}-records.json`, JSON.stringify(records, null, 1)))
    await p.context().close()
    await ownerPage.context().close()
  }
}, 120_000)
