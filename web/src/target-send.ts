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
