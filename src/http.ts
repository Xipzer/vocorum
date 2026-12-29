// Small HTTP helpers for the hub's own routes (outside the twin's /api).

import { createHash } from 'node:crypto'
import type http from 'node:http'
import zlib from 'node:zlib'
import { settled } from 'discord-digital-twin/src/log-sync'
import { writeRefused } from 'discord-digital-twin/src/may-write'
import { MOVED } from './charge.ts'
import { HttpError } from './auth.ts'
import { changesOf, CUT, LONGEST } from './changes.ts'
import { diskFull, FULL } from './disk-room.ts'

export const JSON_LIMIT = 1024 * 1024
// What a person writes (a message, a post, a scheduled message) has no length limit on Vocorum;
// this only bounds one request's memory: 64 MiB of text.
export const TEXT_LIMIT = 64 * 1024 * 1024

export async function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0)
  if (declared > limit) throw new HttpError(413, 'Payload too large')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new HttpError(413, 'Payload too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export async function readJson<T = Record<string, unknown>>(req: http.IncomingMessage, limit = JSON_LIMIT): Promise<T> {
  const body = await readBody(req, limit)
  if (body.length === 0) return {} as T
  let value: unknown
  try {
    value = JSON.parse(body.toString('utf8'))
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
  // Routes index the body: an object or a list, never null or a bare value.
  if (typeof value !== 'object' || value === null) throw new HttpError(400, 'Expected a JSON object')
  return value as T
}

export function sendJson(res: http.ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) {
  endJson(res, status, value === undefined ? '' : JSON.stringify(value), headers)
}

// JSON bodies larger than one packet go out compressed when the client accepts it
// (/client/state is hundreds of KB on a phone). Brotli first, then gzip.
// An answer to a write says it is kept, so it goes out once it is on the disk (log-sync.ts).
export function endJson(res: http.ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
  if (status >= 400 || res.req?.method === 'GET' || res.req?.method === 'HEAD') return writeJson(res, status, body, headers)
  settled().then(
    () => writeJson(res, status, body, headers),
    (error) => {
      console.error('[http] a write is not on the disk:', error)
      writeJson(res, 503, JSON.stringify({ error: 'The hub could not save this. Try again.' }), {})
    },
  )
}

// For what is in no database (what an agent does this second, a device's own measurements): there is nothing the flush would
// keep, so the answer does not wait for what others wrote. On a busy disk that is seconds, and the steps of a run stood still.
export function sendUnkept(res: http.ServerResponse, status: number, value: unknown) {
  writeJson(res, status, value === undefined ? '' : JSON.stringify(value), {})
}

/** The type of an answer that the page unpacks for itself (web/src/api.ts). */
export const PACKED = 'application/gzip'
/** The type of an answer that is the one the page named: it has it still (web/src/held-answers.ts). */
export const SAME = 'application/vnd.vocorum.same'
/** The type of an answer that says what differs from the one the page named (changes.ts), for a page that asks so. */
export const CHANGED = 'application/vnd.vocorum.changes'
/** The same, packed for a page that unpacks it for itself. */
export const CHANGED_PACKED = `${CHANGED}+gzip`

type Packing = 'br' | 'gzip'
const pack = (text: string, how: Packing, done: (error: Error | null, data: Buffer) => void) => how === 'br'
  ? zlib.brotliCompress(text, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: text.length } }, done)
  : zlib.gzip(text, { level: 6 }, done)

// The answers the pages have, packed as they went out, by their sum: who names one has it. The longest unused go first.
const SENT = 8_000_000
const sent = new Map<string, { how: Packing; data: Uint8Array }>()
let room = SENT
const forget = (tag: string) => { room += sent.get(tag)?.data.length ?? 0; sent.delete(tag) }
function keep(tag: string, how: Packing, data: Uint8Array) {
  forget(tag)
  sent.set(tag, { how, data })
  room -= data.length
  for (const oldest of sent.keys()) if (room < 0) forget(oldest); else break
}
function known(tag: string) {
  const one = sent.get(tag)
  if (one) { sent.delete(tag); sent.set(tag, one) }
  return one
}
/** What differs from the answer of that sum, if it is known still and little differs. */
function changesSince(tag: string, body: string): string | null {
  const before = known(tag)
  if (!before) return null
  const changes = JSON.stringify(changesOf(String((before.how === 'br' ? zlib.brotliDecompressSync : zlib.gunzipSync)(before.data)), body))
  return changes.length < body.length / 2 ? changes : null
}

function writeJson(res: http.ServerResponse, status: number, body: string, headers: Record<string, string>) {
  const base: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }
  // The answer is made first, for who asks now: only then is it told from the one the page has.
  const had = status === 200 && body.length >= 1400 ? res.req?.headers['x-vocorum-had'] : undefined
  const tag = had === undefined ? '' : `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`
  if (tag) {
    base['etag'] = tag
    if (had === tag) {
      known(tag)
      res.writeHead(200, { ...base, 'content-type': SAME })
      res.end('same')
      return
    }
  }
  const accepts = String(res.req?.headers['accept-encoding'] ?? '')
  // An app before 0.2.107 neither asks for packed answers nor unpacks them, but hands both on: its page asks, and unpacks.
  const byPage = !accepts && res.req?.headers['x-vocorum-packed'] === 'gzip'
  const encoding = body.length < 1400 ? null : /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) || byPage ? 'gzip' : null
  if (!encoding) {
    res.writeHead(status, base)
    res.end(body)
    return
  }
  const send = (data: Buffer, changes = false) => {
    if (byPage) base['content-type'] = changes ? CHANGED_PACKED : PACKED
    else Object.assign(base, { 'content-encoding': encoding, vary: 'Accept-Encoding' }, changes && { 'content-type': CHANGED })
    res.writeHead(status, { ...base, 'content-length': String(data.length) })
    res.end(data)
  }
  pack(body, encoding, (error, data) => {
    if (error) {
      res.writeHead(status, base)
      res.end(body)
      return
    }
    const held = tag && body.length <= LONGEST
    const changes = held && had && res.req.headers['x-vocorum-changes'] === CUT ? changesSince(String(had), body) : null
    // A copy of its own: a short one is a piece of the 64 KB it was packed in, and would hold them all.
    if (held) keep(tag, encoding, new Uint8Array(data))
    if (changes === null) send(data)
    else pack(changes, encoding, (error, less) => (error || less.length >= data.length ? send(data) : send(less, true)))
  })
}

export function sendError(res: http.ServerResponse, error: unknown) {
  if (res.headersSent) {
    res.end()
    return
  }
  if (error instanceof HttpError) {
    // A refusal that names its reason as a code the app reads (TerminalRefused and the like).
    const reason = (error as { reason?: unknown }).reason
    sendJson(res, error.status, { error: error.message, ...(typeof reason === 'string' && { reason }) })
    return
  }
  // A malformed percent-escape in the path, wherever it was decoded.
  if (error instanceof URIError) {
    sendJson(res, 400, { error: 'Bad request' })
    return
  }
  // Whatever it was called on its way here: nothing is written while another computer may be in charge.
  const refused = writeRefused()
  if (refused === MOVED) return sendJson(res, 409, { error: refused, reason: 'moved' })
  if (refused) return sendJson(res, 503, { error: refused, reason: 'not_in_charge' })
  if (diskFull(error)) return sendJson(res, 507, { error: FULL, reason: 'disk_full' })
  console.error('[hub]', error)
  sendJson(res, 500, { error: 'Internal error' })
}

// Matches "/client/channels/:id/messages" style patterns; returns params or null.
export function match(pattern: string, pathname: string): Record<string, string> | null {
  const a = pattern.split('/')
  const b = pathname.split('/')
  if (a.length !== b.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < a.length; i++) {
    const part = a[i]!
    if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(b[i]!)
    else if (part !== b[i]) return null
  }
  return params
}
