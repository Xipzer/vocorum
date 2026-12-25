// A message he sends has a row of its own until the hub has it, under another id than the hub's. Both are one row: drawn
// anew, it stopped what he played in it and shut what he had open.
const first = new Map<string, string>()
const MOST = 500

/** The hub's message `id` takes the place of the row `local`. */
export function takesPlace(local: string, id: string) {
  first.set(id, first.get(local) ?? local)
  for (const old of first.keys()) { if (first.size <= MOST) break; first.delete(old) }
}
/** What a message's row is known by for as long as it is drawn. */
export const rowKey = (id: string) => first.get(id) ?? id
