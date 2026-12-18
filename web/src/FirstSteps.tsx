// What a hub's owner does first, as Discord's welcome checklist: on a server with no channel,
// and at the start of a channel while no machine has connected yet. The steps that happen on a
// computer copy instructions for the person's AI agent there, never a command for them to type.

import type { ReactNode } from 'react'
import { useCopyMark } from './clipboard.tsx'
import { HubDiscordCopy } from './DiscordCopy.tsx'
import { useStore } from './store.ts'
import { Icon, type IconName } from './icons.tsx'
import { sessionActions } from './Sheet.tsx'

const MACHINE = 'Connect the Kimaki agent on this computer to my Vocorum hub so its sessions post there. In the Vocorum folder, run vocorum kimaki setup with a short name for this computer, then check it with vocorum doctor and tell me what it says.'
const DISCORD = 'Move my Discord history into my Vocorum hub. In the Vocorum folder, follow docs/migrate-from-discord.md step by step. Ask me before each step that reads or changes my Discord, and check each step with vocorum doctor. Leave the copy of conversations to Discord off unless I turn it on.'

export function FirstSteps() {
  const { copied, copy } = useCopyMark()
  const state = useStore(d => d.state)
  const steps: { icon: IconName; title: string; note: ReactNode; run: () => void; copies?: string }[] = [
    { icon: 'server', title: 'Connect a machine', note: 'Copy instructions for your AI agent', copies: MACHINE, run: () => copy(MACHINE) },
    { icon: 'download', title: 'Move from Discord', note: 'Copy instructions for your AI agent', copies: DISCORD, run: () => copy(DISCORD) },
    { icon: 'phone', title: 'Add a device', note: 'Your phone, tablet or another computer', run: () => sessionActions.settings?.('devices') },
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
      {state && <HubDiscordCopy state={state} welcome />}
    </div>
  )
}
