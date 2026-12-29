// How a computer that is away is named, wherever it is named: asleep or off, or on with an agent that has stopped, where
// the hub can tell (its computer-state.ts), and offline where it cannot.

import type { MachineSummary } from './api.ts'
import { inSentence, sideBySide } from './direction.ts'
import { machineName, store, useStore } from './store.ts'
import { clock, dayMonth } from './time-format.ts'

type Of = Pick<MachineSummary, 'online' | 'away'> | undefined

const found = (machines: readonly MachineSummary[], machine: string) => machines.find((m) => m.name.toLowerCase() === machine.toLowerCase())

const STOPPED = 'Agent stopped', ASLEEP = 'Asleep or off'
/** By itself, beside the computer's name. */
export const awayState = (m: Of) => (m?.away?.why === 'asleep' ? ASLEEP : m?.away?.why === 'stopped' ? STOPPED : 'Offline')
const today = (t: number) => new Date(t).toDateString() === new Date().toDateString()
/** With when it was there last: the time, or on another day the day, so it stays on one line of a phone. */
export const awaySince = (m: Of) => `${awayState(m)}${m?.away?.since ? `, last seen ${today(m.away.since) ? clock(m.away.since) : dayMonth(m.away.since)}` : ''}`
/** What stands before the name and after it, in a sentence. */
export const awayAround = (m: Of): [before: string, after: string] =>
  m?.away?.why === 'asleep' ? ['', ' is asleep or off'] : m?.away?.why === 'stopped' ? ['The agent on ', ' has stopped'] : ['', ' is offline']

/** The same, of one by its name. */
export const howAway = (machine: string) => awayState(found(store.data.machines, machine))

const line = (m: Of, name: string) => awayAround(m).join(name)
/** Why nothing can be done on it now; nothing where it is there, or not known. */
export const awayNow = (machine: string) => { const m = found(store.data.machines, machine); return m && m.online === false ? awayState(m) : undefined }
/** "Desk is asleep or off", with no full stop. */
export const awayLine = (machine: string) => line(found(store.data.machines, machine), inSentence(machineName(machine)))
/** The same of several at once: why, only where it is the same of all. */
export const awayTogether = (away: readonly MachineSummary[], named: (machine: string) => string) => {
  const names = away.map((m) => named(m.name))
  return away.length === 1 ? line(away[0], names[0]!) : `${sideBySide(names)} are ${away.every((m) => awayState(m) === ASLEEP) ? 'asleep or off' : 'offline'}`
}

/** In an empty place that only they could fill: nobody was there to ask, which is not that there is none. */
export const noneWhileAway = (what: string, /** What is said of each (howAway). */ how: string[]) => {
  const one = how.length === 1, all = (why: string) => how.every((h) => h === why)
  return `No ${what} while ${all(STOPPED) ? (one ? 'its agent is stopped' : 'their agents are stopped') : `${one ? 'it is' : 'they are'} ${all(ASLEEP) ? 'asleep or off' : 'offline'}`}`
}
/** The same of computers that are there and do not tell it, as one with an older Kimaki. */
export const noneSaidYet = (what: string, computers = 1) => `No ${what} from ${computers === 1 ? 'this computer' : 'these computers'} yet`

const same = (a: Of, b: Of) => a?.online === b?.online && a?.away?.why === b?.away?.why && a?.away?.since === b?.away?.since
/** The computer as the hub lists it, for the words above. */
export const useComputer = (machine: string | null | undefined): Of => useStore((d) => (machine ? found(d.machines, machine) : undefined), same)
