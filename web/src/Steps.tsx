// What somebody does himself, one after another: the number of each, and a way out to where it is done.

import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'

export const Step = ({ n, done, children }: { n: number; /** A check in place of its number. */ done?: boolean; children: ReactNode }) => <li data-done={done}><span className="bring-n" aria-hidden="true">{done ? <Icon name="check" size={16} /> : n}</span><div>{children}</div></li>
export const Outside = ({ to, className, children }: { to: string; className: string; children: ReactNode }) => <a className={className} href={to} target="_blank" rel="noreferrer noopener">{children}</a>
