// What the owner turned off himself is not offered again as something that is not on yet (extras.ts).

import { initHub, loadConfig, type HubPaths } from './config.ts'

export const notWanted = (paths: HubPaths) => new Set(loadConfig(paths)?.notWanted ?? [])

export function wants(paths: HubPaths, what: string, on: boolean) {
  const now = notWanted(paths)
  if (now.has(what) === !on) return
  if (on) now.delete(what)
  else now.add(what)
  initHub(paths, { notWanted: now.size ? [...now] : null })
}
