import { expect, test, vi } from 'vitest'
import { initHub } from '../src/config.ts'
import { behaviour, startFold, watchSockets, stepsOpen, NEW_PROJECT } from './fold-kit.ts'

for (const phone of [false, true]) {
  test.skipIf(!behaviour)(`the open ${phone ? 'phone' : 'desktop'} app learns the Home assignment without Check now`, async () => {
    const f = await startFold()
    await stepsOpen(f)
    try {
      const { hub } = f
      const { paths, config } = hub.options
      const home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, type: 0, name: 'general' } })
      // The existing demo bot is connected. Only its project capability is synthetic.
      vi.spyOn(hub.machineProjects, 'available').mockImplementation(name => name === 'workstation')
      const before = await hub.sessions.machines()
      expect(before).toContainEqual(expect.objectContaining({ name: 'workstation', online: true, features: ['projects'] }))
      const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' }, phone ? { ios: true } : { windows: true })
      const events: string[] = []
      watchSockets(p, { received: (frame, url) => {
        if (url.endsWith('/client/events')) events.push(JSON.parse(frame).t)
      } })
      let reads = 0, actions = 0
      p.on('request', request => {
        const path = new URL(request.url()).pathname
        if (path === '/client/state') reads++
        if (/^\/client\/(setup|machines|services)(\/|$)/.test(path) && request.method() !== 'GET') actions++
      })
      const route = `#/c/${home.id}`
      await f.go(p, route)
      const box = p.locator('.composer textarea')
      await box.fill('Keep this draft')
      await expect.poll(() => events.includes('HELLO')).toBe(true)
      await p.locator('.channel-start').waitFor({ state: 'attached' })
      const project = p.locator(NEW_PROJECT)
      expect(await project.count()).toBe(0)
      const start = reads
      initHub(paths, { generalAgent: { channelId: home.id, machine: 'workstation' } })
      await hub.reload()
      await project.waitFor({ state: 'attached' })
      await hub.reload()
      expect(reads - start).toBe(1)
      expect(await hub.sessions.machines()).toEqual(before)
      initHub(paths, { generalAgent: { channelId: f.demo.website.id, machine: 'workstation' } })
      await hub.reload()
      await project.waitFor({ state: 'detached' })
      await expect.poll(() => reads - start).toBe(2)
      expect(events.filter(t => t === 'GENERAL_AGENT_CHANGED')).toHaveLength(2)
      expect(actions).toBe(0)
      expect(new URL(p.url()).hash).toBe(route)
      expect(await box.inputValue()).toBe('Keep this draft')
    } finally {
      await f.stop()
    }
  }, 60_000)
}
