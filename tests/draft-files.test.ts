// The message box's files per chat: kept while switching chats, written for a reload with their
// bytes up to a cap and the hub's upload id, back after one, and gone once sent or removed.
import { expect, test, vi } from 'vitest'
import { createDraftFiles, DRAFT_KEPT_MAX, FILE_KEPT_MAX, fileKind, type Fetched, type KeptFile } from '../web/src/draft.ts'
import type { Attachment } from '../web/src/api.ts'
import { UnreadableFile } from '../web/src/unreadable-file.ts'

function setup(opts: { hub?: Map<string, Blob>; disk?: Map<string, KeptFile[]>; room?: () => Promise<number | undefined>; full?: () => boolean } = {}) {
  const disk = opts.disk ?? new Map<string, KeptFile[]>()
  const hub = opts.hub ?? new Map<string, Blob>()
  const waiting: Array<{ name: string; finish: () => void; fail: (e: Error) => void }> = []
  const lost: string[] = []
  let held = 0
  let n = 0
  const files = createDraftFiles({
    upload: (file, filename) =>
      new Promise<Attachment>((resolve, reject) =>
        waiting.push({
          name: filename,
          finish: () => {
            const id = String(++n)
            hub.set(id, file)
            resolve({ id, filename, size: file.size, url: `/attachments/${id}/${filename}` })
          },
          fail: reject,
        }),
      ),
    fetchBack: async (a, bytes): Promise<Fetched> => (hub.has(a.id) ? (bytes ? hub.get(a.id) : new Blob()) : null),
    keep: { load: async (d) => disk.get(d), save: async (d, f) => { if (opts.full?.()) throw new Error('full'); void (f.length ? disk.set(d, structuredClone(f)) : disk.delete(d)) } },
    hold: () => (held++, () => held--),
    onLost: (_d, name) => lost.push(name),
    ...(opts.room && { room: opts.room }),
  })
  const settle = () => new Promise((r) => setTimeout(r, 0))
  return { files, disk, hub, waiting, lost, held: () => held, settle }
}
const png = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: 'image/png' })
const text = (name: string) => new File(['hello'], name, { type: 'text/plain' })

test('each chat keeps its own files, uploads carry on in a chat that is not shown, and finish there', async () => {
  const s = setup()
  s.files.add('draft:a', [png('shot.png'), text('notes.txt')])
  s.files.add('draft:b', [png('other.png')])
  expect(s.files.list('draft:a').map((u) => u.name)).toEqual(['shot.png', 'notes.txt'])
  expect(s.files.list('draft:b').map((u) => u.name)).toEqual(['other.png'])
  expect(s.files.list('draft:a')[0]!.preview).toMatch(/^blob:/)
  expect(s.files.list('draft:a')[1]!.preview).toBeUndefined()
  expect(s.held()).toBe(3)
  for (const w of s.waiting) w.finish()
  await s.settle()
  expect(s.held()).toBe(0)
  expect(s.files.list('draft:a').every((u) => u.attachment)).toBe(true)
  const [shot] = s.files.list('draft:a')
  expect(await s.files.settled(shot!.key)).toMatchObject({ filename: 'shot.png' })
})

test('alt text and spoiler marks stay with the file; a new name or spoiler uploads it again under that name', async () => {
  const s = setup()
  s.files.add('draft:a', [png('SPOILER_secret.png')])
  const [u] = s.files.list('draft:a')
  expect([u!.name, u!.spoiler]).toEqual(['secret.png', true])
  s.waiting[0]!.finish()
  await s.settle()
  s.files.change('draft:a', u!.key, { description: 'a red square' })
  expect(s.waiting).toHaveLength(1)
  s.files.change('draft:a', u!.key, { spoiler: false })
  expect(s.waiting.map((w) => w.name)).toEqual(['SPOILER_secret.png', 'secret.png'])
  expect(s.files.list('draft:a')[0]).toMatchObject({ description: 'a red square', spoiler: false, attachment: undefined })
})

test('a reload brings back each chat\'s files, their alt text, spoilers and uploads; one still uploading starts again', async () => {
  const s = setup()
  s.files.add('draft:a', [png('shot.png'), text('notes.txt')])
  s.files.add('draft:b', [png('other.png')])
  s.waiting[0]!.finish()
  s.waiting[2]!.finish()
  await s.settle()
  const [shot] = s.files.list('draft:a')
  s.files.change('draft:a', shot!.key, { description: 'the error dialog' })
  await s.files.flushed()

  const after = setup({ disk: s.disk, hub: s.hub })
  await Promise.all([after.files.restore('draft:a'), after.files.restore('draft:b')])
  const a = after.files.list('draft:a')
  expect(a.map((u) => [u.name, u.description, Boolean(u.attachment), Boolean(u.preview)])).toEqual([
    ['shot.png', 'the error dialog', true, true],
    ['notes.txt', '', false, false],
  ])
  expect(await a[0]!.file!.arrayBuffer()).toEqual(await png('x').arrayBuffer())
  expect(after.files.list('draft:b').map((u) => u.name)).toEqual(['other.png'])
  // The text file never reached the hub before the reload: it goes up again; the others do not.
  expect(after.waiting.map((w) => w.name)).toEqual(['notes.txt'])
  expect(await after.files.settled(a[0]!.key)).toMatchObject({ id: a[0]!.attachment!.id })
  // Restoring again in the same page changes nothing.
  await after.files.restore('draft:a')
  expect(after.files.list('draft:a')).toHaveLength(2)
})

test('files added before the reload\'s are read back join them, and are not overwritten', async () => {
  const s = setup()
  s.files.add('draft:a', [png('first.png')])
  await s.files.flushed()
  const after = setup({ disk: s.disk })
  after.files.add('draft:a', [png('second.png')])
  await after.files.restore('draft:a')
  await after.files.flushed()
  expect(after.files.list('draft:a').map((u) => u.name)).toEqual(['first.png', 'second.png'])
  expect(after.disk.get('draft:a')!.map((k) => k.name)).toEqual(['first.png', 'second.png'])
})

test('a file beyond the cap is explicitly unsaved until the upload id has been committed', async () => {
  const s = setup()
  s.files.add('draft:a', [png('large.png', FILE_KEPT_MAX + 1)])
  await s.files.flushed()
  expect(s.files.list('draft:a')[0]?.unsaved).toBe(true)
  s.waiting[0]!.finish()
  await s.settle()
  await s.files.flushed()
  expect(s.files.list('draft:a')[0]?.unsaved).toBeFalsy()
  expect(s.disk.get('draft:a')![0]!.attachment).toBeDefined()
})

test('a failed device write leaves an unsaved attachment and a later successful edit clears the warning', async () => {
  let full = true
  const files = createDraftFiles({
    upload: () => new Promise(() => {}), fetchBack: async () => undefined,
    keep: { load: async () => [], save: async () => { if (full) throw new Error('full') } },
  })
  files.add('draft:a', [text('memo.txt')])
  await files.flushed()
  const file = files.list('draft:a')[0]!
  expect(file.unsaved).toBe(true)
  full = false
  files.change('draft:a', file.key, { description: 'my memo' })
  await files.flushed()
  expect(files.list('draft:a')[0]?.unsaved).toBeFalsy()
})

test('bytes are kept up to a cap; a bigger uploaded file comes back from the hub, one the hub lost is dropped, and one never uploaded is not kept', async () => {
  const s = setup()
  const big = new File([new Uint8Array(FILE_KEPT_MAX + 1)], 'big.mov', { type: 'video/quicktime' })
  const gone = new File([new Uint8Array(FILE_KEPT_MAX + 1)], 'gone.mov', { type: 'video/quicktime' })
  const never = new File([new Uint8Array(FILE_KEPT_MAX + 1)], 'never.mov', { type: 'video/quicktime' })
  s.files.add('draft:a', [png('small.png'), big, gone, never])
  for (const w of s.waiting.slice(0, 3)) w.finish()
  await s.settle()
  await s.files.flushed()
  expect(s.disk.get('draft:a')!.map((k) => [k.name, Boolean(k.blob), Boolean(k.attachment)])).toEqual([
    ['small.png', true, true],
    ['big.mov', false, true],
    ['gone.mov', false, true],
  ])
  s.hub.delete(s.files.list('draft:a')[2]!.attachment!.id)

  const after = setup({ disk: s.disk, hub: s.hub })
  await after.files.restore('draft:a')
  expect(after.files.list('draft:a').map((u) => [u.name, u.file!.size])).toEqual([
    ['small.png', 10],
    ['big.mov', FILE_KEPT_MAX + 1],
  ])
  expect(after.lost).toEqual(['gone.mov'])
  await after.files.flushed()
  expect(after.disk.get('draft:a')!.map((k) => k.name)).toEqual(['small.png', 'big.mov'])
})

/** A draft whose one file is at the hub and has no bytes here, read back while the hub cannot be reached. */
async function atHub(there: Blob | null = new Blob([new Uint8Array(12)])) {
  const row: KeptFile = { key: 'k', name: 'big.mov', description: 'the trip', spoiler: false, file: { name: 'big.mov', type: 'video/quicktime', lastModified: 7 }, attachment: { id: '9', filename: 'big.mov', size: 12, url: '/attachments/9/big.mov' } }
  const disk = new Map<string, KeptFile[]>([['draft:a', [row]]]), lost: string[] = [], up: Array<[string, number]> = []
  const hub = { away: true, asked: 0 }
  const files = createDraftFiles({
    upload: async (file, filename) => { up.push([filename, file.size]); return { id: '10', filename, size: file.size, url: `/attachments/10/${filename}` } },
    fetchBack: async (_a, bytes) => (hub.asked++, hub.away ? undefined : there && (bytes ? there : new Blob())),
    keep: { load: async (d) => disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, f) : disk.delete(d)) },
    onLost: (_d, name) => lost.push(name),
  })
  await files.restore('draft:a')
  await files.flushed()
  const back = async () => { hub.away = false; files.resume(); await new Promise((r) => setTimeout(r, 0)); await files.flushed() }
  return { files, disk, row, lost, up, hub, back, one: () => files.list('draft:a')[0] }
}

test('a file only the hub has, read back while the hub is away, stays in the draft; its bytes come when the hub does', async () => {
  const s = await atHub()
  expect([s.one()?.name, s.one()?.description, s.one()?.attachment?.id, fileKind(s.one()!)]).toEqual(['big.mov', 'the trip', '9', 'video'])
  expect(s.lost).toEqual([])
  // It goes with a message as it is, and what is written of the draft meanwhile has it too.
  expect(await s.files.settled('k')).toMatchObject({ id: '9' })
  s.files.add('draft:a', [text('notes.txt')])
  await s.files.flushed()
  expect(s.disk.get('draft:a')![0]).toEqual(s.row)
  await s.back()
  expect([s.one()!.file!.size, s.one()!.file!.type, s.one()!.file!.lastModified, s.one()!.attachment!.id]).toEqual([12, 'video/quicktime', 7, '9'])
  expect(s.one()!.preview).toMatch(/^blob:/)
  expect(s.disk.get('draft:a')![0]!.blob!.size).toBe(12)
  expect(s.up).toEqual([['notes.txt', 5]])
})

test('bytes of an uploaded file that the device gives late are waited for, and not fetched from the hub', async () => {
  const s = await atHub()
  let asked = 0
  const files = createDraftFiles({
    upload: () => new Promise(() => {}), fetchBack: async (_a, bytes) => { expect(bytes).toBe(false); return undefined },
    keep: { load: async () => [{ ...s.row, ref: 'r', ...(asked++ && { blob: new Blob([new Uint8Array(12)]) }) }], save: async () => {} },
  })
  await files.restore('draft:a')
  expect(files.list('draft:a').map((u) => [u.name, u.file!.size, u.attachment!.id])).toEqual([['big.mov', 12, '9']])
})

test('renamed before its bytes have come, it waits for the hub and goes up under its new name', async () => {
  const s = await atHub()
  s.files.change('draft:a', 'k', { name: 'trip.mov' })
  await new Promise((r) => setTimeout(r, 0))
  expect([s.one()!.waiting, s.one()!.attachment, s.one()!.error]).toEqual([true, undefined, undefined])
  await s.back()
  expect(s.up).toEqual([['trip.mov', 12]])
  expect([s.one()!.attachment!.id, s.one()!.waiting]).toEqual(['10', undefined])
})

for (const how of ['its bytes only at the hub', 'too big to keep here'] as const) test(`renamed while the hub is away, ${how}, and the app is started again: it goes up under its new name once the hub is back`, async () => {
  const disk = new Map<string, KeptFile[]>(), up: Array<[string, number]> = [], big = how === 'too big to keep here'
  const size = big ? FILE_KEPT_MAX + 1 : 12, hub = { away: false, stops: false }
  if (!big) disk.set('draft:a', [{ key: 'k', name: 'big.mov', description: '', spoiler: false, file: { name: 'big.mov', type: 'video/quicktime', lastModified: 7 }, attachment: { id: '9', filename: 'big.mov', size, url: '/x' } }])
  const start = async () => {
    const files = createDraftFiles({
      upload: async (file, filename) => { if (hub.away) throw new Error('away'); if (hub.stops) await new Promise(() => {}); up.push([filename, file.size]); return { id: String(9 + up.length), filename, size: file.size, url: '/x' } },
      fetchBack: async (_a, bytes) => hub.away ? undefined : new Blob(bytes ? [new Uint8Array(size)] : []),
      unreached: (e) => (e as Error).message === 'away',
      keep: { load: async (d) => disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, f) : disk.delete(d)) },
    })
    await files.restore('draft:a')
    await files.flushed()
    return files
  }
  hub.away = !big
  let files = await start()
  if (big) files.add('draft:a', [new File([new Uint8Array(size)], 'big.mov', { type: 'video/quicktime' })])
  await new Promise((r) => setTimeout(r, 0))
  up.length = 0
  hub.away = true
  files.change('draft:a', files.list('draft:a')[0]!.key, { spoiler: true })
  await new Promise((r) => setTimeout(r, 0))
  await files.flushed()
  expect(files.list('draft:a')[0]!.unsaved).toBeFalsy()

  files = await start()
  const one = () => files.list('draft:a')[0]
  expect([one()?.name, one()?.spoiler, one()?.waiting, one()?.attachment]).toEqual(['big.mov', true, true, undefined])
  hub.away = false
  // Its bytes are here, and the app is ended while it goes up.
  hub.stops = true
  files.resume()
  await new Promise((r) => setTimeout(r, 0))
  await files.flushed()
  expect(one()!.file!.size).toBe(size)
  hub.stops = false
  files = await start()
  expect(one()?.spoiler).toBe(true)
  files.resume()
  await new Promise((r) => setTimeout(r, 0))
  await files.flushed()
  expect(up).toEqual([['SPOILER_big.mov', size]])
  expect([one()!.attachment!.filename, one()!.waiting, one()!.file!.size]).toEqual(['SPOILER_big.mov', undefined, size])
  expect(disk.get('draft:a')!.map((k) => [k.attachment!.filename, k.renamed])).toEqual([['SPOILER_big.mov', undefined]])
})

test('the hub is back and has it no more: it goes, and that is said', async () => {
  const s = await atHub(null)
  await s.back()
  expect([s.files.list('draft:a'), s.lost, s.disk.has('draft:a')]).toEqual([[], ['big.mov'], false])
})

test('sent while the hub is asked for it: the message keeps the file, also when the hub has it no more', async () => {
  const s = await atHub(null)
  s.hub.away = false
  s.files.resume()
  void s.files.move('draft:a', 'send:1:n', s.files.list('draft:a'))
  await new Promise((r) => setTimeout(r, 0))
  await s.files.flushed()
  expect(s.files.list('send:1:n').map((u) => [u.name, u.attachment?.id])).toEqual([['big.mov', '9']])
})

test('a hub that answers everything else is asked for it again, not at every answer', async () => {
  vi.useFakeTimers()
  try {
    const s = await atHub()
    const before = s.hub.asked
    for (let i = 0; i < 50; i++) { s.files.answered(); await vi.advanceTimersByTimeAsync(100) }
    expect(s.hub.asked - before).toBeLessThanOrEqual(2)
    s.hub.away = false
    await vi.advanceTimersByTimeAsync(3_000)
    s.files.answered()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.one()!.file!.size).toBe(12)
  } finally { vi.useRealTimers() }
})

test('a kept file the hub lost but whose bytes were kept goes up again', async () => {
  const s = setup()
  s.files.add('draft:a', [png('shot.png')])
  s.waiting[0]!.finish()
  await s.settle()
  await s.files.flushed()
  s.hub.clear()
  const after = setup({ disk: s.disk, hub: s.hub })
  await after.files.restore('draft:a')
  expect(after.files.list('draft:a')[0]).toMatchObject({ name: 'shot.png', attachment: undefined })
  expect(after.waiting.map((w) => w.name)).toEqual(['shot.png'])
})

test('one draft keeps no more than its cap of bytes', async () => {
  const s = setup()
  const each = Math.floor(FILE_KEPT_MAX * 0.9)
  const count = Math.ceil(DRAFT_KEPT_MAX / each) + 1
  s.files.add('draft:a', Array.from({ length: count }, (_, i) => new File([new Uint8Array(each)], `f${i}.bin`)))
  await s.files.flushed()
  const kept = s.disk.get('draft:a')!
  expect(kept.reduce((sum, k) => sum + (k.blob?.size ?? 0), 0)).toBeLessThanOrEqual(DRAFT_KEPT_MAX)
  expect(kept.length).toBeLessThan(count)
})

test('sending or removing clears those files from the chat and from what a reload finds; the other chat keeps its own', async () => {
  const s = setup()
  s.files.add('draft:a', [png('one.png'), png('two.png')])
  s.files.add('draft:b', [png('other.png')])
  for (const w of s.waiting) w.finish()
  await s.settle()
  const [one, two] = s.files.list('draft:a')
  s.files.remove('draft:a', [one!.key])
  expect(s.files.list('draft:a').map((u) => u.name)).toEqual(['two.png'])
  expect(await s.files.settled(one!.key)).toBeNull()
  s.files.remove('draft:a', [two!.key])
  await s.files.flushed()
  expect(s.files.list('draft:a')).toEqual([])
  expect(s.disk.has('draft:a')).toBe(false)
  expect(s.disk.get('draft:b')!.map((k) => k.name)).toEqual(['other.png'])
})

test('a file removed while it uploads stays removed when the upload ends', async () => {
  const s = setup()
  s.files.add('draft:a', [png('shot.png')])
  s.files.remove('draft:a', [s.files.list('draft:a')[0]!.key])
  s.waiting[0]!.finish()
  await s.settle()
  expect(s.files.list('draft:a')).toEqual([])
  expect(s.held()).toBe(0)
})

test('a failed upload says why, and a retry goes again', async () => {
  const s = setup()
  s.files.add('draft:a', [png('shot.png')])
  s.waiting[0]!.fail(new Error('The hub could not store the file'))
  await s.settle()
  const [u] = s.files.list('draft:a')
  expect(u!.error).toBe('The hub could not store the file')
  s.files.retry('draft:a', u!.key)
  expect(s.files.list('draft:a')[0]!.error).toBeUndefined()
  s.waiting[1]!.finish()
  await s.settle()
  expect(s.files.list('draft:a')[0]!.attachment).toBeTruthy()
})

test('repeated retry callbacks cannot supersede a live attempt or replace either accepted file', async () => {
  const s = setup(), draft = 'draft:a'
  const source = text('message.txt'), ordinary = new File([new Uint8Array([0, 255, 10])], 'notes.bin')
  s.files.add(draft, [source, ordinary])
  const [first, second] = s.files.list(draft)
  s.waiting[1]!.fail(new Error('Rejected'))
  expect(await s.files.settled(second!.key)).toBeNull()
  s.waiting[0]!.finish()
  const accepted = await s.files.settled(first!.key)
  const retry = () => s.files.retry(draft, second!.key)
  retry()
  const pending = s.files.settled(second!.key)
  retry()
  expect(s.waiting.map(w => w.name)).toEqual(['message.txt', 'notes.bin', 'notes.bin'])
  s.waiting[2]!.finish()
  const retried = await pending
  expect(retried).not.toBeNull()
  retry()
  expect(s.waiting).toHaveLength(3)
  expect(s.held()).toBe(0)
  expect(s.files.list(draft).map(u => u.attachment)).toEqual([accepted, retried])
  expect(s.hub.get(accepted!.id)).toBe(source)
  expect(s.hub.get(retried!.id)).toBe(ordinary)
})

// A file that could not reach the hub waits, and a timer tries it again: 3 s after the first miss, 10 s
// after the second, then every 30 s. An answer the hub gives this page meanwhile (`answered`) brings ONE
// try early in each of those waits, never sooner than 3 s after the try before it. Time here is made
// up: `tries` is when each upload was started, in ms from the first.
function unreachable() {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
  const began = performance.now()
  const tries: number[] = []
  let takes = false
  const files = createDraftFiles({
    upload: async (file, filename) => {
      tries.push(Math.round(performance.now() - began))
      if (!takes) throw new Error('unreached')
      return { id: '1', filename, size: file.size, url: `/attachments/1/${filename}` }
    },
    fetchBack: async () => null,
    keep: { load: async () => undefined, save: async () => {} },
    unreached: (e) => e instanceof Error && e.message === 'unreached',
  })
  return { files, tries, takesUploads: () => { takes = true } }
}

test('a hub that answers the page and refuses uploads is sent a waiting file five times in 35 s, not at every answer', async () => {
  const s = unreachable()
  try {
    s.files.add('draft:a', [png('shot.png')])
    // The hub answers something else of this page's every second, from half a second in, for 35 s.
    await vi.advanceTimersByTimeAsync(500)
    for (let at = 500; at < 35_000; at += 1000) {
      s.files.answered()
      await vi.advanceTimersByTimeAsync(1000)
    }
    // The timer's own tries at 0, 3 s and 13 s (its next is at 43 s). One more in the 10 s wait and one
    // in the 30 s wait, each 3 s after the try before it; the answers after those bring nothing.
    expect(s.tries).toEqual([0, 3000, 6000, 13_000, 16_000])
    expect(s.files.list('draft:a')[0]).toMatchObject({ waiting: true })
  } finally { vi.useRealTimers() }
})

test('with no answer the timer goes as it did; the first answer after a silence sends the file at once', async () => {
  const s = unreachable()
  try {
    s.files.add('draft:a', [png('shot.png')])
    await vi.advanceTimersByTimeAsync(80_000)
    expect(s.tries).toEqual([0, 3000, 13_000, 43_000, 73_000])
    // 20 s into the 30 s wait the hub takes uploads again and answers something else: it goes now.
    await vi.advanceTimersByTimeAsync(13_000)
    s.takesUploads()
    s.files.answered()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.tries).toEqual([0, 3000, 13_000, 43_000, 73_000, 93_000])
    expect(s.files.list('draft:a')[0]).toMatchObject({ attachment: { id: '1' } })
    expect(s.files.list('draft:a')[0]!.waiting).toBeFalsy()
  } finally { vi.useRealTimers() }
})

test('a try an answer brings just before the timer\'s own puts the timer\'s own 3 s after it, not at once', async () => {
  const s = unreachable()
  try {
    s.files.add('draft:a', [png('shot.png')])
    // The second miss is at 3 s and the timer's own next try at 13 s. An answer at 11 s: a try now.
    await vi.advanceTimersByTimeAsync(11_000)
    s.files.answered()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.tries).toEqual([0, 3000, 11_000])
    // It failed: the timer's own comes 3 s after it (14 s, not 13 s), further answers bring nothing
    // before it, and the wait after it is the timer's next (30 s), in which an answer counts again.
    for (let at = 11_000; at < 40_000; at += 1000) {
      s.files.answered()
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(s.tries).toEqual([0, 3000, 11_000, 14_000, 17_000])
  } finally { vi.useRealTimers() }
})

// The same, with uploads that stay on their way until the test ends them: `fail` as a hub that could
// not be reached, `finish` as a hub that took the file. `running`: a file's uploads not yet ended.
function onTheirWay() {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
  const began = performance.now()
  type Try = { name: string; at: number; ended: boolean; fail: () => void; finish: () => void }
  const tries: Try[] = []
  const files = createDraftFiles({
    upload: (file, filename) =>
      new Promise<Attachment>((resolve, reject) => {
        const id = String(tries.length + 1)
        const one: Try = {
          name: filename, at: Math.round(performance.now() - began), ended: false,
          fail: () => { one.ended = true; reject(new Error('unreached')) },
          finish: () => { one.ended = true; resolve({ id, filename, size: file.size, url: `/attachments/${id}/${filename}` }) },
        }
        tries.push(one)
      }),
    fetchBack: async () => null,
    keep: { load: async () => undefined, save: async () => {} },
    unreached: (e) => e instanceof Error && e.message === 'unreached',
  })
  const of = (name: string) => tries.filter((t) => t.name === name)
  return { files, of, at: (name: string) => of(name).map((t) => t.at), running: (name: string) => of(name).filter((t) => !t.ended).length }
}
// The hub answers something else of this page's every second for `ms`, the first answer now.
const answering = async (files: { answered(): void }, ms: number) => {
  for (let at = 0; at < ms; at += 1000) {
    files.answered()
    await vi.advanceTimersByTimeAsync(1000)
  }
}

test('a try still on its way is the only one: no answer and no timer starts another beside it, the timer\'s own or the early one', async () => {
  const s = onTheirWay()
  try {
    s.files.add('draft:a', [png('shot.png')])
    s.of('shot.png')[0]!.fail()
    await vi.advanceTimersByTimeAsync(3000)
    // The timer's own try, at 3 s, stays on its way for 5 s while the hub answers every second.
    expect(s.at('shot.png')).toEqual([0, 3000])
    await answering(s.files, 5000)
    expect([s.at('shot.png'), s.running('shot.png')]).toEqual([[0, 3000], 1])
    // It fails at 8 s: the timer's next is at 18 s. An answer at 16 s brings the early try, at once.
    s.of('shot.png')[1]!.fail()
    await vi.advanceTimersByTimeAsync(8000)
    s.files.answered()
    await vi.advanceTimersByTimeAsync(0)
    expect([s.at('shot.png'), s.running('shot.png')]).toEqual([[0, 3000, 16_000], 1])
    // The early try stays on its way past the timer's own time (18 s), to 30 s, the hub answering all
    // the while: the timer starts nothing beside it, and no answer does.
    await answering(s.files, 14_000)
    expect([s.at('shot.png'), s.running('shot.png')]).toEqual([[0, 3000, 16_000], 1])
    expect(s.files.list('draft:a')[0]!.waiting).toBeFalsy()
    // It fails at 30 s: the timer's own comes 3 s after it, and no answer brings one sooner.
    s.of('shot.png')[2]!.fail()
    await answering(s.files, 3000)
    expect([s.at('shot.png'), s.running('shot.png')]).toEqual([[0, 3000, 16_000, 33_000], 1])
    // That one is taken: the file is up, once, and nothing follows.
    s.of('shot.png')[3]!.finish()
    await answering(s.files, 40_000)
    expect([s.at('shot.png'), s.running('shot.png')]).toEqual([[0, 3000, 16_000, 33_000], 0])
    expect(s.files.list('draft:a')[0]).toMatchObject({ attachment: { id: '4' } })
    expect(s.files.list('draft:a')[0]!.waiting).toBeFalsy()
  } finally { vi.useRealTimers() }
})

test('two waiting files and one answer: each has its one early try, 3 s after its own last try, and its own timer after', async () => {
  const s = onTheirWay()
  try {
    s.files.add('draft:a', [png('first.png'), png('second.png')])
    // The first misses at 0 and at 3 s; the second, slower, at 2 s and at 5 s. Both then wait 10 s.
    s.of('first.png')[0]!.fail()
    await vi.advanceTimersByTimeAsync(2000)
    s.of('second.png')[0]!.fail()
    await vi.advanceTimersByTimeAsync(1000)
    s.of('first.png')[1]!.fail()
    await vi.advanceTimersByTimeAsync(2000)
    s.of('second.png')[1]!.fail()
    await vi.advanceTimersByTimeAsync(1000)
    expect([s.at('first.png'), s.at('second.png')]).toEqual([[0, 3000], [0, 5000]])
    // One answer, at 6 s: the first goes now (3 s since its miss), the second at 8 s (3 s after its own).
    s.files.answered()
    await vi.advanceTimersByTimeAsync(0)
    expect([s.at('first.png'), s.at('second.png')]).toEqual([[0, 3000, 6000], [0, 5000]])
    s.of('first.png')[2]!.fail()
    await vi.advanceTimersByTimeAsync(2000)
    expect([s.at('first.png'), s.at('second.png')]).toEqual([[0, 3000, 6000], [0, 5000, 8000]])
    s.of('second.png')[2]!.fail()
    // More answers bring neither a second early try; each timer's own stays where it was (13 s, 15 s).
    await answering(s.files, 8000)
    expect([s.at('first.png'), s.at('second.png')]).toEqual([[0, 3000, 6000, 13_000], [0, 5000, 8000, 15_000]])
    expect([s.running('first.png'), s.running('second.png')]).toEqual([1, 1])
  } finally { vi.useRealTimers() }
})

test('with room on the device, a draft keeps every picked file past the fixed caps, and a reload has them all', async () => {
  const s = setup({ room: async () => 200 * 1024 * 1024 })
  const each = Math.floor(FILE_KEPT_MAX * 1.2)
  const count = Math.ceil(DRAFT_KEPT_MAX / each) + 2
  s.files.add('draft:a', Array.from({ length: count }, (_, i) => new File([new Uint8Array(each)], `f${i}.bin`)))
  await s.files.flushed()
  expect(s.disk.get('draft:a')!.filter((k) => k.blob).length).toBe(count)
  const after = setup({ disk: s.disk })
  await after.files.restore('draft:a')
  expect(after.files.list('draft:a').map((u) => u.file?.size)).toEqual(Array(count).fill(each))
})

test('short of room, the bytes of files the hub does not have yet are kept before those it has', async () => {
  const s = setup({ room: async () => DRAFT_KEPT_MAX })
  const size = Math.floor(DRAFT_KEPT_MAX / 2)
  s.files.add('draft:a', [new File([new Uint8Array(size)], 'up.bin'), new File([new Uint8Array(size)], 'a.bin'), new File([new Uint8Array(size)], 'b.bin')])
  s.waiting[0]!.finish()
  await s.settle()
  await s.files.flushed()
  expect(s.disk.get('draft:a')!.map((k) => [k.name, Boolean(k.blob)])).toEqual([['up.bin', false], ['a.bin', true], ['b.bin', true]])
})

test('who waits for the write waits for the newest one too, begun while the first ran: only that says what the device has', async () => {
  const s = setup({ full: () => true })
  s.files.add('draft:a', [png('shot.png')])
  const done = s.files.flushed()
  await Promise.resolve()
  s.files.change('draft:a', s.files.list('draft:a')[0]!.key, { description: 'edited' })
  await done
  expect(s.files.list('draft:a').map((u) => u.unsaved)).toEqual([true])
})

test('a full device keeps what it already has through a reload and an edit, and says what is new is not saved', async () => {
  const s = setup({ room: async () => 20 })
  s.files.add('draft:a', [png('keep.png', 20)])
  await s.files.flushed()
  const reopened = setup({ room: async () => 0, disk: s.disk })
  await reopened.files.restore('draft:a')
  const [kept] = reopened.files.list('draft:a')
  reopened.files.change('draft:a', kept!.key, { description: 'edited' })
  reopened.files.add('draft:a', [png('no-room.png', 1)])
  await reopened.files.flushed()
  expect(reopened.disk.get('draft:a')?.map(k => [k.name, k.description, k.blob?.size])).toEqual([['keep.png', 'edited', 20]])
  expect(reopened.files.list('draft:a').map(f => !!f.unsaved)).toEqual([false, true])
})

test('an edited picture is not put back as it was before the edit when the bytes are read again', async () => {
  let room: Promise<number | undefined> = Promise.resolve(undefined), free = () => {}
  const s = setup({ room: () => room })
  s.files.add('draft:a', [png('plan.png', 500)])
  await s.files.flushed()
  const { key } = s.files.list('draft:a')[0]!
  room = new Promise((go) => { free = () => go(undefined) })
  s.files.replaceFile('draft:a', key, png('plan.png', 40))
  await s.settle()
  const renewed = s.files.renew()
  await s.settle()
  s.waiting.at(-1)!.fail(new Error('gone'))
  await s.settle()
  free()
  await renewed
  await s.files.flushed()
  expect(s.files.list('draft:a')[0]!.file!.size).toBe(40)
  expect(s.disk.get('draft:a')![0]!.blob!.size).toBe(40)
})

test('an edited picture stays at the address it was made ready under, and one whose file has gone meanwhile is let go of', async () => {
  const s = setup(), letGo = vi.spyOn(URL, 'revokeObjectURL')
  const plan = png('plan.png', 500), preview = URL.createObjectURL(plan)
  s.files.add('draft:a', [plan], preview)
  const { key } = s.files.list('draft:a')[0]!, edited = png('plan.png', 40), ready = URL.createObjectURL(edited)
  expect(s.files.list('draft:a')[0]!.preview).toBe(preview)
  s.files.replaceFile('draft:a', key, edited, ready)
  expect(s.files.list('draft:a')[0]!.preview).toBe(ready)
  s.files.replaceFile('draft:a', 'removed', edited, 'blob:late')
  expect(letGo.mock.calls).toEqual([[preview], ['blob:late']])
  letGo.mockRestore()
})

test('a picture the device has is read again from there, also when the last write of its row was refused', async () => {
  let full = false
  const s = setup({ full: () => full })
  s.files.add('draft:a', [png('plan.png', 500)])
  await s.files.flushed()
  const { key, file, preview } = s.files.list('draft:a')[0]!
  // Its state changes just as storage's process ends: that write goes with the connection.
  full = true
  s.files.change('draft:a', key, { description: 'the plan' })
  await s.files.flushed()
  await s.files.renew()
  const [now] = s.files.list('draft:a')
  expect(now!.file).not.toBe(file)
  expect(now!.preview).not.toBe(preview)
  expect([now!.file!.size, now!.description]).toEqual([500, 'the plan'])
})

for (const [how, late] of [['refuses the read', () => { throw new Error('lost') }], ['gives the row before the bytes', (k: KeptFile[] | undefined) => k?.map(({ blob: _, ...f }) => f)]] as const) test(`storage that ${how} at first: the draft has its files a moment later, on the device too`, async () => {
  const disk = new Map<string, KeptFile[]>([['draft:a', [{ key: 'k', name: 'shot.png', description: 'a red square', spoiler: false, file: { name: 'shot.png', type: 'image/png', lastModified: 1 }, blob: png('shot.png') }]]])
  const lost: string[] = []
  let away = 2
  const files = createDraftFiles({
    upload: () => new Promise(() => {}), fetchBack: async () => undefined,
    keep: { load: async (d) => away-- > 0 ? late(disk.get(d)) : disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, f) : disk.delete(d)) },
    onLost: (_d, name) => lost.push(name),
  })
  await files.restore('draft:a')
  await files.flushed()
  expect(files.list('draft:a').map((u) => [u.name, u.description])).toEqual([['shot.png', 'a red square']])
  expect(lost).toEqual([])
  files.add('draft:a', [text('notes.txt')])
  await files.flushed()
  expect(disk.get('draft:a')!.map((k) => [k.name, k.blob!.size])).toEqual([['shot.png', 10], ['notes.txt', 5]])
})

test('storage that gives a row before its bytes and then nothing more: the row stays as it is on the device', async () => {
  vi.useFakeTimers()
  try {
    const row: KeptFile[] = [{ key: 'k', name: 'shot.png', description: '', spoiler: false, file: { name: 'shot.png', type: 'image/png', lastModified: 1 }, blob: png('shot.png') }]
    const disk = new Map([['draft:a', row]]), lost: string[] = []
    let asked = 0
    const files = createDraftFiles({
      upload: () => new Promise(() => {}), fetchBack: async () => undefined,
      keep: { load: async (d) => { if (asked++) throw new Error('lost'); return disk.get(d)!.map(({ blob: _, ...f }) => f) }, save: async (d, f) => void (f.length ? disk.set(d, f) : disk.delete(d)) },
      onLost: (_d, name) => lost.push(name),
    })
    const read = files.restore('draft:a')
    await vi.advanceTimersByTimeAsync(20_000)
    await read
    await files.flushed()
    expect(lost).toEqual([])
    expect(disk.get('draft:a')).toBe(row)
  } finally { vi.useRealTimers() }
})

for (const [late, name] of [[2, 'answers a moment later: the photo is back'], [99, 'never answers: the photo is said to be lost']] as const) test(`the app's photo library ${name}`, async () => {
  vi.useFakeTimers()
  try {
    const disk = new Map<string, KeptFile[]>([['draft:a', [{ key: 'k', name: 'IMG_1.jpg', description: '', spoiler: false, library: { id: 'L1', kind: 'image', width: 4, height: 3 } }]]])
    const lost: string[] = []
    let asked = 0
    const files = createDraftFiles({
      upload: () => new Promise(() => {}), fetchBack: async () => undefined,
      keep: { load: async (d) => disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, f) : disk.delete(d)) },
      library: async () => (asked++ < late ? null : { thumb: (id) => `thumb:${id}`, still: async (ids) => ids, upload: () => ({ done: new Promise(() => {}), cancel: () => {} }) }),
      onLost: (_d, name) => lost.push(name),
    })
    const read = files.restore('draft:a')
    await vi.advanceTimersByTimeAsync(20_000)
    await read
    expect([files.list('draft:a').map((u) => u.preview), lost]).toEqual(late === 2 ? [['thumb:L1'], []] : [[], ['IMG_1.jpg']])
  } finally { vi.useRealTimers() }
})

test('an edited picture is another upload than the one it was made from, and a try again of it is the same one', async () => {
  const keys: string[] = []
  const files = createDraftFiles({
    upload: async (_file, _name, _progress, _stop, key) => { keys.push(key); throw new Error('no') },
    fetchBack: async () => undefined,
    keep: { load: async () => undefined, save: async () => {} },
  } as Parameters<typeof createDraftFiles>[0])
  files.add('draft:a', [new File(['abcd'], 'plan.png', { type: 'text/plain', lastModified: 1 })])
  const { key } = files.list('draft:a')[0]!
  await expect.poll(() => files.list('draft:a')[0]!.error).toBeTruthy()
  files.retry('draft:a', key)
  await expect.poll(() => keys.length).toBe(2)
  // The same name and the same size.
  files.replaceFile('draft:a', key, new File(['efgh'], 'plan.png', { type: 'text/plain', lastModified: 2 }))
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).not.toBe(keys[0])
})

test('a file sent while its bytes are read again from the device is found with the message it went with', async () => {
  const dead = (file: File) => Object.assign(file, { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('lost')) }) })
  const disk = new Map<string, KeptFile[]>(), sent: Blob[] = []
  let readable = false
  const files = createDraftFiles({
    upload: async (file) => {
      if (!sent.push(file) || sent.length === 1) throw new UnreadableFile('gone')
      return { id: '1', filename: 'plan.png', url: '', size: 4 } as Attachment
    },
    fetchBack: async () => undefined,
    keep: {
      load: async (draft) => disk.get(draft)?.map((k) => ({ ...k, blob: readable ? new File(['abcd'], 'plan.png') : dead(new File(['abcd'], 'plan.png')) })),
      save: async (draft, kept) => { if (kept.length) disk.set(draft, kept); else disk.delete(draft) },
      move: async (from, to) => { disk.set(to, disk.get(from)!); disk.delete(from) },
    },
  })
  files.add('draft:a', [dead(new File(['abcd'], 'plan.png', { type: 'text/plain' }))])
  await files.flushed()
  const { key } = files.list('draft:a')[0]!
  await new Promise((done) => setTimeout(done, 50))
  await files.move('draft:a', 'send:1', files.list('draft:a'))
  readable = true
  await expect.poll(() => files.list('send:1')[0]?.attachment?.id, { timeout: 3_000 }).toBe('1')
  expect(files.list('send:1')[0]!.error).toBeUndefined()
  expect(await files.settled(key)).toMatchObject({ id: '1' })
})

for (const [how, read] of [['refuses', () => Promise.reject(new Error('lost'))], ['ends early without a word', () => Promise.resolve(new ArrayBuffer(0))]] as const) test(`storage that ${how}: a file goes on with the device's bytes, and an edited one never with those from before the edit`, async () => {
  const dead = (file: File) => Object.assign(file, { slice: () => ({ arrayBuffer: read }) })
  const disk = new Map<string, KeptFile[]>(), sent: Blob[] = []
  let full = false
  const files = createDraftFiles({
    upload: async (file) => {
      sent.push(file)
      if (!(await file.slice(-1).arrayBuffer().catch(() => null))?.byteLength) throw new UnreadableFile('gone')
      return { id: '1', filename: 'plan.png', url: '', size: 4 } as Attachment
    },
    fetchBack: async () => undefined,
    keep: {
      load: async (draft) => disk.get(draft),
      save: async (draft, kept) => { if (full) throw new Error('full'); disk.set(draft, kept.map((k) => ({ ...k, blob: new File(['abcd'], k.name, { lastModified: k.file!.lastModified }) }))) },
    },
  })
  files.add('draft:a', [dead(new File(['abcd'], 'plan.png', { lastModified: 1 }))])
  await expect.poll(() => files.list('draft:a')[0]?.attachment?.id).toBe('1')
  // The device has no room for the edit: it still has the picture from before, of the same size.
  full = true
  sent.length = 0
  files.replaceFile('draft:a', files.list('draft:a')[0]!.key, dead(new File(['efgh'], 'plan.png', { lastModified: 2 })))
  await expect.poll(() => files.list('draft:a')[0]?.error, { timeout: 20_000 }).toBe('gone')
  expect(sent).toHaveLength(1)
}, 30_000)

test('the storage gives its bytes back: a file that waited for them goes up once, whoever reads them first', async () => {
  for (const first of ['upload', 'page']) {
    const disk = new Map<string, KeptFile[]>(), ups: number[] = [], reads: Array<() => void> = []
    let held = false
    const files = createDraftFiles({
      upload: async (file) => { ups.push((await file.arrayBuffer().catch(() => { throw new UnreadableFile('gone') })).byteLength); return new Promise(() => {}) },
      fetchBack: async () => null,
      keep: {
        load: async (d) => { if (held) await new Promise<void>((go) => reads.push(go)); return disk.get(d) },
        save: async (d, f) => void disk.set(d, f.map((k) => ({ ...k, blob: new File([new Uint8Array(9)], 'a.png', { type: 'image/png', lastModified: 1 }) }))),
      },
    } as Parameters<typeof createDraftFiles>[0])
    const settle = () => new Promise((r) => setTimeout(r, 5))
    const gone = new File([new Uint8Array(9)], 'a.png', { type: 'image/png', lastModified: 1 })
    gone.arrayBuffer = () => Promise.reject(new DOMException('The I/O read operation failed.', 'NotReadableError'))
    gone.slice = () => gone
    files.add('draft:a', [gone])
    held = true
    await files.flushed()
    await settle()
    expect([ups, reads.length], first).toEqual([[], 1])
    void files.renew()
    await settle()
    expect(reads.length, first).toBe(2)
    for (const read of first === 'upload' ? reads : [...reads].reverse()) { read(); await settle() }
    expect(ups, first).toEqual([9])
  }
})

test('the storage gives its bytes back: an upload that began with the old ones begins anew, also where a copy was made meanwhile', async () => {
  const disk = new Map<string, KeptFile[]>(), tries: Array<{ file: Blob; fail: (e: Error) => void }> = []
  let copied = () => {}
  const files = createDraftFiles({
    upload: (file) => new Promise((_, fail) => void tries.push({ file, fail })),
    unreached: (e) => (e as Error).message === 'no line',
    fetchBack: async () => null,
    keep: { load: async (d) => disk.get(d), save: async (d, f) => void disk.set(d, f.map((k) => ({ ...k, blob: new File([new Uint8Array(9)], 'a.png', { type: 'image/png', lastModified: 1 }) }))) },
  } as Parameters<typeof createDraftFiles>[0])
  const settle = () => new Promise((r) => setTimeout(r, 5))
  const old = new File([new Uint8Array(9)], 'a.png', { type: 'image/png', lastModified: 1 })
  old.arrayBuffer = () => new Promise((read) => (copied = () => read(new ArrayBuffer(9))))
  files.add('draft:a', [old])
  await files.flushed()
  tries[0]!.fail(new Error('no line'))
  await settle()
  expect(files.list('draft:a')[0]?.waiting).toBe(true)
  files.resume()
  expect(tries[1]!.file).toBe(old)
  const renewed = files.renew()
  copied()
  await renewed
  tries[1]!.fail(new UnreadableFile('gone'))
  await settle()
  expect(files.list('draft:a')[0]?.error).toBeUndefined()
  expect(tries).toHaveLength(3)
  expect((await tries[2]!.file.arrayBuffer()).byteLength).toBe(9)
})
