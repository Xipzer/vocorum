// Photos ticked in the iPhone app's library are in a chat's draft by their id, not as files in
// the page: nothing is uploaded until the message is sent, the app then sends each original to
// the hub and says how far it is, one removed on its way is stopped, and after a relaunch they
// come back by id if the library still has them.
import { expect, test } from 'vitest'
import { awaitsSend, createDraftFiles, uploading, type DraftFile, type Fetched, type KeptFile } from '../web/src/draft.ts'
import type { Attachment } from '../web/src/api.ts'
import { UnreadableFile } from '../web/src/unreadable-file.ts'

const photo = (id: string, name = `${id}.jpg`) => ({ id, kind: 'image' as const, width: 3024, height: 4032, name })

function setup(opts: { disk?: Map<string, KeptFile[]>; hub?: Set<string>; library?: Set<string> | null; offline?: boolean; ahead?: { may: boolean; rests?: boolean }; mobile?: { on: boolean; app?: true; unreadable?: true } } = {}) {
  const disk = opts.disk ?? new Map<string, KeptFile[]>()
  const hub = opts.hub ?? new Set<string>()
  const there = opts.library === undefined ? new Set(['a', 'b', 'c']) : opts.library
  const going: Array<{ id: string; filename: string; key: string; less: boolean; progress: (part: number) => void; finish: () => void; fail: (reason: string) => void; cancelled: boolean; kept?: boolean; end: () => void }> = [], slow = { on: false }
  const lost: string[] = [], letGo: unknown[] = [], stale = new Set<string>()
  const pages: Array<{ size: number; filename: string; key: string; finish: () => void }> = [], makes: Array<{ id: string; done: (size: number) => void }> = []
  let n = 0
  const files = createDraftFiles({
    upload: async (file, filename, _progress, _stop, key, begun) => {
      if (!opts.mobile) throw new Error('no file is uploaded from the page here')
      if (opts.mobile.unreadable) throw new UnreadableFile('gone')
      await Promise.resolve()
      begun(`page-${key}`)
      const at = await new Promise<string>((finish) => pages.push({ size: file.size, filename, key, finish: () => finish(String(++n)) }))
      hub.add(at)
      return { id: at, filename, size: file.size, url: `/attachments/${at}/${filename}` }
    },
    ...(opts.mobile && { small: {
      wants: () => opts.mobile!.on,
      by: () => Boolean(opts.mobile!.app),
      make: (u: DraftFile) => new Promise<File | null>((resolve) => makes.push({ id: u.library!.id, done: (size) => resolve(size ? new File([new Uint8Array(size)], u.name, { type: 'image/jpeg', lastModified: 7 }) : null) })),
    } }),
    fetchBack: async (a): Promise<Fetched> => (hub.has(a.id) ? new Blob() : null),
    keep: { load: async (d) => disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, structuredClone(f)) : disk.delete(d)) },
    onLost: (_d, name) => lost.push(name),
    unreached: () => Boolean(opts.offline),
    ...(opts.ahead && { ahead: () => opts.ahead!.may, rests: () => opts.ahead!.rests !== false, letGo: (what: unknown) => void letGo.push(what), stale: (a: Attachment) => stale.has(a.id) }),
    library: async () => there && {
      thumb: (id) => `/app/photos/thumb/${id}?w=256`,
      still: async (ids) => ids.filter((id) => there.has(id)),
      upload: (id, filename, progress, key, begun, less) => {
        let finish = () => {}, fail = (_reason: string) => {}
        const done = new Promise<Attachment>((resolve, reject) => {
          finish = () => { const at = String(++n); hub.add(at); resolve({ id: at, filename, size: 1, url: `/attachments/${at}/${filename}` }) }
          fail = (reason) => reject(new Error(reason))
        })
        let end = () => {}
        const ended = slow.on ? new Promise<void>((resolve) => { end = resolve }) : undefined
        const entry: (typeof going)[number] = { id, filename, key, less, progress, finish, fail, cancelled: false, end }
        going.push(entry)
        begun(`up-${id}`)
        return { done, ...(ended && { ended }), cancel: (keep) => { Object.assign(entry, { cancelled: true, kept: Boolean(keep) }); fail('cancelled') } }
      },
    },
  })
  const settle = () => new Promise((r) => setTimeout(r, 0))
  return { files, disk, hub, going, lost, letGo, stale, slow, settle, pages, makes }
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

// He picks, and it goes up while it lies in the box, where the hub can let go of it again.
const BOX = 'draft:a'
const lying = (opts: Parameters<typeof setup>[0] = {}) => {
  const s = setup({ ahead: { may: true }, ...opts })
  const quiet = () => s.files.list(BOX).every((u) => !uploading(u) && u.progress === undefined && !u.error && !u.waiting)
  return { ...s, quiet, ids: () => s.going.map((g) => g.id) }
}

test('in the box they go up one at a time, a photo before a film and the newest first, and the box says nothing of it', async () => {
  const s = lying()
  s.files.addLibraries(BOX, [{ item: photo('c'), preview: 'x' }, { item: photo('b'), preview: 'x' }, { item: { ...photo('a', 'a.mov'), kind: 'video' }, preview: 'x' }])
  await s.settle()
  expect(s.ids()).toEqual(['b'])
  s.going[0]!.progress(0.5)
  expect(s.quiet()).toBe(true)
  s.going[0]!.finish()
  await s.settle()
  expect(s.ids()).toEqual(['b', 'c'])
  s.going[1]!.finish()
  await s.settle()
  expect(s.ids()).toEqual(['b', 'c', 'a'])
  expect(s.quiet()).toBe(true)
  // Kept with the draft: after a relaunch it does not go twice.
  expect(s.disk.get(BOX)!.map((k) => Boolean(k.attachment))).toEqual([true, true, false])
})

test('sent while one is on its way: that one goes on from where it is and is said from then on, the rest begin beside it', async () => {
  const s = lying()
  s.files.addLibraries(BOX, [{ item: photo('b'), preview: 'x' }, { item: photo('a'), preview: 'x' }])
  await s.settle()
  s.going[0]!.progress(0.6)
  const files = s.files.list(BOX)
  void s.files.move(BOX, 'send:1', files)
  s.files.begin('send:1')
  await s.settle()
  expect(s.ids()).toEqual(['a', 'b'])
  expect(s.going[0]!.cancelled).toBe(false)
  expect(s.files.list('send:1').map((u) => u.progress)).toEqual([0, 0.6])
  s.going[0]!.progress(0.8)
  expect(s.files.list('send:1')[1]!.progress).toBe(0.8)
  s.going[0]!.finish()
  s.going[1]!.finish()
  expect((await Promise.all(files.map((u) => s.files.settled(u.key)))).map((a) => a?.filename)).toEqual(['b.jpg', 'a.jpg'])
})

test('taken out again, the hub deletes it: on its way, there already, and where it stopped to make room', async () => {
  const s = lying()
  const add = async (id: string) => { s.files.addLibrary(BOX, photo(id), 'x'); await s.settle(); return s.files.list(BOX)[0]!.key }
  let key = await add('a')
  s.files.remove(BOX, [key])
  expect(s.going[0]).toMatchObject({ cancelled: true, kept: false })
  await s.settle()
  expect(s.letGo.splice(0)).toEqual([{ upload: 'up-a' }])
  key = await add('b')
  s.going[1]!.finish()
  await s.settle()
  s.files.remove(BOX, [key])
  await s.settle()
  expect(s.letGo).toEqual([{ attachment: '1' }])
  key = await add('c')
  s.files.rest()
  expect(s.going[2]).toMatchObject({ cancelled: true, kept: true })
  s.files.remove(BOX, [key])
  await s.settle()
  expect(s.letGo).toEqual([{ attachment: '1' }, { upload: 'up-c' }])
  // Another window has taken it out, and said so.
  key = await add('a')
  s.going[3]!.finish()
  await s.settle()
  s.files.remove(BOX, [key], true)
  await s.settle()
  expect(s.letGo).toHaveLength(2)
})

test('it makes room and goes on later; what he sends elsewhere has the line for itself', async () => {
  const may = { may: true }, s = lying({ ahead: may })
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  may.may = false
  s.files.rest()
  await s.settle()
  expect(s.ids()).toEqual(['a'])
  expect(s.quiet()).toBe(true)
  may.may = true
  s.files.ahead()
  await s.settle()
  expect(s.ids()).toEqual(['a', 'a'])
  s.files.addLibrary('draft:other', photo('b'), 'x')
  void s.files.move('draft:other', 'send:2', s.files.list('draft:other'))
  s.files.begin('send:2')
  await s.settle()
  expect(s.going[1]).toMatchObject({ cancelled: true, kept: true })
  expect(s.ids()).toEqual(['a', 'a', 'b'])
  s.going[2]!.finish()
  await s.settle()
  expect(s.ids()).toEqual(['a', 'a', 'b', 'a'])
})

test('a new name, a spoiler mark or an edit: what the hub has under the old one goes, and it goes up anew', async () => {
  const s = lying()
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.going[0]!.finish()
  await s.settle()
  const key = s.files.list(BOX)[0]!.key
  s.files.change(BOX, key, { description: 'A bay' })
  await s.settle()
  expect(s.going).toHaveLength(1)
  s.files.change(BOX, key, { spoiler: true })
  await s.settle()
  expect(s.letGo).toEqual([{ attachment: '1' }])
  expect(s.going.map((g) => g.filename)).toEqual(['a.jpg', 'SPOILER_a.jpg'])
})

test('turned away while it lies there, nothing is said before Send, which tries again and says why', async () => {
  const s = lying()
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.going[0]!.fail('Too large')
  await s.settle()
  await s.settle()
  expect(s.quiet()).toBe(true)
  expect(s.going).toHaveLength(1)
  s.files.begin(BOX)
  await s.settle()
  s.going[1]!.fail('Too large')
  await s.settle()
  expect(s.files.list(BOX)[0]!.error).toBe('Too large')
})

test('without a line it lies there quietly, and goes once there is one', async () => {
  const s = lying({ offline: true })
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.going[0]!.fail('no line')
  await s.settle()
  expect(s.quiet()).toBe(true)
  s.files.resume()
  await s.settle()
  expect(s.ids()).toEqual(['a', 'a'])
})

test('one that lay there so long that the hub may have let go of it goes up again at Send', async () => {
  const s = lying()
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.going[0]!.finish()
  await s.settle()
  s.stale.add('1')
  s.files.begin(BOX)
  await s.settle()
  expect(s.ids()).toEqual(['a', 'a'])
  expect(uploading(s.files.list(BOX)[0]!)).toBe(true)
})

test('taken back into the box while it goes up: the hub lets go of that, and it goes up quietly again', async () => {
  const s = lying()
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  const files = s.files.list(BOX)
  void s.files.move(BOX, 'send:1', files)
  s.files.begin('send:1')
  s.files.unbegin('send:1', files.map((u) => u.key))
  void s.files.move('send:1', BOX, s.files.list('send:1'))
  await s.settle()
  expect(s.going[0]).toMatchObject({ cancelled: true, kept: false })
  expect(s.ids()).toEqual(['a', 'a'])
  expect(s.quiet()).toBe(true)
})

test('a film makes room once, and is not begun again before Send, which goes on from there', async () => {
  const s = lying()
  s.files.addLibrary(BOX, { ...photo('f', 'f.mov'), kind: 'video' }, 'x')
  await s.settle()
  s.files.rest()
  s.files.ahead()
  await s.settle()
  expect(s.ids()).toEqual(['f'])
  s.files.begin(BOX)
  await s.settle()
  expect(s.ids()).toEqual(['f', 'f'])
})

test('an app that cannot go on later: it is never stopped to make room, and only what he takes out is cancelled', async () => {
  const s = lying({ ahead: { may: true, rests: false } })
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.files.rest()
  s.files.addLibrary('draft:other', photo('b'), 'x')
  void s.files.move('draft:other', 'send:2', s.files.list('draft:other'))
  s.files.begin('send:2')
  await s.settle()
  expect(s.ids()).toEqual(['a', 'b'])
  expect(s.going[0]!.cancelled).toBe(false)
  s.files.remove(BOX, s.files.list(BOX).map((u) => u.key))
  expect(s.going[0]).toMatchObject({ cancelled: true, kept: false })
})

test('he leaves without sending: what lies there makes room, and goes on when he is back', async () => {
  const s = lying()
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.files.leave()
  await s.settle()
  expect(s.going[0]).toMatchObject({ cancelled: true, kept: true })
  s.files.ahead()
  await s.settle()
  expect(s.ids()).toEqual(['a', 'a'])
  // What he has sent goes on.
  void s.files.move(BOX, 'send:1', s.files.list(BOX))
  s.files.begin('send:1')
  s.files.leave()
  expect(s.going[1]!.cancelled).toBe(false)
})

test('he leaves an app that cannot go on later: a photo goes to its end, a film goes at Send', async () => {
  const s = lying({ ahead: { may: true, rests: false } })
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.files.leave()
  expect(s.going[0]!.cancelled).toBe(false)
  s.files.remove(BOX, s.files.list(BOX).map((u) => u.key))
  s.files.addLibrary(BOX, { ...photo('b', 'b.mov'), kind: 'video' }, 'x')
  await s.settle()
  s.files.leave()
  expect(s.going[1]).toMatchObject({ id: 'b', cancelled: true, kept: false })
  s.files.ahead()
  await s.settle()
  expect(s.ids()).toEqual(['a', 'b'])
  s.files.begin(BOX)
  await s.settle()
  expect(s.ids()).toEqual(['a', 'b', 'b'])
})

test('while the app is not through with a try, neither the next one of that file begins nor does the hub let go of it', async () => {
  const s = lying()
  s.slow.on = true
  s.files.addLibrary(BOX, photo('a'), 'x')
  await s.settle()
  s.files.rest()
  s.files.begin(BOX)
  await s.settle()
  expect(s.ids()).toEqual(['a'])
  s.going[0]!.end()
  await s.settle()
  expect(s.ids()).toEqual(['a', 'a'])
  s.files.remove(BOX, s.files.list(BOX).map((u) => u.key))
  await s.settle()
  expect(s.letGo).toEqual([])
  s.going[1]!.end()
  await s.settle()
  expect(s.letGo).toEqual([{ upload: 'up-a' }])
})

test('on mobile data a photo is made smaller as it is picked, one after the other, and goes up from the page', async () => {
  const s = setup({ mobile: { on: true }, ahead: { may: false } })
  s.files.addLibraries('draft:a', [{ item: photo('a'), preview: 't' }, { item: photo('b'), preview: 't' }])
  await s.settle()
  expect(s.makes.map((m) => m.id)).toEqual(['a'])
  // The app need not get the originals ready.
  expect(s.files.libraryIds()).toEqual([])
  s.makes[0]!.done(900)
  await s.settle()
  expect(s.makes.map((m) => m.id)).toEqual(['a', 'b'])
  const [a] = s.files.list('draft:a')
  expect([a!.library?.id, a!.small?.size, a!.preview, awaitsSend(a!)]).toEqual(['a', 900, 't', true])
  s.files.begin('draft:a')
  await s.settle()
  s.makes[1]!.done(800)
  await s.settle()
  expect(s.pages.map(({ size, filename, key }) => [size, filename, key])).toEqual([[900, 'a.jpg', `${a!.key}:7`], [800, 'b.jpg', `${s.files.list('draft:a')[1]!.key}:7`]])
  s.pages.forEach((p) => p.finish())
  await s.settle()
  expect(s.files.list('draft:a').map((u) => u.attachment?.size)).toEqual([900, 800])
  expect(s.going).toEqual([])
})

test('sent, and he leaves before a photo is smaller: the app has it as it is; one that is, goes on as such', async () => {
  const s = setup({ mobile: { on: true }, ahead: { may: false } })
  s.files.addLibraries('draft:a', [{ item: photo('a'), preview: 't' }, { item: photo('b'), preview: 't' }, { item: photo('c'), preview: 't' }])
  await s.settle()
  s.makes[0]!.done(900)
  await s.settle()
  void s.files.move('draft:a', 'send:1', s.files.list('draft:a'))
  s.files.begin('send:1')
  await s.settle()
  s.files.leave()
  await s.settle()
  expect(s.pages.map((p) => p.size)).toEqual([900])
  expect(s.going.map((g) => g.id).sort()).toEqual(['b', 'c'])
  expect(s.files.libraryIds()).toEqual(['b', 'c'])
  // What was still being made changes nothing any more.
  s.makes[1]!.done(800)
  await s.settle()
  expect(s.files.list('send:1').map((u) => u.small?.size)).toEqual([900, undefined, undefined])
  expect(s.pages.length).toBe(1)
})

test('one still in the box when he leaves is made smaller all the same', async () => {
  const s = setup({ mobile: { on: true }, ahead: { may: false } })
  s.files.addLibrary('draft:a', photo('a'), 't')
  await s.settle()
  s.files.leave()
  s.makes[0]!.done(900)
  await s.settle()
  expect(s.files.list('draft:a')[0]!.small?.size).toBe(900)
  expect(s.going).toEqual([])
})

test('a photo goes on as it began, whatever the network is by then, also after a restart', async () => {
  const mobile = { on: false }, s = setup({ mobile, ahead: { may: true } })
  s.files.addLibrary('draft:a', photo('a'), 't')
  await s.settle()
  expect(s.going.map((g) => g.id)).toEqual(['a'])
  mobile.on = true
  s.files.rest()
  s.files.ahead()
  await s.settle()
  await s.files.flushed()
  expect([s.makes.length, s.pages.length]).toEqual([0, 0])
  const after = setup({ disk: s.disk, mobile, ahead: { may: true } })
  await after.files.restore('draft:a')
  await after.settle()
  expect([after.makes.length, after.going.map((g) => g.id)]).toEqual([0, ['a']])
})

test('a smaller one is kept with its bytes and goes on under the same name after a restart', async () => {
  const mobile = { on: true }, s = setup({ mobile, ahead: { may: false } })
  s.files.addLibrary('draft:a', photo('a'), 't')
  await s.settle()
  s.makes[0]!.done(900)
  await s.settle()
  await s.files.flushed()
  const { key } = s.files.list('draft:a')[0]!
  mobile.on = false
  const after = setup({ disk: s.disk, mobile, ahead: { may: false } })
  await after.files.restore('draft:a')
  expect(after.files.list('draft:a').map((u) => [u.library?.id, u.small?.size])).toEqual([['a', 900]])
  after.files.begin('draft:a')
  await after.settle()
  expect(after.pages.map((p) => p.key)).toEqual([`${key}:7`])
  expect(after.going).toEqual([])
})

test('one that cannot be made smaller goes as it is, and one taken out meanwhile not at all', async () => {
  const s = setup({ mobile: { on: true }, ahead: { may: false } })
  s.files.addLibraries('draft:a', [{ item: photo('a'), preview: 't' }, { item: photo('b'), preview: 't' }])
  await s.settle()
  s.files.begin('draft:a')
  s.files.remove('draft:a', [s.files.list('draft:a')[1]!.key])
  s.makes[0]!.done(0)
  await s.settle()
  expect(s.going.map((g) => g.id)).toEqual(['a'])
  s.makes[1]?.done(800)
  await s.settle()
  expect([s.pages.length, s.files.list('draft:a').length]).toEqual([0, 1])
})

test('an app that makes them smaller itself is asked to, under a name of its own, and the same again after a restart', async () => {
  const mobile = { on: true, app: true as const }, s = setup({ mobile, ahead: { may: true } })
  s.files.addLibrary('draft:a', photo('a'), 't')
  await s.settle()
  const { key } = s.files.list('draft:a')[0]!
  expect([s.makes.length, s.going.map((g) => [g.less, g.key])]).toEqual([0, [[true, `${key}:less`]]])
  expect(s.files.libraryIds()).toEqual(['a'])
  await s.files.flushed()
  const after = setup({ disk: s.disk, mobile: { on: false }, ahead: { may: true } })
  await after.files.restore('draft:a')
  await after.settle()
  expect(after.going.map((g) => [g.less, g.key])).toEqual([[true, `${key}:less`]])
})

test('a HEIC from Files, made smaller, goes on under the same name after a restart', async () => {
  const make = async () => new File([new Uint8Array(9)], 'x.jpg', { type: 'image/jpeg', lastModified: 7 })
  const disk = new Map<string, KeptFile[]>(), up: string[] = []
  const page = () => createDraftFiles({
    upload: (_f, filename, _p, _s, key) => { up.push(`${filename} ${key}`); return new Promise(() => {}) },
    small: { wants: () => true, make }, fetchBack: async () => null,
    keep: { load: async (d) => disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, structuredClone(f)) : disk.delete(d)) },
    library: async () => null,
  } as Parameters<typeof createDraftFiles>[0])
  const settle = () => new Promise((r) => setTimeout(r, 5))
  const one = page()
  one.add('draft:a', [new File([new Uint8Array(99)], 'x.heic', { type: 'image/heic', lastModified: 3 })])
  await settle(); await one.flushed(); await settle()
  const two = page()
  await two.restore('draft:a'); await settle()
  expect(up).toEqual([`x.jpg ${one.list('draft:a')[0]!.key}:7`, up[0]])
})

test('a smaller one that cannot be read any more: the photo goes whole, and is not made smaller again after a restart', async () => {
  const mobile = { on: true, unreadable: true as const }, s = setup({ mobile, ahead: { may: false } })
  s.files.addLibrary('draft:a', photo('a'), 't')
  await s.settle()
  s.makes[0]!.done(900)
  await s.settle()
  s.files.begin('draft:a')
  await s.settle()
  await s.settle()
  expect(s.going.map((g) => [g.id, g.less])).toEqual([['a', false]])
  await s.files.flushed()
  const after = setup({ disk: s.disk, mobile, ahead: { may: false } })
  await after.files.restore('draft:a')
  after.files.begin('draft:a')
  await after.settle()
  expect([after.makes.length, after.going.map((g) => g.id)]).toEqual([0, ['a']])
})
