// Discord's Create Thread (a message starts a thread named by you) and Forward
// (the message, and an optional note, sent to up to five channels or DMs).

import { useEffect, useRef, useState } from 'react'
import { api, type Channel, type Message } from './api.ts'
import { DestinationPicker } from './DestinationPicker.tsx'
import { Dialog } from './Dialog.tsx'
import { Icon, Tick } from './icons.tsx'
import { keepText } from './keep-text.ts'
import { keptAt, useKept } from './kept.ts'
import { hideSpoilers } from '../../src/spoiler-text.ts'
import type { MarkdownContext } from './markdown.tsx'
import { can, channelIcon, P } from './perms.ts'
import { SendButton } from './SendButton.tsx'
import { sessionActions } from './Sheet.tsx'
import { store } from './store.ts'
import { messageWords, plain } from './text.ts'
import { exclusive, nonceNow, once, sender, stands } from './outbox.ts'
import { threadsFrom } from './api.ts'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { Waits } from './WaitRing.tsx'
import { cutTo } from '../../src/signs.ts'

const MAX_TARGETS = 5

// The message being acted on, as one quoted line.
function Quote({ message, name, ctx }: { message: Message; name: string; ctx: MarkdownContext }) {
  const text = plain(messageWords(message), ctx.userName, ctx.channelName) || (message.attachments.length ? `${message.attachments.length} attachment${message.attachments.length > 1 ? 's' : ''}` : '')
  return (
    <div className="message-quote">
      <strong dir="auto">{name}</strong>
      <span dir="auto">{text}</span>
    </div>
  )
}

/** Where Create Thread is offered: a text or announcement channel, with the permission, on a message without one. */
export function canStartThread(message: Message, channel: Channel | undefined) {
  return Boolean(channel && (channel.type === 0 || channel.type === 5) && message.channel_id === channel.id && !(message as Message & { thread?: unknown }).thread && can(P.CREATE_PUBLIC_THREADS, channel.id))
}

export function CreateThreadDialog({ message, name, ctx, onClose }: { message: Message; name: string; ctx: MarkdownContext; onClose: () => void }) {
  // As Discord: the message's text names the thread until you change it.
  const { value: { title }, change, send, leave, waiting } = useKept(`thread:${message.id}`, () => ({ title: cutTo(plain(hideSpoilers(messageWords(message)).trim().split('\n')[0]!, ctx.userName, ctx.channelName).trim(), 100) }), threadsFrom(message.channel_id, message.id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Cancelled while the hub was still creating it: the thread exists, but nobody is taken there.
  const open = useRef(true)
  useEffect(() => () => void (open.current = false), [])
  const ready = title.trim().length > 0 && !busy
  const create = (close: () => void) => {
    if (!ready) return
    setBusy(true)
    setError(null)
    send(api.startThread(message.channel_id, message.id, title.trim()), 'The thread was not created.').then(
      (thread) => {
        store.apply('THREAD_CREATE', thread)
        if (!open.current) return
        close()
        sessionActions.openThread?.(thread.id)
      },
      (e: Error) => {
        setError(failureText(e, 'The thread was not created.'))
        setBusy(false)
      },
    )
  }
  return (
    <Dialog
      title="Create Thread"
      onClose={(away) => { leave(away); onClose() }}
      onSubmit={create}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button success" disabled={!ready}>
            <Waits on={busy} failed={!!error} says={waiting && 'Waiting for the hub'}>Create Thread</Waits>
          </button>
        </>
      )}
    >
      <Quote message={message} name={name} ctx={ctx} />
      <label className="field">
        <span className="field-label">Thread Name</span>
        <input dir="auto" value={title} enterKeyHint="done" maxLength={100} autoFocus placeholder="New Thread" onFocus={(e) => e.target.select()} onChange={(e) => change({ title: e.target.value })} />
      </label>
      <FormError>{error}</FormError>
    </Dialog>
  )
}

type ForwardPlan = { note: string; pending: { id: string; forward?: string; note?: string }[] }

export function ForwardDialog({ message, name, ctx, onClose }: { message: Message; name: string; ctx: MarkdownContext; onClose: () => void }) {
  const owner = sender()
  const key = `outbox:forward:${owner}:${message.channel_id}:${message.id}`
  const [plan, setPlan] = useState<ForwardPlan | null>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? 'null') as ForwardPlan | null } catch { return null }
  })
  const [picked, setPicked] = useState<string[]>(() => plan?.pending.map((p) => p.id) ?? [])
  // Closed before it went, it opens again with what he wrote. Where it goes he picks anew.
  const [left] = useState(() => keptAt<string>(`forward:${message.channel_id}:${message.id}`))
  const [note, setNote] = useState(plan?.note ?? left.get() ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const toggle = (id: string) => {
    if (busy) return
    if (picked.includes(id) && plan?.pending.some((step) => step.id === id)) {
      const pending = plan.pending.filter((step) => step.id !== id)
      const next = pending.length ? { ...plan, pending } : null
      try {
        if (localStorage.getItem(key) !== JSON.stringify(plan)) throw new Error()
        if (next) keepText(key, JSON.stringify(next))
        else localStorage.removeItem(key)
        setPlan(next)
      } catch { return setError('Could not update the saved forward. Reopen Forward to continue.') }
    }
    setPicked((p) => p.includes(id) ? p.filter((x) => x !== id) : p.length < MAX_TARGETS ? [...p, id] : p)
  }
  const send = async (close: () => void) => {
    if (!picked.length || busy) return
    setBusy(true)
    setError(null)
    let sent = 0
    try {
      await exclusive(key, async () => {
        // Persist every child id before posting the first. An unanswered step
        // keeps its id across reloads. Confirmed steps are removed individually.
        const check = () => {
          if (!owner || sender() !== owner) throw new Error('The signed-in account changed.')
        }
        check()
        if (localStorage.getItem(key) !== (plan ? JSON.stringify(plan) : null)) throw new Error('This forward changed in another window. Reopen Forward to continue.')
        const content = note.trim()
        const pending = picked.map((id) => {
          const previous = plan?.pending.find((p) => p.id === id)
          return { id, forward: previous ? previous.forward : nonceNow(), note: content ? (plan?.note === content ? previous?.note : undefined) ?? nonceNow() : undefined }
        })
        const save = () => {
          check()
          const next = pending.length ? { note: content, pending: pending.map((p) => ({ ...p })) } : null
          if (next) keepText(key, JSON.stringify(next))
          else localStorage.removeItem(key)
          setPlan(next)
        }
        save()
        while (pending.length) {
          const step = pending[0]!
          if (step.forward) {
            try {
              await api.forward(step.id, { channel_id: message.channel_id, message_id: message.id }, once(step.forward))
            } catch (e) {
              // No forward reached this destination. Keep the current dialog
              // editable but never preselect it again from a refused plan.
              if (stands(e)) { pending.shift(); save() }
              throw e
            }
            step.forward = undefined
            if (step.note) save()
          }
          if (step.note) await api.send(step.id, { content, ...once(step.note) })
          pending.shift()
          save()
          setPicked((p) => p.filter((x) => x !== step.id))
          sent++
        }
      })
      left.drop()
      close()
      store.notice(sent > 1 ? `Message forwarded to ${sent} places.` : 'Message forwarded.')
    } catch (e) {
      setError(failureText(e, 'The message was not forwarded.'))
      setBusy(false)
    }
  }
  return (
    <Dialog
      title="Forward To"
      sub="Select where you want to share this message."
      className="forward-dialog"
      onClose={onClose}
      onSubmit={(close) => void send(close)}
      footer={
        <>
          <input dir="auto" className="forward-note" enterKeyHint="send" readOnly={busy} value={note} placeholder="Add an optional message..." aria-label="Add an optional message" onChange={(e) => { setNote(e.target.value); left.set(e.target.value) }} />
          <SendButton disabled={!picked.length || busy} on={busy} failed={!!error} />
        </>
      }
    >
      <DestinationPicker picked={picked} disabled={busy} onPick={toggle} onGone={toggle} />
      <Quote message={message} name={name} ctx={ctx} />
      <FormError>{error}</FormError>
    </Dialog>
  )
}
