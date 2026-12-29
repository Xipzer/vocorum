// Discord's Create Channel and Create Category dialogs, over the chat: opened from the server menu.
// A new channel opens once it exists, as on Discord.

import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { useKept } from './kept.ts'
import { P } from './perms.ts'
import { Item, Radios } from './SettingsKit.tsx'
import { Switch } from './Switch.tsx'
import { registrationOf, store, useStore } from './store.ts'
import { goTo } from './layers.ts'
import type { Channel } from './api.ts'
import { newChannelsIn } from './api.ts'
import { ChannelAgent, STEPS } from './ChannelAgent.tsx'
import { notMade, shares, taken, useChannelAgent, type AgentPlan } from './channel-agent.ts'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { Waits } from './WaitRing.tsx'
import { inSentence } from './direction.ts'
import { AS_TYPED, NAME } from './keyboard-asks.ts'

/** What a create dialog is opened for. `copy`: Discord's Duplicate Channel, a new channel with the
 *  name, type, topic and permissions of this one (never its threads, messages or project folder). */
export type Creating = { guildId: string; category: boolean; parent?: Channel; copy?: Channel; /** Opened for a new project on this computer. */ machine?: string }

// Discord's words for each type, each with the sign its row will carry.
const TYPES = [
  { id: '0', label: 'Text', icon: 'hash', note: 'Send messages, images, GIFs, emoji, opinions, and puns' },
  { id: '2', label: 'Voice', icon: 'speaker', note: 'Hang out together with voice, video, and screen share' },
  { id: '15', label: 'Forum', icon: 'forum', note: 'Create a space for organized discussions' },
  { id: '5', label: 'Announcement', icon: 'megaphone', note: 'Important updates for people in and out of the server' },
] as const
type TypeId = (typeof TYPES)[number]['id']

export function CreateChannelDialog({ guildId, category = false, parent: given, categories, copy, machine, onClose }: { /** Server settings: which of them it goes in is chosen here, and he stays there. */ categories?: Channel[]; guildId: string; category?: boolean; /** The category the new channel goes in: its "+" opened this. */ parent?: { id: string; name?: string | null }; copy?: Channel; machine?: string; onClose: () => void }) {
  const { value: { name, type, secret, plan: planned, whose, into }, change, send, leave, waiting } = useKept(`${category ? 'category' : 'channel'}:${guildId}:${given?.id ?? ''}:${copy?.id ?? ''}${machine ? `:${machine}` : ''}`, () => ({
    name: copy?.name ?? '', type: TYPES.find((t) => Number(t.id) === copy?.type)?.id ?? ('0' as TypeId), secret: false, plan: null as AgentPlan, whose: undefined as string | undefined, into: '',
  }), newChannelsIn(guildId))
  // The folder he picked is on that computer, not on another one that has its name by now.
  const now = useStore(() => registrationOf(planned?.machine))
  const plan = whose && now && whose !== now ? null : planned
  // Its category can be deleted meanwhile: then it is made outside of any, where the others of it went.
  const under = useStore((d) => given && (!d.state || d.state.channels.some((c) => c.id === given.id)) ? given : undefined)
  const parent = under ?? categories?.find((c) => c.id === into)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Cancelled while the hub was still creating it: it exists, but nobody is taken there.
  const open = useRef(true)
  useEffect(() => () => void (open.current = false), [])
  const what = category ? 'Category' : 'Channel'
  const me = useStore((d) => d.state?.me.id ?? '')
  // Private: @everyone can't view it, you can; roles and members are added in its Permissions.
  const permission_overwrites = copy ? copy.permission_overwrites : secret ? [{ id: guildId, type: 0 as const, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: me, type: 1 as const, allow: String(P.VIEW_CHANNEL), deny: '0' }] : undefined
  const agent = useChannelAgent({ on: !category && type === '0', guildId, parent, copy, name, overwrites: permission_overwrites?.length ? permission_overwrites : undefined, plan, wanted: machine })
  // How many of its steps are done, while it is made with its agent.
  const [done, setDone] = useState<number | null>(null)
  const ready = name.trim().length > 0 && !busy && agent.ready
  const create = (close: () => void) => {
    if (!ready) return
    setBusy(true)
    setError(null)
    void make(close)
  }
  const make = async (close: () => void) => {
    const { machine: works, folder, target } = agent
    let look = agent.look
    if (works && folder && target) {
      if (!look) {
        // Pressed before the hub had looked at the folder. What there is to know of it is read first.
        const said = await agent.ask()
        look = said && 'look' in said ? said.look : undefined
        if (!open.current) return
        if (!look || taken(folder, look) || shares(folder, look, guildId, agent.hidden)) return setBusy(false)
      }
      setDone(0)
    }
    let attempt = ''
    const off = store.onEvent((t, d) => { if (t === 'CHANNEL_AGENT' && d.attempt === attempt) setDone(STEPS.length - 1) })
    const ids = (list: Array<{ channel_id: string }>) => list.map((c) => c.channel_id)
    const given = works && folder && target && look ? { agent: { ...target, folder, seen: { people: look.people, readers: look.readers, channels: ids(look.channels), holds: ids(look.holds), copied: look.copied?.readers ?? [] } } } : {}
    await send(api.createChannel(guildId, { name: name.trim(), type: category ? 4 : (Number(type) as 0 | 2 | 5 | 15), ...(parent && !category && { parent_id: parent.id }), ...(copy && { topic: copy.topic ?? null }), permission_overwrites, ...given }, (id) => { attempt = id }), `The ${what.toLowerCase()} was not created.`).then(
      (channel) => {
        store.apply('CHANNEL_CREATE', channel)
        if (!open.current) return
        close()
        if (!category && !categories && channel.type !== 2) goTo(`#/c/${channel.id}`)
      },
      (e: Error) => {
        const why = works ? notMade(e, works.name) : ''
        setError(why === null ? null : why || failureText(e, `The ${what.toLowerCase()} was not created.`))
        setBusy(false)
        setDone(null)
        if (works) void agent.ask(true)
      },
    ).finally(off)
  }
  return (
    <Dialog
      title={`Create ${what}`}
      sub={under && !category ? `in ${inSentence(under.name ?? '')}` : undefined}
      className="create-channel"
      onClose={(away) => { leave(away); onClose() }}
      onSubmit={create}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button success" disabled={!ready}>
            <Waits on={busy} failed={!!error} says={waiting && 'Waiting for the hub'}>Create {what}</Waits>
          </button>
        </>
      )}
    >
      {/* A project is a text channel. */}
      {!category && !copy && !machine && (
        <div className="field">
          <span className="field-label">Channel Type</span>
          <Radios name="create-channel-type" label="Channel Type" value={type} options={[...TYPES]} onChange={(type) => change({ type })} />
        </div>
      )}
      <label className="field">
        <span className="field-label">{what} Name</span>
        <input dir="auto" {...(category ? NAME : AS_TYPED)} enterKeyHint="done" value={name} maxLength={100} autoFocus placeholder={category ? 'New Category' : 'new-channel'} onChange={(e) => change({ name: e.target.value })} />
      </label>
      {!category && categories && (
        <label className="field">
          <span className="field-label">Category</span>
          <select value={parent?.id ?? ''} onChange={(e) => change({ into: e.target.value })}>
            <option value="">No category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      {!category && type === '0' && <ChannelAgent agent={agent} guildId={guildId} onChange={(plan) => { setError(null); change({ plan, whose: registrationOf(plan?.machine) }) }} done={done} />}
      {!copy && <Item label={`Private ${what}`} note="Only roles and members you pick see it.">
        <Switch label={`Private ${what}`} checked={secret} onChange={(secret) => change({ secret })} />
      </Item>}
      <FormError>{error}</FormError>
    </Dialog>
  )
}
