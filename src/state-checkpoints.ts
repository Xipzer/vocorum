import { hash, randomUUID } from 'node:crypto'

// Keep fingerprints, never a second copy of profiles or chat data on the hub.
// The caller has already read and authorised the whole state. Only fields of
// that new read can be reused, including when a channel has become private.
type Mark = { user: string; device: string; fields: Map<string, string> }
const digest = (text: string) => hash('sha256', text, 'base64')
const MAX_ROWS = 32_768

export class StateCheckpoints {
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

  reply(state: Record<string, unknown>, user: string, device: string, since: string) {
    const prior = this.recent.get(since)
    const base = prior?.user === user && prior.device === device ? prior : undefined
    const fields = new Map<string, string>()
    const reuse: string[] = []
    const v2 = since.startsWith('v2')
    const rows: Record<string, object[]> = {}
    const result = { ...state }
    for (const [key, value] of Object.entries(state)) {
      // Always send identities. Tiny fields cost as much to name as to send.
      if (key === 'me' || key === 'bot' || key === 'device' || !value || typeof value !== 'object') continue
      const json = JSON.stringify(value)
      if (json.length < 128) continue
      const fingerprint = digest(json)
      fields.set(key, fingerprint)
      const previous = base?.fields.get(key)
      if (previous === fingerprint) {
        reuse.push(key)
        delete result[key]
      } else if (v2 && (key === 'channels' || key === 'threads' || key === 'users') && Array.isArray(value) && value.length <= MAX_ROWS) {
        const parts = this.rows(value, fingerprint, previous)
        if (parts && JSON.stringify(parts).length + 16 < json.length) {
          rows[key] = parts
          delete result[key]
        }
      }
    }
    const id = `${v2 ? 'v2' : 'v1'}-${randomUUID()}`
    this.recent.set(id, { user, device, fields })
    if (this.recent.size > 128) this.recent.delete(this.recent.keys().next().value!)
    // A restart, a missed response or a different viewer always works: any
    // unknown checkpoint gets a complete, independently usable snapshot.
    return { ...result, checkpoint: base ? { id, base: since, reuse, ...(Object.keys(rows).length && { rows }) } : { id } }
  }
}
