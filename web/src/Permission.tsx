// Kimaki's permission prompt (its words: permission-ask.ts; three buttons)
// as an approval card: what the agent wants to do in plain words, the exact command in
// a copyable block, Accept / Accept Always / Deny, and once decided, what was decided.

import { useState } from 'react'
import { useCopyMark } from './clipboard.tsx'
import type { Component } from './api.ts'
import { useUnanswered, type Interact } from './components.tsx'
import { Icon, type IconName } from './icons.tsx'
import { ANSWER_AFTER, Waits } from './WaitRing.tsx'
import { permissionButtons, type PermissionAsk } from './permission-ask.ts'
import { useGuest } from './guests/frames.ts'

// What the agent asks for, in plain words, by OpenCode's permission type (OpenCode 2 says `shell` for `bash` and `subagent` for `task`).
const ASKS: Record<string, { title: string; icon: IconName }> = {
  bash: { title: 'Run this command?', icon: 'key' },
  shell: { title: 'Run this command?', icon: 'key' },
  edit: { title: 'Change these files?', icon: 'pencil' },
  write: { title: 'Write these files?', icon: 'pencil' },
  read: { title: 'Read these files?', icon: 'file' },
  external_directory: { title: 'Work outside the project?', icon: 'warn' },
  webfetch: { title: 'Fetch from the web?', icon: 'external' },
  websearch: { title: 'Search the web?', icon: 'search' },
  task: { title: 'Start a helper agent?', icon: 'robot' },
  subagent: { title: 'Start a helper agent?', icon: 'robot' },
  doom_loop: { title: 'Keep going? It is repeating itself.', icon: 'warn' },
}

const OUTCOMES = {
  accepted: { text: 'Accepted', icon: 'check' as const, tone: 'ok' },
  always: { text: 'Accepted, and similar requests from now on', icon: 'check' as const, tone: 'ok' },
  rejected: { text: 'Denied', icon: 'close' as const, tone: 'off' },
  expired: { text: 'Expired, so it was denied', icon: 'close' as const, tone: 'off' },
  dismissed: { text: 'Dismissed when a new message was sent', icon: 'close' as const, tone: 'off' },
  over: { text: 'No longer pending', icon: 'close' as const, tone: 'off' },
}

export function PermissionCard({ ask, components, interact }: { ask: PermissionAsk; components?: Component[]; interact: Interact }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const unanswered = useUnanswered()
  const { copied, copy } = useCopyMark()
  const what = ASKS[ask.type] ?? { title: `Allow ${ask.type.replace(/_/g, ' ')}?`, icon: 'key' as const }
  // A guest reads what was asked and what came of it.
  const ids = useGuest() ? {} : permissionButtons(components)
  const press = (customId: string | undefined) => {
    if (!customId || busy) return
    setBusy(customId)
    void interact({ type: 'button', customId }).then((done) => setFailed(done === false), () => setFailed(true)).finally(() => setBusy(null))
  }
  // While it can be answered it is not decided, whatever its words say.
  const open = Boolean(ids.once || ids.always || ids.reject)
  const decided = !open && ask.outcome ? OUTCOMES[ask.outcome] : null
  const text = ask.patterns.join('\n')
  return (
    <div className={`approval${open ? ' open' : ''}${decided ? ` ${decided.tone}` : ''}`} data-edge={open ? 'waiting' : undefined}>
      <div className="approval-head">
        <Icon name={what.icon} size={16} />
        <b>{what.title}</b>
        {ask.from && <span className="approval-from">for {ask.from}</span>}
      </div>
      {ask.outside && <p className="approval-note">This is outside the project folder.</p>}
      {text && (
        <div className="approval-code">
          <code>{text}</code>
          <button
            className="icon-button"
            onClick={() => void copy(text)}
            aria-label={copied === text ? 'Copied' : 'Copy'}
            title={copied === text ? 'Copied' : 'Copy'}
          >
            <Icon name={copied === text ? 'check' : 'copy'} size={16} />
          </button>
        </div>
      )}
      {ask.above && !ask.above.missing && !ask.above.lost && <p className="approval-note">All of it is shown above.</p>}
      {ask.above?.lost && <p className="approval-note"><b>Part of the text above could not be sent.</b> If in doubt, deny it.</p>}
      {Boolean(ask.above?.missing) && <p className="approval-note"><b>The last {ask.above!.missing.toLocaleString('en')} of {ask.above!.of.toLocaleString('en')} characters are not shown.</b> The rest is above. If in doubt, deny it.</p>}
      {open && ask.cut && <p className="approval-note">Cut short: this is not all of it.</p>}
      {open ? (
        <div className="approval-actions">
          {ids.once && <button className="button success" disabled={unanswered || Boolean(busy)} onClick={() => press(ids.once)}>
            <Waits on={busy === ids.once} failed={failed} after={ANSWER_AFTER}>Accept</Waits>
          </button>}
          {ids.always && (
            <button className="button" disabled={unanswered || Boolean(busy)} onClick={() => press(ids.always)} title="Accept this and similar requests from now on">
              <Waits on={busy === ids.always} failed={failed} after={ANSWER_AFTER}>Always allow</Waits>
            </button>
          )}
          {ids.reject && <button className="button" disabled={unanswered || Boolean(busy)} onClick={() => press(ids.reject)}>
            <Waits on={busy === ids.reject} failed={failed} after={ANSWER_AFTER}>Deny</Waits>
          </button>}
        </div>
      ) : (
        decided && (
          <div className="approval-outcome">
            <Icon name={decided.icon} size={14} />
            {decided.text}
          </div>
        )
      )}
    </div>
  )
}
