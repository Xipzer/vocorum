// Who came in by an invite for several people has no name yet: asked once, before the first message goes out under none.

import { useState } from 'react'
import { api } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { view } from './guests/view.ts'
import { store, useStore } from './store.ts'
import { Waits } from './WaitRing.tsx'
import { NAME } from './keyboard-asks.ts'

export function YourName() {
  const [done, setDone] = useState(false)
  const nameless = useStore((d) => d.state?.nameless === true)
  // Who looks at the hub as somebody else is not the one to name him.
  return nameless && !done && !view ? <AskName onDone={() => setDone(true)} /> : null
}

function AskName({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (close: () => void) => {
    if (!name.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.patchMe({ global_name: name.trim() })
      void store.loadState()
      close()
    } catch (e) { setError(because('Your name was not saved.', e)) }
    setBusy(false)
  }
  return (
    <Dialog title="Your name" onClose={onDone} onSubmit={(close) => void save(close)} footer={() => <button type="submit" className="button success" disabled={!name.trim() || busy}><Waits on={busy} failed={!!error}>Save</Waits></button>}>
      <label className="field">
        <span className="field-label">Display Name</span>
        <input {...NAME} enterKeyHint="done" value={name} maxLength={32} autoFocus autoComplete="name" onChange={(e) => setName(e.target.value)} />
      </label>
      <FormError>{error}</FormError>
    </Dialog>
  )
}
