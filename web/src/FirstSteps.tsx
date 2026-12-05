// What a hub's owner does first, as Discord's welcome checklist: on a server with no channel,
// and at the start of a channel while no machine has connected yet. Commands copy on click.

import { useState, type ReactNode } from 'react'
import { Icon, type IconName } from './icons.tsx'
import { sessionActions } from './Sheet.tsx'

export function FirstSteps() {
  const [copied, setCopied] = useState<string | null>(null)
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopied(text)
    window.setTimeout(() => setCopied((c) => (c === text ? null : c)), 1500)
  }
  const steps: { icon: IconName; title: string; note: ReactNode; run: () => void; copies?: string }[] = [
    { icon: 'server', title: 'Connect a machine', note: <code>vocorum kimaki setup &lt;machine&gt;</code>, copies: 'vocorum kimaki setup ', run: () => copy('vocorum kimaki setup ') },
    { icon: 'download', title: 'Move from Discord', note: <code>vocorum discord import all</code>, copies: 'vocorum discord import all', run: () => copy('vocorum discord import all') },
    { icon: 'phone', title: 'Pair another device', note: 'Your phone or another computer', run: () => sessionActions.settings?.('devices') },
    { icon: 'members', title: 'Invite people', note: 'They get their own account', run: () => sessionActions.settings?.('members') },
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
    </div>
  )
}
