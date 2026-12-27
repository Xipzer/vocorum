// The hub's own ffmpeg (src/ffmpeg.ts): fetched where none is, found by all that calls it by name, and one that is
// installed goes first. Its maker is a server of this test.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, expect, test, vi } from 'vitest'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ffmpeg-')), before = process.env['PATH']
afterAll(() => { process.env['PATH'] = before; fs.rmSync(root, { recursive: true, force: true }) })

test.skipIf(process.platform === 'win32')('fetched once, whole or not at all, and found from then on', async () => {
  const packed = zlib.gzipSync('#!/bin/sh\necho "made up $1"\n')
  let away = true, slow = false
  const asked: string[] = []
  const maker = http.createServer((req, res) => {
    asked.push(path.basename(req.url!))
    if (away) return void res.writeHead(503).end()
    if (slow) return void res.write(packed.subarray(0, 5))
    if (req.headers.range) return void res.writeHead(206).end(packed.subarray(Number(/\d+/.exec(req.headers.range)![0])))
    res.end(packed)
  })
  await new Promise<void>((done) => maker.listen(0, '127.0.0.1', done))
  const setup = await import('../src/talk-setup.ts')
  const real = setup.fetchFile
  vi.doMock('../src/talk-setup.ts', () => ({ ...setup, fetchFile: (file: { name: string; url: string }, to: string, got: (n: number) => void, _: unknown, taken?: AbortSignal) =>
    real({ name: file.name, url: `http://127.0.0.1:${(maker.address() as AddressInfo).port}/${path.basename(file.url)}`, bytes: packed.length, sha256: crypto.createHash('sha256').update(packed).digest('hex') }, to, got, 1, taken) }))
  vi.resetModules()
  const { cancelFfmpeg, ffmpegBytes, ffmpegGoesOn, ffmpegStands, fetchFfmpeg, findsFfmpeg, getFfmpeg, hasFfmpeg, soundNow } = await import('../src/ffmpeg.ts')
  const note = path.join(root, 'ffmpeg.json'), dir = path.join(root, 'ffmpeg'), gone = { pid: 2 ** 22 + 1, started: 'gone' }, at = new Date().toISOString()
  process.env['PATH'] = '/usr/sbin:/nowhere'
  expect(await hasFfmpeg()).toBe(false)
  findsFfmpeg({ root })
  findsFfmpeg({ root })
  expect(process.env['PATH']).toBe(`/usr/sbin:/nowhere:${dir}`)
  expect(ffmpegBytes({ root })).toBeGreaterThan(30e6)
  // A part of voice notes that were taken back, or of the Terminal's: nobody asked the hub for it.
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, `ffmpeg.${gone.pid}.gz.part`), packed.subarray(0, 10))
  expect(ffmpegStands({ root })).toBe(false)

  getFfmpeg({ root })
  getFfmpeg({ root })
  await expect.poll(async () => (await soundNow({ root })).now).toMatchObject({ waits: 'net' })
  expect(asked).toHaveLength(1)
  expect(ffmpegStands({ root })).toBe('net')
  // The hub was started again in between: it still says what it waits for, and since when it was asked.
  const first = JSON.parse(fs.readFileSync(note, 'utf8')).at
  await ffmpegGoesOn({ root })
  await expect.poll(() => JSON.parse(fs.readFileSync(note, 'utf8'))).toMatchObject({ first, waits: 'net' })
  // Taken back while it waits, and while it comes.
  cancelFfmpeg({ root })
  expect([fs.existsSync(note), ffmpegStands({ root }), (await soundNow({ root })).now]).toEqual([false, false, null])
  away = false
  slow = true
  getFfmpeg({ root })
  await expect.poll(() => asked.length).toBe(3)
  expect(ffmpegStands({ root })).toBe(false)
  cancelFfmpeg({ root })
  slow = false
  await new Promise((done) => setTimeout(done, 200))
  expect([fs.existsSync(note), (await soundNow({ root })).now, fs.existsSync(path.join(dir, 'ffmpeg'))]).toEqual([false, null, false])

  // Cut off by a stop, given up after a week or five cuts, and at work in another process.
  const stands = (more: object) => { fs.writeFileSync(note, JSON.stringify({ at, percent: 10, ...gone, ...more })); return ffmpegStands({ root }) }
  expect([stands({}), stands({ cuts: 5 }), stands({ first: '2020-01-01T00:00:00Z' }), stands({ pid: process.ppid, started: null })]).toEqual(['cut', false, false, false])
  stands({})
  // The job that sets voice notes up fetches it at the same moment: each writes files of its own.
  const other = path.join(dir, `ffmpeg.${process.ppid}.gz.part`)
  fs.writeFileSync(other, 'half of theirs')
  await ffmpegGoesOn({ root })
  await expect.poll(() => hasFfmpeg()).toBe(true)
  await expect.poll(async () => (await soundNow({ root })).now).toBeNull()
  expect(fs.readFileSync(other, 'utf8')).toBe('half of theirs')
  expect(ffmpegBytes({ root })).toBe(0)
  expect(fs.readdirSync(dir).sort()).toEqual(['ffmpeg', path.basename(other), 'ffprobe'])
  expect([ffmpegStands({ root }), fs.existsSync(note)]).toEqual([false, false])
  await fetchFfmpeg({ root })
  await new Promise((done) => maker.close(done))
}, 30_000)
