// The way of a history copy from one of my devices to a new one (dock-protocol.md 3.5): sealed parts, through this
// hub's memory only. No row, no mail, no alert. The hub names the sender; what a part is worth only the new device can
// tell, by its seal. After a restart the sender puts any part again and the new device says which one it wants.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { DockStore } from './dock.ts'
import { match, readBody } from './http.ts'

// 60 KB of history and its seal: `SEALED_PART` in the crate.
export const COPY_PART = 60 * 1024 + 16
const COPY_AHEAD = 8
const COPY_QUIET_MS = 30 * 60_000
const COPY_PARTS = 40_000

type Copy = { id: string; from: string; want: number; parts: Map<number, Buffer>; ends: NodeJS.Timeout }
// The copies going on, by the new device: one each.
const copies = new WeakMap<DockStore, Map<string, Copy>>()

export type CopyAnswer = { status: number; json?: unknown; bytes?: Buffer }

// `members`: the signed-in devices of my own group. A copy with one that is no longer among them is over.
export async function copyRoute(dock: DockStore, device: string, members: string[], req: http.IncomingMessage, method: string, pathname: string): Promise<CopyAnswer | null> {
  let all = copies.get(dock)
  if (!all) copies.set(dock, (all = new Map()))
  const end = (to: string) => {
    clearTimeout(all.get(to)?.ends)
    all.delete(to)
  }
  for (const [to, copy] of all) if (!members.includes(to) || !members.includes(copy.from)) end(to)
  const quiet = (to: string) => {
    const ends = setTimeout(() => all.delete(to), COPY_QUIET_MS)
    ends.unref()
    return ends
  }
  const said = (copy: Copy) => ({ want: copy.want, held: [...copy.parts.keys()].sort((a, b) => a - b) })

  let p = match('/client/docks/own/copy/:to/:id/:n', pathname)
  if (p && method === 'PUT') {
    const [to, id, n] = [p['to']!, p['id']!, Number(p['n'])]
    if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !/^\d{1,5}$/.test(p['n']!) || n >= COPY_PARTS) throw new HttpError(400, 'Not a part of a copy')
    if (!members.includes(device) || !members.includes(to) || to === device) throw new HttpError(403, 'Both devices must be in the group of your own devices')
    const part = await readBody(req, COPY_PART)
    if (part.length <= 16) throw new HttpError(400, 'Not a part of a copy')
    let copy = all.get(to)
    if (copy && copy.from !== device) throw new HttpError(409, 'Another copy to this device is going on')
    if (copy?.id !== id) {
      // The next dock's copy, or one sealed anew, takes the place of this sender's last one.
      end(to)
      all.set(to, (copy = { id, from: device, want: n, parts: new Map(), ends: quiet(to) }))
    }
    clearTimeout(copy.ends)
    copy.ends = quiet(to)
    // Only what the new device wants next, and seven after it, waits here; the answer says where to go on.
    if (n >= copy.want && n < copy.want + COPY_AHEAD) copy.parts.set(n, part)
    return { status: 200, json: said(copy) }
  }

  p = match('/client/docks/own/copy/:id/:n', pathname)
  if (p && method === 'GET') {
    // Asking for a part says that every one before it is on the new device's disk.
    const copy = all.get(device)
    const n = Number(p['n'])
    if (!copy || copy.id !== p['id']) throw new HttpError(404, 'No such copy is on its way')
    if (!/^\d{1,5}$/.test(p['n']!) || n > COPY_PARTS) throw new HttpError(400, 'Not a part of a copy')
    clearTimeout(copy.ends)
    copy.ends = quiet(device)
    copy.want = n
    for (const k of copy.parts.keys()) if (k < n || k >= n + COPY_AHEAD) copy.parts.delete(k)
    const bytes = copy.parts.get(n)
    return bytes ? { status: 200, bytes } : { status: 204 }
  }

  p = match('/client/docks/own/copy/:id', pathname)
  if (p && (method === 'GET' || method === 'DELETE')) {
    const found = [...all].find(([to, copy]) => copy.id === p!['id'] && (copy.from === device || to === device))
    if (!found) throw new HttpError(404, 'No such copy is on its way')
    if (method === 'DELETE') end(found[0])
    return { status: 200, json: method === 'DELETE' ? { ok: true } : said(found[1]) }
  }
  return null
}
