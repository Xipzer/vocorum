// Where he left each live site of the Workspace. A site off the screen is gone whole, and costs nothing; opened again it stands
// where it stood. Here is only its address, with its steps, and how large it stood. How far he had scrolled and what he had typed the site's own page
// keeps (the relay's script), in its own storage and sealed with this key: neither the app nor a page that is not the app reads
// it, and without the key, once the item is closed, nobody does. Kept as long as the app runs.

/** How large the Workspace stood around it: the sheet's stop on a phone, the panel's mode elsewhere. */
type Stood = { stop: number; mode: 'panel' | 'cover' | 'full' }
type Place = { key: Uint8Array; start: string; trail: string[]; at: number; top: number; stood?: Stood; /** Its pages say when they begin: one that has not said so has not come. */ tells?: true }

const places = new Map<string, Map<string, Place>>()

/** The place of an item, new when it has none or its agent now gives it another address (`start`). */
export function placeOf(thread: string, id: string, start: string): Place {
  const its = places.get(thread) ?? new Map<string, Place>()
  places.set(thread, its)
  const was = its.get(id)
  if (was?.start === start) return was
  const place = { key: crypto.getRandomValues(new Uint8Array(32)), start, trail: [], at: -1, top: -1 }
  its.set(id, place)
  return place
}

export const stoodAt = (thread: string, id: string) => places.get(thread)?.get(id)?.stood
export function standsAt(thread: string, id: string, stood: Stood) {
  const place = places.get(thread)?.get(id)
  if (place) place.stood = stood
}

/** A thread's items as they are now, none when it is gone: the places of the others are forgotten. */
export function onlyPlaces(thread: string, items: ReadonlyArray<{ id: string }>) {
  const its = places.get(thread)
  for (const id of its?.keys() ?? []) if (!items.some((i) => i.id === id)) its!.delete(id)
}

export const forgetPlaces = () => places.clear()
