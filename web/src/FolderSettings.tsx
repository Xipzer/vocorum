// Discord's Folder Settings: a server folder's name and its colour.

import { useState } from 'react'
import { FOLDER_NAME, type ServerFolder } from '../../src/server-order.ts'
import { Dialog } from './Dialog.tsx'
import { orNotDone } from './hub-away.ts'
import { ColourChoice, hex } from './SettingsKit.tsx'
import { store } from './store.ts'
import { sideBySide } from './direction.ts'
import { NAME } from './keyboard-asks.ts'

export function FolderSettings({ folder, onClose }: { folder: ServerFolder; onClose: () => void }) {
  const [name, setName] = useState(folder.name ?? '')
  const [color, setColor] = useState(folder.color)
  const names = sideBySide(folder.servers.map((id) => store.guilds().find((g) => g.id === id)?.name), ', ')
  const save = (close: () => void) => {
    const changed = { ...((name.trim() || null) !== folder.name && { name: name.trim() || null }), ...(color !== folder.color && { color }) }
    if (Object.keys(changed).length) void orNotDone(store.moveServer({ folder: folder.id, ...changed }), 'The folder was not changed.').catch(store.failed)
    close()
  }
  return (
    <Dialog title="Folder Settings" className="folder-settings" onClose={onClose} onSubmit={save} footer={() => <button type="submit" className="button success">Done</button>}>
      <label className="field">
        <span className="field-label">Folder Name</span>
        <input dir="auto" {...NAME} enterKeyHint="done" value={name} maxLength={FOLDER_NAME} autoFocus placeholder={names} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="folder-colour">
        <span className="field-label">Folder Color</span>
        <ColourChoice target={`folder:${folder.id}`} label="Folder Color" value={color === null ? null : hex(color)} onSave={async (next) => setColor(next)} />
      </div>
    </Dialog>
  )
}
