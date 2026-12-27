import type { HubState } from './api.ts'

// The origin scopes browser storage, but a proxy can hand the same origin
// to another hub. The configured bot survives restarts, unlike history clocks.
// It is still that hub when another server became its home (his came from Discord): this device goes on under the name it began
// with, or what he wrote there before would be nobody's.
export function inputHub(state: HubState) {
  const hub = `${state.bot.id}.`
  let known = bound
  if (!known?.startsWith(hub)) try { known = localStorage.getItem(active) ?? undefined } catch { /* session-only storage */ }
  return known?.startsWith(hub) ? known.slice(0, known.indexOf(':')) : hub + (state.input_guild_id ?? state.guild?.id ?? '')
}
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

/** The hub refused what this page sent. One of before asks for the name with its home of now, which the page has once it is read anew. */
export function refusedInput() {
  try { if (bound && localStorage.getItem(active) === bound) localStorage.removeItem(active) } catch { /* session-only storage */ }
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
