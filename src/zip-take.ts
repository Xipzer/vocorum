// Takes some of the files out of a zip archive, such as a Python wheel or a NuGet package. Not for archives over 4 GB.

import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw } from 'node:zlib'

/** `as`: the name a file gets in `dir`, or null for one that stays. */
export async function takeFromZip(archive: string, dir: string, as: (name: string) => string | null): Promise<void> {
  const file = await fs.promises.open(archive)
  try {
    const { size } = await file.stat()
    const read = async (at: number, length: number) => (await file.read(Buffer.alloc(length), 0, length, at)).buffer
    const tail = await read(Math.max(0, size - 65_557), Math.min(size, 65_557))
    const end = tail.lastIndexOf('PK\x05\x06', undefined, 'latin1')
    if (end < 0) throw new Error(`${path.basename(archive)} is not a zip archive`)
    const list = await read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12))
    for (let at = 0; at < list.length; ) {
      const [method, packed, whole, name, extra, comment, start] = [list.readUInt16LE(at + 10), list.readUInt32LE(at + 20), list.readUInt32LE(at + 24), list.readUInt16LE(at + 28), list.readUInt16LE(at + 30), list.readUInt16LE(at + 32), list.readUInt32LE(at + 42)]
      const to = as(list.toString('utf8', at + 46, at + 46 + name))
      at += 46 + name + extra + comment
      if (to === null) continue
      const head = await read(start, 30)
      const from = start + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
      const out = path.join(dir, path.basename(to))
      const bytes = fs.createReadStream(archive, { start: from, end: from + packed - 1, highWaterMark: 1 << 20 })
      await (method === 0 ? pipeline(bytes, fs.createWriteStream(out)) : pipeline(bytes, createInflateRaw(), fs.createWriteStream(out)))
      if (fs.statSync(out).size !== whole) throw new Error(`${to} did not come out of ${path.basename(archive)} whole`)
    }
  } finally {
    await file.close()
  }
}
