// A file sent in parts goes on where the hub has it, whatever cut it (upload-parts.ts), against the hub's rules for
// it: a part is taken only where the last one ended, and the same key gives the same upload.
import { expect, test } from 'vitest'
import { ApiError } from '../web/src/api.ts'
import { UnreadableFile } from '../web/src/unreadable-file.ts'
import { nextPart, partsKey, sendParts } from '../web/src/upload-parts.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31) % 251)

function hub() {
  const kept = new Map<string, number[]>(), asked: string[] = []
  let trouble: ((method: string, path: string, part: Uint8Array) => 'lost' | 'answer lost' | undefined) = () => undefined
  const ask = async <T>(path: string, init: RequestInit): Promise<T> => {
    const key = path.split('/')[4]?.split('?')[0] ?? '', body = new Uint8Array((init.body as ArrayBuffer | undefined) ?? new ArrayBuffer(0))
    const how = trouble(init.method!, path, body)
    asked.push(`${init.method} ${path.replace('/client/uploads/parts', '')}`)
    if (how === 'lost') throw new ApiError(0, 'away')
    const answer = (() => {
      if (path.split('?')[0]!.endsWith('/parts')) {
        const id = new URL(path, 'http://h').searchParams.get('key')!
        if (!kept.has(id)) kept.set(id, [])
        return { id, have: kept.get(id)!.length }
      }
      const has = kept.get(decodeURIComponent(key))!
      if (path.endsWith('/done')) return { id: '1', size: has.length }
      if (Number(new URL(path, 'http://h').searchParams.get('at')) !== has.length) throw new ApiError(409, 'not there', undefined, { have: has.length })
      for (const b of body) has.push(b)
      return { have: has.length }
    })()
    if (how === 'answer lost') throw new ApiError(0, 'away')
    return answer as T
  }
  return { ask, kept, asked, on: (t: typeof trouble) => { trouble = t } }
}
const send = (h: ReturnType<typeof hub>, file: Blob, key = 'file-1', progress?: (p: number) => void) => sendParts(file, key, { 'content-type': 'image/png' }, h.ask, () => {}, progress)

test('a cut upload goes on where it stopped, and arrives whole', async () => {
  const h = hub(), file = new Blob([bytes(3_000_000)])
  let parts = 0
  h.on((method) => (method === 'PUT' && ++parts === 3 ? 'lost' : undefined))
  await expect(send(h, file)).rejects.toMatchObject({ status: 0 })
  const had = h.kept.get('file-1')!.length
  expect(had).toBeGreaterThan(0)
  h.asked.length = 0
  const seen: number[] = []
  expect(await send(h, file, 'file-1', (p) => seen.push(p))).toMatchObject({ size: 3_000_000 })
  expect(h.asked[1]).toContain(`?at=${had}`)
  expect(seen[0]).toBeCloseTo(had / 3_000_000)
  expect(seen.at(-1)).toBe(1)
  expect(Uint8Array.from(h.kept.get('file-1')!)).toEqual(bytes(3_000_000))
})

test('a part whose answer was lost is not written twice', async () => {
  const h = hub(), file = new Blob([bytes(1_000_000)])
  let first = true
  // The hub is further than the page was told when it began.
  const ask: typeof h.ask = async (path, init) => {
    const said = await h.ask<{ have: number }>(path, init)
    if (init.method === 'PUT' && first) { first = false; return { have: 0 } as never }
    return said as never
  }
  await sendParts(file, 'file-2', {}, ask, () => {})
  expect(Uint8Array.from(h.kept.get('file-2')!)).toEqual(bytes(1_000_000))
})

test('a file that cannot be read any more on its way says so, and its bytes from the device go on where it stopped', async () => {
  const h = hub(), whole = new Blob([bytes(1_000_000)])
  let reads = 0
  const lost = (read: () => Promise<ArrayBuffer>) => Object.assign(new Blob([bytes(1_000_000)]), {
    slice: (from: number, to: number) => (++reads < 2 ? whole.slice(from, to) : { arrayBuffer: read }),
  }) as Blob
  await expect(send(h, lost(() => Promise.reject(new DOMException('The I/O read operation failed.', 'NotReadableError'))))).rejects.toBeInstanceOf(UnreadableFile)
  const had = h.kept.get('file-1')!.length
  expect(had).toBeGreaterThan(0)
  // Storage that lost them can also end early without a word: such a part never goes, and is not asked for again.
  reads = 1
  await expect(send(h, lost(() => Promise.resolve(new ArrayBuffer(0))))).rejects.toBeInstanceOf(UnreadableFile)
  expect(h.kept.get('file-1')!.length).toBe(had)
  h.asked.length = 0
  await send(h, whole)
  expect(h.asked[1]).toContain(`?at=${had}`)
  expect(Uint8Array.from(h.kept.get('file-1')!)).toEqual(bytes(1_000_000))
})

test('a hub that never agrees where it is ends the upload', async () => {
  let asked = 0
  const ask = async (path: string) => { asked++; if (path.endsWith('/parts')) return { id: 'x', have: 0 } as never; throw new ApiError(409, 'no', undefined, { have: 0 }) }
  await expect(sendParts(new Blob([bytes(500_000)]), 'file-3', {}, ask, () => {})).rejects.toMatchObject({ status: 409 })
  expect(asked).toBeLessThan(30)
})

test('parts grow on a fast line and shrink on a slow one', () => {
  expect([nextPart(262_144, 100, 1_048_576), nextPart(1_048_576, 100, 1_048_576), nextPart(524_288, 3_000), nextPart(524_288, 20_000), nextPart(262_144, 60_000)]).toEqual([524_288, 1_048_576, 524_288, 262_144, 262_144])
})

test('the key is one the hub takes, its own for each file and name', () => {
  const long = `${'Bild från semestern '.repeat(20)}-0.123456789`
  const keys = [partsKey(long, 'a.png'), partsKey(long, 'b.png'), partsKey(`${long}1`, 'a.png'), partsKey('x', '')]
  for (const key of keys) expect(key).toMatch(/^[A-Za-z0-9:_-]{8,100}$/)
  expect(new Set(keys).size).toBe(4)
  expect(partsKey(long, 'a.png')).toBe(keys[0])
  // It goes in an address, and an address can end in a log.
  expect(partsKey('Payslip March.pdf-0.8412', 'Payslip March.pdf')).toMatch(/^0-8412:[a-z0-9]{7}$/)
})

test("the page's upload in parts arrives through the app, which hands on only the headers it knows", async () => {
  // As an app up to 0.2.97 does (FORWARD in apps/desktop/src-tauri/src/protocol.rs). Files of 256 KB and more failed there.
  const known = ['content-type', 'range', 'if-none-match', 'if-modified-since', 'accept', 'accept-language', 'x-filename']
  const t = await startTestHub(), device = await pairedDevice(t.hub)
  const ask = async <T>(at: string, init: RequestInit) => {
    const headers = Object.fromEntries([...new Headers(init.headers)].filter(([name]) => known.includes(name)))
    const res = await device.fetch(at, { ...init, headers })
    expect(res.status, await res.clone().text()).toBe(200)
    return await res.json() as T
  }
  const headers = { 'content-type': 'image/png', 'x-filename': 'image.png' }
  const sent = await sendParts(new Blob([bytes(3_000_000)]), 'draft:in-app:0abc123', headers, ask, () => {})
  expect(sent).toMatchObject({ filename: 'image.png', size: 3_000_000 })
  await t.cleanup()
})

test('the bytes go while the device still writes the upload down, and the hub is told that it is whole only after that', async () => {
  const h = hub(), file = new Blob([bytes(100_000)])
  let written = () => {}
  const sent = sendParts(file, 'note-1', {}, h.ask, () => {}, undefined, (_id, _have, drop) => drop && new Promise<void>((resolve) => { written = resolve }))
  await expect.poll(() => h.kept.get('note-1')?.length).toBe(100_000)
  await new Promise((r) => setTimeout(r, 50))
  expect(h.asked.at(-1)).toMatch(/^PUT/)
  written()
  expect(await sent).toMatchObject({ size: 100_000 })
})

test('a part fails while the device still writes, and then the write fails too: the upload says the first, and nothing is left unhandled', async () => {
  const h = hub(), unhandled: unknown[] = [], heard = (e: unknown) => { unhandled.push(e) }
  process.on('unhandledRejection', heard)
  try {
    h.on((method) => (method === 'PUT' ? 'lost' : undefined))
    let fails = (_: Error) => {}
    await expect(sendParts(new Blob([bytes(1_000)]), 'note-2', {}, h.ask, () => {}, undefined, (_id, _have, drop) => drop && new Promise<void>((_, reject) => { fails = reject }))).rejects.toMatchObject({ status: 0 })
    fails(new Error('The device is full.'))
    await new Promise((r) => setTimeout(r, 50))
    expect(unhandled).toEqual([])
  } finally { process.off('unhandledRejection', heard) }
})
