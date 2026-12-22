import type { HubState } from './api.ts'

// The origin scopes browser storage, but a proxy can hand the same origin
// to another hub. The configured bot survives restarts, unlike history clocks.
export const inputHub = (state: HubState) => `${state.bot.id}.${state.input_guild_id ?? state.guild?.id ?? ''}`
export const inputOwner = (state: HubState) => `${inputHub(state)}:${state.me.id}`
const active = 'input:active'
let bound: string | undefined
let retired = false
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (bound && event.key === active && event.newValue !== bound) retired = true
})

// Navigation remounts the old viewer's controls. Keep the document and its
// owner-scoped in-memory recovery buffers alive through that unmount.
let generation = 0
export const inputGeneration = () => generation
export function bindInput(state: HubState) {
  const owner = inputOwner(state)
  if (bound !== owner) {
    generation++
    bound = owner
    if (!retired) try { localStorage.setItem(active, owner) } catch { /* the hub still checks each write */ }
  }
  return true
}

export function currentInput() {
  if (!bound || retired) return false
  try {
    const owner = localStorage.getItem(active)
    if (owner && owner !== bound) retired = true
  } catch { /* session-only storage */ }
  return !retired
}

// A session-only viewer can still submit. Destructive storage cleanup also
// needs positive evidence that the durable owner is the current one.
export function storedInput() {
  try { return !!bound && !retired && localStorage.getItem(active) === bound }
  catch { return false }
}

export const draftOf = (id: string) => `draft:${bound}:${id}`
export const writer = () => bound
