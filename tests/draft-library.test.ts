// Photos ticked in the iPhone app's library are in a chat's draft by their id, not as files in
// the page: nothing is uploaded until the message is sent, the app then sends each original to
// the hub and says how far it is, one removed on its way is stopped, and after a relaunch they
// come back by id if the library still has them.
import { expect, test } from 'vitest'
import { awaitsSend, createDraftFiles, uploading, type Fetched, type KeptFile } from '../web/src/draft.ts'
import type { Attachment } from '../web/src/api.ts'

const photo = (id: string, name = `${id}.jpg`) => ({ id, kind: 'image' as const, width: 3024, height: 4032, name })

function setup(opts: { disk?: Map<string, KeptFile[]>; hub?: Set<string>; library?: Set<string> | null; offline?: boolean } = {}) {
  const disk = opts.disk ?? new Map<string, KeptFile[]>()
  const hub = opts.hub ?? new Set<string>()
  const there = opts.library === undefined ? new Set(['a', 'b', 'c']) : opts.library
  const going: Array<{ id: string; filename: string; progress: (part: number) => void; finish: () => void; fail: (reason: string) => void; cancelled: boolean }> = []
  const lost: string[] = []
  let n = 0
  const files = createDraftFiles({
    upload: async () => { throw new Error('no file is uploaded from the page here') },
    fetchBack: async (a): Promise<Fetched> => (hub.has(a.id) ? new Blob() : null),
    keep: { load: async (d) => disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, structuredClone(f)) : disk.delete(d)) },
    onLost: (_d, name) => lost.push(name),
    unreached: () => Boolean(opts.offline),
    library: async () => there && {
      thumb: (id) => `/app/photos/thumb/${id}?w=256`,
      still: async (ids) => ids.filter((id) => there.has(id)),
      upload: (id, filename, progress) => {
        let finish = () => {}, fail = (_reason: string) => {}
        const done = new Promise<Attachment>((resolve, reject) => {
          finish = () => { const at = String(++n); hub.add(at); resolve({ id: at, filename, size: 1, url: `/attachments/${at}/${filename}` }) }
          fail = (reason) => reject(new Error(reason))
        })
        const entry = { id, filename, progress, finish, fail, cancelled: false }
        going.push(entry)
        return { done, cancel: () => { entry.cancelled = true; fail('cancelled') } }
      },
    },
  })
  const settle = () => new Promise((r) => setTimeout(r, 0))
  return { files, disk, hub, going, lost, settle }
}

test('progress belongs only to the live upload, never a failed, retried or completed attempt', async () => {
  const s = setup()
  const draft = 'draft:a'
  s.files.addLibrary(draft, photo('a'), 't')
  const row = () => s.files.list(draft)[0]!
  s.files.begin(draft)
  await s.settle()
  const old = s.going[0]!
  old.progress(0.75)
  old.progress(0.25)
  expect.soft(row().progress).toBe(0.75)
  old.fail('rejected')
  await s.files.settled(row().key)
  old.progress(0.95)
  expect.soft(row().progress).toBeUndefined()
  s.files.retry(draft, row().key)
  await s.settle()
  const next = s.going[1]!
  next.progress(0.2)
  old.progress(1)
  expect.soft(row().progress).toBe(0.2)
  next.finish()
  await s.files.settled(row().key)
  next.progress(0.6)
  expect(row().progress).toBeUndefined()
})

test('changing a waiting photo retires the original send until the revised photo is explicitly sent', async () => {
  const s = setup({ offline: true })
  const draft = 'draft:a'
  s.files.addLibrary(draft, photo('a'), 't')
  const key = s.files.list(draft)[0]!.key
  s.files.begin(draft)
  await s.settle()
  let retired = false
  const pending = s.files.settled(key).then(a => { retired = a === null })
  s.going[0]!.fail('offline')
  await s.settle()
  expect(s.files.list(draft)[0]!.waiting).toBe(true)
  s.files.change(draft, key, { spoiler: true })
  await s.settle()
  expect.soft(retired).toBe(true)
  expect.soft(s.files.list(draft)[0]!.waiting).toBeFalsy()
  s.files.resume()
  await s.settle()
  expect.soft(s.going.length).toBe(1)
  s.files.begin(draft)
  await s.settle()
  expect(s.going[1]!.filename).toBe('SPOILER_a.jpg')
  s.going[1]!.finish()
  await pending
  expect((await s.files.settled(key))?.filename).toBe('SPOILER_a.jpg')
})

test('a ticked photo is in the draft by its id with the library\'s thumbnail, and nothing goes up until the message is sent', async () => {
  const s = setup()
  s.files.addLibrary('draft:a', photo('a', 'IMG_4001.jpg'), '/app/photos/thumb/a?w=256')
  s.files.addLibrary('draft:a', { ...photo('b', 'IMG_4002.mov'), kind: 'video', durationSecs: 12 }, '/app/photos/thumb/b?w=256')
  await s.settle()
  const [a, b] = s.files.list('draft:a')
  expect([a!.name, a!.file, a!.library, a!.preview]).toEqual(['IMG_4001.jpg', undefined, { id: 'a', kind: 'image', width: 3024, height: 4032 }, '/app/photos/thumb/a?w=256'])
  expect(b!.library).toEqual({ id: 'b', kind: 'video', width: 3024, height: 4032, durationSecs: 12 })
  expect([awaitsSend(a!), uploading(a!)]).toEqual([true, false])
  expect(s.going).toEqual([])
  expect(await s.files.settled(a!.key)).toBe(null)
  // Kept for a relaunch by id alone: no bytes.
  await s.files.flushed()
  expect(s.disk.get('draft:a')!.map((k) => [k.library?.id, k.blob, k.file])).toEqual([['a', undefined, undefined], ['b', undefined, undefined]])
})

test('sending starts every one, each says how far it is, and the message waits for them all', async () => {
  const s = setup()
  s.files.addLibrary('draft:a', photo('a'), 't')
  s.files.addLibrary('draft:a', photo('b'), 't')
  const [a, b] = s.files.list('draft:a')
  s.files.begin('draft:a')
  await s.settle()
  expect(s.going.map((g) => [g.id, g.filename])).toEqual([['a', 'a.jpg'], ['b', 'b.jpg']])
  expect(s.files.list('draft:a').map((u) => [uploading(u), u.progress])).toEqual([[true, 0], [true, 0]])
  s.going[0]!.progress(0.4)
  expect(s.files.list('draft:a')[0]!.progress).toBe(0.4)
  // Sending again while they go does not start them twice.
  s.files.begin('draft:a')
  await s.settle()
  expect(s.going.length).toBe(2)
  s.going[0]!.finish()
  s.going[1]!.finish()
  expect((await s.files.settled(a!.key))!.filename).toBe('a.jpg')
  expect((await s.files.settled(b!.key))!.filename).toBe('b.jpg')
  expect(s.files.list('draft:a').map((u) => [Boolean(u.attachment), u.progress])).toEqual([[true, undefined], [true, undefined]])
})

test('a new name or a spoiler mark before sending only changes the name it goes up under', async () => {
  const s = setup()
  s.files.addLibrary('draft:a', photo('a', 'IMG_4001.jpg'), 't')
  const [a] = s.files.list('draft:a')
  s.files.change('draft:a', a!.key, { name: 'harbour.jpg', description: 'the harbour at dusk' })
  s.files.change('draft:a', a!.key, { spoiler: true })
  await s.settle()
  expect(s.going).toEqual([])
  s.files.begin('draft:a')
  await s.settle()
  expect(s.going.map((g) => g.filename)).toEqual(['SPOILER_harbour.jpg'])
  s.going[0]!.finish()
  await s.files.settled(a!.key)
  // Renamed after it went up (the message itself failed): it goes again under the new name.
  s.files.change('draft:a', a!.key, { name: 'quay.jpg' })
  expect(awaitsSend(s.files.list('draft:a')[0]!)).toBe(true)
  s.files.begin('draft:a')
  await s.settle()
  expect(s.going.map((g) => g.filename)).toEqual(['SPOILER_harbour.jpg', 'SPOILER_quay.jpg'])
})

test('removed before sending it costs nothing; removed on its way up, the upload is stopped', async () => {
  const s = setup()
  s.files.addLibrary('draft:a', photo('a'), 't')
  s.files.addLibrary('draft:a', photo('b'), 't')
  const [a, b] = s.files.list('draft:a')
  s.files.remove('draft:a', [a!.key])
  await s.settle()
  expect(s.going).toEqual([])
  s.files.begin('draft:a')
  await s.settle()
  const sent = s.files.settled(b!.key)
  s.files.remove('draft:a', [b!.key])
  expect(s.going.map((g) => [g.id, g.cancelled])).toEqual([['b', true]])
  expect(await sent).toBe(null)
  expect(s.files.list('draft:a')).toEqual([])
  await s.files.flushed()
  expect(s.disk.has('draft:a')).toBe(false)
})

test('one the hub turns away says why in the hub\'s words, and a retry goes again', async () => {
  const s = setup()
  s.files.addLibrary('draft:a', photo('a'), 't')
  const [a] = s.files.list('draft:a')
  s.files.begin('draft:a')
  await s.settle()
  s.going[0]!.fail('The hub has no room left for this file.')
  expect(await s.files.settled(a!.key)).toBe(null)
  expect(s.files.list('draft:a').map((u) => [u.error, u.progress, awaitsSend(u)])).toEqual([['The hub has no room left for this file.', undefined, false]])
  // Sending again leaves a failed one alone; the retry is the person's.
  s.files.begin('draft:a')
  await s.settle()
  expect(s.going.length).toBe(1)
  s.files.retry('draft:a', a!.key)
  await s.settle()
  s.going[1]!.finish()
  expect((await s.files.settled(a!.key))!.filename).toBe('a.jpg')
  expect(s.files.list('draft:a')[0]!.error).toBeUndefined()
})

test('after a relaunch they come back by id: one the library no longer has is dropped, one already at the hub does not go twice', async () => {
  const disk = new Map<string, KeptFile[]>()
  const hub = new Set<string>()
  const before = setup({ disk, hub })
  before.files.addLibrary('draft:a', photo('a'), 't')
  before.files.addLibrary('draft:a', photo('b'), 't')
  before.files.addLibrary('draft:a', photo('c'), 't')
  const [, , c] = before.files.list('draft:a')
  before.files.change('draft:a', c!.key, { description: 'the quay' })
  // The third went up, and then the app was closed before the message was sent.
  before.files.retry('draft:a', c!.key)
  await before.settle()
  before.going[0]!.finish()
  await before.files.settled(c!.key)
  await before.files.flushed()

  // Relaunched: the second photo was deleted from the library meanwhile.
  const after = setup({ disk, hub, library: new Set(['a', 'c']) })
  await after.files.restore('draft:a')
  expect(after.files.list('draft:a').map((u) => [u.library?.id, u.preview, u.description, Boolean(u.attachment)])).toEqual([['a', '/app/photos/thumb/a?w=256', '', false], ['c', '/app/photos/thumb/c?w=256', 'the quay', true]])
  expect(after.lost).toEqual(['b.jpg'])
  expect(after.going).toEqual([])
  after.files.begin('draft:a')
  await after.settle()
  expect(after.going.map((g) => g.id)).toEqual(['a'])
  await after.files.flushed()
  expect(disk.get('draft:a')!.map((k) => k.library?.id)).toEqual(['a', 'c'])
})

test('where there is no library, kept library photos are not brought back', async () => {
  const disk = new Map<string, KeptFile[]>()
  const before = setup({ disk })
  before.files.addLibrary('draft:a', photo('a'), 't')
  await before.files.flushed()
  const browser = setup({ disk, library: null })
  await browser.files.restore('draft:a')
  expect(browser.files.list('draft:a')).toEqual([])
})

test('the photos the app gets ready: all not at the hub yet, in a box or in a message that goes, the one picked last at the end', async () => {
  const s = setup()
  s.files.addLibrary('draft:one', photo('a'), 't')
  s.files.addLibrary('draft:two', photo('b'), 't')
  s.files.addLibrary('draft:one', photo('c'), 't')
  expect(s.files.libraryIds()).toEqual(['a', 'b', 'c'])
  // Picked again for another chat: it is the newest now, and there once.
  s.files.addLibrary('draft:two', photo('a'), 't')
  expect(s.files.libraryIds()).toEqual(['b', 'c', 'a'])
  s.files.remove('draft:two', [s.files.list('draft:two')[1]!.key])
  expect(s.files.libraryIds()).toEqual(['a', 'b', 'c'])
  // Sent: they stay until the hub has them.
  void s.files.move('draft:one', 'send:one', s.files.list('draft:one'))
  s.files.begin('send:one')
  await s.settle()
  s.going[0]!.progress(0.5)
  expect(s.files.libraryIds()).toEqual(['a', 'b', 'c'])
  s.going[0]!.finish()
  await s.settle()
  expect(s.files.libraryIds()).toEqual(['b', 'c'])
})
