// Which key of a shortcut was pressed. A Latin letter counts as it is typed, wherever it stands on that keyboard. On a keyboard for
// another script no key types one: there each counts by its place, as the Latin letter printed beside its own (л is K, ש is A, ظ is /).
// So does one that Option turns into a sign on a Mac (∫ is B).

const MARKS: Record<string, string> = { BracketLeft: '[', BracketRight: ']', Comma: ',', Equal: '=', Minus: '-', Slash: '/' }

/** An iPad too: its keyboard is a Mac's. */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

type Held = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>
/** The key every shortcut of the app is held with: Cmd on a Mac, Ctrl elsewhere. Ctrl on a Mac is the system's own: with a letter it
 *  moves the cursor in a field (E to the line's end, K cuts from there), with an arrow it goes to another desktop. */
export const modOf = (e: Held) => (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey)

type Pressed = Pick<KeyboardEvent, 'key' | 'code'>
const plain = (key: string) => key.charCodeAt(0) < 128

/** The key as a shortcut names it: a small letter, a digit, a mark, or a name such as Enter. */
export const keyOf = ({ key, code }: Pressed) => {
  if (plain(key)) return key.length === 1 ? key.toLowerCase() : key
  const letter = /^(?:Key|Digit)(.)$/.exec(code)?.[1]
  // A German ü stands where [ does, and is a letter of its own.
  return letter?.toLowerCase() ?? (/\p{Script=Latin}/u.test(key) ? key : MARKS[code] ?? key)
}

/** A digit from 1 to 9 the key stands for, also where it types something else without Shift (French: & é "). */
export const digitOf = (e: Pressed) => /^[1-9]$/.exec(keyOf(e))?.[0] ?? /^Digit([1-9])$/.exec(e.code)?.[1]

/** The key writes something. One key of an Arabic keyboard writes two letters (لا). */
export const writes = ({ key }: Pick<Pressed, 'key'>) => key.length === 1 || !plain(key)
