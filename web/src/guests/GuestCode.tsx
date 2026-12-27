// The code a guest signs in with, to send to him. The hub keeps none that can be read again: a new one voids the old.
import type { SignInCode } from '../api.ts'
import { Dialog } from '../Dialog.tsx'
import { CodeCard } from '../SettingsPeople.tsx'
import { inSentence } from '../direction.ts'

export function GuestCode({ name, onClose, ...code }: SignInCode & { name: string; onClose: () => void }) {
  return (
    <Dialog title={`Code for ${inSentence(name)}`} className="share-with" onClose={onClose} footer={(close) => <button type="button" className="button primary" onClick={close}>Done</button>}>
      <CodeCard code={code.code} expires={code.expires_at} ways={code.ways} to={name} />
    </Dialog>
  )
}
