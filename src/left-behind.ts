// What he sent while the hub was out of reach, before he put the phone away. The page stands still then, so the app gives
// iOS one request with all of it, and iOS brings that when there is a line again:
//
//   4 bytes, the length of the JSON ─ JSON { messages, files } ─ the bytes of each file, one after the other
//
// A message is what the page itself would send, in his order, with its channel_id and nonce. It names its files as the page
// names their uploads (`named:`, waiting-sends.ts). `files` are those of them that come along, under those names: what a cut
// request brought stays, the same request may come again, and the page goes on from there. The others go up by themselves.
// Each message goes the way of one that waits for its files, once by its nonce, whoever brings it first.
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { HttpError } from './auth.ts'
import { spokenAs, type Spoken } from './upload-parts.ts'

const HEAD_MOST = 1e6
const MOST = 100

type Body = Record<string, unknown>
export type LeftFile = { key: string; size: number; filename: string; type: string; voice?: Spoken }
type Doing = {
  begin(file: LeftFile): Promise<{ id: string }>
  post(channelId: string, body: Body): Promise<void>
  bring(id: string, bytes: Readable): Promise<unknown>
}

const isObject = (value: unknown): value is Body => typeof value === 'object' && value !== null && !Array.isArray(value)
const bad = (what: string) => new HttpError(400, what)

function headOf(text: string) {
  let head: unknown
  try { head = JSON.parse(text) } catch { throw bad('The head is not JSON') }
  if (!isObject(head) || !Array.isArray(head['messages']) || !Array.isArray(head['files'])) throw bad('messages and files are required')
  const { messages, files } = head as { messages: unknown[]; files: unknown[] }
  if (messages.length > MOST || files.length > MOST) throw bad('Too much at once')
  if (!messages.every((m): m is Body & { channel_id: string } => isObject(m) && typeof m['channel_id'] === 'string')) throw bad('A message has no channel_id')
  if (!files.every((f): f is LeftFile => isObject(f) && typeof f['key'] === 'string' && Number.isSafeInteger(f['size']) && f['size'] as number >= 0 && typeof f['filename'] === 'string' && typeof f['type'] === 'string')) throw bad('A file has no key, size, filename or type')
  return { messages, files: files.map(({ key, size, filename, type, voice }) => ({ key, size, filename, type, ...(isObject(voice) && { voice: spokenAs(voice['durationSecs'], voice['waveform']) }) })) }
}

/** What became of each message, in their order; a refused one does not hold the next one back, and neither does a file. */
export async function takeLeftBehind(req: AsyncIterable<Buffer>, doing: Doing) {
  const source = req[Symbol.asyncIterator]()
  let rest: Buffer = Buffer.alloc(0)
  const some = async (most: number) => {
    if (!rest.length) {
      const next = await source.next()
      if (next.done) throw bad('The request ends too early')
      rest = next.value
    }
    const piece = rest.subarray(0, most)
    rest = rest.subarray(piece.length)
    return piece
  }
  const exactly = async (length: number) => {
    const pieces: Buffer[] = []
    for (let left = length; left > 0;) {
      const piece = await some(left)
      left -= piece.length
      pieces.push(piece)
    }
    return Buffer.concat(pieces)
  }
  const length = (await exactly(4)).readUInt32BE()
  if (length > HEAD_MOST) throw bad('The head is too long')
  const { messages, files } = headOf((await exactly(length)).toString('utf8'))

  // The messages first: with none of the bytes here yet the hub knows of them all.
  const before = new Map<string, unknown>()
  const said: Array<{ nonce: unknown; error?: string }> = []
  for (const { channel_id, ...message } of messages) {
    const nonce = message['nonce']
    try {
      await doing.post(channel_id, { ...message, ...(before.has(channel_id) && { after: before.get(channel_id) }) })
      said.push({ nonce })
    } catch (error) {
      if (!(error instanceof HttpError) || error.status >= 500) throw error
      said.push({ nonce, error: error.message })
    }
    before.set(channel_id, nonce)
  }

  const refused: Array<{ key: string; error: string }> = []
  for (const file of files) {
    let left = file.size
    const bytes = Readable.from((async function* () {
      while (left > 0) {
        const piece = await some(left)
        left -= piece.length
        yield piece
      }
    })(), { objectMode: false })
    try {
      await doing.bring((await doing.begin(file)).id, bytes)
    } catch (error) {
      if (!(error instanceof HttpError) || error.status >= 500) throw error
      refused.push({ key: file.key, error: error.message })
    }
    // The page itself brought this one meanwhile: what is behind it still counts.
    bytes.destroy()
    await finished(bytes).catch(() => {})
    while (left > 0) left -= (await some(left)).length
  }
  return { messages: said, ...(refused.length && { files: refused }) }
}
