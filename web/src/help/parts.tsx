// The parts the pictures of Help are drawn from: small likenesses of the app's own, in its type and its colours.

import type { CSSProperties, ReactNode } from 'react'
import { BotTag } from '../BotTag.tsx'
import { Icon, type IconName } from '../icons.tsx'
import { waysFor, type Way } from '../SendWay.tsx'
import type { Device } from '../../../src/help/topics.ts'

export const Grow = ({ on, children }: { on: boolean; children: ReactNode }) => <div className="hs-grow" data-on={on || undefined}><div>{children}</div></div>
export const Face = ({ bot, name = 'You' }: { bot?: boolean; name?: string }) => <i className={`hs-face${bot ? ' bot' : ''}`}>{bot ? 'S' : name[0]}</i>
export const Says = ({ bot, tag, name, children, at }: { bot?: boolean; tag?: ReactNode; name?: string; children: ReactNode; at?: string }) => (
  <div className="hs-says" data-at={at}><Face bot={bot} name={name} /><div><b>{name ?? (bot ? 'Studio' : 'You')}{bot && <BotTag />}</b><p>{children}</p>{tag}</div></div>
)
export const Tag = ({ icon, children }: { icon: IconName; children: ReactNode }) => <span className="hs-tag"><Icon name={icon} size={12} />{children}</span>
export const Works = ({ on = true, count }: { on?: boolean; count?: number }) => (
  <div className="hs-works"><span data-on={on || undefined}><i className="working-dots"><i /><i /><i /></i><b>Studio</b> is working</span><em data-on={Boolean(count) || undefined} data-at="count"><Icon name="queue" size={13} />{count || 1}</em></div>
)
export function Box({ text, typed, device, over, ways, to = 'Studio' }: { to?: string; text: string; typed: boolean; device: Device; over?: Way | null; ways?: boolean }) {
  return (
    <div className="hs-box" data-at="box">
      <Icon name="attach" size={18} />
      <span data-typed={typed || undefined}><u>Message {to}</u><s style={{ '--n': text.length } as CSSProperties}>{text}</s></span>
      {device === 'computer'
        ? <><Icon name="smile" size={18} />{ways && <span className="hs-ways">{waysFor(true, true).map((w) => <i key={w.way} data-at={w.way} data-over={over === w.way || undefined} data-first={w.way === 'interrupt' || undefined}><Icon name={w.icon} size={17} /></i>)}</span>}</>
        : <i className="hs-send" data-at="send" data-on={typed || undefined}><Icon name={typed ? 'sendKey' : 'mic'} size={18} /></i>}
    </div>
  )
}
export const Hold = ({ on, over }: { on: boolean; over: Way | null }) => (
  <div className="hs-hold" data-on={on || undefined}>{[...waysFor(true, true)].reverse().map((w) => <div key={w.way} data-at={w.way} data-over={over === w.way || undefined}><span><b>{w.label}</b><small>{w.says}</small></span><Icon name={w.icon} size={18} /></div>)}</div>
)

// Pages, panels and menus.
export const Row = ({ label, note, icon, face, end, at, lit, dot }: { label: string; note?: string; icon?: IconName; face?: string; end?: ReactNode; at?: string; lit?: boolean; dot?: 'ok' | 'warn' | 'wait' }) => (
  <div className="hs-row" data-at={at} data-lit={lit || undefined}>{icon && <Icon name={icon} size={17} />}{face && <i className="hs-mini">{face}</i>}{dot && <i className="hs-dot" data-is={dot} />}<span><b>{label}</b>{note && <small>{note}</small>}</span>{end}</div>
)
export const Btn = ({ children, at, go, on }: { children: ReactNode; at?: string; go?: boolean; on?: boolean }) => <em className="hs-btn" data-at={at} data-go={go || undefined} data-on={on || undefined}>{children}</em>
export const Sw = ({ on, at = 'sw' }: { on: boolean; at?: string }) => <i className="hs-sw" data-on={on || undefined} data-at={at} />
export const Val = ({ children }: { children: ReactNode }) => <em className="hs-val">{children}</em>
export const Bar = ({ of }: { of: number }) => <i className="hs-bar"><i style={{ width: `${of * 100}%` }} data-near={of > 0.85 || undefined} /></i>
export const Field = ({ text, typed, at, secret, hint }: { text: string; typed: boolean; at?: string; secret?: boolean; hint: string }) => (
  <div className="hs-field" data-at={at} data-typed={typed || undefined}><u>{hint}</u><s style={{ '--n': text.length } as CSSProperties}>{secret ? '•'.repeat(text.length) : text}</s></div>
)
export const Dlg = ({ title, on = true, children, foot }: { title: string; on?: boolean; children?: ReactNode; foot?: ReactNode }) => (
  <div className="hs-dlg" data-on={on || undefined}><div><b>{title}</b>{children}{foot && <footer>{foot}</footer>}</div></div>
)
export const Head = ({ title, icon, end }: { title: string; icon: IconName; end?: ReactNode }) => <div className="hs-head"><Icon name={icon} size={15} /><b>{title}</b>{end}</div>
