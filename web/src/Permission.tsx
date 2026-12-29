// Kimaki's permission prompt (its words: src/permission-ask.ts; three buttons)
// as an approval card: what the agent wants to do in plain words, the exact command in
// a copyable block, Accept / Always allow / Deny, and once decided, what was decided.

import { useLayoutEffect, useState } from 'react'
import { useCopyMark } from './clipboard.tsx'
import type { Component } from './api.ts'
import { useUnanswered, type Interact } from './components.tsx'
import { Icon, type IconName } from './icons.tsx'
import { numberText } from './time-format.ts'
import { answersLeft, strayAnswer } from './own-press.ts'
import { ANSWER_AFTER, Waits } from './WaitRing.tsx'
import { ALWAYS, CUT, OUTSIDE, permissionButtons, permissionTitle, type PermissionAsk } from '../../src/permission-ask.ts'
import { useGuest } from './guests/frames.ts'
import { inSentence } from './direction.ts'

const ICONS: Record<string, IconName> = {
  edit: 'pencil', write: 'pencil', read: 'file', external_directory: 'warn', webfetch: 'external', websearch: 'search', task: 'robot', subagent: 'robot', doom_loop: 'warn',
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
  // A guest reads what was asked and what came of it.
  const ids = useGuest() ? {} : permissionButtons(components)
  const press = (customId: string | undefined) => {
    if (!customId || busy) return
    setBusy(customId)
    void interact({ type: 'button', customId }).then((done) => setFailed(done === false), () => setFailed(true)).finally(() => setBusy(null))
  }
  useLayoutEffect(() => answersLeft, [ids.once, ids.reject])
  // While it can be answered it is not decided, whatever its words say.
  const open = Boolean(ids.once || ids.always || ids.reject)
  const decided = !open && ask.outcome ? OUTCOMES[ask.outcome] : null
  const text = ask.patterns.join('\n')
  return (
    <div className={`approval${open ? ' open' : ''}${decided ? ` ${decided.tone}` : ''}`} data-edge={open ? 'waiting' : undefined}>
      <div className="approval-head">
        <Icon name={ICONS[ask.type] ?? 'key'} size={16} />
        <b>{permissionTitle(ask.type)}</b>
        {ask.from && <span className="approval-from">for {inSentence(ask.from)}</span>}
      </div>
      {ask.outside && <p className="approval-note">{OUTSIDE}</p>}
      {text && (
        <div className="approval-code">
          <code>{text}</code>
          <button
            className="icon-button"
            onClick={() => void copy(text)}
            aria-label={copied === text ? 'Copied' : 'Copy'}
            title={copied === text ? 'Copied' : 'Copy'}
          >
            <Icon name={copied === text ? 'check' : 'copy'} />
          </button>
        </div>
      )}
      {ask.above && !ask.above.missing && !ask.above.lost && <p className="approval-note">All of it is shown above.</p>}
      {ask.above?.lost && <p className="approval-note"><b>Part of the text above could not be sent.</b> If in doubt, deny it.</p>}
      {Boolean(ask.above?.missing) && <p className="approval-note"><b>The last {numberText(ask.above!.missing)} of {numberText(ask.above!.of)} characters are not shown.</b> The rest is above. If in doubt, deny it.</p>}
      {open && ask.cut && <p className="approval-note">{CUT}</p>}
      {open ? (
        <div className="approval-actions">
          {ids.once && <button className="button success" disabled={unanswered || Boolean(busy)} onClick={(e) => !strayAnswer(e) && press(ids.once)}>
            <Waits on={busy === ids.once} failed={failed} after={ANSWER_AFTER}>Accept</Waits>
          </button>}
          {ids.always && (
            <button className="button" disabled={unanswered || Boolean(busy)} onClick={(e) => !strayAnswer(e) && press(ids.always)} title="Accept this and similar requests from now on">
              <Waits on={busy === ids.always} failed={failed} after={ANSWER_AFTER}>{ALWAYS}</Waits>
            </button>
          )}
          {ids.reject && <button className="button" disabled={unanswered || Boolean(busy)} onClick={(e) => !strayAnswer(e) && press(ids.reject)}>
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
