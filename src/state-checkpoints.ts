import { hash, randomUUID } from 'node:crypto'
import { snowflake } from './today.ts'
import { IDENTITY, LISTS, MAPS, ROWS, TAG, cut, orderText, readTags, stepFor, type PieceRef } from './state-pieces.ts'

// Keep fingerprints, never a second copy of profiles or chat data on the hub.
// The caller has already read and authorised the whole state. Only fields of
// that new read can be reused, including when a channel has become private.
type Part = { json: string; text: string; fingerprint?: string }
/** `text`: written out when it is asked for, as most devices have most pieces. */
type Piece = { text: () => string; print: string }
type Mark = { user: string; device: string; fields: Map<string, string> }
const digest = (text: string) => hash('sha256', text, 'base64')
const printOf = (key: string, text: string) => digest(`${key}\n${text}`).replaceAll('+', '-').replaceAll('/', '_').slice(0, 22)
const MAX_ROWS = 32_768

// A few chats are written in from one answer to the next, mostly those of the last days. Each of them is a piece by itself: a message
// then brings the row of its chat, not all that stand around it. In steps of half a day, or they would turn quiet one by one and each
// bring its neighbours along once more. The newest alone where there are many, as a device names every piece it holds.
const HALF_DAY = 12 * 3600_000
// Each may take four names: itself and what is cut off behind it, in its list and among the read marks. A device can say MAX_TAGS.
const MOST_ALONE = 100
function lately(ids: Array<string | null | undefined>, now = Date.now()) {
  const begun = Math.floor(now / HALF_DAY) * HALF_DAY
  for (const days of [3, 1, 0]) {
    // Ids of one length stand in the order of their numbers.
    const from = snowflake(begun - days * 2 * HALF_DAY), since = (id?: string | null) => !!id && id.length >= from.length && id >= from
    let count = 0
    for (const id of ids) if (since(id)) count++
    if (count <= MOST_ALONE) return since
  }
  return () => false
}

export class StateCheckpoints {
  // `clean`: what every answer's text goes through (Hub.relativize). `cleans`: names what it does; when that changes, the
  // same rows make another text.
  constructor(private readonly clean: (json: string) => string = (json) => json, private readonly cleans: () => string = () => '') {}

  // A state is megabytes of text. Each field is written out once for every device that shares it,
  // and goes with the state itself.
  private written = new WeakMap<object, Map<string, Part>>()
  private part(state: Record<string, unknown>, key: string): Part | undefined {
    let parts = this.written.get(state)
    if (!parts) this.written.set(state, parts = new Map())
    const known = parts.get(key)
    if (known) return known
    const json = JSON.stringify(state[key]) as string | undefined
    if (json === undefined) return
    const part = { json, text: `${JSON.stringify(key)}:${this.clean(json)}` }
    parts.set(key, part)
    return part
  }
  private recent = new Map<string, Mark>()
  // Identical sections share one index across reads. Eviction only costs a
  // full section next time. Never hold a user's actual rows here.
  private indexes = new Map<string, Map<string, number>>()
  private size = 0

  private rows(list: object[], key: string, previous?: string) {
    const before = previous ? this.indexes.get(previous) : undefined
    if (!before && this.indexes.has(key)) return
    const next = new Map<string, number>()
    const parts: object[] = []
    let run: [number, number] | undefined
    // Describe the NEW order: fresh objects and [start, length] slices of
    // the old list. No deletion list or unmentioned row survives a revocation.
    for (const [i, row] of list.entries()) {
      const fingerprint = digest(JSON.stringify(row))
      next.set(fingerprint, i)
      if (!before) continue
      const pos = before.get(fingerprint)
      if (pos === undefined) {
        parts.push(row)
        run = undefined
      } else if (run && pos === run[0] + run[1]) run[1]++
      else {
        run = [pos, 1]
        parts.push(run)
      }
    }
    if (!this.indexes.has(key)) {
      this.indexes.set(key, next)
      this.size += next.size
      while (this.size > MAX_ROWS) {
        const oldest = this.indexes.keys().next().value!
        this.size -= this.indexes.get(oldest)!.size
        this.indexes.delete(oldest)
      }
    }
    return before ? parts : undefined
  }

  /** The answer's text: `state`, which several devices may share and nobody changes, under `own`,
   *  the fields of this device. `since`: the checkpoint it has, if it knows of them. */
  reply(state: Record<string, unknown>, own: Record<string, unknown>, user: string, device: string, since?: string) {
    const prior = since === undefined ? undefined : this.recent.get(since)
    const base = prior?.user === user && prior.device === device ? prior : undefined
    const fields = new Map<string, string>()
    const reuse: string[] = []
    const v2 = since?.startsWith('v2')
    const rows: Record<string, object[]> = {}
    const texts: string[] = []
    for (const key of new Set([...Object.keys(state), ...Object.keys(own)])) {
      const from = Object.hasOwn(own, key) ? own : state
      const part = this.part(from, key), value = from[key]
      if (!part) continue
      // Always send identities. Tiny fields cost as much to name as to send.
      if (since !== undefined && key !== 'me' && key !== 'bot' && key !== 'device' && value && typeof value === 'object' && part.json.length >= 128) {
        const fingerprint = (part.fingerprint ??= digest(part.json))
        fields.set(key, fingerprint)
        const previous = base?.fields.get(key)
        if (previous === fingerprint) {
          reuse.push(key)
          continue
        }
        if (v2 && (key === 'channels' || key === 'threads' || key === 'users') && Array.isArray(value) && value.length <= MAX_ROWS) {
          const parts = this.rows(value, fingerprint, previous)
          if (parts && JSON.stringify(parts).length + 16 < part.json.length) {
            rows[key] = parts
            continue
          }
        }
      }
      texts.push(part.text)
    }
    if (since === undefined) return `{${texts.join()}}`
    const id = `${v2 ? 'v2' : 'v1'}-${randomUUID()}`
    this.recent.set(id, { user, device, fields })
    if (this.recent.size > 128) this.recent.delete(this.recent.keys().next().value!)
    // A restart, a missed response or a different viewer always works: any
    // unknown checkpoint gets a complete, independently usable snapshot.
    const checkpoint = base ? { id, base: since, reuse, ...(Object.keys(rows).length && { rows }) } : { id }
    return `{${[...texts, `"checkpoint":${this.clean(JSON.stringify(checkpoint))}`].join()}}`
  }

  // For an app that holds its last answer in pieces (state-pieces.ts); `v1` and `v2` above are for older ones.
  // Kept with the value itself, which nobody changes: one that stands in the next state too is not cut again.
  private cuts = new WeakMap<object, Map<string, Piece[]>>()
  private pieces(state: Record<string, unknown>, key: string, steps: number[]): Piece[] | undefined {
    const value = state[key], list = LISTS.indexOf(key as never)
    if (!value || typeof value !== 'object') return
    let known = this.cuts.get(value)
    if (!known) this.cuts.set(value, known = new Map())
    const step = list < 0 ? 0 : (steps[list] = stepFor(Array.isArray(value) ? value.length : Object.keys(value).length, steps[list]!))
    const slot = `${key} ${step} ${this.cleans()}`, had = known.get(slot)
    if (had) return had
    if (ROWS.has(key) && Array.isArray(value)) {
      const list = value as Array<{ id: string; last_message_id?: string | null }>, since = lately(list.map((row) => row.last_message_id))
      const lists = cut(list, (row) => row.id, step, (row) => since(row.last_message_id))
      if (lists.length > 1) {
        const made = lists.map((rows) => this.ofRows(key, rows))
        known.set(slot, made)
        return made
      }
    }
    const parts = ROWS.has(key) && Array.isArray(value) ? [JSON.stringify(value)]
      : MAPS.has(key) ? this.ofMap(value as Record<string, string>, step)
      : [this.part(state, key)!.json]
    // What is short is sent as it is: its print would be as long.
    if (parts.length === 1 && parts[0]!.length < 128) return
    const made = parts.map((json) => { const text = this.clean(json); return { text: () => text, print: printOf(key, text) } })
    known.set(slot, made)
    return made
  }

  private ofMap(value: Record<string, string>, step: number) {
    const all = Object.entries(value), since = lately(all.map(([, message]) => message))
    return cut(all, ([id]) => id, step, ([, message]) => since(message)).map((some) => JSON.stringify(Object.fromEntries(some)))
  }

  // The print of a piece made of the very rows it was made of before (state-rows.ts), by its first row. It goes with them.
  private prints = new WeakMap<object, { key: string; rows: object[]; cleans: string; print: string }>()
  private ofRows(key: string, rows: object[]): Piece {
    const text = () => this.clean(JSON.stringify(rows))
    const cleans = this.cleans(), had = this.prints.get(rows[0]!)
    if (had && had.key === key && had.cleans === cleans && had.rows.length === rows.length && had.rows.every((row, i) => row === rows[i])) return { text, print: had.print }
    const written = text(), print = printOf(key, written)
    this.prints.set(rows[0]!, { key, rows, cleans, print })
    return { text: () => written, print }
  }

  // The last answers by name, so a return on an open page need not send what it holds. Tags only. A few for each
  // device, one for each of its windows: many devices awake never push out one another's.
  private named = new Map<string, Array<{ name: string; user: string; steps: string; tags: string[] }>>()
  // Over a restart of the hub (carried.ts): every device comes back at once, and each had to say first what it
  // holds, one more round for its state while the hub has most to do.
  leave() { return [...this.named] }
  hold(named: ReturnType<StateCheckpoints['leave']> = []) { for (const [device, answers] of named) this.named.set(device, answers) }
  private byName(name: string, user: string, device: string) {
    return this.named.get(device)?.find((known) => known.name === name && known.user === user)
  }

  /** Whether an app that asks by `since` has to say piece by piece what it holds: the hub was restarted since. */
  lost(since: string, user: string, device: string) {
    return since.startsWith('v3-') && !this.byName(since.slice(3), user, device)
  }

  /** The answer's text for `since`: `v3` (it holds nothing), `v3-` and the name of its last answer, or what `asTags`
   *  makes of the pieces it holds. */
  replyPieces(state: Record<string, unknown>, own: Record<string, unknown>, user: string, device: string, since: string) {
    const held = (since.startsWith('v3-') ? this.byName(since.slice(3), user, device) : undefined) ?? readTags(since)
    const at = new Map(held.tags.map((tag, i) => [tag, i])), steps = Array.from(held.steps, Number)
    const texts: string[] = [], refs: string[] = [], order: Array<[string, string]> = []
    for (const key of new Set([...Object.keys(state), ...Object.keys(own)])) {
      const from = Object.hasOwn(own, key) ? own : state
      const pieces = (IDENTITY as readonly string[]).includes(key) ? undefined : this.pieces(from, key, steps)
      if (!pieces) {
        const part = this.part(from, key)
        if (part) texts.push(part.text)
        continue
      }
      const list: string[] = []
      let run: [number, number] | undefined
      const end = () => { if (run) list.push(JSON.stringify(run[1] === 1 ? run[0] : run satisfies PieceRef)); run = undefined }
      for (const { print, text } of pieces) {
        order.push([key, print])
        const i = at.get(print.slice(0, TAG))
        if (i !== undefined && run && i === run[0] + run[1]) { run[1]++; continue }
        end()
        if (i === undefined) list.push(`["${print}",${text()}]`)
        else run = [i, 1]
      }
      end()
      refs.push(`${JSON.stringify(key)}:[${list.join()}]`)
    }
    const name = hash('sha256', orderText(order), 'base64url')
    const others = this.named.get(device)?.filter((known) => known.name !== name) ?? []
    this.named.delete(device)
    this.named.set(device, [...others.slice(-3), { name, user, steps: steps.join(''), tags: order.map(([, print]) => print.slice(0, TAG)) }])
    if (this.named.size > 256) this.named.delete(this.named.keys().next().value!)
    return `{${[...texts, `"checkpoint":{"v":3,"name":"${name}","steps":"${steps.join('')}","pieces":{${refs.join()}}}`].join()}}`
  }
}
