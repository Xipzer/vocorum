// The agent's /login, run from the page as if typed (Chat.tsx).

import { createContext, useContext, useEffect, useSyncExternalStore } from 'react'
import { liveFleet, onlineHome } from './home-machine.ts'
import { goTo } from './layers.ts'
import { can, P } from './perms.ts'
import { sessionActions } from './session-actions.ts'
import { machineOf, store, useStore } from './store.ts'

/** Absent where he may not run it. */
export const LoginContext = createContext<(() => void) | undefined>(undefined)

/** `/login` in a message: an agent names it where signing in is the next step, so there it is one press. */
export function LoginCode() {
  const login = useContext(LoginContext)
  return login ? <button type="button" className="code-login" onClick={login}><code>/login</code></button> : <code>/login</code>
}

// Asked for from another page (Usage, where a plan is missing or signed out): the channel is opened, and its chat runs it once it can.
let asked: string | null = null
const hears = new Set<() => void>()
const listen = (hear: () => void) => { hears.add(hear); return () => { hears.delete(hear) } }
const ask = (channel: string | null) => { asked = channel; for (const hear of hears) hear() }

const channelFor = (d: typeof store.data, machine?: string): string | null => {
  const home = onlineHome(d), takes = (id: string) => {
    const at = store.channel(id)
    return Boolean(at && can(P.ADMINISTRATOR, at) && store.commandsFor(id).some((c) => c.name === 'login'))
  }
  if (home && (!machine || machine === home.machine) && takes(home.channel_id)) return home.channel_id
  if (!machine || !liveFleet(d) || !d.machines.some((m) => m.name === machine && m.online)) return null
  return d.state?.channels.find((c) => c.type === 0 && machineOf(d.state, c) === machine && takes(c.id))?.id ?? null
}
// Its answer is a question in that chat: Machines, where he may have pressed, would lie over it.
const goes = (channel: string | null) => (channel ? () => {
  sessionActions.leaveFor?.(channel)
  goTo(`#/c/${channel}`, () => ask(channel))
} : undefined)

/** Opens a channel whose agent runs on that computer (Home's without one) and runs the agent's /login there; undefined where
 *  he may not, or the agent is away or has no such command. */
export const useSignInAt = (machine?: string) => goes(useStore((d) => channelFor(d, machine)))
/** The same outside a component, as things stand now. */
export const signInAt = (machine?: string) => goes(channelFor(store.data, machine))

/** In a chat: runs `login` when it was asked for here. He has gone on to another chat: it is forgotten. */
export function useAskedLogin(channelId: string, login: (() => void) | undefined) {
  const here = useSyncExternalStore(listen, () => asked === channelId)
  useEffect(() => {
    if (!here || !login) return
    ask(null)
    login()
  }, [here, login])
  useEffect(() => () => { if (asked === channelId) ask(null) }, [channelId])
}
