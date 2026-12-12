import { createHash, randomUUID } from 'node:crypto'

// Keep fingerprints, never a second copy of profiles or chat data on the hub.
// The caller has already read and authorised the whole state. Only fields of
// that new read can be reused, including when a channel has become private.
type Mark = { user: string; device: string; fields: Map<string, string> }

export class StateCheckpoints {
  private recent = new Map<string, Mark>()

  reply(state: Record<string, unknown>, user: string, device: string, since: string) {
    const prior = this.recent.get(since)
    const base = prior?.user === user && prior.device === device ? prior : undefined
    const fields = new Map<string, string>()
    const reuse: string[] = []
    const result = { ...state }
    for (const [key, value] of Object.entries(state)) {
      // Always send identities. Tiny fields cost as much to name as to send.
      if (key === 'me' || key === 'bot' || key === 'device' || !value || typeof value !== 'object') continue
      const json = JSON.stringify(value)
      if (json.length < 128) continue
      const digest = createHash('sha256').update(json).digest('base64')
      fields.set(key, digest)
      if (base?.fields.get(key) === digest) {
        reuse.push(key)
        delete result[key]
      }
    }
    const id = `v1-${randomUUID()}`
    this.recent.set(id, { user, device, fields })
    if (this.recent.size > 128) this.recent.delete(this.recent.keys().next().value!)
    // A restart, a missed response or a different viewer always works: any
    // unknown checkpoint gets a complete, independently usable snapshot.
    return { ...result, checkpoint: base ? { id, base: since, reuse } : { id } }
  }
}
