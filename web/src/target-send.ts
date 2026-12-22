import { useSyncExternalStore } from 'react'

export type SendTarget = {
  send: (content: string, attachmentIds: string[], deliveryId: string) => Promise<void | { deliveryId: string; confirmed: boolean }>
  receipts?: true
}

// An older destination resolves at pending and cannot deduplicate. Never submit a protected
// draft to it. Even a new destination must return a final receipt for this exact delivery.
export async function confirmedSend(target: SendTarget, body: string, ids: string[], id: string) {
  if (!target.receipts) throw new Error('Update the app before sending. Your draft is saved.')
  const receipt = await target.send(body, ids, id)
  if (!receipt || receipt.confirmed !== true || receipt.deliveryId !== id) throw new Error('Delivery not confirmed. Your draft is saved.')
}

// The send of each box, by the box's key. Its page can be left and opened again while it is on its way: an
// answer can take minutes. `first`: not a retry. `failed`: why the last try stopped.
export type TargetSending = { id: string; first: boolean; going: boolean; failed?: unknown }
const sendings = new Map<string, TargetSending>()
const watchers = new Set<() => void>()
const watch = (tell: () => void) => {
  watchers.add(tell)
  return () => void watchers.delete(tell)
}
export const targetSending = (box: string) => sendings.get(box)
export const useTargetSending = (box: string) => useSyncExternalStore(watch, () => sendings.get(box))
export function setTargetSending(box: string, sending: TargetSending | undefined) {
  if (sending) sendings.set(box, sending)
  else sendings.delete(box)
  for (const tell of watchers) tell()
}
