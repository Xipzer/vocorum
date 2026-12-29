// The state in pieces: how a device says what it holds of the hub's last answer, and gets only what it lacks. The
// long lists are cut into some 25 to 100 pieces, what was written in lately apart; every other field is one. A piece is named by a print of the
// text it is sent as, so the hub remembers nothing of a device: it names as known only what is in the state it has
// just authorised, with that very content. Cut here, put together in web/src/state-reader.ts.

export const ROWS: ReadonlySet<string> = new Set(['channels', 'threads', 'users'])
export const MAPS: ReadonlySet<string> = new Set(['read'])
/** Whose answer it is, always in full. */
export const IDENTITY = ['me', 'bot', 'device'] as const

/** Of a print, what a device sends to say it has that piece. */
export const TAG = 8
/** The tags a start sends stay within what a server takes in one header, however long the lists grow. */
export const MAX_TAGS = 900
// Pieces of a list before they are made twice as long, and as few as they may then become before they are halved: a
// list at a border does not go back and forth over it, which changes every tag at once.
const MOST = 96
const FEWEST = 24

/** How long the pieces of each list are, a digit for each: 0 is about sixteen rows, one more is twice that. The device
 *  sends back what it was given, as the hub remembers nothing. */
export const LISTS = ['channels', 'threads', 'users', 'read'] as const
const FIRST_STEPS = '0'.repeat(LISTS.length)
export const isSteps = (steps: string) => /^\d+$/.test(steps) && steps.length === LISTS.length
/** What a device says it holds: `v3`, and these. */
export const asTags = (steps: string, prints: string[]) => `v3.${steps}.${prints.map((print) => print.slice(0, TAG)).join('')}`
export function readTags(since: string): { steps: string; tags: string[] } {
  const [, steps = '', tags = ''] = since.split('.')
  if (!isSteps(steps) || tags.length > TAG * MAX_TAGS || tags.length % TAG) return { steps: FIRST_STEPS, tags: [] }
  return { steps, tags: tags.match(new RegExp(`.{${TAG}}`, 'g')) ?? [] }
}
/** The step for a list of `count`, given the one it had. */
export function stepFor(count: number, had: number) {
  let step = had
  while (step > 0 && count / (16 << step) < FEWEST) step--
  while (step < 9 && count / (16 << step) > MOST) step++
  return step
}

/** Pieces the device holds, by their place among those it named (one, or a stretch of them), or a new one. */
export type PieceRef = number | [from: number, count: number] | [print: string, value: unknown]
/** `name`: a print of all the pieces in their order. `lost`: the hub does not know the name it was asked by. */
export type Pieces = { v: 3; name: string; steps: string; pieces: Record<string, PieceRef[]> } | { v: 3; lost: true }

/** What `name` is a print of. */
export const orderText = (order: Iterable<readonly [key: string, print: string]>) => Array.from(order, ([key, print]) => `${key} ${print}\n`).join('')

const mix = (id: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  return (h ^ (h >>> 15)) >>> 0
}

/** Cut where the ids say, not at every so many rows: a new row then changes its own piece alone. `alone`: what is a piece by itself. */
export function cut<T>(list: readonly T[], id: (row: T) => string, step: number, alone: (row: T) => boolean = () => false): T[][] {
  const every = 16 << step
  const pieces: T[][] = []
  let apart = false
  for (const row of list) {
    const now = alone(row)
    if (!pieces.length || now || apart || mix(id(row)) % every === 0) pieces.push([])
    pieces.at(-1)!.push(row)
    apart = now
  }
  return pieces
}
