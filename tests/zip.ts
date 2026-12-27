import { deflateRawSync } from 'node:zlib'

/** A zip archive, as small as it can be. */
export function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [], list: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const packed = deflateRawSync(text), head = Buffer.alloc(30), entry = Buffer.alloc(46)
    head.write('PK\x03\x04', 'latin1'); head.writeUInt16LE(name.length, 26); head.writeUInt16LE(3, 28)
    entry.write('PK\x01\x02', 'latin1'); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(text.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42)
    parts.push(head, Buffer.from(name), Buffer.from('xtr'), packed)
    list.push(entry, Buffer.from(name))
    at += 33 + name.length + packed.length
  }
  const all = Buffer.concat(list), end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1'); end.writeUInt32LE(all.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, all, end])
}
