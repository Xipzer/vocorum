import type { ButtonHTMLAttributes } from 'react'
import { Waits } from './WaitRing.tsx'

/** Sends a message from a dialog or a card, in the theme's accent as the message box's own Send. Green is for what is started or confirmed. */
export const SendButton = ({ on = false, failed = false, children = 'Send', ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & { on?: boolean; failed?: boolean }) =>
  <button type="submit" {...rest} className="button primary"><Waits on={on} failed={failed}>{children}</Waits></button>
