// What a hub's owner does first, as Discord's welcome checklist: on a server with no channel,
// and at the start of a channel while no machine has connected yet. In a browser the app comes
// first (Native app first): Get the app opens Add a device, which has this computer's download and
// Open in app. For the hub's owner, the machines and Discord steps open Setup and health, which shows
// them and brings servers over with its own buttons; instructions for an AI agent are the second way,
// copied from the line under the steps, never a command for him to type.

import { useEffect, type ReactNode } from 'react'
import { useCopyMark } from './clipboard.tsx'
import { HubDiscordCopy } from './DiscordCopy.tsx'
import { native } from './native.ts'
import { goTo } from './layers.ts'
import { store, useStore } from './store.ts'
import { Icon, type IconName } from './icons.tsx'
import { sessionActions } from './Sheet.tsx'

const MACHINE = 'Connect the Kimaki agent on this computer to my Vocorum hub so its sessions post there. In the Vocorum folder, run vocorum kimaki setup with a short name for this computer, then check it with vocorum doctor and tell me what it says.'
const DISCORD = 'Move my Discord history into my Vocorum hub. In the Vocorum folder, follow docs/migrate-from-discord.md step by step. Ask me before each step that reads or changes my Discord, and check each step with vocorum doctor. Leave the copy of conversations to Discord off unless I turn it on.'

// Where to ask: Home #general, where the first machine's agent answers. In #general itself, "here",
// and what goes there. #general opens from the words once the hub says which channel it is.
export function AskInGeneral({ channelId }: { channelId?: string }) {
  const general = useStore((d) => d.state?.general_agent?.channel_id ?? null)
  if (channelId && channelId === general) return <p>Once a machine is connected, ask anything here. One-off tasks fit here; for lasting work, start a new project.</p>
  return (
    <p>
      Once a machine is connected, ask anything in{' '}
      {general ? <button className="link-button" onClick={() => goTo(`#/c/${general}`)}>#general</button> : '#general'}.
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
  const health = state?.hub_owner === true && state.features?.includes('setup-health') === true
  const steps: { icon: IconName; title: string; note: ReactNode; run: () => void; copies?: string }[] = [
    ...(native ? [] : [{ icon: 'monitor' as const, title: 'Get the Vocorum app', note: 'For this computer and your phone', run: () => sessionActions.settings?.('devices') }]),
    health
      ? { icon: 'server', title: 'Connect a machine', note: 'See which of your computers are connected', run: () => sessionActions.settings?.('health') }
      : { icon: 'server', title: 'Connect a machine', note: 'Copy instructions for your AI agent', copies: MACHINE, run: () => copy(MACHINE) },
    health
      ? { icon: 'download', title: 'Move from Discord', note: 'Bring your servers over', run: () => sessionActions.settings?.('health') }
      : { icon: 'download', title: 'Move from Discord', note: 'Copy instructions for your AI agent', copies: DISCORD, run: () => copy(DISCORD) },
    ...(native ? [{ icon: 'phone' as const, title: 'Add a device', note: 'Your phone, tablet or another computer', run: () => sessionActions.settings?.('devices') }] : []),
    { icon: 'invite', title: 'Invite people', note: 'They get their own account', run: () => sessionActions.settings?.('members') },
  ]
  return (
    <div className="welcome-steps">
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
          <button className="link-button" onClick={() => copy(MACHINE)}>{copied === MACHINE ? 'Copied' : 'connect a machine'}</button>
          {' · '}
          <button className="link-button" onClick={() => copy(DISCORD)}>{copied === DISCORD ? 'Copied' : 'move from Discord'}</button>
        </p>
      )}
      {state && <HubDiscordCopy state={state} welcome />}
    </div>
  )
}
