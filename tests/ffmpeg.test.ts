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
  let away = true
  const asked: string[] = []
  const maker = http.createServer((req, res) => {
    asked.push(path.basename(req.url!))
    if (away) return void res.writeHead(503).end()
    res.end(packed)
  })
  await new Promise<void>((done) => maker.listen(0, '127.0.0.1', done))
  const setup = await import('../src/talk-setup.ts')
  const real = setup.fetchFile
  vi.doMock('../src/talk-setup.ts', () => ({ ...setup, fetchFile: (file: { name: string; url: string }, to: string, got: (n: number) => void) =>
    real({ name: file.name, url: `http://127.0.0.1:${(maker.address() as AddressInfo).port}/${path.basename(file.url)}`, bytes: packed.length, sha256: crypto.createHash('sha256').update(packed).digest('hex') }, to, got, 1) }))
  vi.resetModules()
  const { ffmpegBytes, findsFfmpeg, getFfmpeg, hasFfmpeg, soundNow } = await import('../src/ffmpeg.ts')
  process.env['PATH'] = '/usr/sbin:/nowhere'
  expect(await hasFfmpeg()).toBe(false)
  findsFfmpeg({ root })
  findsFfmpeg({ root })
  expect(process.env['PATH']).toBe(`/usr/sbin:/nowhere:${path.join(root, 'ffmpeg')}`)
  expect(ffmpegBytes({ root })).toBeGreaterThan(30e6)

  getFfmpeg({ root })
  getFfmpeg({ root })
  await expect.poll(async () => (await soundNow({ root })).now).toMatchObject({ waits: 'net' })
  expect(asked).toHaveLength(1)
  away = false
  getFfmpeg({ root })
  await expect.poll(() => hasFfmpeg()).toBe(true)
  await expect.poll(async () => (await soundNow({ root })).now).toBeNull()
  expect(ffmpegBytes({ root })).toBe(0)
  expect(fs.readdirSync(path.join(root, 'ffmpeg')).sort()).toEqual(['ffmpeg', 'ffprobe'])
  await new Promise((done) => maker.close(done))
}, 30_000)
