import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { createClient } from '@libsql/client'
import { expect, test } from 'vitest'
import { AgentQueues } from '../src/agent-queues.ts'
import { ClientEvents } from '../src/events.ts'
import type { Hub } from '../src/hub.ts'
import { botTokenKey } from '../src/store.ts'

const ids = ['101', '102', '103', '104']
const entry = (thread: string, seq: number) => ({ thread, seq, items: [{ id: `${thread}.${seq}`, queuedAt: seq }] })

// Real queue SQL and visibility checks, in memory. No listener or gateway.
async function fixture(ordered: boolean, run: (state: {
  sweep: (order: number, threads: ReturnType<typeof entry>[]) => Promise<unknown>
  fail: (thread: string) => Promise<void>
  assertPublished: (ids: string[]) => Promise<void>
  state: () => Promise<number[]>
}) => Promise<void>) {
  const db = createClient({ url: ':memory:' })
  const changes: string[][] = []
  const hub = {
    store: { db },
    twin: {
      connectedGatewayTokens: () => new Set([botTokenKey('')]),
      prisma: { channel: { findUnique: async () => ({ type: 11, guildId: '1' }) } },
    },
    guests: { is: () => false }, iconNumbers: { heard() {} },
    access: { can: async (viewer: string, thread: string) => viewer === 'all' || (viewer === 'limited' && thread === '101'), fixture: async () => false },
    relativize: (text: string) => text,
    machineInGuild: async () => true,
    machineLive: { helloed() {} }, inbox: { async hello() {} }, questions: { async hello() {} }, channelAgents: { async hello() {} }, agentChats: { async hello() {}, has: () => true }, planUsage: { tellOwnLimits() {} },
    carried: { spoke() {} }, friends: { jobs: { on: false } },
    sessions: { checkMachines() {}, botSays() {}, async learnCategories() {}, activity: { forget() {}, untold() {} }, list: () => [], summaryOf: () => ({ machine: 'local' }), queueChanged: (threads: string[]) => changes.push(threads) },
  } as unknown as Hub
  const events = new ClientEvents(hub)
  Object.assign(hub, { events })
  const queues = new AgentQueues(hub)
  const request = (hello: boolean, body: object) => {
    const stream = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: hello ? 'POST' : 'PUT', headers: {} })
    return queues.handleBot(stream as unknown as IncomingMessage, hello ? '/hub/hello' : '/hub/queues', 'local')
  }
  try {
    await queues.init()
    const features = ordered ? ['delivery', 'queue-epoch-v1', 'queue-order-v1'] : ['delivery']
    const { queueEpoch } = await request(true, { features }) as { queueEpoch?: string }
    const sweep = (order: number, threads: ReturnType<typeof entry>[]) => request(false, { threads, ...(ordered && { queueEpoch, queueOrder: order }) })
    await sweep(1, ids.map(id => entry(id, 1)))
    changes.length = 0
    const sockets = (events as unknown as { sockets: Map<object, object> }).sockets
    const frames = new Map<string, unknown[]>()
    for (const userId of ['all', 'limited', 'denied']) {
      const seen: unknown[] = []
      frames.set(userId, seen)
      sockets.set({ readyState: 1, send: (wire: string) => {
        const frame = JSON.parse(wire)
        if (frame.t === 'THREAD_QUEUE') seen.push(frame.d)
      } }, { userId, sequence: 0 })
    }
    await run({
      sweep,
      fail: async thread => {
        await db.execute(`CREATE TRIGGER cut BEFORE UPDATE ON agent_queues WHEN NEW.thread = '${thread}' BEGIN SELECT RAISE(ABORT, 'cut sweep'); END`)
      },
      state: async () => (await db.execute('SELECT seq,total FROM agent_queues ORDER BY thread')).rows.map(row => row['total'] ? Number(row['seq']) : 0),
      assertPublished: async committed => {
        await setImmediate()
        expect(changes.splice(0)).toEqual(committed.length ? [committed] : [])
        for (const [viewer, seen] of frames) {
          const visible = committed.filter(id => viewer === 'all' || (viewer === 'limited' && id === '101'))
          expect(seen.splice(0)).toEqual(visible.map(id => queues.read(id)))
        }
        await db.execute('DROP TRIGGER IF EXISTS cut')
      },
    })
  } finally { db.close() }
}

for (const ordered of [true, false]) test(`only committed threads reach readers when a listed write fails (ordered: ${ordered})`, async () => {
  await fixture(ordered, async ({ sweep, fail, state, assertPublished }) => {
    await fail('103')
    const broken = ids.map(id => entry(id, 2))
    await expect(sweep(2, broken)).rejects.toThrow('cut sweep')
    expect(await state()).toEqual([2, 2, 1, 1])
    await assertPublished(['101', '102'])
    if (ordered) {
      await expect(sweep(2, broken)).rejects.toMatchObject({ status: 409 })
      await expect(sweep(1, [])).rejects.toMatchObject({ status: 409 })
      await assertPublished([])
    }
    const repair = ids.map(id => entry(id, 3))
    const answer = await sweep(3, repair)
    expect(answer).toMatchObject({ threads: 4, refused: [] })
    await assertPublished(ids)
    if (ordered) {
      expect(await sweep(3, repair)).toEqual(answer)
      await assertPublished([])
    }
  })
})

test('an interrupted omission publishes only the applied report and completed clear, never a refusal', async () => {
  await fixture(true, async ({ sweep, fail, state, assertPublished }) => {
    await fail('104')
    await expect(sweep(2, [entry('101', 2), entry('102', 1)])).rejects.toThrow('cut sweep')
    expect(await state()).toEqual([2, 1, 0, 1])
    await assertPublished(['101', '103'])
    const repair = [entry('101', 3), entry('102', 1)]
    const result = await sweep(3, repair)
    expect(result).toMatchObject({ threads: 1, emptied: 2, refused: [{ thread: '102', status: 409 }] })
    await assertPublished(['101', '103', '104'])
    expect(await sweep(3, repair)).toEqual(result)
    await assertPublished([])
  })
})

test('first write failure and invalid envelope publish nothing', async () => {
  await fixture(true, async ({ sweep, fail, state, assertPublished }) => {
    await fail('101')
    await expect(sweep(2, [])).rejects.toThrow('cut sweep')
    await expect(sweep(3, [entry('101', 2), entry('101', 3)])).rejects.toMatchObject({ status: 400 })
    expect(await state()).toEqual([1, 1, 1, 1])
    await assertPublished([])
  })
})
