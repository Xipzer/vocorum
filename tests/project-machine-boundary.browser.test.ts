import { expect, test } from 'vitest'
import { behaviour, startFold, stepsOpen, NEW_PROJECT } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

// A visible channel and an exact directory can belong to a different computer.
// The project routes terminate here. No project folders are created.
for (const mode of ['Home', 'category', 'unlabelled', 'Setup', 'late answer', 'already offered', 'offline'] as const) {
  test.skipIf(!behaviour)(`uncertain project on a replacement machine: ${mode}`, async () => {
    const f = await startFold()
    await stepsOpen(f)
    const release = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<void>()
    try {
      const { hub, demo } = f
      const home = (await hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
      const here = `#/c/${home}`
      const phone = mode === 'Home'
      const p = await f.page(phone ? 'phone' : 'desktop', {}, phone ? { ios: true } : { windows: true })
      const original = { name: 'workstation', bot: '31001', channel: demo.kimaki.id }
      const other = { name: phone ? 'other' : original.name, bot: '31002', channel: demo.website.id }
      const root = { path: '/synthetic/Projects', how: 'chosen' }
      const directory = `${root.path}/notes`
      let current: typeof original | null = original
      let online = true
      const registration = (source: typeof original) => source === original ? 'first' : 'second'
      const fleet = () => current ? [{ name: current.name, registration_id: registration(current), features: ['projects'], online, running: 0, failed: 0, waiting: 0 }] : []
      await rewriteState(p, s => ({
        ...s, features: [...(s.features ?? []), 'project-registration'], machines: current ? [current.name] : [],
        general_agent: current ? { channel_id: home, machine: current.name } : null,
        machine_bots: current && mode !== 'unlabelled' ? { [current.name]: { discord_user_id: current.bot, name: 'Studio' } } : {},
      }))
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: fleet(), sessions: [] } }))
      await p.route('**/client/setup/health*', r => r.fulfill({ json: { checked_at: Date.now(), rows: [{
        id: 'projects workstation', group: 'machines', state: 'todo', title: 'Projects', line: 'No projects.',
        run: { id: 'project-new', label: 'New project', machine: original.name },
      }] } }))
      const writes: string[] = [], reads: string[] = []
      const route = '**/client/machines/*/projects*'
      await p.route(route, async r => {
        const key = new URL(r.request().url()).pathname.split('/')[3]!
        if (r.request().method() !== 'GET') {
          writes.push(`${r.request().method()} ${key}`)
          return r.fulfill({ status: 504, json: {} })
        }
        const source = current?.name === key && online ? current : null
        const n = reads.push(!source ? 'offline' : source === original ? 'original' : 'other')
        if (!source) return r.fulfill({ status: 503, json: {} })
        const projects = n === 1 || (n === 2 && !phone && mode !== 'already offered')
          ? [] : [{ name: 'notes', directory, channel_id: source.channel }]
        if ((n === 2 && phone) || (n === 3 && mode === 'late answer')) {
          waiting.resolve()
          await release.promise
        }
        return r.fulfill({ json: { registration_id: registration(source), root, projects, candidates: [] } })
      })
      const paint = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const change = async (next: typeof original | null) => {
        current = next
        // One asked for before this change can still be on its way, with the computer of before. The app drops it for the newer one.
        const says = (state: { machines: string[]; machine_bots: Record<string, { discord_user_id: string }> }) =>
          state.machines.join() === (next?.name ?? '') && (!next || mode === 'unlabelled' || state.machine_bots[next.name]?.discord_user_id === next.bot)
        const response = p.waitForResponse(async (r) => new URL(r.url()).pathname === '/client/state' && says(await r.json()), { timeout: 15_000 })
        hub.events.send('ACCESS_CHANGED', { guild_id: hub.options.config.guildId })
        const state = await (await response).json()
        for (const source of [original, other]) expect(state.channels.some((c: { id: string; type: number }) => c.type === 0 && c.id === source.channel)).toBe(true)
        await paint()
        hub.events.send('MACHINES_UPDATE', fleet(), { hubOwner: true })
        await hub.events.flush()
        await paint()
      }
      const form = p.getByRole('dialog', { name: 'New project' })
      const entry = phone ? p.locator(NEW_PROJECT) : mode === 'Setup' ? p.locator('[data-check="projects workstation"] button') :
        p.getByRole('button', { name: 'New project on workstation' })
      const field = form.getByLabel('Project name')
      const submit = form.locator('button[type=submit]')
      const open = form.getByRole('button', { name: 'Open project' })
      const again = form.getByRole('button', { name: 'Check again' })
      await f.go(p, here)
      if (mode === 'Setup') {
        await p.getByRole('button', { name: 'Settings', exact: true }).click()
        await p.getByRole('button', { name: 'User settings' }).click()
        await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
      }
      await entry.click()
      await field.fill('Notes')
      await expect.poll(() => form.locator('.new-project-folder').textContent()).toBe(directory)
      await submit.click()
      if (phone) await waiting.promise
      else if (mode === 'already offered') await open.waitFor()
      else await again.waitFor()
      // "Check again" stands there while the list is still being asked for: a machine that leaves now answers it instead.
      await expect.poll(() => reads.length).toBe(2)
      if (mode === 'offline') {
        online = false
        await change(original)
        await again.click()
        await again.waitFor()
        online = true
        await change(original)
        await again.click()
        await open.waitFor()
        expect(new URL(p.url()).hash).toBe(here)
        await open.click()
        await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${original.channel}`)
        expect(reads).toEqual(['original', 'original', 'offline', 'original'])
      } else {
        // The list request can reach a new computer before its state update
        // reaches the app. Its answer can arrive after the original returns.
        if (mode === 'late answer') {
          current = other
          await again.click()
          await waiting.promise
        }
        if (mode !== 'Setup') await change(null)
        if (phone) await form.waitFor({ state: 'detached' })
        await change(other)
        if (phone) {
          await entry.click()
          await form.getByText('on Studio', { exact: true }).waitFor()
          expect(await field.inputValue()).toBe('')
          await change(null)
          await form.waitFor({ state: 'detached' })
        } else {
          // Try the exact action that used to offer the other machine's
          // channel. Enter must not bypass a retired form.
          await field.press('Enter')
          await paint()
          expect(await open.count()).toBe(0)
        }
        await change(original)
        if (phone) {
          await entry.click()
          await expect.poll(() => reads.length).toBe(4)
          await form.locator('.new-project-folder').waitFor()
        }
        if (phone || mode === 'late answer') {
          const old = p.waitForResponse(route)
          release.resolve()
          const result = await (await old).json()
          expect(result.projects[0].channel_id).toBe(phone ? original.channel : other.channel)
          await paint()
        }
        if (phone) {
          expect(await field.inputValue()).toBe('')
          expect(await submit.innerText()).toBe('Create project')
          expect(reads).toEqual(['original', 'original', 'other', 'original'])
        } else {
          expect(await field.inputValue()).toBe('Notes')
          expect(await form.locator('.new-project-folder').textContent()).toBe(directory)
          await form.getByRole('alert').filter({ hasText: /original computer/ }).waitFor()
          expect(await submit.count()).toBe(0)
          await field.press('Enter')
          await paint()
          expect(reads).toEqual(['original', 'original', ...(mode === 'late answer' ? ['other'] : [])])
        }
        expect(await open.count()).toBe(0)
        expect(new URL(p.url()).hash).toBe(here)
      }
      expect(writes).toEqual(['POST workstation'])
    } finally {
      release.resolve()
      await f.stop()
    }
  }, 35_000)
}

test.skipIf(!behaviour)('a name typed and left by a slip waits for the computer it was typed for, not for another of that name', async () => {
  const f = await startFold()
  await stepsOpen(f)
  try {
    const { hub, demo } = f, p = await f.page('desktop', {}, { windows: true })
    let registration = 'first'
    const fleet = () => [{ name: 'workstation', registration_id: registration, features: ['projects'], online: true, running: 0, failed: 0, waiting: 0 }]
    await rewriteState(p, s => ({ ...s, features: [...(s.features ?? []), 'project-registration'], machines: ['workstation'] }))
    await p.route('**/client/overview', r => r.fulfill({ json: { machines: fleet(), sessions: [] } }))
    await p.route('**/client/machines/*/projects*', r => r.fulfill({ json: { registration_id: registration, root: { path: '/synthetic/Projects', how: 'chosen' }, projects: [], candidates: [] } }))
    const replace = async (next: string) => {
      registration = next
      hub.events.send('MACHINES_UPDATE', fleet(), { hubOwner: true })
      await hub.events.flush()
      await p.waitForTimeout(200)
    }
    const form = p.getByRole('dialog', { name: 'New project' }), field = form.getByLabel('Project name')
    const open = async () => { await p.getByRole('button', { name: 'New project on workstation' }).click(); await field.waitFor() }
    const slip = async () => { await field.press('Escape'); await form.waitFor({ state: 'detached' }) }
    await f.go(p, `#/c/${demo.kimaki.id}`)
    await open()
    await field.fill('Notes')
    await slip()
    await replace('second')
    await open()
    expect(await field.inputValue()).toBe('')
    await slip()
    await replace('first')
    await open()
    expect(await field.inputValue()).toBe('Notes')
  } finally { await f.stop() }
}, 60_000)
