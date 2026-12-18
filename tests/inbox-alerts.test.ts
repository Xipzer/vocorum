import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { ClientApi } from '../src/client-api.ts'
import { HubStore } from '../src/store.ts'

const one = '1'.repeat(64), two = '2'.repeat(64)
const who = { userId: '81', device: { id: 'fixture' } as never }

test('Inbox acknowledgements survive reopening the SQLite database and stay scoped to the viewer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-')), file = path.join(dir, 'fixture.db')
  let db = new HubStore(file)
  try {
    await db.migrate()
    const events: unknown[] = []
    const api = new ClientApi({ store: db, options: { config: { botUserId: '71' } }, events: { send: (...args: unknown[]) => events.push(args) } } as never, '')
    const body = { viewer: '71:81', keys: [one], revision: 0 }
    await expect(api.acknowledgeAlerts(who, { ...body, viewer: '71:82' })).rejects.toThrow(/viewer/)
    await expect(api.acknowledgeAlerts(who, { ...body, keys: [one, one] })).rejects.toThrow(/Invalid/)
    await expect(api.acknowledgeAlerts(who, { ...body, keys: ['Question text'] })).rejects.toThrow(/Invalid/)
    const result = await api.acknowledgeAlerts(who, body)
    expect(events).toEqual([['INBOX_ALERTS_UPDATE', result, { userId: '81' }]])
    db.close()
    db = new HubStore(file)
    await db.migrate()
    expect(await db.inboxAlerts('81')).toEqual({ revision: 1, keys: [one] })
    expect(await db.inboxAlerts('82')).toEqual({ revision: 0, keys: [] })
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('a stale window cannot erase newer dismissals or undo another occurrence', async () => {
  const db = new HubStore(':memory:')
  try {
    await db.migrate()
    const writes = await Promise.all([db.acknowledgeAlerts('81', [one], 0), db.acknowledgeAlerts('81', [two], 0)])
    expect(writes.filter(Boolean)).toHaveLength(1)
    const key = (await db.inboxAlerts('81')).keys[0]!, other = key === one ? two : one
    await db.acknowledgeAlerts('81', [key], 1, 1)
    await db.acknowledgeAlerts('81', [key], 2)
    await db.acknowledgeAlerts('81', [other], 3)
    expect(await db.acknowledgeAlerts('81', [key], 4, 1)).toBeNull()
    expect(await db.acknowledgeAlerts('81', [key, other], 4, 3)).toBeNull()
    expect(await db.acknowledgeAlerts('81', [key], 4, 3)).toEqual({ revision: 5, keys: [other] })
  } finally { db.close() }
})
