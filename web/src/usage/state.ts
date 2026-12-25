// Whether usage counting is on, as the hub says: asked once the app knows this device is the
// hub owner's, and followed when the switch is flipped on any of the owner's devices. Until the hub
// answers, the watcher holds what it counts (the page the app opened on); a yes posts it and
// a no drops it. Nobody else's app asks the hub anything, or watches anything.

import { useSyncExternalStore } from 'react'
import { call } from '../api.ts'
import { goTo } from '../layers.ts'
import { store } from '../store.ts'
import type { UsageState } from '../../../src/usage/allow.ts'
import { start, stop } from './observer.ts'

let state: UsageState | null = null
const listeners = new Set<() => void>()

const refused = () => set(state && { ...state, on: false })

function set(next: UsageState | null) {
  state = next
  if (next?.on) start(refused)
  else stop()
  for (const listener of listeners) listener()
}

const isOwner = () => store.data.state?.hub_owner === true
let owner = false
let asking = false

function ask() {
  if (asking) return
  asking = true
  call<UsageState>('/client/x/usage/state')
    .then((next) => owner && set(next))
    // The hub said no (an older hub, or no longer the owner): stop. Out of reach: keep holding, and ask again on reconnect.
    .catch((e: { status?: number }) => void (e.status && set(null)))
    .finally(() => (asking = false))
}

// One comparison per store change; the hub is asked only when the answer flips.
function follow() {
  const now = isOwner()
  if (now === owner) return
  owner = now
  if (!now) return set(null)
  start(refused, true)
  ask()
}

export function installUsage() {
  store.subscribe(follow)
  store.onEvent((type, data) => {
    if (!owner) return
    if (type === 'USAGE_STATE') set(data as UsageState)
    if (type === 'RESYNC') ask()
  })
  follow()
}

export function useUsageState(): UsageState | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}

export async function setCounting(on: boolean) {
  set(await call<UsageState>('/client/x/usage/state', { method: 'PUT', json: { on } }))
}

export function refresh() {
  if (owner) ask()
}

// The view the page is asked to open on from elsewhere (Settings, "See the timeline"), also while it stands open.
let wanted: 'timeline' | undefined
const wants = new Set<() => void>()
export const takeUsageView = () => { const view = wanted; wanted = undefined; return view }
export const onUsageView = (hear: () => void) => (wants.add(hear), () => void wants.delete(hear))
export function openTimeline() {
  wanted = 'timeline'
  goTo('#/x/usage')
  for (const hear of wants) hear()
}
