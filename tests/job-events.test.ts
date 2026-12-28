import { expect, test } from 'vitest'
import type WebSocket from 'ws'
import { ClientEvents } from '../src/events.ts'

type Frame = { s: number; t: string; d: { thread_id: string; id?: string; deleted?: boolean; job?: { id: string; run_id: string } } }
const turn = () => new Promise<void>(resolve => setImmediate(resolve))

// Pause a completed permission lookup before its result reaches the sender.
// These frames use the same two shapes as Jobs.tell and Jobs.drop.
function fixture() {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const access = {
    generation: 1, allowed: true, calls: 0,
    async can() {
      const result = this.allowed
      if (++this.calls === 1) { entered.resolve(); await release.promise }
      return result
    },
    async fixture() { return false },
  }
  const events = new ClientEvents({ access, guests: { is: () => false }, iconNumbers: { heard() {} }, relativize: (text: string) => text } as never)
  function window(userId: string) {
    const frames: Frame[] = []
    const socket = { readyState: 1, send: (text: string) => frames.push(JSON.parse(text)) } as unknown as WebSocket
    events['sockets'].set(socket, {
      userId, deviceId: 'test', name: 'test', kind: 'web', channelId: null, visible: true, front: true,
      takes: new Set(), typing: null, live: null, sequence: 0, since: 0, line: `line-${events['sockets'].size}`,
    })
    return frames
  }
  const windows = [window('one'), window('one'), window('two')]
  const send = (run: string | null, id = 'copy', thread = '10', userId?: string) => {
    const body = run === null ? { id, deleted: true } : { job: { id, thread_id: thread, run_id: run } }
    events.send('THREAD_JOB', { thread_id: thread, ...body }, { channelId: thread, userId })
  }
  const finish = async () => {
    await turn()
    release.resolve()
    await turn()
    expect(events['streams'].size).toBe(0)
  }
  return { windows, access, send, started: entered.promise, finish }
}

function labels(frames: Frame[]) {
  return frames.map(({ d, s, t }, i) => {
    expect(t).toBe('THREAD_JOB')
    expect(s).toBe(i + 1)
    return `${d.thread_id}/${d.job?.id ?? d.id}/${d.deleted ? 'deleted' : d.job?.run_id}`
  })
}

test.each([
  ['progress before deletion', 'old', null],
  ['deletion before a new run', null, 'new'],
  ['progress before newer progress', 'old', 'new'],
] as const)('job events: delayed %s cannot rewind a window', async (_case, first, second) => {
  const f = fixture()
  f.send(first)
  await f.started
  f.send('visible', 'other')
  f.send('visible', 'copy', '11')
  f.send(second)
  await f.finish()
  for (const frames of f.windows) {
    expect(labels(frames)).toEqual(['10/other/visible', '11/copy/visible', `10/copy/${second ?? 'deleted'}`])
  }
  f.send('reused')
  await turn()
  for (const frames of f.windows) expect(labels(frames).at(-1)).toBe('10/copy/reused')
})

test('job events: a held sibling and a different audience keep their own updates', async () => {
  const f = fixture()
  f.send('old')
  await f.started
  f.send('new', 'copy', '10', 'one')
  f.send(null, 'other')
  await f.finish()
  expect(f.windows.map(labels)).toEqual([
    ['10/copy/new', '10/other/deleted'],
    ['10/copy/new', '10/other/deleted'],
    ['10/other/deleted', '10/copy/old'],
  ])
})

for (const run of ['old', null]) for (const change of ['unrelated', 'withdrawn', 'regranted']) {
  test(`job events: ${run ?? 'deletion'} awaiting permission when ${change}`, async () => {
    const f = fixture()
    f.send(run)
    await f.started
    f.access.generation++
    f.access.allowed = change === 'unrelated'
    if (change === 'regranted') { f.access.generation++; f.access.allowed = true }
    await f.finish()
    for (const frames of f.windows) {
      expect(labels(frames)).toEqual(change === 'unrelated' ? [`10/copy/${run ?? 'deleted'}`] : [])
    }
    if (!f.access.allowed) { f.access.generation++; f.access.allowed = true }
    f.send('fresh')
    await turn()
    for (const frames of f.windows) expect(labels(frames).at(-1)).toBe('10/copy/fresh')
  })
}
