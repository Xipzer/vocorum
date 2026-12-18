import { expect, test } from 'vitest'
import { ChannelType, type TextChannel } from 'discord.js'
import { behaviour, startFold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

test.skipIf(!behaviour)('thirty threads: the last row works before focus, follows workers and clears off screen', async () => {
  const f = await startFold()
  try {
    const machines = ['workstation', 'studio', 'portable']
    const parents: TextChannel[] = [f.demo.website]
    for (const machine of machines.slice(1)) {
      await f.hub.store.addBot(machine)
      const guild = f.demo.website.guild
      const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
      parents.push(await guild.channels.create({ name: `project-${machine}`, type: ChannelType.GuildText, parent: category.id }))
    }
    await f.hub.reload()
    const ids: string[] = []
    for (const parent of parents) {
      for (let n = 0; n < 10; n++) {
        const starter = await parent.send('A shared task')
        const thread = await starter.startThread({ name: `task-${ids.length + 1}` })
        await thread.send('Ready')
        ids.push(thread.id)
      }
    }
    await waitFor(() => ids.every((id) => f.hub.sessions.summaryOf(id)))
    const feed = f.hub.sessions.activity
    const epochs = machines.map((m) => feed.hello(m))
    const report = (i: number, seq: number, running: boolean, workers = false, waiting = false) => {
      const threads = running || workers || waiting ? [{ id: ids[i * 10 + 9]!, running, workers, waiting }] : []
      feed.report(machines[i]!, { epoch: epochs[i]!, seq, threads })
    }
    for (let i = 0; i < 3; i++) {
      expect(f.hub.sessions.summaryOf(ids[i * 10 + 9]!)?.machine).toBe(machines[i])
      report(i, 1, false)
    }
    const page = await f.page()
    await f.go(page, `#/c/${ids[0]}`)
    // Read and idle threads wait behind their channel's "N older": unfold every channel, so each
    // of the thirty rows is drawn whatever its activity.
    const unfold = async () => {
      await page.locator('.sidebar .channel.older[aria-label]').first().waitFor()
      while (await page.locator('.sidebar .channel.older[aria-label]').count()) await page.locator('.sidebar .channel.older[aria-label]').first().click()
    }
    await unfold()
    const row = (id: string) => page.locator(`.sidebar [data-nav="${id}"][data-thread-row]`).first()
    const id = ids[29]!
    const working = page.locator('.status-line .footer-line', { hasText: 'is working' })
    const marks = () => page.evaluate((ids) => ids.map((id) => document.querySelector(`[data-nav="${id}"][data-thread-row]`)?.getAttribute('data-thread-activity')), ids)
    const expected: (string | null)[] = Array(30).fill(null)
    const agree = async (focused: number) => {
      await expect.poll(marks).toEqual(expected)
      const busy = expected[focused] === 'busy'
      await expect.poll(() => working.count()).toBe(busy ? 1 : 0)
      expect(await page.locator('.status-line .working-for').isVisible()).toBe(busy)
      expect(await page.locator('.chat-header').textContent()).not.toContain('is working')
    }
    await agree(0)
    for (let i = 0; i < 3; i++) {
      report(i, 2, true)
      expected[i * 10 + 9] = 'busy'
      await agree(0)
    }
    await row(id).click()
    await agree(29)
    report(2, 3, false, true)
    await agree(29)
    report(2, 4, false, false, true)
    expected[29] = 'waiting'
    await agree(29)
    report(2, 5, true)
    expected[29] = 'busy'
    await agree(29)
    await page.reload()
    await unfold()
    await agree(29)
    await row(ids[0]!).click()
    await agree(0)
    report(2, 6, false)
    expected[29] = null
    await agree(0)
    report(2, 5, true)
    await agree(0)
    epochs[2] = feed.hello(machines[2]!)
    report(2, 1, true)
    expected[29] = 'busy'
    await agree(0)
    await row(id).click()
    await agree(29)
  } finally {
    await f.stop()
  }
}, 90_000)
