// Discord's Create Channel and Create Category dialogs, over the chat: opened from the server menu.
// A new channel opens once it exists, as on Discord.

import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { P } from './perms.ts'
import { Item, Radios } from './SettingsKit.tsx'
import { Switch } from './Switch.tsx'
import { store } from './store.ts'
import { goTo } from './layers.ts'
import type { Channel } from './api.ts'

/** What a create dialog is opened for. `copy`: Discord's Duplicate Channel, a new channel with the
 *  name, type, topic and permissions of this one (never its threads, messages or project folder). */
export type Creating = { guildId: string; category: boolean; parent?: Channel; copy?: Channel }

// Discord's words for each type.
const TYPES = [
  { id: '0', label: 'Text', note: 'Send messages, images, GIFs, emoji, opinions, and puns' },
  { id: '2', label: 'Voice', note: 'Hang out together with voice, video, and screen share' },
  { id: '15', label: 'Forum', note: 'Create a space for organized discussions' },
  { id: '5', label: 'Announcement', note: 'Important updates for people in and out of the server' },
] as const
type TypeId = (typeof TYPES)[number]['id']

export function CreateChannelDialog({ guildId, category = false, parent, copy, onClose }: { guildId: string; category?: boolean; /** The category the new channel goes in: its "+" opened this. */ parent?: { id: string; name?: string | null }; copy?: Channel; onClose: () => void }) {
  const [name, setName] = useState(copy?.name ?? '')
  const [type, setType] = useState<TypeId>(TYPES.find((t) => Number(t.id) === copy?.type)?.id ?? '0')
  const [secret, setSecret] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Cancelled while the hub was still creating it: it exists, but nobody is taken there.
  const open = useRef(true)
  useEffect(() => () => void (open.current = false), [])
  const what = category ? 'Category' : 'Channel'
  const ready = name.trim().length > 0 && !busy
  const create = (close: () => void) => {
    if (!ready) return
    setBusy(true)
    setError(null)
    const me = store.data.state?.me.id ?? ''
    // Private: @everyone can't view it, you can; roles and members are added in its Permissions.
    const permission_overwrites = copy ? copy.permission_overwrites : secret ? [{ id: guildId, type: 0 as const, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: me, type: 1 as const, allow: String(P.VIEW_CHANNEL), deny: '0' }] : undefined
    api.createChannel(guildId, { name: name.trim(), type: category ? 4 : (Number(type) as 0 | 2 | 5 | 15), ...(parent && !category && { parent_id: parent.id }), ...(copy && { topic: copy.topic ?? null }), permission_overwrites }).then(
      (channel) => {
        store.apply('CHANNEL_CREATE', channel)
        if (!open.current) return
        close()
        if (!category && channel.type !== 2) goTo(`#/c/${channel.id}`)
      },
      (e: Error) => {
        setError(e.message)
        setBusy(false)
      },
    )
  }
  return (
    <Dialog
      title={`Create ${what}`}
      sub={parent && !category ? `in ${parent.name ?? ''}` : undefined}
      className="create-channel"
      onClose={onClose}
      onSubmit={create}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button medium success" disabled={!ready}>
            {busy ? 'Creating…' : `Create ${what}`}
          </button>
        </>
      )}
    >
      {!category && !copy && (
        <div className="field">
          <span className="field-label">Channel Type</span>
          <Radios name="create-channel-type" label="Channel Type" value={type} options={[...TYPES]} onChange={setType} />
        </div>
      )}
      <label className="field">
        <span className="field-label">{what} Name</span>
        <input value={name} maxLength={100} autoFocus placeholder={category ? 'New Category' : 'new-channel'} onChange={(e) => setName(e.target.value)} />
      </label>
      {!copy && <Item label={`Private ${what}`} note={`Only selected members and roles will be able to view this ${what.toLowerCase()}.`}>
        <Switch label={`Private ${what}`} checked={secret} onChange={setSecret} />
      </Item>}
      {error && <div className="error">{error}</div>}
    </Dialog>
  )
}
