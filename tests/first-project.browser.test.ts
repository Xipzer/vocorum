import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { ChannelType } from 'discord-api-types/v10'
import { Client, GatewayIntentBits } from 'discord.js'
import type { Locator } from 'playwright-core'
import { expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { rewriteState } from './helpers.ts'
import { healthRows, projectRows } from '../src/setup-health.ts'
import { behaviour, startEmptyFold, stepsOpen, NEW_PROJECT } from './fold-kit.ts'

for (const phone of [false, true]) {
  test.skipIf(!behaviour)(`first project in the ${phone ? 'phone' : 'desktop'} app: keep drafts through setup, disconnect and retry`, async () => {
    const f = await startEmptyFold()
    await stepsOpen(f)
    const { hub } = f
    const { config, paths } = hub.options
    const root = path.join(paths.root, 'Projects')
    const machine = 'desk'
    const slug = 'first-project'
    const name = 'First Project!'
    const draft = 'Still thinking\nabout this'
    let bot: Client | undefined
    try {
      const general = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, name: 'general', type: 0 } })
      const home = `#/c/${general.id}`
      const p = await f.page(phone ? 'phone' : 'desktop', {}, phone ? { ios: true } : { windows: true })
      const press = (button: Locator) => phone ? button.tap() : button.click()
      const box = p.locator('.composer textarea')
      const connect = p.locator('.welcome-step', { hasText: 'Machine setup' })
      const project = p.locator(NEW_PROJECT)
      const dialog = p.getByRole('dialog', { name: 'New project' })
      const field = dialog.getByLabel('Project name')
      const submit = dialog.getByRole('button', { name: 'Create project' })
      const summary = p.locator('[data-check="bots"]')
      const list = { root: { path: '~/Projects', how: 'chosen' }, candidates: [], projects: [] }
      let online = false
      let writes = 0
      let dispatches = 0
      const created = Promise.withResolvers<void>()
      const responses: number[] = []
      p.on('response', r => {
        if (r.request().method() !== 'POST') return
        if (r.url().endsWith('/machines/desk/projects')) responses.push(r.status())
        if (r.url().endsWith('/messages')) writes++
      })
      // Only diagnostics are synthetic. Never ask the host to check its own setup.
      await p.route('**/client/setup/health*', r => r.fulfill({ json: {
        checked_at: Date.now(), rows: [
          ...healthRows([{ id: 'bots', status: online ? 'ok' : 'warn', detail: online ? 'active: desk' : 'no bots yet' }]),
          ...projectRows(online ? [{ machine, list }] : []),
        ],
      } }))
      // A hub that cannot connect its own computer from the app: this is about what comes after.
      await rewriteState(p, s => ({ ...s, features: s.features.filter(x => x !== 'machine-setup') }))
      await f.go(p, home)
      await box.fill(draft)
      await press(connect)
      await summary.getByText(/No machine is connected yet/).waitFor()
      const back = async () => {
        if (phone) await p.goBack()
        else await p.keyboard.press('Escape')
        await summary.waitFor({ state: 'detached' })
        if (phone) await p.goBack() // From the Settings list back to the chat.
        await p.locator('.settings-layer').waitFor({ state: 'detached' })
        expect(new URL(p.url()).hash).toBe(home)
        expect(await box.inputValue()).toBe(draft)
      }
      await back()
      await press(connect)
      await summary.waitFor()

      // A demo machine joins the disposable hub while setup is open.
      const bind = () => initHub(paths, { generalAgent: { machine, channelId: general.id } })
      if (!phone) bind()
      const minted = await hub.store.addBot(machine)
      await hub.reload()
      const call = (url: string, body: unknown) => fetch(hub.localUrl + url, {
        method: url === '/hub/hello' ? 'POST' : 'PUT',
        headers: { authorization: `Bot ${minted.clientId}:${minted.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const join = async () => {
        const client = bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } })
        client.on('raw', async packet => {
          if (packet.t !== 'PROJECTS') return
          const { op, request, slug: folder } = packet.d
          const answer = (status: number, body: unknown) => call(`/hub/projects/answers/${request}`, { status, body })
          if (op === 'list') return void await answer(200, list)
          dispatches++
          if (op !== 'create' || folder !== slug) return void await answer(400, {})
          const directory = path.join(root, slug)
          if (fs.existsSync(directory)) return void await answer(409, {})
          fs.mkdirSync(directory, { recursive: true })
          const guild = await client.guilds.fetch(config.guildId)
          const channel = await guild.channels.create({ name: slug, type: ChannelType.GuildText })
          await created.promise
          await answer(200, { channel_id: channel.id, directory: `~/Projects/${slug}` })
        })
        const ready = once(client, 'clientReady')
        await client.login(`${minted.clientId}:${minted.secret}`)
        await ready
        expect((await call('/hub/hello', { features: ['projects'] })).status).toBe(200)
        online = true
        // Publish the real summary without waiting for the periodic machine check.
        hub.events.send('MACHINES_UPDATE', await hub.sessions.machines(), { hubOwner: true })
      }
      await join()
      await connect.waitFor({ state: 'detached' })
      // The first machine can take time to make its default channel.
      if (phone) {
        bind()
        await hub.reload()
      } else await project.waitFor({ state: 'attached' })
      await press(p.getByRole('button', { name: 'Check now' }))
      // Its projects stand in a card of their own: a button in their row, or on a phone the page behind it.
      const setupProject = p.locator('[data-check="projects desk"]'), behind = p.locator('.settings-behind > .behind')
      await press(phone ? setupProject : setupProject.locator('button'))
      if (phone) await press(behind.getByRole('button', { name: 'New project' }))
      await field.fill(name)
      await dialog.locator('.new-project-folder').waitFor()
      await press(dialog.getByRole('button', { name: 'Cancel' }))
      await dialog.waitFor({ state: 'detached' })
      if (phone) await p.goBack()
      await behind.waitFor({ state: 'detached' })
      await back()
      expect(responses).toEqual([])
      await press(project)
      await field.fill(name)
      await expect.poll(() => dialog.locator('.new-project-folder').textContent()).toBe('~/Projects/first-project')
      await bot!.destroy()
      online = false
      await expect.poll(() => hub.machineProjects.available(machine)).toBe(false)
      hub.events.send('MACHINES_UPDATE', await hub.sessions.machines(), { hubOwner: true })
      await project.waitFor({ state: 'detached' })
      // Re-read the assignment during the outage, not just the live summary.
      const snapshot = p.waitForResponse('**/client/state')
      hub.events.send('ACCESS_CHANGED', { guild_id: config.guildId })
      const state = await (await snapshot).json()
      expect(state.general_agent).toEqual({ machine, channel_id: general.id })
      expect(state.machines).toContain(machine)
      expect(await field.inputValue()).toBe(name)
      await press(submit)
      await dialog.getByRole('alert').filter({ hasText: /Desk is offline/ }).waitFor()
      expect(responses).toEqual([503])
      expect(dispatches).toBe(0)
      expect(fs.existsSync(root)).toBe(false)
      await join()
      await project.waitFor()
      expect(await field.inputValue()).toBe(name)
      expect(await dialog.locator('.new-project-folder').textContent()).toBe('~/Projects/first-project')
      expect(dispatches).toBe(0)
      await press(submit)
      await expect.poll(() => dispatches).toBe(1)
      expect(await dialog.locator('button[type=submit]').isDisabled()).toBe(true)
      created.resolve()
      await expect.poll(() => responses.at(-1)).toBe(200)
      const channels = await hub.twin.prisma.channel.findMany({ where: { guildId: config.guildId, name: slug } })
      expect(channels).toHaveLength(1)
      await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${channels[0]!.id}`)
      await p.getByText('Welcome to #first-project!').waitFor()
      expect(await box.inputValue()).toBe('')
      await p.evaluate(hash => { location.hash = hash }, home)
      await expect.poll(() => box.inputValue()).toBe(draft)
      expect(responses).toEqual([503, 200])
      expect([dispatches, writes]).toEqual([1, 0])
      expect(fs.readdirSync(root)).toEqual([slug])
    } finally {
      await bot?.destroy()
      await f.stop()
    }
  }, 45_000)
}
