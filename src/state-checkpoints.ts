import { hash, randomUUID } from 'node:crypto'

// Keep fingerprints, never a second copy of profiles or chat data on the hub.
// The caller has already read and authorised the whole state. Only fields of
// that new read can be reused, including when a channel has become private.
type Part = { json: string; text: string; fingerprint?: string }
type Mark = { user: string; device: string; fields: Map<string, string> }
const digest = (text: string) => hash('sha256', text, 'base64')
const MAX_ROWS = 32_768

export class StateCheckpoints {
  // `clean`: what every answer's text goes through (Hub.relativize).
  constructor(private readonly clean: (json: string) => string = (json) => json) {}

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
}
