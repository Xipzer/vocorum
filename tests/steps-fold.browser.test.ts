// The first look at a new hub: its title, Get the app, Turn on all, the agent's hello and the message box, all at once. It stood
// in the middle of its first steps, with everything over them cut off. What is folded for that opens in place, the pressed line
// staying under the finger, and stays open for that person.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { rewriteState } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { behaviour, engine, startEmptyFold } from './fold-kit.ts'
import { greeting } from '../src/first-start.ts'

let f: Awaited<ReturnType<typeof startEmptyFold>>, home = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startEmptyFold()
  home = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
  // Its events say the same as the state the pages read.
  f.hub.sessions.computers = async () => ({ agent: 'connected', states: { 'studio-pc': 'connected' } })
}, 90_000)
afterAll(() => f?.stop())

const still = async (p: Page, name: string) => { if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}/${name}.png` }) }
const SIZES = { desktop: { width: 1360, height: 850 }, phone: { width: 402, height: 874 } } as const
async function first(size: keyof typeof SIZES, motion = true, rows = ['talk', 'voice-notes', 'usage', 'backup', 'updates']) {
  const p = await f.page(size, {}, { motion: motion || 'reduced' })
  await p.setViewportSize(SIZES[size])
  await rewriteState(p, (state) => ({ ...state, first_steps: true, agent: 'connected', machines: ['studio-pc'], general_agent: { channel_id: home, machine: 'studio-pc' }, local_machine: undefined }))
  await p.route('**/client/talk/setup', (r) => r.fulfill({ status: 404, json: {} }))
  await p.route('**/client/setup/extras', (r) => r.fulfill({ json: rows.map((id) => ({ id, state: id === 'backup' ? 'on' : 'off', line: 'What it is, in a few words', ...(id === 'talk' && { gb: 1.1 }) })) }))
  await f.go(p, `#/c/${home}`)
  await p.locator('.welcome-extras').waitFor()
  await p.waitForTimeout(900)
  return p
}
const press = (p: Page, size: string, name: string | RegExp) => { const it = p.locator('.welcome-steps').getByRole('button', { name }); return size === 'phone' ? it.tap() : it.click() }
// Which of these are whole in the list's view.
const seen = (p: Page, of: string[]) => p.evaluate((of) => {
  const view = document.querySelector('.chat-history')!.getBoundingClientRect()
  return of.filter((s) => { const at = document.querySelector(s)?.getBoundingClientRect(); return at && at.top >= view.top - 1 && at.bottom <= view.bottom + 1 })
}, of)
// Where a line is drawn in each frame from now on.
const watch = (p: Page, line: string, below: string) => p.evaluate(([line, below]) => {
  const at: number[][] = []
  Object.assign(window, { at })
  const look = () => { at.push([line, below].map((s) => document.querySelector(s!)!.getBoundingClientRect().top)); requestAnimationFrame(look) }
  look()
}, [line, below])
const seenAt = (p: Page) => p.evaluate(() => (window as unknown as { at: number[][] }).at)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`all of the first look is seen at once, and its lines open where they are: ${size}`, async () => {
  const { twin } = f.hub, { prisma } = twin
  if (!(await prisma.message.count({ where: { channelId: home } }))) {
    const say = await f.page('desktop')
    await f.go(say, `#/c/${home}`)
    expect(await say.evaluate(([id, content]) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) }).then((r) => r.ok), [home, greeting('studio-pc')])).toBe(true)
    await say.context().close()
    // It is the agent's hello: under a last word of his own it would say, a moment later, that nobody answers it.
    const agent = await twin.createUser({ username: 'studio-pc' })
    await prisma.user.update({ where: { id: agent }, data: { bot: true } })
    await prisma.message.updateMany({ where: { channelId: home }, data: { authorId: agent } })
  }
  await f.hub.store.setOpenList(f.owner, 'extras', false)
  await f.hub.store.setOpenList(f.owner, 'steps', false)
  const p = await first(size)
  try {
    const all = ['.channel-start h2', '.welcome-step', '.extras-head .button', '.welcome-more', '.message']
    expect(await seen(p, all)).toEqual(all)
    // Every line begins at the same place, with a tile and then its words.
    for (const part of ['.welcome-icon', '.welcome-text']) expect(new Set(await p.locator(`.welcome-steps ${part}`).evaluateAll((on) => on.map((e) => Math.round(e.getBoundingClientRect().left)))).size, part).toBe(1)
    await still(p, `first-look-${size}`)
    for (const [name, line] of [[/^Everything it can do/, '.extras-head'], [/more steps/, '.welcome-more']] as const) {
      const start = await p.locator(line).boundingBox()
      for (const open of [true, false]) {
        await watchLeaps(p)
        await watch(p, line, '.message')
        await press(p, size, name)
        await expect.poll(() => p.locator(line === '.welcome-more' ? line : `${line} > .welcome-text`).getAttribute('aria-expanded')).toBe(String(open))
        await p.waitForTimeout(700)
        const at = await seenAt(p), way = at.at(-1)![1]! - at[0]![1]!
        expect(Math.max(...at.map(([y]) => Math.abs(y! - start!.y))), `${line} left its place as it ${open ? 'opens' : 'folds'}: ${at.map(([y]) => Math.round(y! - start!.y))}`).toBeLessThan(1.5)
        expect(open ? way : -way, 'what stands below makes room').toBeGreaterThan(100)
        expect((await leaps(p)).found, `${line} ${open ? 'opens' : 'folds'}`).toEqual([])
        if (open) await still(p, `first-look-${size}-${line.slice(1)}`)
      }
      expect(await seen(p, all), 'folded again, all of it is there').toEqual(all)
    }
    // Opened, it is open the next time too, on any of his devices.
    await press(p, size, /more steps/)
    await expect.poll(() => f.hub.store.openLists(f.owner)).toEqual({ extras: false, steps: true })
    const other = await first(size === 'phone' ? 'desktop' : 'phone', false)
    await other.locator('.welcome-step', { hasText: 'Invite people' }).waitFor()
    expect(await other.locator('.extra-row').count()).toBe(0)
    await other.context().close()
    if (engine === 'chromium') {
      await press(p, size, 'Turn on all')
      await p.locator('.extra-row').first().waitFor()
    }
  } finally { await p.context().close() }
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`that his Kimaki was found is seen without a press: ${size}`, async () => {
  await f.hub.store.setOpenList(f.owner, 'extras', false)
  await f.hub.store.setOpenList(f.owner, 'steps', false)
  const p = await f.page(size)
  try {
    await p.setViewportSize(SIZES[size])
    await rewriteState(p, (state) => ({ ...state, features: [...new Set([...(state.features ?? []), 'discord-move', 'discord-bring'])], first_steps: true, agent: 'connected', machines: ['studio-pc'], general_agent: { channel_id: home, machine: 'studio-pc' }, local_machine: undefined }))
    await p.route('**/client/talk/setup', (r) => r.fulfill({ status: 404, json: {} }))
    await p.route('**/client/setup/extras', (r) => r.fulfill({ json: ['talk', 'voice-notes', 'usage', 'backup', 'updates'].map((id) => ({ id, state: id === 'backup' ? 'on' : 'off', line: 'What it is, in a few words' })) }))
    await p.route('**/client/setup/bring', (r) => r.fulfill({ json: { offered: false, agent: null, stage: 'token', link: null, failed: null, servers: [] } }))
    await p.route('**/client/setup/discord', (r) => r.fulfill({ json: { here: true, computer: 'studio-pc', found: { bot: 'Helper', you: 'sam', threads: 412, without: true, servers: [{ id: '900000000000000001', name: 'Garden Club', icon: null }] }, stage: null, failed: null, on: false, servers: [] } }))
    await f.go(p, `#/c/${home}`)
    const found = p.locator('.welcome-step', { hasText: 'Move from Discord' })
    await expect.poll(() => found.innerText()).toContain('1 server, 412 threads on this computer.')
    await p.waitForTimeout(700)
    expect(await p.locator('.welcome-more').getAttribute('aria-expanded')).toBe('false')
    expect(await p.locator('.welcome-more').innerText()).not.toContain('Discord')
    const all = ['.channel-start h2', '.welcome-step', '.extras-head .button', '.welcome-more']
    expect(await seen(p, all)).toEqual(all)
    await still(p, `first-look-kimaki-${size}`)
  } finally { await p.context().close() }
}, 60_000)
