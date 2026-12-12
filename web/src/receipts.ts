export type InboxReceipt = { state: 'committed' | 'accepted' | 'failed'; machine: string; at: number; revision: number; reason?: string }
type ReceiptRow = { id: string; channel_id: string; author: { id: string }; local?: boolean; inbox?: InboxReceipt }

// The revision identifies the obligation, not a status change. The first
// answer stands until the hub issues a new obligation. Clocks can disagree.
export function latestReceipt(current: InboxReceipt | undefined, incoming: InboxReceipt | undefined) {
  if (!incoming || !Number.isSafeInteger(incoming.revision) || incoming.revision < 0 || typeof incoming.machine !== 'string' ||
    !['committed', 'accepted', 'failed'].includes(incoming.state)) return current
  if (!current || incoming.revision > current.revision) return incoming
  if (incoming.revision === current.revision && current.state === 'committed' && incoming.state !== 'committed') return incoming
  return current
}

// Events may beat both the POST and the gateway row. Keep just the unmatched
// ones, scoped to this viewer. Once a row exists, it owns the receipt.
export class Receipts {
  private early = new Map<string, InboxReceipt>()

  remember(viewer: string, channel: string, id: string, inbox: InboxReceipt) {
    const key = `${viewer}:${channel}:${id}`
    const next = latestReceipt(this.early.get(key), inbox)
    if (!next) return
    this.early.set(key, next)
    if (this.early.size > 512) this.early.delete(this.early.keys().next().value!)
  }

  row<T extends ReceiptRow>(viewer: string | undefined, message: T, previous?: ReceiptRow): Omit<T, 'inbox'> & Pick<ReceiptRow, 'inbox'> {
    if (!viewer || message.author.id !== viewer || message.local) return message.inbox ? { ...message, inbox: undefined } : message
    const key = `${viewer}:${message.channel_id}:${message.id}`
    const early = this.early.get(key)
    if (early) this.early.delete(key)
    const known = previous?.author.id === viewer && previous.channel_id === message.channel_id ? previous.inbox : undefined
    const inbox = latestReceipt(latestReceipt(known, early), message.inbox)
    return inbox === message.inbox ? message : { ...message, inbox }
  }
}
