// In-process import, including the raw archive upload. No listener, CDN or real recordings.
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { AttachmentStore } from '../src/attachments.ts'
import type { Hub } from '../src/hub.ts'
import { Mirror, type DiscordMessage } from '../src/mirror.ts'
import type { MirrorFile } from '../src/mirror-voice.ts'
import { HubStore } from '../src/store.ts'

const bytes = Buffer.from([9, 1, 9, 2]), other = Buffer.from([9, 2, 9, 1])
const levels = Buffer.from([1, 120, 2, 143]).toString('base64'), alternate = 'AAAA'
const audio = (id: string, waveform?: string, duration_secs = 37) => ({ id, filename: 'note.ogg', content_type: 'audio/ogg', waveform, duration_secs })
type Row = { id: string; content: string; channelId: string; flags: number; attachments: string; extra: string; pinned: boolean; components: string }
let dir: string, store: HubStore, mirror: Mirror
const rows = new Map<string, Row>()
beforeEach(async () => {
  rows.clear()
  dir = await mkdtemp(path.join(tmpdir(), 'mirror-levels-'))
  store = new HubStore(`file:${path.join(dir, 'store.db')}`)
  await store.migrate()
  const localUrl = 'https://fixture.invalid'
  const twin = {
    prisma: { channel: { findUnique: () => ({ guildId: '8' }) }, user: { findUnique: () => null }, message: {
      findUnique: ({ where }: { where: { id: string } }) => rows.get(where.id),
      update: ({ where, data }: { where: { id: string }; data: Partial<Row> }) => Object.assign(rows.get(where.id)!, data),
    } },
    mirrorUser() {}, mirrorMember() {},
    mirrorMessage(row: Omit<Row, 'attachments' | 'extra' | 'components'> & { attachments: MirrorFile[]; passthrough: object }) {
      rows.set(row.id, { ...row, components: '[]', attachments: JSON.stringify(row.attachments), extra: JSON.stringify(row.passthrough) })
    },
  }
  mirror = new Mirror({ store, twin, localUrl, guildIds: new Set(['8']), options: { config: {}, paths: { attachments: dir } },
    attachments: new AttachmentStore(dir, 'synthetic', store, () => localUrl), events: { importedHistory() {}, importedPeople() {} }, community: { hasLeft: () => false }, search: { queueIndex() {} },
  } as unknown as Hub)
  mirror.download = async () => { throw Error('unexpected download') }
})
afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })

const put = (id: string, data: Partial<DiscordMessage>, files = new Map<string, Buffer>()) =>
  mirror.message(null, { id, channel_id: '9', author: { id: '7' }, flags: 8192, ...data }, { quiet: true, files })
const upload = (id: string, source: string, data: Buffer | null) => mirror.handleAdmin(
  Object.assign(Readable.from(data ? [data] : []), { method: 'POST', headers: {} }) as IncomingMessage,
  `/admin/mirror/attachments/${id}/${source}${data ? '' : '/missing'}`)
const file = (id: string): MirrorFile => JSON.parse(rows.get(id)!.attachments)[0]
const note = (id: string) => JSON.parse(rows.get(id)!.extra).voice_note
const disk = (id: string) => readFile(path.join(dir, file(id).id, file(id).filename))

for (const archive of [false, true]) test(`late levels fill the same signed copy once, archive=${archive}`, async () => {
  // Another message already owns the incoming id, so the second local id must differ.
  await put('10', { attachments: [audio('41', alternate)] }, new Map([['41', other]]))
  await put('11', { content: 'Transcript', attachments: [audio('41')] }, archive ? undefined : new Map([['41', bytes]]))
  if (archive) await upload('11', '41', bytes)
  const first = file('11')
  expect(first.id).not.toBe('41')
  await put('11', { attachments: [audio('41', levels)] })
  const filled = file('11')
  expect.soft(filled).toEqual({ ...first, waveform: levels })
  expect.soft((await store.getAttachment(first.id))?.waveform).toBe(levels)
  await put('11', { content: 'Corrected', flags: 0 })
  await upload('11', '41', null)
  await put('11', { attachments: [audio('41', alternate)] })
  expect.soft(file('11').waveform).toBe(levels)
  expect(note('11')).toEqual({ attachment_id: first.id, duration_secs: 37 })
  expect(rows.get('11')!.content).toBe('Corrected')
  expect(await disk('11')).toEqual(bytes)
  expect(await disk('10')).toEqual(other)
  expect((await store.getAttachment('41'))?.waveform).toBe(alternate)
})

for (const cached of [false, true]) test(`different source cannot retime or replace the original, cached=${cached}`, async () => {
  await put('20', { attachments: [audio('51', levels)] }, cached ? new Map([['51', bytes]]) : undefined)
  const first = file('20')
  await put('20', { voice_note: { attachment_id: '52', duration_secs: 8 }, attachments: [audio('52', alternate, 8)] }, new Map([['52', other]]))
  expect.soft(file('20')).toEqual(first)
  expect.soft(note('20').duration_secs).toBe(37)
  if (!cached) await upload('20', '51', bytes)
  expect(await disk('20')).toEqual(bytes)
  expect(file('20').waveform).toBe(levels)
})

test('descriptor levels survive a sparse replay before the raw upload', async () => {
  await put('30', { attachments: [audio('61', levels)] })
  await put('30', { attachments: [audio('61')] })
  await upload('30', '61', bytes)
  expect(file('30').waveform).toBe(levels)
  expect((await store.getAttachment('61'))?.waveform).toBe(levels)
})

test('a conflicting update cannot replace valid silent levels or the signed bytes', async () => {
  await put('31', { attachments: [audio('62', alternate)] }, new Map([['62', bytes]]))
  const saved = file('31')
  await put('31', { attachments: [audio('62', levels)] }, new Map([['62', other]]))
  await upload('31', '62', other)
  expect(file('31')).toEqual(saved)
  expect(await disk('31')).toEqual(bytes)
  expect((await store.getAttachment('62'))?.waveform).toBe(alternate)
})

test('malformed metadata cannot lock out the first valid matching levels', async () => {
  await put('32', { attachments: [audio('63', 'bad!')] }, new Map([['63', bytes]]))
  await put('32', { attachments: [audio('63', levels)] })
  expect(file('32').waveform).toBe(levels)
  expect((await store.getAttachment('63'))?.waveform).toBe(levels)
})

test('only the original source can fill a gap, even when another file claims the same time', async () => {
  await put('33', { attachments: [audio('64')] }, new Map([['64', bytes]]))
  await put('33', { attachments: [audio('65', alternate)] })
  expect(file('33').waveform).toBeUndefined()
  await put('33', { voice_note: { attachment_id: '64' }, attachments: [audio('64', alternate), audio('64', levels)] })
  expect(file('33').waveform).toBeUndefined()
  await put('33', { attachments: [audio('65', alternate), audio('64', levels)] })
  expect(file('33').waveform).toBe(levels)
  expect(await disk('33')).toEqual(bytes)
})

test('a pending voice descriptor remains the raw upload target beside another audio file', async () => {
  await put('34', { voice_note: { attachment_id: '66' }, attachments: [audio('67', alternate, 8), audio('66', levels)] }, new Map([['67', other]]))
  await upload('34', '66', bytes)
  expect(note('34')).toEqual({ attachment_id: '66', duration_secs: 37 })
  expect(file('34')).toMatchObject({ id: '66', mirror_voice_source: '66', waveform: levels })
  expect(file('34').missing).toBeUndefined()
  expect(await disk('34')).toEqual(bytes)
  expect((await store.getAttachment('67'))?.waveform).toBe(alternate)
})

let ffmpeg = true
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
} catch {
  ffmpeg = false
}
// Two seconds of a steady tone at a tenth of full scale: every 100ms is 147 on Discord's scale.
const tone = () => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000', '-af', 'volume=0.8', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1'])

for (const archive of [false, true]) test.skipIf(!ffmpeg)(`a note delivered without levels gets them from its audio, archive=${archive}`, async () => {
  const recording = tone()
  await put('40', { attachments: [audio('70')] }, archive ? undefined : new Map([['70', recording]]))
  if (archive) await upload('40', '70', recording)
  const made = file('40').waveform!
  const levels = [...Buffer.from(made, 'base64')]
  expect(levels.length).toBeGreaterThanOrEqual(19)
  for (const b of levels.slice(1, -1)) expect(Math.abs(b - 147)).toBeLessThanOrEqual(2)
  expect((await store.getAttachment(file('40').id))?.waveform).toBe(made)
}, 30_000)

test('a delivery whose audio cannot be read keeps no levels, as before', async () => {
  await put('41', { attachments: [audio('71')] }, new Map([['71', bytes]]))
  expect(file('41').waveform).toBeUndefined()
  expect((await store.getAttachment(file('41').id))?.waveform ?? null).toBeNull()
})
