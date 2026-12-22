// The order of a person's servers in the rail, and the folders they put them in, as Discord's: one list of
// servers and folders, kept on the hub per person and changed by steps ("this beside that"), never by a whole
// list, so that two of their devices at once both keep what they did, and a step that came twice changes
// nothing the second time. Read by the hub (store.ts, client-api.ts) and by the page, which shows a step
// before the hub has it: no imports.

export type ServerFolder = { id: string; name: string | null; color: number | null; servers: string[] }
export type ServerItem = string | ServerFolder
export type ServerOrder = { revision: number; items: ServerItem[] }

export type ServerStep =
  /** A server or a folder, beside another. `in`: the folder he saw that place in, null outside every folder. */
  | { move: string; side: 'before' | 'after'; of: string; in: string | null }
  /** A server into a folder, as its last. */
  | { move: string; into: string }
  /** A new folder where `with` stands, holding it and `group`. Its id is made by who asks. */
  | { group: string; with: string; folder: string }
  | { folder: string; name?: string | null; color?: number | null }

export const FOLDER_NAME = 32
const SERVER = /^[1-9]\d{0,19}$/, FOLDER = /^f[0-9a-z]{8,24}$/
export const isFolder = (item: ServerItem): item is ServerFolder => typeof item !== 'string'
const keyOf = (item: ServerItem) => (isFolder(item) ? item.id : item)
export const serversOf = (items: readonly ServerItem[]) => items.flatMap((item) => (isFolder(item) ? item.servers : [item]))

/** A step as it came over the wire, or null: nothing else gets in. */
export function readStep(body: Record<string, unknown>): ServerStep | null {
  const server = (v: unknown): v is string => typeof v === 'string' && SERVER.test(v)
  const folder = (v: unknown): v is string => typeof v === 'string' && FOLDER.test(v)
  const { move, side, of, into, group, with: other, folder: id, name, color } = body, inside = body['in']
  if (group !== undefined) return server(group) && server(other) && group !== other && folder(id) ? { group, with: other, folder: id } : null
  if (into !== undefined) return server(move) && folder(into) ? { move, into } : null
  if (move !== undefined) {
    if (!(server(move) || folder(move)) || !(server(of) || folder(of)) || move === of || (side !== 'before' && side !== 'after')) return null
    if (inside !== null && !(folder(inside) && server(move) && server(of))) return null
    return { move, side, of, in: inside }
  }
  if (!folder(id) || (name === undefined && color === undefined)) return null
  if (name !== undefined && name !== null && typeof name !== 'string') return null
  if (color !== undefined && color !== null && !(Number.isInteger(color) && (color as number) >= 0 && (color as number) <= 0xffffff)) return null
  const words = typeof name === 'string' ? [...name.trim()].slice(0, FOLDER_NAME).join('') || null : name
  return { folder: id, ...(words !== undefined && { name: words }), ...(color !== undefined && { color: color as number | null }) }
}

/** The kept list with every server he is in: one it does not know yet comes first, as a server just joined on
 *  Discord. With nothing kept that is the hub's own order. */
export function withServers(items: readonly ServerItem[], servers: readonly string[]): ServerItem[] {
  const known = new Set(serversOf(items))
  return [...servers.filter((id) => !known.has(id)), ...items]
}

/** What of it stands in the rail: no server he is not in, and no folder with nothing to show. */
export function shownOrder(items: readonly ServerItem[], servers: readonly string[]): ServerItem[] {
  const here = new Set(servers)
  return withServers(items, servers).flatMap((item): ServerItem[] => {
    if (!isFolder(item)) return here.has(item) ? [item] : []
    const inside = item.servers.filter((id) => here.has(id))
    return inside.length ? [inside.length === item.servers.length ? item : { ...item, servers: inside }] : []
  })
}

/** Takes servers out for good (a server gone, or left). A folder goes with its last server, as Discord's. */
export function without(items: readonly ServerItem[], gone: (id: string) => boolean): ServerItem[] {
  return items.flatMap((item): ServerItem[] => {
    if (!isFolder(item)) return gone(item) ? [] : [item]
    const servers = item.servers.filter((id) => !gone(id))
    return servers.length === item.servers.length ? [item] : servers.length ? [{ ...item, servers }] : []
  })
}

/** The list after a step. The very same list where it changes nothing, or names what is no longer there. */
export function afterStep(items: readonly ServerItem[], step: ServerStep): readonly ServerItem[] {
  const folderOf = (id: string) => items.find((item): item is ServerFolder => isFolder(item) && item.servers.includes(id))
  const has = (key: string) => items.some((item) => keyOf(item) === key) || Boolean(folderOf(key))
  const same = (next: ServerItem[]) => (JSON.stringify(next) === JSON.stringify(items) ? items : next)
  if ('group' in step) {
    if (!has(step.group) || !has(step.with)) return items
    // Made already (the step came twice), or `with` was put in a folder meanwhile: it joins it there.
    const there = items.some((item) => keyOf(item) === step.folder) ? step.folder : folderOf(step.with)?.id
    if (there) return afterStep(items, { move: step.group, into: there })
    const folder: ServerFolder = { id: step.folder, name: null, color: null, servers: [step.with, step.group] }
    return without(items, (id) => id === step.group).map((item) => (item === step.with ? folder : item))
  }
  if (!('move' in step)) {
    return same(items.map((item) => (isFolder(item) && item.id === step.folder
      ? { ...item, ...(step.name !== undefined && { name: step.name }), ...(step.color !== undefined && { color: step.color }) } : item)))
  }
  const { move } = step
  if (!has(move)) return items
  const moving = items.find((item) => keyOf(item) === move) ?? move
  const rest = isFolder(moving) ? items.filter((item) => item !== moving) : without(items, (id) => id === move)
  const last = (into: string) => {
    if (isFolder(moving) || folderOf(move)?.id === into || !items.some((item) => keyOf(item) === into)) return items
    // Its last server came out and goes back in: the folder is the one it was.
    return same(rest.map((item) => (isFolder(item) && item.id === into ? { ...item, servers: [...item.servers, move] } : item)))
  }
  if ('into' in step) return last(step.into)
  if (!has(step.of)) return items
  const home = folderOf(step.of)
  if (step.in !== null && !isFolder(moving)) {
    // The place he saw it dropped at, or what is left of it: the same folder, or beside the server it went by.
    if (home?.id !== step.in && items.some((item) => keyOf(item) === step.in)) return last(step.in)
    if (home) {
      return same(rest.map((item) => {
        if (!isFolder(item) || item.id !== home.id) return item
        const servers = [...item.servers]
        servers.splice(servers.indexOf(step.of) + Number(step.side === 'after'), 0, move)
        return { ...item, servers }
      }))
    }
  }
  // Outside every folder: beside the server, or beside the folder it is in by now.
  const at = rest.findIndex((item) => keyOf(item) === step.of || (isFolder(item) && item.servers.includes(step.of)))
  // The last server of a folder, put beside that folder: it stands where the folder stood.
  if (at < 0) return isFolder(moving) ? items : items.map((item) => (keyOf(item) === step.of ? move : item))
  const next = [...rest]
  next.splice(at + Number(step.side === 'after'), 0, moving)
  return same(next)
}

/** What is stored, whoever wrote it: anything else in it is left out. */
export function readItems(text: string): ServerItem[] {
  let kept: unknown
  try { kept = JSON.parse(text) } catch { return [] }
  if (!Array.isArray(kept)) return []
  const seen = new Set<string>()
  const once = (id: unknown): id is string => typeof id === 'string' && SERVER.test(id) && !seen.has(id) && Boolean(seen.add(id))
  return kept.flatMap((item): ServerItem[] => {
    if (once(item)) return [item]
    if (!item || typeof item !== 'object') return []
    const { id, name, color, servers } = item as Record<string, unknown>
    const inside = Array.isArray(servers) ? servers.filter(once) : []
    if (typeof id !== 'string' || !FOLDER.test(id) || seen.has(id) || !inside.length) return []
    seen.add(id)
    return [{ id, name: typeof name === 'string' ? name : null, color: typeof color === 'number' ? color : null, servers: inside }]
  })
}
