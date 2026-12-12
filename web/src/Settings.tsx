// Settings like Discord's: grouped sections on the left and one section on the right
// (Esc or the close button leaves). User settings are a centred dialog, server and
// channel settings a full-screen layer. On phones it is a list that pushes a section,
// like Discord on iOS. Two layers share the shell: user and server settings, and one
// channel's settings (Discord's Edit Channel).

import { SecretsPage } from './SettingsSecrets.tsx'
import { developerMode, setDeveloperMode } from './developer.ts'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { LoadingMark } from './components.tsx'
import { createPortal } from 'react-dom'
import { api, signedIn, type Channel, type DeviceInfo, type FeltMark, type HubState, type NotifyLevel, type User } from './api.ts'
import { applyGradient, applyTheme, gradients, sameAsDevice, savedGradient, savedTheme, setSameAsDevice, themes, type Theme, type ThemeInfo } from './themes.ts'
import { removeWallpaper, savedWallpaperDim, setWallpaper, setWallpaperDim, useWallpaper, WALLPAPER_DIMS } from './chat-wallpaper.ts'
import { ACCENT_PRESETS, ACCENT_SWATCHES, accentHex, chosenAccent, saveAccent, savedAccent } from './accent.ts'
import { resetColumns, useColumns } from './columns.ts'
import { Avatar, avatarSrc } from './Avatar.tsx'
import { CHAT_FONTS, GROUP_SPACES, saveDisplay, savedDisplay, type Display } from './display.ts'
import { saveChatBackground, savedChatBackground, type ChatBackground } from './chat-background.ts'
import { saveLinkedList, useLinkedList } from './linked-list.ts'
import { Icon, type IconName } from './icons.tsx'
import { useBackEntry, useModal } from './layers.ts'
import { disablePush, effective, enablePush, FOREVER, LEVEL_TEXT, MUTE_FOR, pushSupported } from './notify.ts'
import { desktopUpdates, UpdatesPage } from './UpdateCheck.tsx'
import { appInfo, native } from './native.ts'
import { sessionActions } from './Sheet.tsx'
import { signOut } from './signout.ts'
import { store, THREAD_TYPES, useStore } from './store.ts'
import { whenHubAnswers } from './hub-away.ts'
import { clock, leave, motion, plain, topicText } from './text.ts'
import { LIFECYCLE_NOTE, LIFECYCLE_TEXT, wasTitle } from './thread-names.ts'
import { ago, ColourChoice, Confirm, currentGuild, Feedback, Group, hex, ImagePicker, Item, message, mutedText, Page, Pending, Radios, Slider, Switch, TextSetting, useFeedback } from './SettingsKit.tsx'
import { FORUM_TYPES, ForumTagsEditor, MAX_FORUM_TAGS, MAX_POST_TAGS, TagPicker } from './Forum.tsx'
import { ChannelPermissionsPage, MembersPage, AddDevice, RolesPage, ServerPermissionsPage } from './SettingsPeople.tsx'
import { can, P } from './perms.ts'
import { isPhone, PHONE, useMediaQuery } from './viewport.ts'
import { askLogOut } from './LogOut.tsx'
import { reduceMotionChosen, setReduceMotion } from './motion.ts'
import { previewInfoHidden, showPreviewInfoAgain } from './preview-info.tsx'
import { ChannelDiscordCopy, HubDiscordCopy } from './DiscordCopy.tsx'
import { listen } from './perf.ts'

const IMAGE_LIMIT = 4 * 1024 * 1024
const LEVELS: Array<{ id: NotifyLevel; label: string; note: string }> = [
  { id: 'all', label: 'All messages', note: 'Every new message notifies you.' },
  { id: 'mentions', label: 'Only @mentions', note: 'Only messages that mention you.' },
  { id: 'nothing', label: 'Nothing', note: 'No notifications.' },
]
const CHANNEL_TYPES: Array<{ id: 0 | 2 | 5 | 15; label: string }> = [
  { id: 0, label: 'Text' },
  { id: 2, label: 'Voice' },
  { id: 5, label: 'Announcement' },
  { id: 15, label: 'Forum' },
]

type NavItem = { id: string; label: string; icon?: IconName; red?: boolean; run?: () => void; keywords?: string }
type NavGroup = { heading?: string; items: NavItem[] }

const usePhone = () => useMediaQuery(PHONE)

// The app's version and build under the sections, as Discord's settings end: only inside the app.
function AppVersion() {
  const [text, setText] = useState('')
  useEffect(() => {
    if (!native) return
    void appInfo().then((info) => setText(`Vocorum ${info.version}${info.build ? ` (${info.build})` : ''}`), () => {})
  }, [])
  return text ? <p className="settings-version">{text}</p> : null
}

// --- the shell

function Shell({ label, groups, section, onSection, title, onClose, dialog, footer, children }: { label: string; groups: NavGroup[]; section: string | null; onSection: (id: string | null) => void; title: string; onClose: () => void; dialog?: boolean; footer?: ReactNode; children: ReactNode }) {
  const phone = usePhone()
  const layer = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // The user settings dialog fades with its scrim; the full-screen layer on its own.
  const scrim = useRef<HTMLDivElement>(null)
  // The app behind is usable again as soon as the layer starts to fade.
  const shut = () => {
    modal.release()
    leave(scrim.current ?? layer.current, () => closeRef.current())
  }
  // Its Back entry (layers.ts): Back closes it, and a menu or sheet opened inside it closes alone.
  const entry = useBackEntry(true, shut)
  const close = () => entry.back()

  // Modal: the app behind is inert, phone Back and Esc (as the top layer) leave, focus comes back after.
  // In the search field Esc clears what was typed first.
  const escape = () => {
    const field = document.activeElement
    if (field instanceof HTMLInputElement && field.closest('.settings-search') && field.value) setQuery('')
    else close()
  }
  const modal = useModal(layer, escape, { hold: true, layer: scrim })

  // Focus into the layer: the current section's nav item, or on phones the page's back button.
  useEffect(() => {
    const el = layer.current
    if (!el) return
    const target = el.querySelector<HTMLElement>(phone ? '.settings-push:not([inert]) .settings-phone-head button' : '[aria-current="page"]') ?? el.querySelector<HTMLElement>('button')
    target?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, phone ? section : null])

  const items = groups.flatMap((g) => g.items)
  // Discord's nested nav: the open page's own sections (its headings) listed under it, with a beam
  // beside the one in view that slides as the page scrolls or one is clicked.
  // Kept with the page they were read from: another page's never show under this one.
  const [found, setSubs] = useState<{ of: string | null; names: string[] }>({ of: null, names: [] })
  const subs = found.of === section ? found.names : []
  const [at, setAt] = useState(0)
  // A clicked section keeps the beam until he scrolls himself (the page may not scroll that far).
  const held = useRef(false)
  // The page settings opened on shows its sections at once; one picked later opens them.
  const firstSection = useRef(section)
  const heads = () => [...(layer.current?.querySelectorAll<HTMLElement>('.settings-content .settings-heading') ?? [])]
  // What scrolls the page: the dialog's body, or the full-screen layer's main column.
  const scroller = () => {
    const page = layer.current?.querySelector<HTMLElement>('.settings-content')
    return page?.closest<HTMLElement>('.settings-body') ?? page?.closest<HTMLElement>('.settings-main') ?? null
  }
  useEffect(() => {
    const root = layer.current?.querySelector('.settings-content')
    const box = scroller()
    if (phone || !root || !box) return setSubs({ of: section, names: [] })
    const read = () => {
      const names = heads().map((h) => h.textContent ?? '')
      setSubs((was) => (was.of === section && was.names.length === names.length && was.names.every((n, i) => n === names[i]) ? was : { of: section, names }))
    }
    // The section in view, as Discord's: the first whose heading is wholly inside the page's view;
    // with the page scrolled to its end, the last of those; with no heading in view, as it was.
    const spy = () => {
      if (held.current) return
      const view = box.getBoundingClientRect()
      const seen = heads().flatMap((h, n) => {
        const r = h.getBoundingClientRect()
        return r.top >= view.top && r.bottom <= view.bottom ? [n] : []
      })
      if (!seen.length) return
      const end = box.scrollTop + box.clientHeight >= box.scrollHeight - 1
      setAt(end && box.scrollTop > 0 ? seen.at(-1)! : seen[0]!)
    }
    const free = () => {
      held.current = false
    }
    held.current = false
    read()
    spy()
    const seen = new MutationObserver(() => (read(), spy()))
    seen.observe(root, { childList: true, subtree: true, characterData: true })
    const offSpy = listen(box, 'scroll', spy, { passive: true })
    const offWheel = listen(box, 'wheel', free, { passive: true })
    const offTouch = listen(box, 'touchmove', free, { passive: true })
    box.addEventListener('keydown', free)
    return () => {
      seen.disconnect()
      offSpy()
      offWheel()
      offTouch()
      box.removeEventListener('keydown', free)
    }
  }, [section, phone, dialog])
  const goSub = (i: number) => {
    const head = heads()[i]
    const box = scroller()
    if (!head || !box) return
    held.current = true
    setAt(i)
    const group = head.closest<HTMLElement>('.settings-group') ?? head
    box.scrollTo({ top: i === 0 ? 0 : box.scrollTop + group.getBoundingClientRect().top - box.getBoundingClientRect().top, behavior: motion() === 'auto' ? 'auto' : 'smooth' })
  }
  const pick = (item: NavItem) => (item.run ? item.run() : onSection(item.id))
  // Discord's settings search: the nav keeps the sections whose name or settings match.
  const [query, setQuery] = useState('')
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = words.length ? groups.map((g) => ({ ...g, items: g.items.filter((i) => !i.run && words.every((w) => `${i.label} ${i.keywords ?? ''}`.toLowerCase().includes(w))) })).filter((g) => g.items.length) : groups
  const search = (
    <label className="settings-search">
      <Icon name="search" size={16} />
      <input
        type="search"
        value={query}
        placeholder="Search"
        aria-label="Search settings"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          const first = shown[0]?.items[0]
          if (e.key === 'Enter' && first) pick(first)
        }}
      />
    </label>
  )
  const empty = <p className="settings-search-empty">No settings match.</p>
  // The matched words lit in the nav and the open section, as Discord's: the CSS highlight API
  // paints them (::highlight(settings-search)), so React's nodes are left as they are.
  useEffect(() => {
    const lit = typeof Highlight === 'undefined' ? undefined : CSS.highlights
    const root = layer.current
    if (!lit || !root) return
    if (!words.length) return void lit.delete('settings-search')
    const ranges: Range[] = []
    for (const scope of root.querySelectorAll('.settings-nav, .settings-phone-list, .settings-content')) {
      const walk = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('.settings-search, input, textarea, select') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const text = (n.textContent ?? '').toLowerCase()
        for (const w of words)
          for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + w.length)) {
            const r = new Range()
            r.setStart(n, i)
            r.setEnd(n, i + w.length)
            ranges.push(r)
          }
      }
    }
    lit.set('settings-search', new Highlight(...ranges))
  })
  useEffect(() => () => void (typeof Highlight === 'undefined' || CSS.highlights.delete('settings-search')), [])

  // Phones: a section is pushed over the list as iOS's navigation stack pushes a page, and goes
  // back off the way it came. The list stays where it is beneath (its scroll with it), and the
  // page going off is kept, as it last was, until it is gone.
  const page = useRef<{ id: string; body: ReactNode } | null>(null)
  if (section !== null) page.current = { id: section, body: children }
  const pushed = useRef(false)
  if (section !== null) pushed.current = true
  const [off, setOff] = useState<string | null>(null)
  const was = useRef(section)
  // A pushed section taken off by a finger from the screen's left edge, as iOS's stack and Discord's
  // settings (SET0088): it follows the finger, the list rising beneath it; let go past a third (or
  // flicked) it goes the rest of the way and Back is said, else it springs back.
  const swiped = useRef(false)
  // After a swipe the list is already in place: none of its moves plays again.
  const settled = useRef(false)
  useEffect(() => {
    const el = layer.current
    if (!phone || section === null || !el || motion() === 'auto') return
    let start: { x: number; y: number; t: number } | null = null
    let dx = 0, on = false, last = { x: 0, t: 0 }, v = 0
    const parts = () => [el.querySelector<HTMLElement>('.settings-push.page'), el.querySelector<HTMLElement>('.settings-push.list')] as const
    const place = (x: number) => {
      const [page, list] = parts()
      const w = el.clientWidth || 1
      if (page) page.style.transform = `translateX(${x}px)`
      if (list) { list.style.visibility = 'visible'; list.style.transform = `translateX(${-30 * (1 - x / w)}%)`; list.style.filter = `brightness(${0.55 + 0.45 * (x / w)})` }
    }
    const clear = () => { for (const p of parts()) if (p) { p.style.transform = ''; p.style.visibility = ''; p.style.filter = '' } }
    const down = (e: TouchEvent) => {
      const f = e.touches[0]
      start = e.touches.length === 1 && f && f.clientX < 24 ? { x: f.clientX, y: f.clientY, t: e.timeStamp } : null
      on = false
      dx = 0
    }
    const move = (e: TouchEvent) => {
      const f = e.touches[0]
      if (!start || !f) return
      const x = f.clientX - start.x, y = f.clientY - start.y
      if (!on) {
        if (Math.abs(x) < 8 && Math.abs(y) < 8) return
        if (Math.abs(y) > Math.abs(x) || x < 0) return void (start = null)
        on = true
      }
      e.preventDefault()
      if (e.timeStamp > last.t) v = (f.clientX - last.x) / Math.max(1, e.timeStamp - last.t)
      last = { x: f.clientX, t: e.timeStamp }
      dx = Math.max(0, x)
      place(dx)
    }
    const up = () => {
      if (!start || !on) return void (start = null)
      start = null
      const [page, list] = parts()
      const w = el.clientWidth || 1
      const gone = dx > w / 3 || v > 0.5
      const timing = { duration: Math.max(120, 350 * (gone ? 1 - dx / w : dx / w)), easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' as const }
      const runs = [
        page?.animate([{ transform: `translateX(${dx}px)` }, { transform: gone ? `translateX(${w}px)` : 'translateX(0)' }], timing),
        list?.animate([{ transform: `translateX(${-30 * (1 - dx / w)}%)`, filter: `brightness(${0.55 + 0.45 * (dx / w)})` }, gone ? { transform: 'translateX(0)', filter: 'brightness(1)' } : { transform: 'translateX(-30%)', filter: 'brightness(0.55)' }], timing),
      ].filter(Boolean) as Animation[]
      void Promise.all(runs.map((a) => a.finished)).then(() => {
        if (gone) { swiped.current = true; onSection(null) }
        clear()
        for (const a of runs) a.cancel()
      }, () => {})
    }
    const offDown = listen(el, 'touchstart', down, { passive: true })
    const offMove = listen(el, 'touchmove', move, { passive: false })
    const offUp = listen(el, 'touchend', up)
    el.addEventListener('touchcancel', up)
    return () => {
      offDown()
      offMove()
      offUp()
      el.removeEventListener('touchcancel', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, section])
  useLayoutEffect(() => {
    const from = was.current
    was.current = section
    // Taken off by a finger: it is already where Back would take it.
    if (swiped.current && section === null) { swiped.current = false; settled.current = true; return setOff(null) }
    if (section !== null) settled.current = false
    if (!phone || section !== null || from === null || motion() === 'auto') return setOff(null)
    setOff(from)
    // A page that draws no frames never ends its move.
    const timer = window.setTimeout(() => setOff(null), 600)
    return () => window.clearTimeout(timer)
  }, [section, phone])

  if (phone) {
    const top = section ?? off
    const going = section === null
    return createPortal(
      <div ref={layer} className="settings-layer phone" role="dialog" aria-modal="true" aria-label={label}>
        <div className={`settings-push list${section !== null ? ' under' : swiped.current || settled.current ? ' still' : pushed.current ? ' back' : ''}`} inert={section !== null} aria-hidden={section !== null || undefined}>
          <header className="settings-phone-head">
            <button className="icon-button" onClick={close} aria-label={`Close ${label.toLowerCase()}`}>
              <Icon name="close" />
            </button>
            <h1>{label}</h1>
            <span />
          </header>
          <div className="settings-phone-list">
            {search}
            {shown.length === 0 && empty}
            {shown.map((group, i) => (
              <section key={i}>
                {group.heading && <h2 className="settings-phone-heading">{group.heading}</h2>}
                <div className="settings-phone-group">
                  {group.items.map((item) => (
                    <button key={item.id} className={`settings-phone-row${item.red ? ' red' : ''}`} onClick={() => pick(item)}>
                      <span>{item.label}</span>
                      {!item.run && <Icon name="chevron" size={18} />}
                    </button>
                  ))}
                </div>
              </section>
            ))}
            {footer}
          </div>
        </div>
        {top !== null && (
          <div className={`settings-push page${going ? ' off' : ''}`} key={top} inert={going} aria-hidden={going || undefined} onAnimationEnd={(e) => going && e.target === e.currentTarget && setOff(null)}>
            <header className="settings-phone-head">
              <button className="icon-button" onClick={() => onSection(null)} aria-label="Back">
                <Icon name="back" />
              </button>
              <h1>{items.find((i) => i.id === top)?.label ?? title}</h1>
              <span />
            </header>
            <div className="settings-content">{going ? page.current?.body : children}</div>
          </div>
        )}
      </div>,
      document.body,
    )
  }

  const side = (
    <div className="settings-side">
      <nav className="settings-nav" aria-label={`${label} sections`}>
        {search}
        {shown.length === 0 && empty}
        {shown.map((group, i) => (
          <div key={i} className="settings-nav-group">
            {group.heading && <div className="settings-nav-head">{group.heading}</div>}
            {group.items.map((item) => (
              <Fragment key={item.id}>
                <button className={`settings-nav-item${item.red ? ' red' : ''}`} aria-current={item.id === section ? 'page' : undefined} onClick={() => pick(item)}>
                  {item.icon && <Icon name={item.icon} size={20} />}
                  <span>{item.label}</span>
                </button>
                {item.id === section && subs.length > 1 && (
                  <div className={`settings-subnav-wrap${section !== firstSection.current ? ' opening' : ''}`}>
                    <div className="settings-subnav" role="group" aria-label={`${item.label} sections`} style={{ '--at': Math.min(at, subs.length - 1) } as CSSProperties}>
                      <i className="settings-beam" aria-hidden="true" />
                      {subs.map((name, i) => (
                        <button key={`${i}${name}`} className="settings-subnav-item" aria-current={i === at ? 'location' : undefined} onClick={() => goSub(i)}>
                          <span>{name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </Fragment>
            ))}
          </div>
        ))}
        {footer}
      </nav>
    </div>
  )

  // User settings on desktop: Discord's centred dialog over the dimmed app; a click outside closes it.
  if (dialog)
    return createPortal(
      <div ref={scrim} className="settings-scrim" onClick={(e) => e.target === e.currentTarget && close()}>
        <div ref={layer} className="settings-layer dialog" role="dialog" aria-modal="true" aria-label={label}>
          {side}
          <div className="settings-main">
            <header className="settings-head">
              <h2>{items.find((i) => i.id === section)?.label ?? title}</h2>
              <button className="icon-button" onClick={close} aria-label={`Close ${label.toLowerCase()}`} title="Close (Esc)">
                <Icon name="close" size={24} />
              </button>
            </header>
            <div className="settings-body" key={section}>
              <div className="settings-content">{children}</div>
            </div>
          </div>
        </div>
      </div>,
      document.body,
    )

  return createPortal(
    <div ref={layer} className="settings-layer" role="dialog" aria-modal="true" aria-label={label}>
      {side}
      <div className="settings-main">
        <div className="settings-content" key={section}>
          {children}
        </div>
        <div className="settings-tools">
          <button className="settings-close" onClick={close} aria-label={`Close ${label.toLowerCase()}`} title="Close (Esc)">
            <Icon name="close" size={22} />
          </button>
          <span aria-hidden="true">Esc</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// --- user settings

function AccountPage({ state }: { state: HubState }) {
  const me = state.users.find((u) => u.id === state.me.id)
  const name = me?.global_name ?? me?.username ?? 'You'
  // The picked colour before it is saved; null when untouched.
  const [color, setColor] = useState<string | null>(null)
  const current = me?.color != null ? hex(me.color) : null
  const avatar = useFeedback()
  const colour = useFeedback()
  const applyUser = (r: { user: User }) => store.apply('USER_UPDATE', r.user)
  const upload = (file: File) => {
    if (file.size > IMAGE_LIMIT) return avatar.set({ ok: false, text: 'Pick an image under 4 MB.' })
    void avatar.run(() => api.setAvatar(file).then(applyUser), 'Avatar updated.')
  }
  return (
    <Page title="My account">
      <div className="settings-profile">
        <span className="settings-profile-avatar">
          {me?.avatar ? <img src={avatarSrc(state.me.id, me.avatar)} alt="" /> : <span>{name.slice(0, 1).toUpperCase()}</span>}
        </span>
        <span className="settings-profile-name">
          <b style={me?.color != null ? { color: hex(me.color) } : undefined}>{name}</b>
          <small>
            {me?.username} · {state.device.name}
          </small>
        </span>
      </div>
      <Group title="Profile">
        <TextSetting label="Display name" note="What people and bots see. Leave it empty to show your username." value={me?.global_name ?? ''} placeholder={me?.username} max={32} allowEmpty onSave={(v) => api.patchMe({ global_name: v || null }).then(applyUser)} />
        <Item label="Avatar" note="PNG, JPEG, GIF or WebP, up to 4 MB.">
          <div className="settings-actions">
            {me?.avatar && (
              <button className="button medium soft-danger" onClick={() => void avatar.run(() => api.setAvatar(null).then(applyUser), 'Avatar removed.')}>
                Remove
              </button>
            )}
            <ImagePicker label={me?.avatar ? 'Change avatar' : 'Upload avatar'} onPick={upload} />
          </div>
        </Item>
        <Feedback text={avatar.text} />
        <Item label="Name colour" note="Your name is shown in this colour in messages and the member list.">
          <div className="settings-actions">
            <input className="settings-color" type="color" value={color ?? current ?? '#e3e3e9'} aria-label="Name colour" onChange={(e) => setColor(e.target.value)} />
            {color !== null && color !== current && (
              <button className="button medium success" onClick={() => void colour.run(() => api.patchMe({ color: parseInt(color.slice(1), 16) }).then(applyUser).then(() => setColor(null)))}>
                Save colour
              </button>
            )}
            {current && (
              <button className="button medium" onClick={() => void colour.run(() => api.patchMe({ color: null }).then(applyUser).then(() => setColor(null)))}>
                Reset
              </button>
            )}
          </div>
        </Item>
        <Feedback text={colour.text} />
      </Group>
      <Group title="This device">
        <TextSetting label="Device name" note="How this device appears in Devices and to others on the hub." value={state.device.name} max={64} onSave={(v) => api.renameDevice(state.device.id, v).then(() => store.loadState())} />
      </Group>
    </Page>
  )
}

// The hub owner's machines: each one's name colour, as a role colours a person (Discord's colours a
// bot by its role). Shown on its messages and its row in the member list.
function MachineColours() {
  const owner = useStore((d) => d.state?.hub_owner === true)
  const bots = useStore((d) => d.state?.machine_bots)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const feedback = useFeedback()
  const machines = Object.entries(bots ?? {})
  if (!owner || !machines.length) return null
  const save = (machine: string, color: number | null) => void feedback.run(async () => {
    // The hub tells every window, this one too (MACHINE_BOTS_UPDATE).
    await api.machineColor(machine, color)
  })
  return (
    <Group title="Machines" note="Each machine's name colour in messages and the member list. A role's colour, where it has one, comes first, as on Discord.">
      {machines.map(([machine, bot]) => {
        const current = bot.color != null ? hex(bot.color) : null
        return (
          <Item stack key={machine} label={bot.name} note={machine}>
            <ColourChoice label={`${bot.name} colour`} value={picked[machine] === '' ? null : (picked[machine] ?? current)} onChange={(c) => (setPicked({ ...picked, [machine]: c ?? '' }), save(machine, c ? parseInt(c.slice(1), 16) : null))} />
          </Item>
        )
      })}
      <Feedback text={feedback.text} />
    </Group>
  )
}

function DevicesPage() {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [revokingOthers, setRevokingOthers] = useState(false)
  const feedback = useFeedback()
  const reload = useCallback(() => void api.devices().then((d) => setDevices(d.devices), () => {}), [])
  useEffect(() => {
    void feedback.run(async () => setDevices((await api.devices()).devices))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const revoke = (device: DeviceInfo) =>
    void feedback.run(async () => {
      const result = await api.revokeDevice(device.id)
      if (result.signed_out) return location.reload()
      setRevoking(null)
      setDevices((list) => list?.filter((d) => d.id !== device.id) ?? null)
    }, `${device.name} is signed out.`)
  // Every other device he paired (an open-access computer signs straight back in, so it stays).
  const others = devices?.filter((d) => !d.current && !d.open) ?? []
  const revokeOthers = () =>
    void feedback.run(async () => {
      for (const d of others) await api.revokeDevice(d.id)
      setRevokingOthers(false)
      setDevices((list) => list?.filter((d) => d.current || d.open) ?? null)
    }, `${others.length} ${others.length === 1 ? 'device is' : 'devices are'} signed out.`)
  return (
    <Page title="Devices">
      <Group note="Every device paired with this hub. Signing one out ends its session and stops its notifications; it needs a new pairing code to come back.">
        {!devices && !feedback.text && (
          <div className="loading-inline">
            <LoadingMark size={28} />
          </div>
        )}
        <div className="settings-list">
          {devices?.map((d) => (
            <div key={d.id} className="settings-list-row">
              {renaming === d.id ? (
                <div className="settings-list-edit">
                  <TextSetting
                    label="Device name"
                    value={d.name}
                    max={64}
                    onSave={async (v) => {
                      setDevices((await api.renameDevice(d.id, v)).devices)
                      setRenaming(null)
                      if (d.current) void store.loadState()
                    }}
                  />
                  <button className="button medium" onClick={() => setRenaming(null)}>
                    Cancel
                  </button>
                </div>
              ) : revoking === d.id ? (
                <Confirm text={d.current ? 'Sign out this device? You will need a new pairing code.' : `Sign out ${d.name}? It will need a new pairing code.`} action="Sign out" onCancel={() => setRevoking(null)} onConfirm={() => revoke(d)} />
              ) : (
                <>
                  <i className={`settings-online${d.online ? ' on' : ''}`} role="img" aria-label={d.online ? 'Online' : 'Offline'} />
                  <div className="settings-item-text">
                    <div className="settings-label">
                      {d.name}
                      {d.current && <span className="settings-tag">This device</span>}
                    </div>
                    <div className="settings-item-note">
                      {d.open ? 'No sign-in needed: any browser on this computer opens the hub' : d.online ? 'Online now' : `Last seen ${ago(d.last_seen_at)}`} · {d.push ? 'Notifications on' : 'Notifications off'}{!d.open && ` · Added ${ago(d.created_at)}`}
                    </div>
                  </div>
                  {/* Open access signs in again at once, and finds this row by its name. */}
                  {!d.open && (
                    <div className="settings-actions">
                      <button className="button small" onClick={() => setRenaming(d.id)}>
                        Rename
                      </button>
                      <button className="button small soft-danger" onClick={() => setRevoking(d.id)}>
                        Sign out
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
        {others.length > 0 &&
          (revokingOthers ? (
            <Confirm text={`Sign out ${others.length} other ${others.length === 1 ? 'device' : 'devices'}? Each will need a new pairing code.`} action="Sign out" onCancel={() => setRevokingOthers(false)} onConfirm={revokeOthers} />
          ) : (
            <div className="settings-actions devices-others">
              <button className="button small soft-danger" onClick={() => setRevokingOthers(true)}>
                Sign out of all other devices
              </button>
            </div>
          ))}
        <Feedback text={feedback.text} />
      </Group>
      <AddDevice onAdded={reload} />
      <MachineColours />
    </Page>
  )
}

// A guild's own level: what channels and threads without a setting use.
function ServerDefault({ state, guildId, guildName }: { state: HubState; guildId: string; guildName: string }) {
  const n = state.notifications
  const feedback = useFeedback()
  const level = n?.settings[guildId]?.level ?? n?.default_level ?? 'mentions'
  return (
    <Group title="Server default" note={`Channels and threads in ${guildName} without their own setting use this.`}>
      <Radios name={`level-${guildId}`} label="Server default" value={level} options={LEVELS} onChange={(l) => void feedback.run(() => store.setNotification(guildId, { level: l }))} disabled={!n} />
      <Feedback text={feedback.text} />
    </Group>
  )
}

function scopeName(state: HubState, id: string): { name: string; where?: string } {
  const guild = store.guilds().find((g) => g.id === id)
  if (guild) return { name: guild.name, where: 'Server' }
  const c = store.channel(id)
  if (!c) return { name: 'A channel that no longer exists' }
  if (THREAD_TYPES.has(c.type)) return { name: plain(c.name ?? '') || 'untitled', where: `Thread in #${store.channel(c.parent_id ?? '')?.name ?? 'channel'}` }
  if (c.type === 4) return { name: c.name ?? '', where: 'Category' }
  return { name: `#${c.name}`, where: 'Channel' }
}

function Overrides({ state, guildId }: { state: HubState; guildId?: string }) {
  const n = state.notifications
  const now = Date.now()
  // The open server's own level and mute have their own controls above.
  const shownAbove = currentGuild(state).id
  const entries = Object.entries(n?.settings ?? {}).filter(([id, s]) => (s.level || (s.muted_until ?? 0) > now) && id !== shownAbove && (!guildId || store.guildOf(id) === guildId))
  return (
    <Group title="Custom settings" note="Channels and threads with their own level or mute. Reset one to follow its parent again.">
      {entries.length === 0 ? (
        <p className="settings-empty">Nothing has its own setting yet. Open a channel's Notifications to give it one.</p>
      ) : (
        <div className="settings-list">
          {entries.map(([id, s]) => {
            const scope = scopeName(state, id)
            return (
              <div key={id} className="settings-list-row">
                <div className="settings-item-text">
                  <div className="settings-label">{scope.name}</div>
                  <div className="settings-item-note">{[scope.where, s.level ? LEVEL_TEXT[s.level] : null, mutedText(s.muted_until)].filter(Boolean).join(' · ')}</div>
                </div>
                <button className="button small" onClick={() => void store.setNotification(id, { level: null, muted_until: null })} aria-label={`Reset ${scope.name}`}>
                  Reset
                </button>
              </div>
            )
          })}
        </div>
      )}
    </Group>
  )
}

function PushGroup({ state }: { state: HubState }) {
  const on = Boolean(state.notifications?.push_subscribed)
  const supported = pushSupported()
  const feedback = useFeedback()
  const [busy, setBusy] = useState(false)
  const toggle = async (next: boolean) => {
    setBusy(true)
    feedback.set(null)
    try {
      feedback.set({ ok: true, text: await (next ? enablePush() : disablePush()) })
    } catch (e) {
      feedback.set({ ok: false, text: message(e) })
    }
    setBusy(false)
  }
  return (
    <Group title="This device">
      <Item label="Push notifications" note={supported ? 'Notifications reach this device even when Vocorum is closed.' : 'This browser can’t receive push notifications. On iPhone, add Vocorum to the Home Screen first.'}>
        <Switch label="Push notifications on this device" checked={on} disabled={busy || (!supported && !on)} onChange={(v) => void toggle(v)} />
      </Item>
      {on && (
        <Item label="Test" note="Sends a notification to this device now.">
          <button className="button medium" onClick={() => void feedback.run(async () => {
            const r = await api.pushTest()
            if (!r.sent) throw new Error('The test could not be delivered.')
          }, 'Test sent to this device.')}>
            Send a test
          </button>
        </Item>
      )}
      <Feedback text={feedback.text} />
    </Group>
  )
}

function NotificationsPage({ state }: { state: HubState }) {
  const guild = currentGuild(state)
  return (
    <Page title="Notifications">
      <ServerDefault state={state} guildId={guild.id} guildName={guild.name} />
      <PushGroup state={state} />
      <Overrides state={state} />
    </Page>
  )
}

// Each tile previews its theme: the frame colour on the left, the chat on the right, the accent as a dot.
function ThemeTiles({ themes: THEMES, value, onChange }: { themes: ThemeInfo[]; value: Theme; onChange: (theme: Theme) => void }) {
  return (
    <div className="settings-themes" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <label key={t.id} className={`settings-theme${value === t.id ? ' on' : ''}`}>
          <input type="radio" name="theme" value={t.id} checked={value === t.id} onChange={() => onChange(t.id)} />
          <span className="settings-theme-tile" aria-hidden="true" style={{ '--tile-frame': t.frame, '--tile-chat': t.chat, '--tile-accent': t.accent } as CSSProperties}>
            {value === t.id && (
              <svg className="settings-theme-check" viewBox="0 0 24 24">
                <path d="M6 12.5l4 4L18 8" />
              </svg>
            )}
          </span>
          <span className="settings-theme-label">{t.label}</span>
        </label>
      ))}
    </div>
  )
}

// A picture from this device behind the chat: choose, see it, dim it, remove it.
function Wallpaper() {
  const picture = useWallpaper()
  const [dim, setDim] = useState(savedWallpaperDim)
  const feedback = useFeedback()
  const file = useRef<HTMLInputElement>(null)
  return (
    <>
      <Item label="Wallpaper" note="A picture from this device behind the messages, dimmed so the text stays readable. It stays on this device and goes when you log out.">
        <input ref={file} type="file" accept="image/*" hidden aria-label="Wallpaper picture" onChange={(e) => {
          const picked = e.target.files?.[0]
          e.target.value = ''
          if (picked) void feedback.run(() => setWallpaper(picked))
        }} />
        <div className="settings-actions">
          {picture && (
            <button className="button medium danger" onClick={() => void feedback.run(removeWallpaper)}>
              Remove
            </button>
          )}
          <button className="button medium" onClick={() => file.current?.click()}>
            {picture ? 'Change picture' : 'Choose picture'}
          </button>
        </div>
      </Item>
      {picture && (
        <>
          <div className="wallpaper-preview" role="img" aria-label="Wallpaper preview" />
          <Item stack label="Dim the picture" note="How much of the chat's own colour covers it.">
            <Slider label="Dim the picture" value={dim} stops={WALLPAPER_DIMS} unit="%" onChange={(d) => { setDim(d); setWallpaperDim(d) }} />
          </Item>
        </>
      )}
      <Feedback text={feedback.text} />
    </>
  )
}

function AppearancePage() {
  const [theme, setTheme] = useState(savedTheme)
  // The accent, apart from the theme: a preset, a colour of his own, or (null) the theme's own.
  const [accent, setAccent] = useState(savedAccent)
  const [hexText, setHexText] = useState<string | null>(null)
  const [backdrop, setBackdrop] = useState(savedChatBackground)
  const setChatBackground = (next: Partial<ChatBackground>) => {
    const value = { ...backdrop, ...next }
    setBackdrop(value)
    saveChatBackground(value, backdrop)
  }
  const columns = useColumns()
  const linked = useLinkedList()
  const pick = (value: string | null) => {
    setAccent(value)
    setHexText(null)
    saveAccent(value)
  }
  const isCustom = accent !== null && !(accent in ACCENT_PRESETS)
  // Custom is open while a colour of his own is chosen, or once he clicks its swatch.
  const [customOpen, setCustomOpen] = useState(isCustom)
  // With nothing chosen the ring is on the theme's own colour.
  const ringed = chosenAccent(accent)
  const customHex = isCustom ? accent : accentHex(ringed)
  const typeHex = (text: string) => {
    setHexText(text)
    const clean = text.replace(/[^0-9a-f]/gi, '').toLowerCase()
    if (/^[0-9a-f]{6}$/.test(clean)) pick(`#${clean}`)
  }
  const pickTheme = (value: Theme) => {
    setTheme(value)
    applyTheme(value)
    // The backdrop he has not chosen follows the theme: its switches show the new theme's own.
    setBackdrop(savedChatBackground())
  }
  // What this build can show: a theme is listed once its colours are in the app.
  const offered = themes()
  const colourThemes = gradients()
  const [auto, setAuto] = useState(sameAsDevice)
  const [gradient, setGradient] = useState(savedGradient)
  const pickGradient = (id: string | null) => {
    setGradient(id)
    applyGradient(id)
    setTheme(savedTheme())
    setBackdrop(savedChatBackground())
  }
  const side = columns.side
  return (
    <Page title="Appearance">
      <Group title="Themes" note="Vocorum is the default look; the others are Discord’s themes, under its names. Saved on this device.">
        {offered.some((t) => t.light) && (
          <Item label="Same as device theme" note="Light while your device is in its light mode; the theme picked below otherwise.">
            <Switch label="Same as device theme" checked={auto} onChange={(on) => { setAuto(on); setSameAsDevice(on) }} />
          </Item>
        )}
        <ThemeTiles themes={offered} value={theme} onChange={pickTheme} />
      </Group>
      {colourThemes.length > 0 && (
        <Group title="Colour themes" note="Discord’s colour themes, each over the theme it was made for. Saved on this device.">
          <div className="settings-themes swatches" role="radiogroup" aria-label="Colour theme">
            {[{ id: null, label: 'None', swatch: 'var(--bg-2)' }, ...colourThemes].map((g) => (
              <label key={g.id ?? 'none'} className={`settings-theme${gradient === g.id ? ' on' : ''}`} title={g.label}>
                <input type="radio" name="theme-gradient" value={g.id ?? ''} checked={gradient === g.id} aria-label={g.label} onChange={() => pickGradient(g.id)} />
                <span className="settings-theme-tile swatch" aria-hidden="true" style={{ background: g.swatch }}>
                  {gradient === g.id && (
                    <svg className="settings-theme-check" viewBox="0 0 24 24">
                      <path d="M6 12.5l4 4L18 8" />
                    </svg>
                  )}
                </span>
              </label>
            ))}
          </div>
        </Group>
      )}
      <Group title="Accent colour" note={accent === null ? 'Used for the selection, focus and highlights. It follows the theme until you pick one; a pick holds in every theme. Saved on this device.' : 'Used for the selection, focus and highlights, in every theme. Saved on this device.'} action={accent !== null ? <button className="button small" onClick={() => (pick(null), setCustomOpen(false))}>Use the theme’s colour</button> : undefined}>
        <div className="accent-swatches" role="radiogroup" aria-label="Accent colour">
          {ACCENT_SWATCHES.map(({ id, name, hex }) => (
            <button key={id} type="button" role="radio" aria-checked={ringed === id} aria-label={name} title={name} className={`accent-swatch${ringed === id ? ' on' : ''}`} style={{ '--swatch': hex } as CSSProperties} onClick={() => (pick(id), setCustomOpen(false))} />
          ))}
          <button type="button" role="radio" aria-checked={ringed === 'custom'} aria-label="Custom" title="Custom" className={`accent-swatch custom${ringed === 'custom' ? ' on' : ''}`} style={isCustom ? ({ '--swatch': accent } as CSSProperties) : undefined} onClick={() => (setCustomOpen(true), isCustom || pick(customHex))}>
            <Icon name="pencil" size={14} />
          </button>
        </div>
        {customOpen && isCustom && (
          <div className="accent-custom">
            <label className="colour-swatch custom on" style={{ background: accent }} title="Pick a colour">
              <input type="color" value={accent} aria-label="Accent colour: custom" onChange={(e) => pick(e.target.value.toLowerCase())} />
              <Icon name="pencil" size={14} className="colour-pen" />
            </label>
            <label className="colour-hex">
              <span>#</span>
              <input type="text" inputMode="text" maxLength={7} value={hexText ?? accent.replace('#', '')} aria-label="Accent colour: hex" spellCheck={false} onChange={(e) => typeHex(e.target.value)} onBlur={() => setHexText(null)} />
            </label>
          </div>
        )}
      </Group>
      <Group title="Chat background" note="Behind the messages, in every theme. When both are on, the gradient sits over the dots. Saved on this device.">
        <Item label="Dot pattern" note="A faint grid of dots across the chat.">
          <Switch label="Dot pattern" checked={backdrop.dots} onChange={(dots) => setChatBackground({ dots })} />
        </Item>
        <Item label="Background gradient" note="A soft glow in the top corner, coloured for each channel.">
          <Switch label="Background gradient" checked={backdrop.gradient} onChange={(gradient) => setChatBackground({ gradient })} />
        </Item>
        <Wallpaper />
      </Group>
      <Group title="Layout">
        <Item label="Column widths" note={`Channel list ${side.collapsed ? 'folded' : `${side.width} px`}, server list ${columns.rail.collapsed ? 'folded' : 'open'}. Reset puts both back open at their default widths.`}>
          <button className="button medium" onClick={resetColumns}>
            Reset
          </button>
        </Item>
        <Item stack label="Linked sessions in the channel list" note="Folded keeps them behind a count on the open thread’s row until you click it. Always shown lists them under the thread as it opens. Saved on this device.">
          <Radios
            name="linked-list"
            label="Linked sessions in the channel list"
            value={linked}
            onChange={saveLinkedList}
            options={[
              { id: 'folded', label: 'Folded' },
              { id: 'shown', label: 'Always shown' },
            ]}
          />
        </Item>
      </Group>
    </Page>
  )
}

// Discord's preview: two groups from you, drawn with the chat's own rows, so the choices
// below show as they will look.
function Preview({ state }: { state: HubState }) {
  const me = state.users.find((u) => u.id === state.me.id)
  const name = me?.global_name ?? me?.username ?? 'You'
  const time = clock(new Date().toISOString())
  const text = (t: string) => (
    <div className="markdown">
      <div className="paragraph">{t}</div>
    </div>
  )
  const first = (t: string) => (
    <div className="message">
      <div className="message-body">
        <div className="message-head">
          <span className="author-avatar">
            <Avatar id={state.me.id} name={name} size="inline" version={me?.avatar} />
          </span>
          <span className="author" style={me?.color != null ? { color: hex(me.color) } : undefined}>
            {name}
          </span>
          <span className="message-time">{time}</span>
        </div>
        {text(t)}
      </div>
    </div>
  )
  return (
    <div className="settings-preview" aria-label="Preview">
      {first('This is how messages look on this device.')}
      <div className="message compact">
        <span className="row-time">{time}</span>
        <div className="message-body">{text('A second message joins the same group.')}</div>
      </div>
      {first('A new group starts after the space you choose.')}
    </div>
  )
}

function AccessibilityPage({ state }: { state: HubState }) {
  const [display, setDisplay] = useState(savedDisplay)
  const set = (next: Partial<Display>) => {
    const value = { ...display, ...next }
    setDisplay(value)
    saveDisplay(value)
  }
  return (
    <Page title="Accessibility">
      <div className="settings-preview-label">Preview</div>
      <Preview state={state} />
      <Group title="Text readability" note="Saved on this device.">
        <Item stack label="Text size in chat" note="Adjust the size of the chat font.">
          <Slider label="Text size in chat" value={display.chatFont} stops={CHAT_FONTS} onChange={(chatFont) => set({ chatFont })} />
        </Item>
      </Group>
      <ReduceMotion />
      <Group title="Visual density" note="Saved on this device.">
        <Item stack label="Chat message display" note="Change the appearance of chat messages. Compact puts the time and name on the line of the text and hides avatars.">
          <Radios
            name="message-display"
            label="Chat message display"
            value={display.messages}
            onChange={(messages) => set({ messages })}
            options={[
              { id: 'default', label: 'Default' },
              { id: 'compact', label: 'Compact' },
            ]}
          />
        </Item>
        <Item stack label="Space between message groups" note="Adjust the spacing between message groups.">
          <Slider label="Space between message groups" value={display.groupSpace} stops={GROUP_SPACES} onChange={(groupSpace) => set({ groupSpace })} />
        </Item>
      </Group>
    </Page>
  )
}

function PrivacyPage({ state, server }: { state: HubState; server?: string }) {
  const privacy = state.privacy ?? { show_presence: true, show_activity: true }
  const feedback = useFeedback()
  const set = (body: { show_presence?: boolean; show_activity?: boolean }) => void feedback.run(() => api.patchMe(body).then(() => store.loadState()))
  return (
    <Page title={server ? 'Privacy settings' : 'Privacy'}>
      <Group note={server ? `These apply on every server on this hub, ${server} included.` : 'What other people on this hub see about you. Bots and the hub owner’s services are not affected.'}>
        <Item label="Show my status" note="Others see you as online or away. Off, you always look offline.">
          <Switch label="Show my status" checked={privacy.show_presence} disabled={!state.privacy} onChange={(v) => set({ show_presence: v })} />
        </Item>
        <Item label="Show where I am" note="Others see which channel you have open, and only channels they can see themselves.">
          <Switch label="Show where I am" checked={privacy.show_activity} disabled={!state.privacy || !privacy.show_presence} onChange={(v) => set({ show_activity: v })} />
        </Item>
        <Feedback text={feedback.text} />
      </Group>
      {!server && <LinkPreviews state={state} />}
      {!server && <UseRecording state={state} />}
      {!server && recordsUse(state) && state.telemetry === true && <FeltWrong />}
    </Page>
  )
}

// Who is shown the recording switch: the hub's owner, on a hub that can record.
const recordsUse = (state: HubState) => state.hub_owner === true && state.features?.includes('telemetry') === true

// Recording how the hub's owner uses the app (docs/telemetry.md): his switch, on until he turns it
// off (the hub's default, a choice he made wins), and erasing what his hub kept. The switch shows the store's value, which follows the hub's
// TELEMETRY event, so a change made on another of his devices shows here at once; the hub's answer
// to his own change goes the same way, in case the event is late.
function UseRecording({ state }: { state: HubState }) {
  const feedback = useFeedback()
  const [erasing, setErasing] = useState(false)
  if (!recordsUse(state)) return null
  return (
    <Group title="How you use the app">
      <Item label="Record how I use the app" note="Records your taps, clicks, scrolls and which screens you open, on your own devices only, until you turn it off. It is kept on your hub only and sent nowhere else. It never records typed text, message content or which thread.">
        <Switch label="Record how I use the app" checked={state.telemetry === true} onChange={(on) => void feedback.run(() => api.setTelemetry(on).then((answer) => store.apply('TELEMETRY', answer)))} />
      </Item>
      {erasing ? (
        <Confirm text="Erase everything recorded so far? This can’t be undone." action="Erase" onCancel={() => setErasing(false)} onConfirm={() => void feedback.run(async () => {
          await api.eraseTelemetry()
          setErasing(false)
        }, 'What was recorded is erased.')} />
      ) : (
        <Item label="Erase what was recorded" note="Removes everything recorded so far from your hub.">
          <button className="button small soft-danger" onClick={() => setErasing(true)}>
            Erase
          </button>
        </Item>
      )}
      <Feedback text={feedback.text} />
    </Group>
  )
}

// A gesture as the page timed it, or a move the app timed itself (its kind starts with "native-").
const feltLine = (e: FeltMark['events'][number]) =>
  e.k.startsWith('native-')
    ? `${e.k.replace('-', ' ')}: ${e.ms ?? 0} ms, ${e.frames ?? 0} ${e.frames === 1 ? 'frame' : 'frames'}, ${e.late ?? 0} late, longest ${e.longestMs ?? 0} ms at ${e.hz ?? 0} Hz`
    : `${e.k}: ${e.ms === undefined ? 'no change' : `${e.ms} ms to the first change`}, ${e.c ?? 0} ${e.c === 1 ? 'frame' : 'frames'} lost`

// His "felt wrong" marks (a shake of his phone, telemetry.ts), the latest first, each with how the
// gestures of the seconds before it felt: from the touch to the first change, and the frames lost;
// and the app's own moves in them, as it timed them. Read once as the page opens; kinds and numbers only, as the hub keeps them.
function FeltWrong() {
  const [marks, setMarks] = useState<FeltMark[] | null>(null)
  useEffect(() => {
    let live = true
    api.feltMarks().then((answer) => live && setMarks(answer.marks), () => live && setMarks([]))
    return () => void (live = false)
  }, [])
  if (!marks?.length) return null
  return (
    <Group title="Felt wrong" note="Each time you shake your phone to say something felt wrong: the gestures of the ten seconds before.">
      {marks.map((mark) => (
        <Item key={`${mark.device}-${mark.at}`} stack label={`${clock(new Date(mark.at).toISOString())} · ${mark.name ?? 'a device'} · ${mark.app}${mark.ui ? ` · screens ${mark.ui.slice(0, 7)}` : ''}`} note={mark.events.length ? mark.events.map((e, i) => <div key={i}>{feltLine(e)}</div>) : 'No gesture in the ten seconds before.'} />
      ))}
    </Group>
  )
}

// Link previews the hub makes for messages sent here (its owner's switch), and the small notes on
// previews from outside the hub that this device can bring back after "Don't show again".
function LinkPreviews({ state }: { state: HubState }) {
  const feedback = useFeedback()
  const [notesHidden, setNotesHidden] = useState(previewInfoHidden)
  const hubSide = state.hub_owner === true && state.features?.includes('link-previews') === true
  if (!hubSide && !notesHidden) return null
  return (
    <Group title="Link previews" note="A preview shows a link's title, text and picture. To make one, your hub visits the page itself, so the site sees a visit from your hub; your devices never contact it.">
      {hubSide && (
        <Item label="Link previews" note="For links sent in Vocorum, on every server on this hub. Off, new messages get no preview; ones already made stay.">
          <Switch label="Link previews" checked={state.link_previews !== false} onChange={(v) => void feedback.run(() => api.setLinkPreviews(v).then(() => store.loadState()))} />
        </Item>
      )}
      {notesHidden && (
        <Item label="Notes on previews" note="The small i on previews and pictures from other sites is hidden on this device.">
          <button className="button small" onClick={() => (showPreviewInfoAgain(), setNotesHidden(false))}>
            Show again
          </button>
        </Item>
      )}
      <Feedback text={feedback.text} />
    </Group>
  )
}

// --- server settings

function ServerPage({ state }: { state: HubState }) {
  const guild = currentGuild(state)
  const allowed = can(P.MANAGE_GUILD, null, guild.id)
  const icon = useFeedback()
  const applyGuild = (g: { id: string; name: string; icon?: string | null }) => store.apply('GUILD_UPDATE', g)
  const upload = (file: File) => {
    if (file.size > IMAGE_LIMIT) return icon.set({ ok: false, text: 'Pick an image under 4 MB.' })
    void icon.run(() => api.setGuildIcon(guild.id, file).then(applyGuild), 'Icon updated.')
  }
  return (
    <Page title="Server overview">
      <Group note={allowed ? undefined : 'You need Manage server to change these.'}>
        <div className="settings-server">
          <span className="settings-server-icon">{guild.icon ? <img src={`/client/guild-icons/${guild.id}?v=${guild.icon}`} alt="" /> : <span>{guild.name.slice(0, 1).toUpperCase()}</span>}</span>
          <div className="settings-item-text">
            <div className="settings-label">Server icon</div>
            <div className="settings-item-note">PNG, JPEG, GIF or WebP, up to 4 MB. Square works best.</div>
          </div>
          <div className="settings-actions">
            {guild.icon && allowed && (
              <button className="button small soft-danger" onClick={() => void icon.run(() => api.setGuildIcon(guild.id, null).then(applyGuild), 'Icon removed.')}>
                Remove
              </button>
            )}
            <ImagePicker label={guild.icon ? 'Change icon' : 'Upload icon'} onPick={upload} disabled={!allowed} size="small" />
          </div>
        </div>
        <Feedback text={icon.text} />
        <TextSetting label="Server name" value={guild.name} max={100} disabled={!allowed} onSave={(v) => api.patchGuild(guild.id, { name: v }).then(applyGuild)} />
      </Group>
      <HubDiscordCopy state={state} />
    </Page>
  )
}

function CreateChannel({ guildId, categories, category, onDone }: { guildId: string; categories: Channel[]; category: boolean; onDone: () => void }) {
  const [name, setName] = useState('')
  const [type, setType] = useState<0 | 2 | 5 | 15>(0)
  const [parent, setParent] = useState('')
  const [secret, setSecret] = useState(false)
  const feedback = useFeedback()
  const me = store.data.state?.me.id ?? ''
  // Private: @everyone can't view it, you can; add roles or members in its Permissions.
  const permission_overwrites = secret ? [{ id: guildId, type: 0 as const, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: me, type: 1 as const, allow: String(P.VIEW_CHANNEL), deny: '0' }] : undefined
  const create = () =>
    void feedback.run(async () => {
      const channel = await api.createChannel(guildId, category ? { name: name.trim(), type: 4, permission_overwrites } : { name: name.trim(), type, parent_id: parent || null, permission_overwrites })
      store.apply('CHANNEL_CREATE', channel)
      onDone()
    })
  return (
    <form
      className="settings-create"
      aria-label={category ? 'Create category' : 'Create channel'}
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) create()
      }}
    >
      <div className="settings-heading">{category ? 'Create category' : 'Create channel'}</div>
      <label className="settings-field">
        <span className="settings-label">{category ? 'Category name' : 'Channel name'}</span>
        <input className="settings-input" value={name} maxLength={100} autoFocus placeholder={category ? 'New category' : 'new-channel'} onChange={(e) => setName(e.target.value)} />
        {!category && <span className="settings-item-note">Lower case with dashes: “My Project” becomes my-project.</span>}
      </label>
      {!category && (
        <div className="settings-two">
          <label className="settings-field">
            <span className="settings-label">Type</span>
            <select className="settings-input" value={type} onChange={(e) => setType(Number(e.target.value) as 0 | 2 | 5 | 15)}>
              {CHANNEL_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label className="settings-field">
            <span className="settings-label">Category</span>
            <select className="settings-input" value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <Item label={category ? 'Private category' : 'Private channel'} note="Only you can see it at first. Add roles or members in its Permissions.">
        <Switch label={category ? 'Private category' : 'Private channel'} checked={secret} onChange={setSecret} />
      </Item>
      <Feedback text={feedback.text} />
      <div className="settings-actions">
        <button type="button" className="button medium" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="button medium success" disabled={!name.trim()}>
          Create
        </button>
      </div>
    </form>
  )
}

function ChannelsPage({ state }: { state: HubState }) {
  const guild = currentGuild(state)
  const [creating, setCreating] = useState<'channel' | 'category' | null>(null)
  const feedback = useFeedback()
  const inGuild = (c: Channel) => (c.guild_id ?? state.guild.id) === guild.id
  const byPosition = (a: Channel, b: Channel) => (a.position ?? 0) - (b.position ?? 0)
  const categories = state.channels.filter((c) => c.type === 4 && inGuild(c)).sort(byPosition)
  const channels = state.channels.filter((c) => c.type !== 4 && inGuild(c)).sort(byPosition)
  const groups = [{ category: null as Channel | null, list: channels.filter((c) => !c.parent_id || !categories.some((k) => k.id === c.parent_id)) }, ...categories.map((category) => ({ category, list: channels.filter((c) => c.parent_id === category.id) }))]
  const move = (list: Channel[], index: number, by: -1 | 1) =>
    void feedback.run(async () => {
      const next = [...list]
      const [item] = next.splice(index, 1)
      next.splice(index + by, 0, item!)
      const { channels: moved } = await api.reorderChannels(guild.id, next.map((c, i) => ({ id: c.id, position: i })))
      for (const c of moved) store.apply('CHANNEL_UPDATE', c)
    })
  const row = (c: Channel, list: Channel[], index: number) => (
    <div key={c.id} className={`settings-channel${c.type === 4 ? ' category' : ''}`}>
      {c.type !== 4 && <Icon name={c.type === 15 ? 'threads' : c.type === 5 ? 'feed' : 'hash'} size={18} />}
      <div className="settings-item-text">
        <div className="settings-label">{c.name}</div>
        {topicText(c.topic) && <div className="settings-item-note">{topicText(c.topic)}</div>}
      </div>
      <div className="settings-row-tools">
        <button className="icon-button" disabled={index === 0} onClick={() => move(list, index, -1)} aria-label={`Move ${c.name} up`} title="Move up">
          <Icon name="down" size={16} className="settings-up" />
        </button>
        <button className="icon-button" disabled={index === list.length - 1} onClick={() => move(list, index, 1)} aria-label={`Move ${c.name} down`} title="Move down">
          <Icon name="down" size={16} />
        </button>
        <button className="icon-button" onClick={() => sessionActions.channelSettings?.(c.id)} aria-label={`Edit ${c.name}`} title="Edit">
          <Icon name="gear" size={16} />
        </button>
      </div>
    </div>
  )
  return (
    <Page title="Channels">
      <Group
        note={`Channels and categories in ${guild.name}. Bots see every change through the gateway, as on Discord.`}
        action={!creating && (
          <>
            <button className="button small" onClick={() => setCreating('category')}>
              Create category
            </button>
            <button className="button small success" onClick={() => setCreating('channel')}>
              Create channel
            </button>
          </>
        )}
      >
        {creating && <CreateChannel guildId={guild.id} categories={categories} category={creating === 'category'} onDone={() => setCreating(null)} />}
        <Feedback text={feedback.text} />
      </Group>
      {groups.map(({ category, list }) =>
        !category && list.length === 0 ? null : (
          <section key={category?.id ?? 'none'} className="settings-channel-group" aria-label={category?.name ?? 'No category'}>
            {category ? row(category, categories, categories.indexOf(category)) : <div className="settings-channel-head">No category</div>}
            {list.map((c, i) => row(c, list, i))}
            {category && list.length === 0 && <p className="settings-empty">No channels in this category.</p>}
          </section>
        ),
      )}
    </Page>
  )
}

function ServerNotificationsPage({ state }: { state: HubState }) {
  const guild = currentGuild(state)
  const own = state.notifications?.settings[guild.id]
  const muted = mutedText(own?.muted_until ?? null)
  return (
    <Page title="Notification settings">
      <ServerDefault state={state} guildId={guild.id} guildName={guild.name} />
      <Group title="Mute server" note="A muted server sends no notifications, whatever its channels say.">
        <MuteControl scopeId={guild.id} muted={muted} label="Mute server" />
      </Group>
      <Overrides state={state} guildId={guild.id} />
    </Page>
  )
}

function MuteControl({ scopeId, muted, label }: { scopeId: string; muted: string | null; label: string }) {
  const feedback = useFeedback()
  const set = (until: number | null) => void feedback.run(() => store.setNotification(scopeId, { muted_until: until }))
  return (
    <>
      <Item label={muted ?? 'Not muted'}>
        {muted ? (
          <button className="button medium" onClick={() => set(null)}>
            Unmute
          </button>
        ) : (
          <select className="settings-input settings-select" aria-label={label} value="" onChange={(e) => e.target.value && set(Date.now() + Number(e.target.value))}>
            <option value="">Mute for…</option>
            {(['15 minutes', '1 hour', '8 hours', '24 hours'] as const).map((d) => (
              <option key={d} value={MUTE_FOR[d]}>{d}</option>
            ))}
            <option value={FOREVER}>Until I turn it back on</option>
          </select>
        )}
      </Item>
      <Feedback text={feedback.text} />
    </>
  )
}

// Reduce motion, as Discord's: on, animations and glides stop whatever the system says; off, the
// app follows the system's setting (motion.ts).
function ReduceMotion() {
  const [on, setOn] = useState(reduceMotionChosen)
  const system = useMediaQuery('(prefers-reduced-motion: reduce)') && !on
  return (
    <Group title="Motion" note="Saved on this device.">
      <Item label="Reduce motion" note={on ? 'Animations and glides are off.' : system ? 'Off here, but your system asks for reduced motion, so animations are off anyway.' : 'Follows your system setting, which allows animations.'}>
        <Switch label="Reduce motion" checked={on} onChange={(v) => { setReduceMotion(v); setOn(v) }} />
      </Item>
    </Group>
  )
}

// Discord's Advanced page: Developer Mode, kept on this device.
function AdvancedPage() {
  const [on, setOn] = useState(developerMode)
  return (
    <Page title="Advanced">
      <Group note="Saved on this device.">
        <Item label="Developer Mode" note="Shows menu items for people writing bots, such as Copy Message ID.">
          <Switch label="Developer Mode" checked={on} onChange={(v) => { setDeveloperMode(v); setOn(v) }} />
        </Item>
      </Group>
    </Page>
  )
}

// Discord's two groups: what is about you (User Settings), and how this app behaves (App Settings).
const USER_SECTIONS: NavItem[] = [
  { id: 'account', label: 'My Account', icon: 'user', keywords: 'profile display name username avatar picture name colour color device name' },
  { id: 'devices', label: 'Devices', icon: 'phone', keywords: 'sessions sign out rename pair pairing code qr new device' },
  { id: 'privacy', label: 'Privacy', icon: 'eye', keywords: 'show my status online offline show where i am activity presence' },
  { id: 'secrets', label: 'Secrets', icon: 'key', keywords: 'vault password api key token secret agent environment' },
]
const APP_SECTIONS: NavItem[] = [
  { id: 'appearance', label: 'Appearance', icon: 'palette', keywords: 'theme vocorum og dark accent colour color cyan pink chat background dot pattern dots gradient layout column widths reduced motion' },
  { id: 'accessibility', label: 'Accessibility', icon: 'accessibility', keywords: 'text readability text size in chat font scaling visual density chat message display default compact cozy avatars space between message groups spacing preview' },
  { id: 'notifications', label: 'Notifications', icon: 'bell', keywords: 'server default all messages only mentions nothing push test custom mute' },
  { id: 'advanced', label: 'Advanced', icon: 'code', keywords: 'developer mode copy message id' },
  { id: 'updates', label: 'Updates', icon: 'download', keywords: 'check for updates update automatically version' },
]
const SERVER_SECTIONS: NavItem[] = [
  { id: 'server', label: 'Overview', icon: 'server', keywords: 'server name server icon' },
  { id: 'channels', label: 'Channels', icon: 'hash', keywords: 'create channel category topic voice forum announcement' },
  { id: 'server-notifications', label: 'Notification settings', icon: 'bell', keywords: 'server default all messages only mentions nothing mute server custom' },
  { id: 'server-privacy', label: 'Privacy settings', icon: 'eye', keywords: 'show my status show where i am activity presence' },
  { id: 'roles', label: 'Roles', icon: 'shield', keywords: 'role name role colour color everyone mention members separately' },
  { id: 'members', label: 'Members', icon: 'members', keywords: 'invite a person people kick' },
  { id: 'permissions', label: 'Permissions', icon: 'key', keywords: 'everyone manage channels roles send messages administrator' },
]
const ALIASES: Record<string, string> = { overview: 'server', profile: 'account', 'my-account': 'account' }
const toSection = (id?: string) => {
  const s = id ? (ALIASES[id] ?? id) : undefined
  return s && [...USER_SECTIONS, ...APP_SECTIONS, ...SERVER_SECTIONS].some((i) => i.id === s) ? s : null
}

export function Settings({ initial, onClose }: { initial?: string; onClose: () => void }) {
  const state = useStore((d) => d.state)
  const phone = usePhone()
  const [picked, setPicked] = useState<string | null>(() => toSection(initial) ?? (isPhone() ? null : 'account'))
  if (!state) return null
  const section = picked ?? (phone ? null : 'account')
  const guild = currentGuild(state)
  const user: NavGroup[] = [
    // The owner's Privacy also holds his recording switch: only his search knows its words.
    { heading: 'User Settings', items: recordsUse(state) ? USER_SECTIONS.map((i) => (i.id === 'privacy' ? { ...i, keywords: `${i.keywords} record how i use the app recording erase what was recorded` } : i)) : USER_SECTIONS },
    // Updates: this app's on desktop, the hub's own for its owner.
    { heading: 'App Settings', items: APP_SECTIONS.filter((i) => i.id !== 'updates' || desktopUpdates || state.hub_owner === true) },
    ...(signedIn.local ? [] : [{ items: [{ id: 'signout', label: 'Log Out', icon: 'signout' as const, red: true, run: askLogOut }] }]),
  ]
  // Channels, roles and permissions only for people who may manage them, like Discord.
  const server: NavGroup = { heading: guild.name, items: SERVER_SECTIONS.filter((i) => (i.id === 'channels' ? can(P.MANAGE_CHANNELS, null, guild.id) : i.id === 'roles' || i.id === 'permissions' ? can(P.MANAGE_ROLES, null, guild.id) : true)) }
  // Desktop splits them as Discord does: user settings in a dialog, server settings full-screen
  // (opened from the server menu). Phones keep one list with both.
  const serverSection = SERVER_SECTIONS.some((i) => i.id === section)
  const groups: NavGroup[] = phone ? [user[0]!, user[1]!, server, ...user.slice(2)] : serverSection ? [server] : user
  const page =
    section === 'account' ? <AccountPage state={state} />
    : section === 'devices' ? <DevicesPage />
    : section === 'notifications' ? <NotificationsPage state={state} />
    : section === 'appearance' ? <AppearancePage />
    : section === 'accessibility' ? <AccessibilityPage state={state} />
    : section === 'updates' ? <UpdatesPage />
    : section === 'privacy' ? <PrivacyPage state={state} />
    : section === 'secrets' ? <SecretsPage />
    : section === 'advanced' ? <AdvancedPage />
    : section === 'server' ? <ServerPage state={state} />
    : section === 'channels' ? <ChannelsPage state={state} />
    : section === 'server-notifications' ? <ServerNotificationsPage state={state} />
    : section === 'server-privacy' ? <PrivacyPage state={state} server={guild.name} />
    : section === 'roles' ? <RolesPage state={state} />
    : section === 'members' ? <MembersPage state={state} />
    : section === 'permissions' ? <ServerPermissionsPage state={state} />
    : null
  return (
    <Shell label={phone ? 'Settings' : serverSection ? 'Server settings' : 'User Settings'} groups={groups} section={section} onSection={setPicked} title="Settings" onClose={onClose} dialog={!phone && !serverSection} footer={(phone || !serverSection) && <AppVersion />}>
      {page}
    </Shell>
  )
}

// --- channel settings (Discord's Edit Channel)

// What a project channel says about its workspace: the folder in its topic, the
// machine its category is named after, and model or agent when the topic names one.
function workspace(state: HubState, channel: Channel) {
  const topic = channel.topic ?? ''
  const folder = /(?:^|\s)((?:~|\/)[^\s]*)/.exec(topic)?.[1] ?? null
  const model = /\bmodel[:=]\s*([^\s,;]+)/i.exec(topic)?.[1] ?? null
  const agent = /\bagent[:=]\s*([^\s,;]+)/i.exec(topic)?.[1] ?? null
  const category = channel.parent_id ? state.channels.find((c) => c.id === channel.parent_id)?.name : null
  return { folder, model, agent, machine: category ?? null }
}

function ChannelOverview({ state, channel }: { state: HubState; channel: Channel }) {
  const thread = THREAD_TYPES.has(channel.type)
  const category = channel.type === 4
  const session = useStore((d) => d.sessions[channel.id])
  const feedback = useFeedback()
  const apply = (c: Channel) => store.apply(thread ? 'THREAD_UPDATE' : 'CHANNEL_UPDATE', c)
  const categories = state.channels.filter((c) => c.type === 4 && c.guild_id === channel.guild_id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  const ws = workspace(state, channel)
  const editable = can(thread ? P.MANAGE_THREADS : P.MANAGE_CHANNELS, channel)
  const tagsFeedback = useFeedback()
  const parent = thread ? state.channels.find((c) => c.id === channel.parent_id) : undefined
  const forumPost = parent && FORUM_TYPES.has(parent.type) && parent.available_tags?.length ? parent : undefined
  const facts = thread
    ? [
        ['Project', session?.project],
        ['Machine', session?.machine],
        ['State', session?.state],
        ['Lifecycle', channel.lifecycle ? `${LIFECYCLE_TEXT[channel.lifecycle]}: ${LIFECYCLE_NOTE[channel.lifecycle].toLowerCase()}` : undefined],
      ]
    : category
      ? []
      : [
          ['Project folder', ws.folder],
          ['Machine', ws.machine],
          ['Model', ws.model],
          ['Agent', ws.agent],
          ['Sessions', String(state.threads.filter((t) => t.parent_id === channel.id).length)],
        ]
  const shown = facts.filter((f): f is [string, string] => Boolean(f[1]))
  // Thread names that last: the first title, and (when there was more than that one) every name
  // before this one, oldest first.
  const named = Boolean(state.features?.includes('thread-names'))
  const was = thread ? wasTitle(channel) : null
  const earlier = thread ? (channel.title_history ?? []).slice(0, -1) : []
  return (
    <Page title="Overview">
      <Group note={editable ? undefined : `You need ${thread ? 'Manage threads' : 'Manage channels'} to change these.`}>
        <TextSetting label={thread ? 'Thread name' : category ? 'Category name' : 'Channel name'} note={thread || category ? undefined : 'Lower case with dashes: “My Project” becomes my-project.'} value={channel.name ?? ''} max={100} disabled={!editable} onSave={(v) => api.patchChannel(channel.id, { name: v }).then(apply)} />
        {/* The first title under the name, unless the list of earlier names below already says it. */}
        {thread && was && earlier.length <= 1 && <div className="settings-was">was: {was}</div>}
        {thread && named && (
          <TextSetting label="Role" note="One line saying what this thread is for. It shows under the name in the channel list." value={channel.role_line ?? ''} max={200} allowEmpty disabled={!editable && channel.owner_id !== state.me.id} placeholder="What this thread is for" onSave={(v) => api.patchThread(channel.id, { role_line: v.trim() || null }).then(apply)} />
        )}
        {thread && earlier.length > 1 && (
          <Item label="Earlier names" stack>
            <ol className="settings-names">
              {earlier.map((t) => (
                <li key={t.at + t.name}>
                  <span>{plain(t.name)}</span>
                  <time className="num" dateTime={t.at} title={new Date(t.at).toLocaleString()}>{new Date(t.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</time>
                </li>
              ))}
            </ol>
          </Item>
        )}
        {!thread && !category && (
          <TextSetting label="Topic" note="Shown in the channel header. For a project channel, its folder goes here." value={channel.topic ?? ''} max={1024} multiline allowEmpty disabled={!editable} placeholder="What this channel is for" onSave={(v) => api.patchChannel(channel.id, { topic: v || null }).then(apply)} />
        )}
        {!thread && !category && (
          <Item label="Category">
            <select
              className="settings-input settings-select"
              aria-label="Category"
              disabled={!editable}
              value={channel.parent_id ?? ''}
              onChange={(e) => void feedback.run(() => api.patchChannel(channel.id, { parent_id: e.target.value || null }).then(apply))}
            >
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Item>
        )}
        {forumPost && (
          <Item label="Tags" note={`Up to ${MAX_POST_TAGS} of the forum's tags.`} stack>
            <TagPicker forum={forumPost} picked={channel.applied_tags ?? []} disabled={!editable && channel.owner_id !== state.me.id} onChange={(ids) => void feedback.run(() => api.patchChannel(channel.id, { applied_tags: ids }).then(apply))} />
          </Item>
        )}
        <Feedback text={feedback.text} />
      </Group>
      {FORUM_TYPES.has(channel.type) && (
        <Group title="Tags" note={can(P.MANAGE_CHANNELS, channel) ? `Up to ${MAX_FORUM_TAGS} tags people add to their posts, to sort and filter them. Moderators only: just people with Manage threads can apply that tag.` : 'You need Manage channels to change the tags.'}>
          <ForumTagsEditor forum={channel} disabled={!can(P.MANAGE_CHANNELS, channel)} onError={(run) => void tagsFeedback.run(run)} />
          <Feedback text={tagsFeedback.text} />
        </Group>
      )}
      {shown.length > 0 && (
        <Group title="Workspace" note={thread ? 'The agent session in this thread, from Kimaki.' : 'Read from the topic and the category.'}>
          <dl className="settings-facts">
            {shown.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </Group>
      )}
      <ChannelDiscordCopy state={state} channel={channel} />
    </Page>
  )
}

function ChannelNotifications({ state, channel }: { state: HubState; channel: Channel }) {
  const n = state.notifications
  const own = n?.settings[channel.id]
  const now = effective(state, channel)
  const feedback = useFeedback()
  const parentLevel = effective({ ...state, notifications: n ? { ...n, settings: { ...n.settings, [channel.id]: { level: null, muted_until: null } } } : n }, channel).level
  type Choice = NotifyLevel | 'inherit'
  const options: Array<{ id: Choice; label: string; note?: string }> = [{ id: 'inherit', label: 'Use the default', note: `${LEVEL_TEXT[parentLevel]}, from the ${channel.parent_id ? 'parent' : 'server'}.` }, ...LEVELS]
  return (
    <Page title="Notifications">
      <Group title="Notify me about">
        <Radios<Choice> name="channel-level" label="Notify me about" value={own?.level ?? 'inherit'} options={options} disabled={!n} onChange={(id) => void feedback.run(() => store.setNotification(channel.id, { level: id === 'inherit' ? null : id }))} />
        <Feedback text={feedback.text} />
      </Group>
      <Group title="Mute" note={now.mutedUntil && !(own?.muted_until && own.muted_until > Date.now()) ? 'Muted through its parent or the server.' : 'A muted channel sends no notifications.'}>
        <MuteControl scopeId={channel.id} muted={mutedText(own?.muted_until ?? null)} label={`Mute ${channel.name}`} />
      </Group>
    </Page>
  )
}

function ChannelOutput({ channel }: { channel: Channel }) {
  const output = useStore(() => store.isOutput(channel))
  const locked = Boolean(channel.thread_metadata?.locked)
  return (
    <Page title="Output view">
      <Group note={`How this ${THREAD_TYPES.has(channel.type) ? 'thread' : 'channel'} reads on every device. Output feed suits bots that only report: no composer, compact rows.${locked ? ' Locked threads start as a feed.' : ''}`}>
        <Radios
          name="output"
          label="Output view"
          value={output ? 'feed' : 'chat'}
          onChange={(v) => void store.setOutput(channel, v === 'feed')}
          options={[
            { id: 'chat', label: 'Conversation', note: 'Messages with a composer, like any channel.' },
            { id: 'feed', label: 'Output feed', note: 'A read-only stream of what bots post.' },
          ]}
        />
      </Group>
    </Page>
  )
}

function ArchivePage({ channel }: { channel: Channel }) {
  const archived = Boolean(channel.thread_metadata?.archived)
  const feedback = useFeedback()
  return (
    <Page title="Archive">
      <Group title="This thread" note="Archived threads leave the channel list and come back when someone posts.">
        <Item label={archived ? 'Archived' : 'Active'}>
          <button className="button medium" onClick={() => void feedback.run(() => whenHubAnswers(() => api.patchThread(channel.id, { archived: !archived }), archived ? 'The thread was not unarchived.' : 'The thread was not archived.').then((c) => store.apply('THREAD_UPDATE', c)))}>
            {archived ? 'Unarchive' : 'Archive now'}
          </button>
        </Item>
        <Feedback text={feedback.text} />
      </Group>
      {/* TODO(hub): auto-archive after inactivity (Discord's auto_archive_duration). */}
      <Group title="Archive after inactivity">
        <Radios
          name="archive-after"
          label="Archive after inactivity"
          value="1440"
          disabled
          options={[
            { id: '60', label: '1 hour' },
            { id: '1440', label: '24 hours' },
            { id: '4320', label: '3 days' },
            { id: '10080', label: '1 week' },
          ]}
        />
        <Pending />
      </Group>
    </Page>
  )
}

function DeletePage({ state, channel }: { state: HubState; channel: Channel }) {
  const [typed, setTyped] = useState('')
  const feedback = useFeedback()
  const thread = THREAD_TYPES.has(channel.type)
  const name = channel.name ?? ''
  const threads = state.threads.filter((t) => t.parent_id === channel.id)
  const kind = thread ? 'thread' : channel.type === 4 ? 'category' : 'channel'
  const remove = () =>
    void feedback.run(async () => {
      await api.deleteChannel(channel.id)
      for (const t of threads) store.apply('THREAD_DELETE', { id: t.id })
      store.apply('CHANNEL_DELETE', { id: channel.id })
      if (location.hash === `#/c/${channel.id}` || threads.some((t) => location.hash === `#/c/${t.id}`)) location.hash = '#/overview'
    })
  return (
    <Page title={`Delete ${kind}`}>
      <Group>
        <div className="settings-danger">
          <Icon name="warn" size={20} />
          <p>
            {kind === 'category'
              ? `Deleting ${name} keeps its channels; they move out of the category.`
              : `Deleting ${thread ? plain(name) : `#${name}`} removes it and all its messages${threads.length ? `, and its ${threads.length} ${threads.length === 1 ? 'thread' : 'threads'}` : ''}, for everyone and every bot. This can’t be undone.`}
          </p>
        </div>
        <label className="settings-field">
          <span className="settings-label">Type the {kind} name to confirm</span>
          <input className="settings-input" value={typed} placeholder={name} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && typed === name && remove()} />
        </label>
        <Feedback text={feedback.text} />
        <div className="settings-actions">
          <button className="button medium danger-fill" disabled={typed !== name} onClick={remove}>
            Delete {kind}
          </button>
        </div>
      </Group>
    </Page>
  )
}

export function ChannelSettings({ channelId, initial, onClose }: { channelId: string; initial?: string; onClose: () => void }) {
  const state = useStore((d) => d.state)
  const channel = useStore(() => store.channel(channelId))
  const phone = usePhone()
  const [picked, setPicked] = useState<string | null>(() => initial ?? (isPhone() ? null : 'overview'))
  const closing = useRef(false)
  // Deleted here or elsewhere: nothing left to edit. Its layer goes, and its Back entry with it (layers.ts).
  useEffect(() => {
    if (!channel && !closing.current) {
      closing.current = true
      onClose()
    }
  }, [channel, onClose])
  if (!state || !channel) return null
  const thread = THREAD_TYPES.has(channel.type)
  const category = channel.type === 4
  const section = picked ?? (phone ? null : 'overview')
  const name = thread ? plain(channel.name ?? '') || 'untitled' : category ? (channel.name ?? '') : `#${channel.name}`
  const items: NavItem[] = [
    { id: 'overview', label: 'Overview', icon: 'info' },
    { id: 'notifications', label: 'Notifications', icon: 'bell' },
    ...(category ? [] : [{ id: 'output', label: 'Output view', icon: 'feed' as const }]),
    // Overrides are for people who can change them (Discord shows the page to them only).
    ...(can(P.MANAGE_ROLES, channel) ? [{ id: 'permissions', label: 'Permissions', icon: 'key' as const }] : []),
    ...(thread ? [{ id: 'archive', label: 'Archive', icon: 'archive' as const }] : []),
  ]
  const manage = can(thread ? P.MANAGE_THREADS : P.MANAGE_CHANNELS, channel)
  const groups: NavGroup[] = [{ heading: name, items }, ...(manage ? [{ items: [{ id: 'delete', label: `Delete ${thread ? 'thread' : category ? 'category' : 'channel'}`, icon: 'trash' as const, red: true }] }] : [])]
  const page =
    section === 'overview' ? <ChannelOverview state={state} channel={channel} />
    : section === 'notifications' ? <ChannelNotifications state={state} channel={channel} />
    : section === 'output' ? <ChannelOutput channel={channel} />
    : section === 'permissions' && can(P.MANAGE_ROLES, channel) ? <ChannelPermissionsPage state={state} channel={channel} />
    : section === 'archive' ? <ArchivePage channel={channel} />
    : section === 'delete' ? <DeletePage state={state} channel={channel} />
    : null
  return (
    <Shell label="Channel settings" groups={groups} section={section} onSection={setPicked} title={name} onClose={onClose}>
      {page}
    </Shell>
  )
}

// Mounted once by the app: opens either layer through sessionActions.
export function SettingsHost() {
  const [open, setOpen] = useState<{ kind: 'user'; section?: string; n: number } | { kind: 'channel'; id: string; section?: string; n: number } | null>(null)
  useEffect(() => {
    sessionActions.settings = (section) => setOpen({ kind: 'user', section, n: Date.now() })
    // At one of its sections too (a channel start's Add members or roles opens its Permissions).
    sessionActions.channelSettings = (id: string, section?: string) => setOpen({ kind: 'channel', id, section, n: Date.now() })
    return () => {
      delete sessionActions.settings
      delete sessionActions.channelSettings
    }
  }, [])
  if (!open) return null
  // Only this layer: a closing fade that ends after another layer opened leaves that one alone.
  const close = () => setOpen((now) => (now?.n === open.n ? null : now))
  return open.kind === 'user' ? <Settings key={open.n} initial={open.section} onClose={close} /> : <ChannelSettings key={open.n} channelId={open.id} initial={open.section} onClose={close} />
}
