// The road between two Vocorums, for the locked program that talks over it: iroh over one relay, made in crates/road.
import fs from 'node:fs'
import { bind, initSync } from './road-glue.mjs'

const bytes = (hex) => new Uint8Array(Buffer.from(hex, 'hex'))

export async function open({ key, relay }) {
  initSync({ module: fs.readFileSync(`${import.meta.dirname}/road.wasm`) })
  const road = await bind(new Uint8Array(key), relay)
  return { id: road.id, online: () => road.online(), next: () => road.next(), dial: (to) => road.dial(bytes(to)) }
}
