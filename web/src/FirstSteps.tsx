// What a hub's owner does first, as Discord's welcome checklist: on a server with no channel,
// and at the start of a channel while no machine has connected yet. The steps that happen on a
// computer copy instructions for the person's AI agent there, never a command for them to type.

import { useEffect, useState, type ReactNode } from 'react'
import { api } from './api.ts'
import { Switch } from './Switch.tsx'
import { Icon, type IconName } from './icons.tsx'
import { sessionActions } from './Sheet.tsx'

const MACHINE = 'Connect the Kimaki agent on this computer to my Vocorum hub so its sessions post there. In the Vocorum folder, run vocorum kimaki setup with a short name for this computer, then check it with vocorum doctor and tell me what it says.'
const DISCORD = 'Move my Discord history into my Vocorum hub. In the Vocorum folder, follow docs/migrate-from-discord.md step by step. Ask me before each step that reads or changes my Discord, and check each step with vocorum doctor. Leave the copy of conversations to Discord off unless I turn it on.'

export function FirstSteps() {
  const [copied, setCopied] = useState<string | null>(null)
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopied(text)
    window.setTimeout(() => setCopied((c) => (c === text ? null : c)), 1500)
  }
  const steps: { icon: IconName; title: string; note: ReactNode; run: () => void; copies?: string }[] = [
    { icon: 'server', title: 'Connect a machine', note: 'Copy instructions for your AI agent', copies: MACHINE, run: () => copy(MACHINE) },
    { icon: 'download', title: 'Move from Discord', note: 'Copy instructions for your AI agent', copies: DISCORD, run: () => copy(DISCORD) },
    { icon: 'phone', title: 'Add a device', note: 'Your phone, tablet or another computer', run: () => sessionActions.settings?.('devices') },
    { icon: 'members', title: 'Invite people', note: 'They get their own account', run: () => sessionActions.settings?.('members') },
  ]
  // Off on a new hub. Shown only where the hub answers (one that predates the switch does not).
  const [copyOn, setCopyOn] = useState<boolean | null>(null)
  useEffect(() => void api.discordCopy().then((d) => setCopyOn(d.hub), () => setCopyOn(null)), [])
  const switchCopy = (on: boolean) => {
    setCopyOn(on)
    void api.setDiscordCopy('hub', on).then((d) => setCopyOn(d.hub), () => setCopyOn(!on))
  }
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
      {copyOn !== null && (
        <div className="welcome-step welcome-choice">
          <span className="welcome-icon">
            <Icon name="link" size={20} />
          </span>
          <span className="welcome-text">
            <b>Copy conversations to Discord</b>
            <span className="welcome-wrap">Off: your messages stay on your own machines. On: every message in a copied channel, pasted passwords included, is also stored by Discord.</span>
          </span>
          <Switch label="Copy conversations to Discord" checked={copyOn} onChange={switchCopy} />
        </div>
      )}
    </div>
  )
}
