// A channel that is one conversation (src/agent-chats.ts) shows around its messages, and in the side list, what a thread
// with the same run shows.
import path from 'node:path'
import { expect, test } from 'vitest'
import { ready, shots, stage, startFold } from './fold-kit.ts'

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: a run and a question stand in the channel as in a thread`, async () => {
    const f = await startFold()
    try {
      const phone = size === 'phone'
      const p = await f.page(size, {}, { ios: phone })
      const thread = f.demo.thread.id
      const channel = (await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread } })).parentId!
      const since = new Date(Date.now() - 180_000).toISOString()
      let sessions: unknown[] = []
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: [{ name: 'desk', online: true, waiting: 0, running: 1, failed: 0, features: [] }], sessions, server_time_ms: Date.now() } }))
      const around = async (id: string, state: string, more: object, sign = state) => {
        sessions = [{ id, title: 'One talk', state, since, runStartedAt: state === 'busy' ? Date.parse(since) : null, projectId: channel, project: 'app', machine: 'desk', lastMessageId: null, sendChoice: true, sendAdd: true, ...more }]
        await f.go(p, `#/c/${id}`)
        await p.reload()
        await p.locator(`[data-nav="${id}"][data-thread-activity="${sign}"]`).first().waitFor({ state: 'attached' })
        if (stage) await p.screenshot({ path: path.join(shots, `one-talk-${stage}-${size}-${sign}-${id === channel ? 'channel' : 'thread'}.png`) })
        const line = p.getByText('is working').first()
        if (state === 'busy') await line.waitFor()
        return p.evaluate(() => [...document.querySelectorAll('.composer button[aria-label], .composer [role=status]')].map((e) => e.getAttribute('aria-label') ?? e.textContent).sort())
      }
      for (const [state, more] of [['busy', {}], ['waiting', { ask: { text: 'Which one?', messageId: '101', choices: [{ customId: 'a', label: 'Alpha', style: 1 }] } }]] as const) {
        const inThread = await around(thread, state, more)
        expect(inThread.length).toBeGreaterThan(2)
        expect(await around(channel, state, more)).toEqual(inThread)
      }
      // The agent rests and its work goes on: the same open half at the row's edge, the same words over the box.
      const rests = { activity: { working: false, workers: false, background: 2, source: 'agent' } }
      for (const id of [thread, channel]) {
        await around(id, 'idle', rests, 'background')
        expect(await p.locator(`[data-nav="${id}"]`).first().evaluate((el) => getComputedStyle(el, '::after').backgroundImage)).toContain('radial-gradient')
        await p.getByText('In the background').first().waitFor()
      }
    } finally { await f.stop() }
  }, 120_000)
}
