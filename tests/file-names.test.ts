// A file is called as its sender called it, in any script: up, on the disk, in its address and down again. Once every letter
// outside plain Latin became one `_`, and a report in Arabic and one in Chinese were both `_.pdf`.
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { AttachmentStore, safeFilename } from '../src/attachments.ts'
import { channelName } from '../src/settings.ts'
import type { AttachmentRow, HubStore } from '../src/store.ts'
import { itemId } from '../web/src/Workspace.tsx'

const NAMES = ['تقرير المرفأ.pdf', 'דוח 7.pdf', 'รายงานผู้ใหญ่.txt', '港口报告（一）.pdf', 'दस्तावेज़.csv', 'Ærø Öl ğ ł.txt', '👨‍👩‍👧‍👦 boat.txt', 'می‌خواهم.md']

test('letters of every script stay, what cannot be seen or does not go in a folder is left out', () => {
  for (const name of NAMES) expect(safeFilename(name)).toBe(name.normalize('NFC'))
  expect(safeFilename('plan (1) & notes.txt')).toBe('plan _1_ _ notes.txt')
  expect(safeFilename('../../etc/passwd')).toBe('passwd')
  expect(safeFilename('..hidden.txt')).toBe('hidden.txt')
  expect(safeFilename('')).toBe('file')
  // U+202E would show `gpj.exe` as `exe.jpg`; the narrow space is macOS's, in the name of a picture of the screen.
  expect(safeFilename('boat\u202egpj.exe')).toBe('boat_gpj.exe')
  expect(safeFilename('Screen at 1.02\u202fPM.png')).toBe('Screen at 1.02_PM.png')
  expect(safeFilename('half \ud83d.txt')).toBe('half _.txt')
  // A letter and its mark, written as two or as one, are one name.
  expect(safeFilename('Ünder.txt'.normalize('NFD'))).toBe('Ünder.txt'.normalize('NFC'))
})

test('a long name keeps its ending and fits in a folder', () => {
  for (const letter of ['a', 'ก', '港', 'ผู้', '👍🏽']) {
    const name = safeFilename(`${letter.repeat(200)}.pdf`)
    expect(name.endsWith(`${letter}.pdf`), name).toBe(true)
    expect(Buffer.byteLength(name)).toBeLessThan(256)
    expect(safeFilename(name)).toBe(name)
  }
})

test('a channel keeps the marks that make its word, and its emoji', () => {
  for (const [name, want] of [['ผู้ใหญ่ บ้าน', 'ผู้ใหญ่-บ้าน'], ['हिन्दी चैनल', 'हिन्दी-चैनल'], ['Café Münster', 'café-münster'], ['مُهِمّ جدا', 'مُهِمّ-جدا'], ['港口 报告', '港口-报告'], ['🚢 boats', '🚢-boats'], ['👨‍👩‍👧‍👦 🇹🇭 👍🏽', '👨‍👩‍👧‍👦-🇹🇭-👍🏽'], ['Plan (new)! #2', 'plan-new-2']] as const) expect(channelName(name, 0)).toBe(want)
  expect(channelName('👍🏽'.repeat(40), 0).length).toBeLessThan(101)
  for (const unseen of ['!!!', '\u200d', '\u0301', '\ufe0f\u200d']) expect(() => channelName(unseen, 0)).toThrow('no usable characters')
})

test('two documents are two pages of the Workspace, and versions of one are one', () => {
  expect(itemId('خريطة المرفأ.png')).not.toBe(itemId('تقرير.png'))
  expect(itemId('港口报告-2.pdf')).toBe(itemId('港口报告.pdf'))
  expect(itemId('Hero Shot (1).png')).toBe('hero-shot.png')
})

test('the file comes down under its name', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-names-')), rows = new Map<string, AttachmentRow>()
  let base = ''
  const store = new AttachmentStore(path.join(root, 'attachments'), 'k'.repeat(32), { addAttachment: async (row: AttachmentRow) => { rows.set(row.id, row) }, getAttachment: async (id: string) => rows.get(id) ?? null } as unknown as HubStore, () => base)
  const server = http.createServer((req, res) => void store.serve(req, res, { authorized: store.signed(req) }))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  onTestFinished(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  for (const [i, name] of NAMES.entries()) {
    const saved = await store.save({ id: `${1001 + i}`, filename: name, contentType: 'application/octet-stream', data: Buffer.from(name), uploadedBy: 'device:a' })
    expect(saved.filename).toBe(name.normalize('NFC'))
    const got = await fetch(saved.url)
    expect(got.status, name).toBe(200)
    expect(await got.text()).toBe(name)
    expect(decodeURIComponent(/filename\*=UTF-8''(.*)$/.exec(got.headers.get('content-disposition') ?? '')?.[1] ?? '')).toBe(saved.filename)
  }
})
