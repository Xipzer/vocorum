// In-memory boundaries only: drive the real edit handler and mutation, with
// a synthetic permission view, transaction and broadcast sink.
import { expect, test, vi } from 'vitest'
import { DigitalDiscord } from 'discord-digital-twin/src'
import { MessageNews } from 'discord-digital-twin/src/message-news'
import { ClientApi, type Viewer } from '../src/client-api.ts'

const viewer = { userId: '1', device: { id: 'fixture' } } as Viewer
function fixture() {
  let row = { id: '3', authorId: '1', channelId: '2', content: 'Original', timestamp: new Date(0), editedTimestamp: null as Date | null,
    attachments: '[]', mentions: '[]', mentionRoles: '[]', embeds: '[]', type: 0, flags: 0 }
  let allowed = true, current = true
  const channel = { id: '2', type: 0, guildId: null }
  const broadcast = vi.fn()
  const write = vi.fn()
  const prisma = {
    channel: { findUniqueOrThrow: async () => channel, findUnique: async () => channel },
    user: { findUniqueOrThrow: async () => ({ id: '1', username: 'Writer' }) },
    message: { findUnique: async () => row, findUniqueOrThrow: async () => row, update: async ({ data }: { data: typeof row }) => {
      write()
      row = { ...row, ...data }
      return row
    } },
    $transaction: async (action: (tx: unknown) => Promise<unknown>) => {
      let staged = row
      const saved = await action({ message: {
        findUnique: async () => staged,
        update: async ({ data }: { data: typeof row }) => {
          write()
          staged = { ...staged, ...data }
          return staged
        },
      } })
      row = staged
      return saved
    },
  }
  const twin = Object.assign(Object.create(DigitalDiscord.prototype), { prisma, once: { news: new MessageNews(prisma as never) }, server: { gateway: { broadcast } } })
  const access = { view: async () => ({}), viewable: async () => channel, can: async () => allowed, isCurrent: () => current }
  const api = new ClientApi({ twin, access } as never, '')
  return {
    save: () => api.editMessage(viewer, '2', '3', { content: 'Correction', edited_timestamp: null }),
    duringChecks: (run: () => void) => { access.can = async () => { run(); return allowed } },
    change: () => { row = { ...row, content: 'Newer version', editedTimestamp: new Date(1000) } },
    deny: () => { allowed = false },
    revoke: () => { current = false },
    text: () => row.content, write, broadcast,
  }
}

test('one authorised edit is saved and announced once', async () => {
  const f = fixture()
  await expect(f.save()).resolves.toMatchObject({ id: '3', content: 'Correction' })
  expect(f.text()).toBe('Correction')
  expect(f.write).toHaveBeenCalledOnce()
  expect(f.broadcast).toHaveBeenCalledOnce()
})

test('a stale edit timestamp cannot replace another writer’s version', async () => {
  const f = fixture()
  f.change()
  await expect(f.save()).rejects.toMatchObject({ status: 409 })
  expect(f.write).not.toHaveBeenCalled()
  expect(f.text()).toBe('Newer version')
})

test('read access alone does not authorise a correction', async () => {
  const f = fixture()
  f.deny()
  await expect(f.save()).rejects.toMatchObject({ status: 403 })
  expect(f.write).not.toHaveBeenCalled()
})

test('a competing edit after the initial read is rechecked inside the mutation', async () => {
  const f = fixture()
  f.duringChecks(f.change)
  await expect(f.save()).rejects.toMatchObject({ status: 409 })
  expect(f.write).not.toHaveBeenCalled()
  expect(f.text()).toBe('Newer version')
  expect(f.broadcast).not.toHaveBeenCalled()
})

test('a grant withdrawn during the edit rolls back the mutation before broadcast', async () => {
  const f = fixture()
  f.write.mockImplementationOnce(f.revoke)
  await expect(f.save()).rejects.toMatchObject({ status: 409 })
  expect(f.write).toHaveBeenCalledOnce()
  expect(f.text()).toBe('Original')
  expect(f.broadcast).not.toHaveBeenCalled()
})
