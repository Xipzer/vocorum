import { pieces } from '../../../src/help/topics.ts'
import { isMac } from '../shortcut-keys.ts'

// The keys as this computer has them.
const ownKeys = (key: string) => (isMac ? key.replace('Ctrl+', '⌘').replace('Ctrl', '⌘').replace('Alt+', '⌥').replace('Shift+', '⇧') : key)

/** A text of Help: names of controls stand out, and what is typed or pressed looks like a key. */
export const Words = ({ of }: { of: string }) => <>{pieces(of).map((p, i) => ('name' in p ? <b key={i}>{p.name}</b> : 'key' in p ? <kbd key={i} className="help-key">{ownKeys(p.key)}</kbd> : p.text))}</>
