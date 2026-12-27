import { useState, type ReactNode } from 'react'
import { Icon } from './icons.tsx'

type Props = {
  name: string; handle?: string; device: string; status: string; mark: string; custom?: string
  face: ReactNode; presence: ReactNode; colours: ReactNode; children: ReactNode
}

export function SelfCard({ name, handle, device, status, mark, custom, face, presence, colours, children }: Props) {
  const [section, setSection] = useState<'status' | 'colour' | null>(null)
  return (
    <div className="menu-pop self-card" role="dialog" aria-label="Your profile">
      <div className="self-body">
      <div className="self-banner" />
      <div className="self-face member-avatar">{face}</div>
      <div className="self-name"><strong dir="auto">{name}</strong>{handle && <span>@{handle}</span>}<small>{device}</small></div>
      <div className="self-group">
        <button className="menu-item" aria-label={`Status: ${status}`} aria-expanded={section === 'status'} onClick={() => setSection(section === 'status' ? null : 'status')}>
          <i className={`status-icon ${mark}`} /><span className="self-presence">{status}{custom && <small dir="auto">{custom}</small>}</span><Icon name="chevron" size={16} />
        </button>
        <button className="menu-item" aria-expanded={section === 'colour'} onClick={() => setSection(section === 'colour' ? null : 'colour')}>
          <i className="swatch" style={{background: 'var(--accent)'}} />Accent Colour<Icon name="chevron" size={16} />
        </button>
      </div>
      <div className="self-group">{children}</div>
      </div>
      {section && <div className="self-flyout self-group" role={section === 'status' ? 'menu' : 'group'} aria-label={section === 'status' ? 'Set Status' : 'Accent colour'}>
        {section === 'status' ? presence : colours}
      </div>}
    </div>
  )
}
