// A file goes to the hub for as long as it moves, however slowly. One that has stopped moving ends, as a hub
// not reached, and goes again; one taken out of the message box is not sent to its end.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Attachment } from '../web/src/api.ts'

const { can, invoke } = vi.hoisted(() => ({ can: new Set<string>(), invoke: vi.fn() }))
vi.mock('../web/src/native.ts', () => ({ get native() { return can.size > 0 }, appCan: (what: string) => can.has(what), appInfo: async () => ({ platform: 'ios', features: [...can] }), core: () => import('@tauri-apps/api/core') }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class { onmessage = (_: unknown) => {} } }))
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000)

class Request {
  static all: Request[] = []
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {}
  status = 0
  responseText = ''
  aborted = false
  onload?: () => void
  onabort?: () => void
  open() {}
  setRequestHeader() {}
  send() { Request.all.push(this) }
  abort() { this.aborted = true; this.onabort?.() }
  gone(loaded: number) { this.upload.onprogress?.({ lengthComputable: true, loaded, total: 100 }) }
  answer(id: string) { this.status = 200; this.responseText = JSON.stringify({ id }); this.onload?.() }
}
const outcome = (job: Promise<{ id: string }>) => {
  const state = { is: 'going' }
  job.then((a) => { state.is = a.id }, (e: { status?: number }) => { state.is = `ended ${e.status}` })
  return state
}
let api: typeof import('../web/src/api.ts')['api'], endStuck: () => void
const file = (bytes = 10) => new Blob([new Uint8Array(bytes)])

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  Request.all = []
  can.clear()
  invoke.mockReset()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  vi.stubGlobal('XMLHttpRequest', Request)
  ;({ api, endStuck } = await import('../web/src/api.ts'))
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test('as long as it moves it is waited for; then the hub has its time to store it', async () => {
  const is = outcome(api.upload(file(), 'slow.bin'))
  await vi.advanceTimersByTimeAsync(0)
  const x = Request.all[0]!
  for (let part = 5; part < 100; part += 5) { x.gone(part); await vi.advanceTimersByTimeAsync(55_000) }
  x.gone(100)
  await vi.advanceTimersByTimeAsync(110_000)
  expect(is.is).toBe('going')
  x.answer('7')
  await vi.advanceTimersByTimeAsync(0)
  expect(is.is).toBe('7')
  await minutes(10)
  expect(x.aborted).toBe(false)
})

for (const [where, gone, seconds] of [['part of the way', 40, 60], ['after its last byte', 100, 120]] as const) test(`stopped ${where}: its request ends, as a hub not reached`, async () => {
  const is = outcome(api.upload(file(), 'stuck.bin'))
  await vi.advanceTimersByTimeAsync(0)
  Request.all[0]!.gone(gone)
  await vi.advanceTimersByTimeAsync((seconds - 2) * 1000)
  expect(is.is).toBe('going')
  await vi.advanceTimersByTimeAsync(3000)
  expect([is.is, Request.all[0]!.aborted]).toEqual(['ended 0', true])
})

test('before its first byte it may wait for others to go, but not for good', async () => {
  const is = outcome(api.upload(file(1_000_000), 'queued.bin'))
  await minutes(10)
  expect(is.is).toBe('going')
  await minutes(1)
  expect(is.is).toBe('ended 0')
})

test('a phone that slept through the limit gives what was moving one more', async () => {
  const is = outcome(api.upload(file(), 'slept.bin'))
  await vi.advanceTimersByTimeAsync(0)
  const x = Request.all[0]!
  x.gone(40)
  vi.setSystemTime(Date.now() + 600_000)
  await vi.advanceTimersByTimeAsync(61_000)
  expect(is.is).toBe('going')
  await vi.advanceTimersByTimeAsync(61_000)
  expect(is.is).toBe('ended 0')
})

const up = (bytes = 10, stop: AbortController | undefined = new AbortController()) => outcome(api.upload(file(bytes), 'back.bin', undefined, undefined, stop))
test('the hub is back: a file that has stood still since before ends at once, and goes again', async () => {
  const is = up()
  await vi.advanceTimersByTimeAsync(10_000)
  endStuck()
  await vi.advanceTimersByTimeAsync(0)
  expect([is.is, Request.all[0]!.aborted]).toEqual(['ended 0', true])
})
test('the hub is back: one on a slow line has its time, and one that moves goes on', async () => {
  const still = up(200_000), small = up()
  await vi.advanceTimersByTimeAsync(5_000)
  endStuck()
  await vi.advanceTimersByTimeAsync(0)
  expect([still.is, small.is]).toEqual(['going', 'ended 0'])
  const moving = up(200_000)
  await vi.advanceTimersByTimeAsync(5_000)
  endStuck()
  await vi.advanceTimersByTimeAsync(1_000)
  Request.all[2]!.gone(40)
  await vi.advanceTimersByTimeAsync(11_000)
  expect(still.is).toBe('going')
  await vi.advanceTimersByTimeAsync(2_000)
  expect(still.is).toBe('ended 0')
  await vi.advanceTimersByTimeAsync(30_000)
  expect(moving.is).toBe('going')
})
test('the hub is back: a file nobody would send again is waited for as before', async () => {
  const is = outcome(api.upload(file(), 'form.bin'))
  await vi.advanceTimersByTimeAsync(30_000)
  endStuck()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(is.is).toBe('going')
})

test('the app: a piece that never leaves ends the upload, and the app is told', async () => {
  can.add('upload-pieces')
  const asked: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    asked.push(`${init.method} ${path}`)
    if (path === '/app/upload') return new Response('{"id":"3"}')
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    if (asked.length > 3) return new Promise((_, no) => init.signal!.addEventListener('abort', () => no(new Error('ended'))))
    return new Response(null, { status: 204 })
  }))
  const parts: number[] = []
  const is = outcome(api.upload(file(5 * 1024 * 1024), 'clip.mov', undefined, (part) => parts.push(part)))
  await minutes(20)
  expect(is.is).toBe('going')
  await minutes(15)
  expect(is.is).toBe('ended 0')
  expect(parts).toEqual([0.2, 0.4])
  expect(asked).toEqual(['POST /app/upload', 'PUT /app/upload/3', 'PUT /app/upload/3', 'PUT /app/upload/3', 'DELETE /app/upload/3'])
})

test('a photo from the phone\'s library: fetched from iCloud without a limit, ended once its sending stops', async () => {
  can.add('photos')
  let channel: { onmessage: (word: { sent: number; total: number }) => void } | undefined
  invoke.mockImplementation((command: string, args: { progress: typeof channel }) => {
    if (command !== 'photos_upload') return Promise.resolve(null)
    channel = args.progress
    return new Promise(() => {})
  })
  const { photoLibrary } = await import('../web/src/photos.ts')
  const library = (await photoLibrary())!
  const is = outcome(library.upload('photo-1', 'photo.jpg').done)
  await minutes(30)
  expect(is.is).toBe('going')
  channel!.onmessage({ sent: 0, total: 100 })
  channel!.onmessage({ sent: 30, total: 100 })
  await vi.advanceTimersByTimeAsync(61_000)
  expect(is.is).toBe('ended 0')
  expect(invoke.mock.calls.map((c) => c[0])).toEqual(['photos_upload', 'photos_upload_cancel'])
  // It goes again from what the hub has of it.
  expect(invoke.mock.calls[1]![1]).toMatchObject({ keep: true })
})

test('a photo from the phone\'s library: the hub keeps what it has of one that stood still, and not of one he took back', async () => {
  can.add('photos')
  let word = (_: { sent: number; total: number }) => {}
  invoke.mockImplementation((command: string, args: { progress: { onmessage: typeof word } }) => {
    if (command !== 'photos_upload') return Promise.resolve(null)
    word = (w) => args.progress.onmessage(w)
    return new Promise(() => {})
  })
  const { photoLibrary } = await import('../web/src/photos.ts')
  const library = (await photoLibrary())!
  const cancels = () => invoke.mock.calls.filter((c) => c[0] === 'photos_upload_cancel').map((c) => (c[1] as { keep?: boolean }).keep)
  const still = library.upload('photo-1', 'photo.jpg'), is = outcome(still.done)
  await vi.advanceTimersByTimeAsync(0)
  word({ sent: 30, total: 100 })
  await vi.advanceTimersByTimeAsync(61_000)
  expect(is.is).toBe('ended 0')
  // The next try lets go of this one (draft.ts), and is on its way under the same name at the hub.
  still.cancel()
  await vi.advanceTimersByTimeAsync(0)
  expect(cancels()).toEqual([true])
  const back = library.upload('photo-1', 'photo.jpg')
  outcome(back.done)
  await vi.advanceTimersByTimeAsync(0)
  back.cancel()
  await vi.advanceTimersByTimeAsync(0)
  expect(cancels()).toEqual([true, false])
})

test('a file removed, renamed or edited while it goes up: that request ends, and only the new one is kept', async () => {
  const { createDraftFiles } = await import('../web/src/draft.ts')
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} })
  const files = createDraftFiles({
    upload: (f, name, progress, stop) => api.upload(f, name, undefined, progress, stop),
    fetchBack: async () => undefined, keep: { load: async () => undefined, save: async () => {} },
  })
  files.add('draft:1', [new File(['a'], 'one.txt'), new File(['b'], 'two.txt'), new File(['c'], 'three.txt')])
  await vi.advanceTimersByTimeAsync(0)
  const [one, two, three] = files.list('draft:1')
  files.remove('draft:1', [one!.key])
  files.change('draft:1', two!.key, { name: 'second.txt' })
  files.replaceFile('draft:1', three!.key, new File(['d'], 'three.txt'))
  await vi.advanceTimersByTimeAsync(0)
  expect(Request.all.map((x) => x.aborted)).toEqual([true, true, true, false, false])
  Request.all[3]!.answer('22')
  Request.all[4]!.answer('33')
  await vi.advanceTimersByTimeAsync(0)
  expect(files.list('draft:1').map((u) => (u.attachment as Attachment).id)).toEqual(['22', '33'])
})
