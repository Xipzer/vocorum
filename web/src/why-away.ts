// Why the hub does not answer, as far as this device can tell, for the one line that says it (App.tsx OfflineNotice) and for
// the card of a start that has nothing to show without it (HubUnreachable.tsx). Three
// things a person does three different things about looked the same: this device has no network, or no way into the tailnet;
// the hub's computer is on and Vocorum does not run there; or that computer sleeps, which is every evening for a hub on a
// laptop and no fault at all.
//
// A computer that is on refuses at once; one that sleeps says nothing. A browser learns only how long it took, and a name it
// cannot find fails as fast, so there a fast no is not taken for "stopped", unless the hub's computer itself says it (api.ts
// computerAnswers) or he sits at that one (ownPort). The app hears which it was and says it on its own answer in the hub's
// place: x-vocorum-why, `refused`, `silent`, `off-tailnet`, or `offline` for no network at all; a word not known here counts as
// none. That it sleeps is said only of a computer that does (the hub's hub-computer.ts): of one that always runs, no answer is
// as likely this device's own weak line. And only that it seems so: a browser whose Tailscale is off hears the same silence.

import { useSyncExternalStore } from 'react'
import { onAnswered, onMissed } from './api.ts'
import { hubOrigin, native, ownComputer } from './native.ts'
import { store } from './store.ts'

// `unsure`: it looks like one of them, and not for long enough to say so. Nothing is called a fault yet.
export type WhyAway = 'offline' | 'no-tailnet' | 'stopped' | 'asleep' | 'unsure'

// So much silence is a computer that sleeps, not a line that is slow for a moment.
const SILENT_MS = 12_000
// A hub that starts again, by itself or for its update, refuses for some seconds too.
const REFUSED_MS = 8000
// A question that stood this long met silence, and one at once was a no. Several share a line, and end with it: a quick end
// so soon after a silent one is no word of its own.
const STOOD_MS = 1500, SHARED_MS = 5000

const SAYS = ['refused', 'silent', 'off-tailnet', 'offline']

let why: WhyAway | null = null, silentSince = 0, refusedSince = 0, stood = -Infinity, noTailnet = false, asked = false, lost = 0
// The app's last word since the network changed.
let told: string | null = null
let timer: number | undefined
const listeners = new Set<() => void>()

/** The hub's address is one that leads to the very computer that asks for it. */
const ownAddress = () => {
  const origin = hubOrigin()
  return !!origin && ownComputer(new URL(origin).hostname)
}
/** The page is open on the hub's own computer, in a browser or in the app: no network lies between them, and it does not sleep
 *  while he looks at it. Mostly the hub is opened by its name there too, so the hub says it. */
export const atHub = () => store.data.state?.device?.here === true || ownAddress()
/** A browser at the hub's own port. Nothing else can be there, and no name has to be found: it hears as much as the app does. */
const ownPort = () => !native && store.data.state?.device?.here === true && ownAddress()
/** Whether a missing network is why the hub does not answer. `said`: the app's word for why, which knows that better than the browser. */
export const noNetwork = (said?: string | null) => (said ? said === 'offline' : navigator.onLine === false) && !atHub()

// (Nothing of it yet: a start.)
const gone = () => { const { state, online, eventsClosed, keptAt } = store.data; return !online && (!state || Boolean(eventsClosed) || keptAt !== undefined) }
const seen = (now: number): WhyAway | null => {
  if (!gone()) return null
  if (noNetwork(told)) return 'offline'
  if (noTailnet) return 'no-tailnet'
  if (refusedSince) return now - refusedSince >= REFUSED_MS ? 'stopped' : 'unsure'
  if (atHub() || store.data.state?.hub_computer?.sleeps !== true) return null
  if (silentSince) return now - silentSince >= SILENT_MS ? 'asleep' : 'unsure'
  return asked ? null : 'unsure'
}
const look = () => {
  const now = performance.now(), next = seen(now)
  window.clearTimeout(timer)
  // The questions come seldom once it lasts: it is said when it is time, not at the next of them.
  if (next === 'unsure' && (refusedSince || silentSince)) timer = window.setTimeout(look, (refusedSince ? refusedSince + REFUSED_MS : silentSince + SILENT_MS) - now + 1)
  if (next === why) return
  why = next
  for (const tell of [...listeners]) tell()
}

/** How a question to the hub ended without its answer: a small one (line-back.ts), or a start's own (App.tsx). */
export function unanswered(word: string | null, took: number, broke = false) {
  const now = performance.now(), said = word && SAYS.includes(word) ? word : !ownPort() ? null : broke ? 'refused' : 'silent'
  asked = true
  if (said) told = said
  noTailnet = said === 'off-tailnet'
  if (said === 'refused') refusedSince ||= now
  else if (said) refusedSince = 0
  if (said === 'silent' || (said === null && took >= STOOD_MS)) {
    stood = now
    silentSince ||= now - took
  } else if (said !== null || now - stood > SHARED_MS) silentSince = 0
  look()
}

/** When the hub was here last, in milliseconds; for a page that opened without it, when that told it what is shown. */
export const lastSeen = () => store.data.keptAt ?? (lost || Date.now())

const anew = () => { silentSince = refusedSince = 0; stood = -Infinity; told = null; noTailnet = asked = false }
if (typeof document !== 'undefined') {
  let here = false
  onMissed(unanswered)
  // A start it has answered: he signs in, or what he has there is on its way.
  onAnswered(() => { if (!store.data.state) (anew(), look()) })
  store.subscribe(() => {
    const online = store.data.online
    if (here && !online) lost = Date.now()
    here = online
    if (!gone()) anew()
    look()
  })
  window.addEventListener('vocorum:network', (e) => {
    anew()
    const path = (e as CustomEvent<{ path?: string } | null>).detail?.path
    told = path?.startsWith('down') ? 'offline' : path || null
    look()
  })
  for (const sign of ['online', 'offline']) window.addEventListener(sign, () => { anew(); look() })
  // He was away, and nothing was asked meanwhile. What was said last stands until it is known anew: a computer that slept
  // when he left is not doubted each time he looks.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || why === 'asleep' || why === 'stopped') return
    const was = told
    anew()
    told = was
    look()
  })
}

const heard = (tell: () => void) => {
  listeners.add(tell)
  return () => void listeners.delete(tell)
}
/** Whether it is one that ends when somebody wakes that computer: the hub is looked for less often (line-back.ts). */
export const seemsAsleep = () => why === 'asleep'
export const useWhyAway = () => useSyncExternalStore(heard, () => why)

/** It in words, without their full stop: the card has them as its title. */
export const whySaid = (why: 'offline' | 'no-tailnet' | 'stopped', computer: string) =>
  why === 'offline' ? 'No internet' : why === 'no-tailnet' ? 'Tailscale is off on this device' : `Vocorum stopped on ${computer.replace(/^./, (c) => c.toLowerCase())}`

/** "Your Mac"; to who does not run the hub, "The hub’s Mac"; on that computer itself, "This computer". */
export const hubComputer = (d: typeof store.data) => {
  if (atHub()) return 'This computer'
  const kind = d.state?.hub_computer?.kind ?? 'computer'
  return d.state?.hub_owner === true ? `Your ${kind}` : `The hub’s ${kind}`
}
