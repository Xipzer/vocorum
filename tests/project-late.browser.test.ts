import fs from 'node:fs'
import path from 'node:path'
import { ChannelType } from 'discord-api-types/v10'
import { expect, test } from 'vitest'
import { initHub, snowflake } from '../src/config.ts'
import { behaviour, startFold, stepsOpen, NEW_PROJECT } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

// A real timeout before the synthetic machine makes anything. The app can
// check the result later, only while the same owner still has the form open.
for (const end of ['open', 'cancel', 'owner'] as const) {
  test.skipIf(!behaviour)(`the machine finishes after the project request times out: ${end}`, async () => {
    const f = await startFold()
    await stepsOpen(f)
    const create = Promise.withResolvers<void>()
    const complete = Promise.withResolvers<number>()
    const release = Promise.withResolvers<void>()
    try {
      const { hub, demo } = f
      const { config, paths } = hub.options
      const home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, type: 0, name: 'general' } })
      const root = path.join(paths.root, 'Projects')
      const name = 'notes'
      const directory = path.join(root, name)
      initHub(paths, { generalAgent: { channelId: home.id, machine: 'workstation' } })
      await hub.reload()
      const call = (url: string, body: unknown) => fetch(hub.localUrl + url, {
        method: url === '/hub/hello' ? 'POST' : 'PUT',
        headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect((await call('/hub/hello', { features: ['projects'] })).status).toBe(200)
      let created = ''
      const ops: string[] = []
      const originalWait = hub.machineProjects.waitMs
      demo.bot.on('raw', async packet => {
        if (packet.t !== 'PROJECTS') return
        const { op, request, slug } = packet.d
        ops.push(op)
        const answer = (body: unknown) => call(`/hub/projects/answers/${request}`, { status: 200, body })
        if (op === 'list') {
          const projects = [{ name, directory: path.join(root, 'other', name), channel_id: demo.website.id }]
          if (created) projects.push({ name, directory, channel_id: created })
          return void await answer({ root: { path: root, how: 'chosen' }, projects, candidates: [] })
        }
        if (op !== 'create' || slug !== name) return
        hub.machineProjects.waitMs = originalWait
        await create.promise
        fs.mkdirSync(directory, { recursive: true })
        created = (await demo.kimaki.guild.channels.create({ name, type: ChannelType.GuildText, parent: demo.kimaki.parentId })).id
        complete.resolve((await answer({ directory, channel_id: created })).status)
      })
      const phone = end !== 'open'
      const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' }, phone ? { ios: true } : { windows: true })
      let replacement = ''
      if (end === 'owner') await rewriteState(p, s => replacement ? { ...s, me: { ...s.me, id: replacement } } : s)
      const route = '**/client/machines/workstation/projects*'
      const held = Promise.withResolvers<void>()
      await p.route(route, async r => {
        if (!created || r.request().method() !== 'GET') return r.fallback()
        const response = await r.fetch()
        held.resolve()
        await release.promise
        await r.fulfill({ response })
      })
      await f.go(p, `#/c/${home.id}`)
      const entry = p.locator(NEW_PROJECT)
      const form = p.getByRole('dialog', { name: 'New project' })
      const field = form.getByLabel('Project name')
      await entry.click()
      await field.fill('Notes')
      await expect.poll(() => form.locator('.new-project-folder').textContent()).toBe(directory)
      hub.machineProjects.waitMs = 750
      const timeout = p.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/workstation/projects'))
      await form.getByRole('button', { name: 'Create project' }).click()
      expect((await timeout).status()).toBe(504)
      const check = form.getByRole('button', { name: 'Check again' })
      await check.waitFor()
      expect(ops).toEqual(['list', 'create', 'list'])
      expect(fs.existsSync(directory)).toBe(false)
      expect(await field.inputValue()).toBe('Notes')
      create.resolve()
      expect(await complete.promise).toBe(404) // The original request has expired.
      await check.click()
      await held.promise
      if (end === 'cancel') await form.getByRole('button', { name: 'Cancel' }).click()
      if (end === 'owner') {
        replacement = snowflake()
        const read = p.waitForResponse('**/client/state')
        hub.events.send('ACCESS_CHANGED', { guild_id: config.guildId })
        expect((await (await read).json()).me.id).toBe(replacement)
      }
      if (end !== 'open') await form.waitFor({ state: 'detached' })
      const before = new URL(p.url()).hash
      const result = p.waitForResponse(route)
      release.resolve()
      await (await result).finished()
      const open = form.getByRole('button', { name: 'Open project' })
      if (end === 'open') {
        await open.waitFor()
        expect(new URL(p.url()).hash).toBe(`#/c/${home.id}`)
        await open.click()
        await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${created}`)
      } else {
        await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        expect(new URL(p.url()).hash).toBe(before)
        expect(await form.count()).toBe(0)
        if (end === 'owner') {
          // Switching account clears navigation. Return to the same channel
          // without reloading, after the old lookup has finished.
          await p.evaluate(id => { location.hash = `#/c/${id}` }, home.id)
          await entry.click()
          expect(await field.inputValue()).toBe('')
          expect(await open.count()).toBe(0)
          await form.getByRole('button', { name: 'Create project' }).waitFor()
          await expect.poll(() => ops.length).toBe(5)
        }
      }
      expect(ops).toEqual(['list', 'create', 'list', 'list', ...(end === 'owner' ? ['list'] : [])])
      expect(fs.readdirSync(root)).toEqual([name])
      expect(await hub.twin.prisma.channel.count({ where: { name } })).toBe(1)
    } finally {
      release.resolve()
      create.resolve()
      await f.stop()
    }
  }, 45_000)
}
