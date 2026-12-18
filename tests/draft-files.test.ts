// The message box's files per chat: kept while switching chats, written for a reload with their
// bytes up to a cap and the hub's upload id, back after one, and gone once sent or removed.
import { expect, test } from 'vitest'
import { createDraftFiles, DRAFT_KEPT_MAX, FILE_KEPT_MAX, type Fetched, type KeptFile } from '../web/src/draft.ts'
import type { Attachment } from '../web/src/api.ts'

function setup(opts: { hub?: Map<string, Blob>; disk?: Map<string, KeptFile[]> } = {}) {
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
    keep: { load: async (d) => disk.get(d), save: async (d, f) => void (f.length ? disk.set(d, structuredClone(f)) : disk.delete(d)) },
    hold: () => (held++, () => held--),
    onLost: (_d, name) => lost.push(name),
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
