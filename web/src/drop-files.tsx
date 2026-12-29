// A file dragged in from the desktop goes to the open chat's message box wherever in the window it is
// dropped, as on Discord, under a notice that names the chat. Without this only the box took a
// drop, and one anywhere else made the browser leave the app to show the file.

import { useEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons.tsx'
import { store } from './store.ts'
import { inSentence } from './direction.ts'

const carriesFiles = (e: DragEvent) => Boolean(e.dataTransfer && [...e.dataTransfer.types].includes('Files'))
/** The files of a drop or a paste. A folder comes as a file that cannot be read: it is left out, and that is said. */
export function filesIn(data: DataTransfer): File[] {
  const all = [...data.files], items = [...data.items].filter((i) => i.kind === 'file')
  // Only a list that matches the files one by one says which of them is a folder.
  const files = items.length === all.length ? all.filter((_, n) => !items[n]!.webkitGetAsEntry?.()?.isDirectory) : all
  if (files.length < all.length) store.fail('A folder can’t be attached. Zip it, or add its files.')
  return files
}
// A chat with a message box of its own: the main one, and the thread beside it in the split view.
const CHAT = '.split-panel, .app > .chat'
// A drag that ends without a drop or a leave (Escape over another window) must not leave the notice up.
const STALE_MS = 800
// A dialog, Settings or a picture he looks at stands over the chat: a file let go there is not for the chat behind it.
const COVERS = '.modal-layer, [role="dialog"], [role="alertdialog"]'
const asks = (target: EventTarget | null) => target instanceof HTMLInputElement && target.type === 'file' && !target.disabled

// Files nobody took: the drop does nothing, and the page stays. A field that asks for a file has it.
if (typeof window !== 'undefined') {
  const refuse = (e: DragEvent) => {
    if (e.defaultPrevented || !carriesFiles(e) || asks(e.target)) return
    e.preventDefault()
    if (e.type === 'dragover') e.dataTransfer!.dropEffect = 'none'
  }
  window.addEventListener('dragover', refuse)
  window.addEventListener('drop', refuse)
}

/** Whether files are being dragged over this box's chat; `add` gets what is dropped on it. */
export function useFileDrop(box: RefObject<HTMLElement | null>, add: (files: File[]) => void) {
  const [over, setOver] = useState(false)
  useEffect(() => {
    let stale = 0
    const show = (on: boolean) => {
      window.clearTimeout(stale)
      if (on) stale = window.setTimeout(() => setOver(false), STALE_MS)
      setOver(on)
    }
    // The chat under the pointer takes it; the main chat takes the rest of the window.
    const mine = (e: DragEvent) => {
      const own = box.current?.closest(CHAT)
      if (!own) return false
      const on = e.target as Element | null
      if (on?.closest?.(COVERS)) return false
      const under = on?.closest?.(CHAT)
      return under ? under === own : own.matches('.app > .chat')
    }
    const hover = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      const here = mine(e)
      show(here)
      if (here) e.preventDefault()
    }
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) show(false)
    }
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      show(false)
      // The box's own handler has it already when the drop was on the box.
      if (e.defaultPrevented || !mine(e)) return
      e.preventDefault()
      add(filesIn(e.dataTransfer!))
    }
    document.addEventListener('dragenter', hover)
    document.addEventListener('dragover', hover)
    document.addEventListener('dragleave', leave)
    document.addEventListener('drop', drop)
    return () => {
      window.clearTimeout(stale)
      document.removeEventListener('dragenter', hover)
      document.removeEventListener('dragover', hover)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('drop', drop)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `add` is read when a drop lands
  }, [box])
  return over
}

/** Discord's notice over the window while files are dragged in. It takes no pointer: the drag goes on under it. */
export function DropNotice({ to }: { to: string | null }) {
  return createPortal(
    <div className="drop-notice" role="status">
      <div className="drop-card">
        <Icon name="attach" size={32} />
        <b>{to ? `Upload to ${inSentence(to)}` : 'Upload a File'}</b>
        <span>You can add comments before uploading.</span>
      </div>
    </div>,
    document.body,
  )
}
