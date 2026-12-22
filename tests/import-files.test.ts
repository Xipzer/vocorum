// The import's copy of a server's files: what Discord hands out is not always what its message says, and one file that
// cannot be taken must not end the copy of the rest (22 December 2026: it ended both of two servers in a rehearsal).
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(900, 7)])
const served: Record<string, { type: string; data: Buffer; length?: number; status?: number }> = {
  '/1/first.txt': { type: 'text/plain; charset=utf-8', data: Buffer.from('first') },
  '/2/refused.bin': { type: 'application/octet-stream', data: Buffer.from('refused') },
  '/6/deleted.txt': { type: 'text/plain', data: Buffer.from('deleted') },
  '/7/gone.txt': { type: 'text/plain', data: Buffer.from('gone'), status: 404 },
  '/3/picture.png': { type: 'image/png', data: png },
  // The connection ends before the length it named.
  '/4/cut.png': { type: 'image/png', data: png.subarray(0, 100), length: png.length },
  '/5/last.txt': { type: 'text/plain', data: Buffer.from('last') },
}
let cdn: http.Server
let dir: string
beforeAll(async () => {
  cdn = http.createServer((req, res) => {
    const file = served[new URL(req.url!, 'http://x').pathname]!
    res.writeHead(file.status ?? 200, { 'content-type': file.type, 'content-length': file.length ?? file.data.length })
    res.write(file.data, () => (file.length ? res.destroy() : res.end()))
  })
  await new Promise<void>((resolve) => cdn.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('VOCORUM_DISCORD_API', `http://127.0.0.1:${(cdn.address() as AddressInfo).port}/api`)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-files-'))
})
afterAll(async () => {
  vi.unstubAllEnvs()
  cdn.closeAllConnections()
  await new Promise((resolve) => cdn.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('one file the hub refuses or that comes cut off is counted, and the rest is copied with the type Discord hands it out as', async () => {
  const { copyFiles } = await import('../src/discord/import.ts')
  const { HubRefused } = await import('../src/discord/local.ts')
  const origin = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`
  const got: Array<[string, string | undefined, number]> = []
  const hub = {
    call: async (_method: string, route: string, _body: unknown, options?: { file?: string; type?: string }) => {
      if (route.endsWith('/files-left')) return { files: [] }
      if (route.endsWith('/2')) throw new HubRefused('hub POST answered 422', 422)
      // Its message was deleted on Discord while the import runs.
      if (/\/(6|7\/missing)$/.test(route)) throw new HubRefused('hub POST answered 404: Unknown message', 404)
      got.push([route.split('/').at(-1)!, options?.type, fs.statSync(options!.file!).size])
      return {}
    },
  }
  const rest = { call: async (_m: string, _r: string, body: { attachment_urls: string[] }) => ({ data: { refreshed_urls: body.attachment_urls.map((url) => ({ original: url, refreshed: `${url}?ex=1` })) } }) }
  const messages = [{ id: '100', attachments: Object.keys(served).map((route) => ({ id: route.split('/')[1]!, filename: route.split('/')[2]!, url: origin + route })) }]
  expect(await copyFiles(rest as never, hub as never, '9', messages as never, dir)).toEqual({ copied: 3, missing: 2, failed: 2 })
  expect(got).toEqual([['1', 'text/plain; charset=utf-8', 5], ['3', 'image/png', png.length], ['5', 'text/plain', 4]])
  expect(fs.readdirSync(dir)).toEqual([])
})

test('a hub that is gone, or an error that is not about one file, still ends the copy', async () => {
  const { copyFiles } = await import('../src/discord/import.ts')
  const { HubRefused } = await import('../src/discord/local.ts')
  const origin = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`
  for (const error of [new Error('The hub is not answering'), new HubRefused('hub POST answered 500', 500)]) {
    const hub = { call: async (_m: string, route: string) => { if (route.endsWith('/files-left')) return { files: [] }; throw error } }
    const rest = { call: async () => ({ data: { refreshed_urls: [] } }) }
    await expect(copyFiles(rest as never, hub as never, '9', [{ id: '100', attachments: [{ id: '1', filename: 'first.txt', url: `${origin}/1/first.txt` }] }] as never, dir)).rejects.toThrow(error.message)
    expect(fs.readdirSync(dir)).toEqual([])
  }
})
