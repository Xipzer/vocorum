import type { ButtonHTMLAttributes } from 'react'
import { PressButton } from './PressButton.tsx'
import { Waits } from './WaitRing.tsx'

/** What stops or ends something, in one look everywhere: the neutral ground, its word in red (`.soft-danger`,
 *  07-buttons-containers.css). `square`: its sign stands before the word, where the others beside it have theirs, or alone,
 *  on a row of signs. With `onPress` its ring runs until the hub has answered (PressButton); else `on` and `failed` say it. */
export function StopButton({ children = 'Stop', square, className, on = false, failed = null, onPress, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  square?: boolean | 'alone'; on?: boolean; failed?: boolean | null; onPress?: () => unknown
}) {
  const alone = square === 'alone', icon = square ? 'stop' as const : undefined, words = alone ? undefined : children
  const look = `${alone ? 'icon-button' : 'button'} soft-danger${className ? ` ${className}` : ''}`
  return onPress ? <PressButton {...rest} className={look} icon={icon} onPress={onPress}>{words}</PressButton>
    : <button type="button" {...rest} className={look}><Waits icon={icon} on={on} failed={failed}>{words}</Waits></button>
}
