// A file from its maker, known by its size and its sum: what this computer lacks is fetched so, and never another one.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { takePlace } from './whole-file.ts'

export type Fetched = { name: string; url: string; bytes: number; sha256: string }

async function sha256Of(file: string): Promise<crypto.Hash> {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk as Buffer)
  return hash
}

/** Fetches a file and gives it its name only once it is whole and is the one named here. Broken off, it
 *  goes on where it stopped. */
export async function fetchFile(file: Fetched, to: string, got: (bytes: number) => void = () => {}, tries = 4, taken?: AbortSignal): Promise<void> {
  const part = `${to}.part`
  fs.mkdirSync(path.dirname(to), { recursive: true })
  for (let left = tries; ; left--) {
    try {
      let have = fs.statSync(part, { throwIfNoEntry: false })?.size ?? 0
      let hash = have ? await sha256Of(part) : crypto.createHash('sha256')
      if (have < file.bytes) {
        // Each piece has a minute to come: a connection that hangs is tried again.
        const stop = new AbortController()
        let late = setTimeout(() => stop.abort(new Error('no answer for a minute')), 60_000)
        try {
          const response = await fetch(file.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: taken ? AbortSignal.any([stop.signal, taken]) : stop.signal })
          if (!response.ok || !response.body) throw new Error(`${new URL(file.url).host} answered ${response.status}`)
          if (have && response.status !== 206) {
            have = 0
            hash = crypto.createHash('sha256')
          }
          const out = await fs.promises.open(part, have ? 'a' : 'w', 0o600)
          try {
            for await (const chunk of Readable.fromWeb(response.body as import('node:stream/web').ReadableStream) as AsyncIterable<Buffer>) {
              clearTimeout(late)
              late = setTimeout(() => stop.abort(new Error('no answer for a minute')), 60_000)
              if ((have += chunk.length) > file.bytes) break // Never more than was said: it is not the file.
              await out.appendFile(chunk)
              hash.update(chunk)
              got(have)
            }
            await out.sync()
          } finally {
            await out.close()
          }
        } finally {
          clearTimeout(late)
        }
      }
      if (have !== file.bytes || hash.digest('hex') !== file.sha256) {
        fs.rmSync(part, { force: true })
        throw new Error('it is not the file it should be')
      }
      return await takePlace(part, to)
    } catch (error) {
      if (taken?.aborted) throw taken.reason
      if (left <= 1) throw new Error(`${file.name} could not be downloaded: ${(error as Error).message}. Try again: it goes on where it stopped.`, { cause: error })
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }
}
