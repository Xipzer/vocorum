// `vocorum export` with names used more than once: every thread and every file is in the export,
// and what the hub has stored is left as it is.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { exportHub } from '../src/leave.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-export-'))
const out = path.join(work, 'export')
const id = (n: number) => String(1575300000000000000n + BigInt(n))
const pictures = ['first picture', 'second picture, longer', 'third']
let written: Awaited<ReturnType<typeof exportHub>>

beforeAll(async () => {
  t = await startTestHub()
  const { prisma } = t.hub.twin
  const guildId = t.config.guildId, authorId = t.config.ownerUserId
  const say = (n: number, channelId: string, content: string, attachments = '[]') => prisma.message.create({ data: { id: id(n), channelId, authorId, content, attachments } })
  // Two channels of one name, each with threads whose names agree, or do on a Mac or Windows disk.
  for (const c of [1, 2]) {
    await prisma.channel.create({ data: { id: id(c), type: 0, guildId, name: 'plans' } })
    await say(c * 100, id(c), `in channel ${c}`)
    for (const [n, name] of ['New session', 'New session', 'new session', 'New/session'].entries()) {
      const thread = id(c * 10 + n)
      await prisma.channel.create({ data: { id: thread, type: 11, guildId, parentId: id(c), name } })
      await say(c * 100 + 10 + n, thread, `in thread ${c}.${n}`)
    }
  }
  // Three pasted pictures in one message: the clipboard calls each of them image.png.
  for (const [n, data] of pictures.entries()) await t.hub.attachments.save({ id: id(900 + n), filename: 'image.png', contentType: 'image/png', data: Buffer.from(data), uploadedBy: 'test' })
  await say(500, id(1), 'three pictures', JSON.stringify(pictures.map((_, n) => ({ id: id(900 + n), filename: 'image.png' }))))
  // A callout, a table, and words with buttons under them.
  const part = (content: string) => ({ type: 10, content }), box = (...components: object[]) => ({ type: 17, components })
  for (const [n, content, components] of [
    [600, '', [part('First the lamps.'), box(part(`**Mind the step,** <@${authorId}>.`), { type: 14 }, part('It is wet.')), part('Then the rope.')]],
    [601, '', [box(part('Ida\n**Seats** 12'), { type: 14 }, part('Rose\n**Seats** 8'))]],
    [602, 'Which boat?', [{ type: 1, components: [{ type: 2, style: 1, label: 'Ida', custom_id: 'ida' }] }]],
  ] as const) await prisma.message.create({ data: { id: id(n), channelId: id(2), authorId, content, components: JSON.stringify(components) } })
  // A forward has all it carries in its snapshot, a poll its question and answers.
  await t.hub.attachments.save({ id: id(910), filename: 'pier.png', contentType: 'image/png', data: Buffer.from('the pier'), uploadedBy: 'test' })
  const extra = (n: number, more: object) => prisma.message.create({ data: { id: id(n), channelId: id(2), authorId, extra: JSON.stringify(more) } })
  await extra(603, { message_snapshots: [{ message: { content: 'The pier is shut.\nTake the other.', components: [box(part('**From noon** on.'))], attachments: [{ id: id(910), filename: 'pier.png' }] } }] })
  await extra(604, { poll: { question: { text: 'When do we leave?' }, answers: [{ answer_id: 1, poll_media: { text: 'At noon' } }, { answer_id: 2, poll_media: { text: 'At dusk' } }] } })
  written = await exportHub(t.config, t.paths, out)
})

afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

const files = (end: string) => fs.readdirSync(out, { recursive: true }).map(String).filter((f) => f.endsWith(end))

test('every channel and thread has a file of its own, whatever others are called', () => {
  const said = [1, 2].flatMap((c) => [`in channel ${c}`, ...[0, 1, 2, 3].map((n) => `in thread ${c}.${n}`)])
  for (const end of ['.md', '.jsonl']) {
    const texts = files(end).map((f) => fs.readFileSync(path.join(out, f), 'utf8'))
    expect(said.filter((words) => texts.filter((text) => text.includes(words)).length !== 1)).toEqual([])
    const names = files(end).map((f) => f.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
  }
  expect(written.threads).toBe(8)
})

test('files of one name in one message are each there, and the hub keeps its own as they were', () => {
  expect(pictures.map((_, n) => fs.readFileSync(path.join(t.paths.attachments, id(900 + n), 'image.png'), 'utf8'))).toEqual(pictures)
  expect(files('image.png').map((f) => fs.readFileSync(path.join(out, f), 'utf8')).sort()).toEqual([...pictures].sort())
  const row = files('.jsonl').flatMap((f) => fs.readFileSync(path.join(out, f), 'utf8').split('\n')).find((line) => line.includes('three pictures'))!
  const listed = (JSON.parse(row) as { attachments: Array<{ path: string }> }).attachments
  expect(listed.map((a) => fs.readFileSync(path.join(out, a.path), 'utf8'))).toEqual(pictures)
})

test('the words of a callout, a table, a forward and a poll are in it, in their order', () => {
  const at = files('.md').map((f) => path.join(out, f)).find((f) => fs.readFileSync(f, 'utf8').includes('Which boat?'))!
  const read = fs.readFileSync(at, 'utf8'), rows = fs.readFileSync(at.replace(/md$/, 'jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { id: string; components: unknown[]; attachments: Array<{ path: string }>; message_snapshots?: unknown[]; poll?: unknown })
  expect(read).toMatch(/First the lamps\.\n\*\*Mind the step,\*\* @[^\s<]+\.\nIt is wet\.\nThen the rope\.\n/)
  expect(read).toContain('Ida\n**Seats** 12\nRose\n**Seats** 8\n')
  expect(read).toMatch(/\nWhich boat\?\n\n/)
  expect(read).toMatch(/\n> The pier is shut\.\n> Take the other\.\n> \*\*From noon\*\* on\.\n\[pier\.png\]\(\S+pier\.png\)\n/)
  expect(read).toContain('\nWhen do we leave?\n- At noon\n- At dusk\n')
  const row = (n: number) => rows.find((r) => r.id === id(n))!
  expect(row(601).components).toMatchObject([{ type: 17, components: [{ content: 'Ida\n**Seats** 12' }, {}, {}] }])
  expect(fs.readFileSync(path.join(out, row(603).attachments[0]!.path), 'utf8')).toBe('the pier')
  expect([row(603).message_snapshots, row(604).poll]).toMatchObject([[{ message: { content: 'The pier is shut.\nTake the other.' } }], { question: { text: 'When do we leave?' } }])
})
