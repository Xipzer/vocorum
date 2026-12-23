// Discord's "Create Your Server" and its question before one leaves a server.

import { useEffect, useRef, useState } from 'react'
import { api, newServers } from './api.ts'
import { Confirm } from './Confirm.tsx'
import { Dialog } from './Dialog.tsx'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { orNotDone } from './hub-away.ts'
import { ADD_HUB } from './hubs/Hubs.tsx'
import { addHub } from './hubs/hubs.ts'
import { appCan } from './native.ts'
import { Icon } from './icons.tsx'
import { useKept } from './kept.ts'
import { IMAGE_LIMIT, IMAGE_TYPES } from './SettingsKit.tsx'
import { nameOfUser, store } from './store.ts'
import { Waits } from './WaitRing.tsx'

export const ADD_SERVER = 'Add a Server'

export function AddServer({ onMade, onClose }: { onMade: (id: string) => void; onClose: () => void }) {
  const { value: { name }, change, send, cancel, waiting } = useKept('server', () => ({ name: `${nameOfUser(store.data.state?.me.id ?? '')}'s server` }), newServers)
  const [picture, setPicture] = useState<{ file: File; src: string } | null>(null)
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.src) }, [picture])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  // Closed while the hub was still making it: it exists, but nobody is taken there.
  const open = useRef(true)
  useEffect(() => { open.current = true; return () => void (open.current = false) }, [])
  const ready = name.trim().length > 0 && !busy
  const pick = (file: File) => {
    if (file.size > IMAGE_LIMIT) return setError('Pick an image under 4 MB.')
    setError(null)
    setPicture({ file, src: URL.createObjectURL(file) })
  }
  const create = async (close: () => void) => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      const made = await send(api.createServer(name.trim()), 'The server was not created.')
      // The server is there whatever becomes of its picture.
      if (picture) await orNotDone(api.setGuildIcon(made.id, picture.file), 'The server was created without its icon.').catch(store.failed)
      // And when it cannot be read just now: it shows once the hub is heard again.
      const read = await store.loadState().then(() => true, () => false)
      if (!open.current) return
      close()
      if (read) onMade(made.id)
    } catch (e) {
      setError(failureText(e as Error, 'The server was not created.'))
      setBusy(false)
    }
  }
  return (
    <Dialog
      title="Create Your Server"
      sub="Give your new server a personality with a name and an icon. You can always change it later."
      className="add-server"
      onClose={() => { cancel(); onClose() }}
      onSubmit={(close) => void create(close)}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>Cancel</button>
          <button type="submit" className="button medium primary" disabled={!ready}><Waits on={busy} failed={!!error}>{waiting ? 'Waiting for the hub' : 'Create'}</Waits></button>
        </>
      )}
    >
      <button type="button" className="add-server-icon" aria-label={picture ? 'Change icon' : 'Upload icon'} disabled={busy} data-picked={picture ? '' : undefined} onClick={() => input.current?.click()}>
        {picture ? <img src={picture.src} alt="" /> : <><Icon name="camera" size={24} /><span>Upload</span></>}
        <i aria-hidden><Icon name={picture ? 'pencil' : 'plus'} size={14} /></i>
      </button>
      <input ref={input} type="file" accept={IMAGE_TYPES} hidden onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) pick(file)
      }} />
      <label className="field">
        <span className="field-label">Server Name</span>
        <input value={name} maxLength={100} autoFocus onChange={(e) => change({ name: e.target.value })} />
      </label>
      <FormError>{error}</FormError>
      {appCan('two-hubs') && <button type="button" className="link-button add-hub" disabled={busy} onClick={() => { cancel(); onClose(); void addHub().catch(() => {}) }}>{ADD_HUB}</button>}
    </Dialog>
  )
}

export function LeaveServer({ guild, onClose }: { guild: { id: string; name: string }; onClose: () => void }) {
  const leave = () => {
    onClose()
    const me = store.data.state?.me.id
    if (me) void orNotDone(api.removeMember(guild.id, me), `You did not leave ${guild.name}.`).catch(store.failed)
  }
  return (
    <Confirm title={`Leave '${guild.name}'`} action="Leave Server" danger onCancel={onClose} onConfirm={leave}>
      <p>Are you sure you want to leave <b>{guild.name}</b>? You won't be able to rejoin this server unless you are re-invited.</p>
    </Confirm>
  )
}
