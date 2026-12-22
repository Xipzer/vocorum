// What a hub's owner does first, as Discord's welcome checklist: on a server with no channel,
// and at the start of a channel while no machine has connected yet. In a browser the app comes
// first (Native app first): Get the app opens Add a device, which has this computer's download and
// Open in app. For the hub's owner, the machines and Discord steps open Setup and health, which shows
// them and brings servers over with its own buttons; instructions for an AI agent are the second way,
// copied from the line under the steps, never a command for him to type.

import { useEffect, type ReactNode } from 'react'
import { useCopyMark } from './clipboard.tsx'
import { connectOffered, noAgentYet, useConnectComputer } from './ConnectComputer.tsx'
import { HubDiscordCopy } from './DiscordCopy.tsx'
import { onlineHome } from './home-machine.ts'
import { native } from './native.ts'
import { goTo } from './layers.ts'
import { store, useStore } from './store.ts'
import { Icon, type IconName } from './icons.tsx'
import { sessionActions } from './Sheet.tsx'

const MACHINE = 'On the computer running my Vocorum hub, check whether Kimaki is installed and already set up. If it is missing, offline or still starting, explain what to do next. Ask me before installing anything, registering a machine or changing a service. Only for a new machine, after I confirm its name, use vocorum kimaki setup in the Vocorum folder. Check the connection and the Home #general assignment before reporting success.'
const DISCORD = 'Move my Discord history into my Vocorum hub. In the Vocorum folder, follow docs/migrate-from-discord.md step by step. Ask me before each step that reads or changes my Discord, and check each step with vocorum doctor. Leave the copy of conversations to Discord off unless I turn it on.'

// An empty server can still have a working Home in another server.
export function AskInGeneral() {
  const general = useStore(d => onlineHome(d)?.channel_id)
  // Where the first step is Connect an agent, that says it.
  const offered = useStore((d) => connectOffered(d) && noAgentYet(d))
  if (!general) return offered ? null : <p>Once Home is set up, ask your agent in #general.</p>
  return (
    <p>
      Ask your agent in <button className="link-button" onClick={() => goTo(`#/c/${general}`)}>#general</button>.
    </p>
  )
}

export function FirstSteps() {
  const { copied, copy } = useCopyMark()
  const state = useStore(d => d.state)
  // The live machine list doesn't carry the assignment of Home #general.
  // Read it once when the first machine appears on an open welcome screen.
  const joined = useStore(d => d.state?.hub_owner === true && !d.state.machines.length && d.machines.some(m => m.online))
  useEffect(() => {
    if (joined) void store.loadState().catch(() => {})
  }, [joined])
  const owner = state?.hub_owner === true
  const health = owner && state.features?.includes('setup-health') === true
  // An empty server of a hub that has an agent needs no other.
  const none = useStore(noAgentYet)
  const computer = useConnectComputer()
  const connect = none ? computer : null
  // Nothing answers before this is done, so it is first where the app can do it.
  const machine = health
    ? { icon: 'server' as const, title: 'Machine setup', note: 'Check status and see what you need', run: () => sessionActions.settings?.('health') }
    : { icon: 'server' as const, title: 'Copy setup instructions', note: 'For an agent on the hub computer. Requires Kimaki.', copies: MACHINE, run: () => copy(MACHINE) }
  const steps: { icon: IconName; title: string; note: ReactNode; run: () => void; copies?: string }[] = [
    ...(native ? [] : [{ icon: 'monitor' as const, title: 'Get the Vocorum app', note: 'For this computer and your phone', run: () => sessionActions.settings?.('devices') }]),
    ...(owner && !connect ? [machine] : []),
    health
      ? { icon: 'download', title: 'Move from Discord', note: 'Bring your servers over', run: () => sessionActions.settings?.('health') }
      : { icon: 'download', title: 'Move from Discord', note: 'Copy instructions for your AI agent', copies: DISCORD, run: () => copy(DISCORD) },
    ...(native ? [{ icon: 'phone' as const, title: 'Add a device', note: 'Sign in to this hub on another device', run: () => sessionActions.settings?.('devices') }] : []),
    { icon: 'invite', title: 'Invite people', note: 'They get their own account', run: () => sessionActions.settings?.('members') },
  ]
  return (
    <div className="welcome-steps">
      {connect && (
        <div className="welcome-step welcome-connect">
          <span className="welcome-icon">
            <Icon name="server" size={20} />
          </span>
          <button className="welcome-text" onClick={machine.run}>
            <b>Connect an agent</b>
            <span role="status">{connect.line}</span>
            {connect.bar}
          </button>
          {connect.button}
          <Icon name="chevron" size={16} />
          {connect.question}
        </div>
      )}
      {steps.map((s) => (
        <button key={s.title} className="welcome-step" onClick={s.run}>
          <span className="welcome-icon">
            <Icon name={s.icon} size={20} />
          </span>
          <span className="welcome-text">
            <b>{s.title}</b>
            <span>{s.copies && copied === s.copies ? 'Copied' : s.note}</span>
          </span>
          <Icon name={s.copies ? 'copy' : 'chevron'} size={16} />
        </button>
      ))}
      {health && (
        <p className="welcome-agent">
          Using an AI agent? Copy its instructions:{' '}
          <button className="link-button" onClick={() => copy(MACHINE)}>{copied === MACHINE ? 'Copied' : 'machine setup'}</button>
          {' · '}
          <button className="link-button" onClick={() => copy(DISCORD)}>{copied === DISCORD ? 'Copied' : 'move from Discord'}</button>
        </p>
      )}
      {state && <HubDiscordCopy state={state} welcome />}
    </div>
  )
}
