// A look at who may open what waits for the database, and people come and go meanwhile.
import { expect, test, vi } from 'vitest'
import { AccessNews } from '../src/access-news.ts'
import type { Hub } from '../src/hub.ts'

function news() {
  const people = new Set<string>(), sent: unknown[] = [], deleted = new Set<string>()
  let grants = new Map([['71', 1n]]), wait = Promise.resolve(), viewOnly = false
  const hub = {
    access: { view: async () => { const listed = grants; await wait; return { listed } } },
    twin: { channels: { all: async () => { if (!viewOnly) await wait; return [{ id: '71', guildId: '12' }, { id: '72', guildId: '12' }].filter((c) => !deleted.has(c.id)) } } },
    events: { send: (...all: unknown[]) => void sent.push(all) },
  } as unknown as Hub
  let looked = Promise.resolve()
  const it = new AccessNews(hub, () => new Set(people), (look) => { looked = look() })
  return {
    it, people, sent, deleted,
    grant: (...ids: string[]) => { grants = new Map(ids.map((id) => [id, 1n])) },
    hold: (asHeIsRead = false) => { viewOnly = asHeIsRead; let go = () => {}; wait = new Promise((r) => { go = r }); return () => { wait = Promise.resolve(); go() } },
    look: () => { it.changed(); vi.advanceTimersByTime(250) }, done: () => looked,
  }
}

test('who connects while a look waits is told of the next change', async () => {
  vi.useFakeTimers()
  try {
    const n = news()
    n.people.add('other')
    await n.it.connected('other', true)
    const go = n.hold()
    n.look()
    n.people.add('he')
    const connected = n.it.connected('he', true)
    go()
    await connected
    await n.done()
    expect(n.sent).toEqual([])
    n.grant('71', '72')
    n.look()
    await n.done()
    expect(n.sent.map((all) => (all as unknown[])[2])).toEqual([{ userId: 'other' }, { userId: 'he' }])
  } finally { vi.useRealTimers() }
})

test('who comes back while a look waits is not told of what he reads now anyway', async () => {
  vi.useFakeTimers()
  try {
    const n = news()
    n.people.add('he')
    await n.it.connected('he', true)
    n.grant('71', '72')
    const go = n.hold(true)
    n.look()
    // The look has begun to read what he may open.
    for (let i = 0; i < 5; i++) await Promise.resolve()
    const back = n.it.connected('he', true)
    go()
    await back
    await n.done()
    expect(n.sent).toEqual([])
  } finally { vi.useRealTimers() }
})

test('a chat that was deleted is on his screen until he has read his lists again, also after a look', async () => {
  vi.useFakeTimers()
  try {
    const n = news()
    n.grant('71', '72')
    n.people.add('he')
    await n.it.connected('he', true)
    expect([n.it.shows('he', '72'), n.it.shows('he', '73'), n.it.shows('she', '72')]).toEqual([true, false, false])
    n.grant('71')
    n.deleted.add('72')
    for (let i = 0; i < 2; i++) { n.look(); await n.done() }
    expect(n.it.shows('he', '72')).toBe(true)
    // Only taken from him: he was told with the change itself.
    n.grant()
    n.look()
    await n.done()
    expect([n.it.shows('he', '71'), n.sent.length]).toEqual([false, 1])
    await n.it.told('he')
    expect(n.it.shows('he', '72')).toBe(false)
  } finally { vi.useRealTimers() }
})
