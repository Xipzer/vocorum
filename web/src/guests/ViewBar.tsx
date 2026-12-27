// The bar over View as: whose view it is, and the way back.
import { useSyncExternalStore } from 'react'
import { Icon } from '../icons.tsx'
import { nameOfUser, useStore } from '../store.ts'
import { view } from './view.ts'
import { inSentence } from '../direction.ts'

export function ViewBar() {
  const over = useSyncExternalStore((f) => view!.onOver(f), () => view!.over)
  const name = useStore((d) => (d.state?.me.id === view!.who ? nameOfUser(view!.who) : null))
  return (
    <div className="view-bar" role="status">
      <Icon name="eye" size={18} />
      <span>{over ? 'This view has ended' : name ? `What ${inSentence(name)} sees` : 'What they see'}</span>
      <button type="button" onClick={view!.done}>Done</button>
    </div>
  )
}
