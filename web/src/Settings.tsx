// Settings like Discord's: grouped sections on the left and one section on the right
// (Esc or the close button leaves). User settings are a centred dialog on a desktop, server and
// channel settings (and every settings on a touch screen) a full-screen layer. On phones it is a list that pushes a section,
// like Discord on iOS. Two layers share the shell: user and server settings, and one
// channel's settings (Discord's Edit Channel).

import { PassesPage } from './passes.tsx'
import { passesHere } from './pass-list.ts'
import { BackupPage } from './SettingsBackup.tsx'
import { SecretsPage } from './SettingsSecrets.tsx'
import { needsKnown, SetupHealthPage, takeSetupReturn } from './SettingsHealth.tsx'
import { developerMode, setDeveloperMode } from './developer.ts'
import { CreateChannelDialog } from './CreateChannel.tsx'
import { useWorksIn } from './channel-agent.ts'
import { joiningOffered } from './busy-contract.ts'
import { joinsSends, setJoinsSends } from './join.ts'
import { setUploadQuality, uploadQuality, type UploadQuality } from './photo-size.ts'
import { holdsUnsent, sendHeld, setHoldsUnsent, useHeldCount } from './unsent.ts'
import { Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Outlines } from './Outlines.tsx'
import { knownDevices, useKnown } from './known.ts'
import { createPortal, flushSync } from 'react-dom'
import { api, ApiError, signedIn, type Channel, type DeviceInfo, type FeltMark, type HubState, type NotifyLevel, type User } from './api.ts'
import { applyGradient, applyTheme, gradients, sameAsDevice, savedGradient, savedTheme, setSameAsDevice, themes, useShownTheme, useThemeLabel, type Theme } from './themes.ts'
import { iconUrl, THEME_ICON, useAppIcon, useHomeIcon } from './app-icon.ts'
import { setShowTouches, showingTouches } from './telemetry.ts'
import { removeWallpaper, savedWallpaperDim, setWallpaper, setWallpaperDim, useWallpaper, WALLPAPER_DIMS } from './chat-wallpaper.ts'
import { ACTIVITY_PAIRS, pairWords, saveActivityPair, savedActivityPair, usualPair, type ActivityPair } from './activity-colours.ts'
import { ACCENT_PRESETS, ACCENT_SWATCHES, accentHex, chosenAccent, saveAccent, savedAccent } from './accent.ts'
import { resetColumns, useColumns } from './columns.ts'
import { Avatar, GuildPicture, avatarSrc } from './Avatar.tsx'
import { CHAT_FONTS, GROUP_SPACES, playOnOpen, saveDisplay, savedDisplay, setPlayOnOpen, setUnderlineLinks, underlinesLinks, type Display } from './display.ts'
import { ShortcutRows } from './Switcher.tsx'
import { inputs, outputs, setDeaf, setInput, setMute, setNoise, setOutput, useVoice } from './voice.ts'
import { lifeOf, shownState } from './background.ts'
import { stateName } from './state-words.ts'
import { saveChatBackground, savedChatBackground, type ChatBackground } from './chat-background.ts'
import { saveLinkedList, useLinkedList } from './linked-list.ts'
import { Icon, VocorumGlyph, type IconName } from './icons.tsx'
import { SheetDismiss } from './SheetDismiss.tsx'
import { Fold, Folds } from './Fold.tsx'
import { cardGrows } from './card-grows.ts'
import { chrome, WindowFrame } from './TitleBar.tsx'
import { goTo, useBackEntry, useLayer, useModal } from './layers.ts'
import { disablePush, effective, enablePush, FOREVER, LEVEL_TEXT, MUTE_FOR, pushSupported } from './notify.ts'
import { useUpdateAction } from './HubUpdate.tsx'
import { desktopUpdates, UpdatesPage } from './UpdateCheck.tsx'
import { cameBack } from './update-press.ts'
import { appInfo, native } from './native.ts'
import { Waits } from './WaitRing.tsx'
import { sessionActions, Sheet, type SheetAt } from './Sheet.tsx'
import { PressButton, usePressed } from './PressButton.tsx'
import { arranged, holdMoves, useArranged } from './arrange.ts'
import { agentless } from './ConnectComputer.tsx'
import { isGuest, parentName } from './guests/frames.ts'
import { startAnew } from './signout.ts'
import { machineName, byChannelOrder, byId, grantGuard, isDm, store, THREAD_TYPES, useGrant, useLifecycle, useStore } from './store.ts'
import { orNotDone } from './hub-away.ts'
import { ageIn, clock, clockSeconds, dayMonth, leave, machineLabel, motion, plain, relative, saveTimeFormat, shortDate, topicText, useTimeFormat } from './text.ts'
import { LIFECYCLE_NOTE, LIFECYCLE_TEXT, wasTitle } from './thread-names.ts'
import { unheardWords } from './unheard.ts'
import { AppLock, canLock } from './AppLock.tsx'
import { Act, Behind, BehindAt, Held, PageHolds, IMAGE_LIMIT, PictureEdit, takeBehind, Thing, ThingSign, useRoomy, ColourChoice, currentGuild, Feedback, Group, hex, Item, message, mutedText, Page, PageHead, PageRoom, Radios, Slider, Switch, TextSetting, useFeedback } from './SettingsKit.tsx'
import { Confirm } from './Confirm.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { openTimeline } from './usage/state.ts'
import { hasTimeline } from './usage/timeline.tsx'
import { couldNotRead } from './failure.ts'
import { FORUM_TYPES, ForumTagsEditor, MAX_FORUM_TAGS, MAX_POST_TAGS, TagPicker } from './Forum.tsx'
import { ChannelPermissionsPage, MembersPage, AddDevice, RolesPage, ServerPermissionsPage } from './SettingsPeople.tsx'
import { can, canArrange, channelIcon, P } from './perms.ts'
import { useRowsGlide } from './rows-glide.ts'
import { orderActions, useOrderRow, useRowOrder, type RowOrder } from './row-order.ts'
import { navigationViewer } from './navigation-viewer.ts'
import { isPhone, PHONE, useDesktop, useMediaQuery, useReducedMotion } from './viewport.ts'
import { CommandLine } from './CommandLine.tsx'
import { askLogOut } from './LogOut.tsx'
import { BIO_FEATURE, BIO_MAX, bioText } from '../../src/bio.ts'
import { asSeen, motionAt, reduceMotionChosen, setReduceMotion } from './motion.ts'
import { canFeel, hapticsOn, setHaptics } from './haptics.ts'
import { previewInfoHidden, showPreviewInfoAgain } from './preview-info.tsx'
import { ChannelDiscordCopy, HubDiscordCopy } from './DiscordCopy.tsx'
import { useHubGone, useWhenBack, useWhenCut } from './hub-away.ts'
import { OneConversation } from './OneConversation.tsx'
import { listen } from './perf.ts'
import { away, followSwipe } from './gesture.ts'
import { goingShield, lift, lower } from './nav-slide.ts'
import { pullsAway } from './sheet-move.ts'
import { offTop } from './scroller.ts'
import { goesFromHere, takenOff } from './taken-off.ts'
import { W } from './menu-words.ts'
import { APP_SECTIONS, pageCalled, rowCalled, SERVER_SECTIONS, USER_SECTIONS, type Section } from './settings-words.ts'
import { fit, look as seek } from '../../src/finder.ts'
import { tipsOn, useTip } from './tips.tsx'
import { E } from './emoji.tsx'
import { firstSign } from '../../src/signs.ts'
import { deviceIcon, DeviceSign } from './device-sign.tsx'
import { MachineFace } from './MachineFace.tsx'
import { directionOf, inSentence, sideBySide } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { PanelTabs } from './PanelTabs.tsx'
import { useDeviceChoice } from './other-window.ts'

const LEVELS: Array<{ id: NotifyLevel; label: string; note: string }> = [
  { id: 'all', label: LEVEL_TEXT.all, note: 'Every new message notifies you.' },
  { id: 'mentions', label: 'Only @mentions', note: 'Only messages that mention you.' },
  { id: 'nothing', label: 'Nothing', note: 'No notifications.' },
]

type NavItem = Section & { red?: boolean; run?: () => void; /** What waits for him on that page, at the end of its row: only what the app knows already. `short`: where a computer's narrow list has no room for the words beside the page's name. */ waits?: { says: string; short?: string; tone: 'ok' | 'warn' } }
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

const NONE: string[] = []
/** The open page's sections under its row. Another page is picked: they fold back as that one's open, and one that comes
 *  later (its part of the page had to load) takes its place without a leap. */
function SubNav({ label, names, at, still, go }: { label: string; names: string[]; at: number; still: boolean; go: (i: number) => void }) {
  const open = names.length > 1, list = useRef<HTMLDivElement>(null)
  // What folds back is what stood there.
  const last = useRef(names)
  if (open) last.current = names
  const shown = last.current
  useLayoutEffect(() => (open && list.current ? cardGrows(list.current) : undefined), [open])
  return <Fold open={open} still={still}>
    <div ref={list} className="settings-subnav" role="group" aria-label={`${label} sections`} style={{ '--at': Math.min(at, shown.length - 1) } as CSSProperties}>
      <i className="settings-beam" aria-hidden="true" />
      {shown.map((name, i) => (
        <button key={`${i}${name}`} className="settings-subnav-item" aria-current={open && i === at ? 'location' : undefined} onClick={() => go(i)}>
          <span dir="auto">{name}</span>
        </button>
      ))}
    </div>
  </Fold>
}

/** From this width on a page has room for two buttons beside the words of a row. */
const ROOMY = 560
/** A phone's page, which says whether there is that room (PageRoom). */
function Content({ holds, children }: { holds: Held | null; children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null)
  const [roomy, setRoomy] = useState(() => window.innerWidth >= ROOMY)
  useLayoutEffect(() => {
    const read = () => setRoomy(page.current!.clientWidth >= ROOMY)
    read()
    const seen = new ResizeObserver(read)
    seen.observe(page.current!)
    return () => seen.disconnect()
  }, [])
  if (holds) holds.drawn = roomy ? 'phone, roomy' : 'phone'
  return <div ref={page} className="settings-content"><PageRoom.Provider value={roomy}><PageHolds.Provider value={holds}>{children}</PageHolds.Provider></PageRoom.Provider></div>
}

function Shell({ label, groups, beside = [], section, onSection, title, onClose, dialog, footer, sheet, from, children }: { label: string; groups: NavGroup[]; /** Pages that are not in this list, which its search finds all the same. */ beside?: NavGroup[]; section: string | null; onSection: (id: string | null) => void; title: string; onClose: () => void; dialog?: boolean; footer?: ReactNode; /** Phones: one pull down takes it away (a channel's settings, as Discord's sheet). */ sheet?: boolean; /** What it was opened from (a channel's page): a pull down takes that away with it. */ from?: () => void; children: ReactNode }) {
  const phone = usePhone()
  // A touch screen has no Esc key to name.
  const desktop = useDesktop()
  const layer = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const fromRef = useRef(from)
  fromRef.current = from
  // The user settings dialog fades with its scrim; the full-screen layer on its own.
  const scrim = useRef<HTMLDivElement>(null)
  // The dark behind a phone's drawer: its own part, so it comes and goes with the drawer.
  const dimmed = useRef<HTMLDivElement>(null)
  // The phone's Settings stack rises over the existing profile. Leave the
  // profile and its Back entry in place, out of reach until the stack leaves.
  const drawer = phone && !chrome && !sheet
  // A channel's settings opened from its page are the next page of that sheet: pushed in over it from the
  // right, and off again the same way (as Discord does). Anything else on a phone comes up from the
  // foot and goes back down.
  const pushes = phone && !chrome && Boolean(sheet && from)
  const rises = phone && !chrome && !pushes
  const themeLabel = useThemeLabel(drawer)
  // A channel's settings opened from that stack takes its place over the same profile. An iPad's own
  // profile (its form card) stays beneath Settings the same way, out of reach until Settings leaves:
  // from then on it is his (`cover`), and beneath Settings (data-beneath-settings) until that is gone.
  const overProfile = !chrome
  const cover = useRef<((on: boolean) => void) | null>(null)
  useLayoutEffect(() => {
    if (!overProfile) return
    const profile = document.querySelector('.self-sheet')?.closest<HTMLElement>('.sheet-layer.phone')
    if (!profile || profile.hasAttribute('data-away')) return
    let back: (() => void) | undefined
    const set = cover.current = (on: boolean) => { back?.(); back = on ? away(profile) : undefined }
    profile.dataset['beneathSettings'] = ''
    set(true)
    return () => { set(false); delete profile.dataset['beneathSettings'] }
  }, [overProfile])
  const stays = () => { cover.current?.(true); modal.again() }
  // The app behind is usable again as soon as the layer starts to fade.
  const shut = () => {
    cover.current?.(false)
    // A drawer keeps the focus and holds the app until it is down, but the card it was opened from
    // comes forward again as it falls, not after it.
    if (pushes) {
      // Taken off by a finger: it and the page beneath are already where Back would leave them.
      if (swiped.current) return closeRef.current()
      const page = modal.below()
      goesFromHere(() => page?.setAttribute('data-uncovered', ''))
      modal.release()
      return leave(layer.current, () => { page?.removeAttribute('data-uncovered'); closeRef.current() }, motionAt(layer.current!, '--page', '--page-ease').ms, true, stays, () => {
        const ends = [goingShield(layer.current!.querySelector('.settings-push:not(.under)')!, null, true), modal.waits()]
        return (gone) => { for (const end of ends) end(gone) }
      }, true)
    }
    if (rises) {
      const fall = motionAt(layer.current!, '--settings-fall', '--settings-fall-ease')
      modal.drop(fall)
      return leave(layer.current, () => closeRef.current(), fall.ms, true, stays, modal.waits)
    }
    modal.release()
    leave(scrim.current ?? layer.current, () => closeRef.current(), undefined, false, stays, modal.waits)
  }
  // Its Back entry (layers.ts): Back closes it, and a menu or sheet opened inside it closes alone.
  const entry = useBackEntry(true, shut)
  const close = () => entry.back()
  // A pushed phone section returns to its still-mounted list first.
  // A narrow desktop window still owns its title controls and Escape action.
  const compactFrame = phone && chrome && !dialog
  const stacked = phone && !compactFrame && !sheet && section !== null
  // Save only the scroll offset, while the page is still mounted. Back can
  // arrive before the last scroll event, especially with motion reduced.
  const positions = useRef(new Map<string, number>(cameBack ? [['updates', cameBack.top]] : []))
  const opener = useRef<HTMLButtonElement | null>(null)
  const body = () => layer.current?.querySelector<HTMLElement>('.settings-push.page .settings-content')
  const returnToList = () => {
    const content = body()
    if (section && content) positions.current.set(section, content.scrollTop)
    goesFromHere(() => flushSync(() => onSection(null)))
  }
  // A page that reads its list again on the way in (Devices) is drawn before the list is back: his
  // place is kept for it as it arrives, until it is reached or he moves the page himself (a touch, a
  // wheel, a key, or a scroll from anything else, as a screen reader's). His own scrolls are his place
  // from then on, so turning the phone (out of the stack and back) returns to where he was reading.
  useLayoutEffect(() => {
    if (!phone || !section) return
    const content = body()
    if (!content) return
    const want = positions.current.get(section) ?? 0
    const moves = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const
    let keeping = true
    let set = -1
    const max = () => content.scrollHeight - content.clientHeight
    const place = () => {
      content.scrollTop = want
      set = content.scrollTop
      if (set >= want - 1) stop()
    }
    const growing = new MutationObserver(place)
    const timer = window.setTimeout(() => stop(), 10_000)
    function stop() {
      if (!keeping) return
      keeping = false
      growing.disconnect()
      clearTimeout(timer)
      for (const type of moves) document.removeEventListener(type, stop, true)
    }
    const scrolled = () => {
      // A width past the phone's is the layout changing under him, not him.
      if (!isPhone()) return
      const top = content.scrollTop
      // The keeping's own move, or the browser holding it to a shorter page.
      if (keeping && (Math.abs(top - set) <= 1 || (top >= max() - 1 && set >= top))) return
      stop()
      positions.current.set(section, top)
    }
    growing.observe(content, { childList: true, subtree: true })
    for (const type of moves) document.addEventListener(type, stop, true)
    const unlisten = listen(content, 'scroll', scrolled, { passive: true })
    place()
    return () => {
      stop()
      unlisten()
    }
  }, [phone, section])
  const pageEntry = useBackEntry(stacked, returnToList)
  const [inner, setInner] = useState<string | null>(null)
  const [behind, setBehind] = useState<HTMLElement | null>(null)

  // Modal: the app behind is inert, phone Back and Esc (as the top layer) leave, focus comes back after.
  // In the search field Esc clears what was typed first.
  // What lies over the page he is on, the page behind a row or a form that waits, goes first, and alone.
  const covered = () => (stacked ? pageEntry : entry).covered()
  const escape = () => {
    const field = document.activeElement
    if (field instanceof HTMLInputElement && field.closest('.settings-search') && field.value) setQuery('')
    else if (phone && covered()) history.back()
    else if (stacked) pageEntry.back()
    else close()
  }
  const modal = useModal(layer, escape, { hold: true, layer: scrim, card: phone ? { el: () => layer.current, dismiss: close, pushed: () => pushes } : null })

  // Focus into the layer: the current section's nav item, or on phones the page's back button.
  useEffect(() => {
    const el = layer.current
    if (!el) return
    // Losing channel permissions can remove the focused section. Keep focus
    // on the new page unless a surviving control (e.g. search) still has it.
    if (!phone && sheet && el.contains(document.activeElement)) return
    if (phone && !section && opener.current && el.contains(opener.current)) {
      opener.current.focus({ preventScroll: true })
      opener.current = null
      return
    }
    // Opened to write in one of its fields, it has the cursor there already.
    if (section && document.activeElement?.closest('.settings-content')) return
    // A phone's head: its way out, or its title where a touch screen's drawer draws none (SheetDismiss).
    const head = '.settings-push:not([data-away]) .settings-phone-head'
    const target = (phone ? el.querySelector<HTMLElement>(`${head} button`) ?? el.querySelector<HTMLElement>(`${head} h1`) : el.querySelector<HTMLElement>('[aria-current="page"]')) ?? el.querySelector<HTMLElement>('button')
    target?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, phone || sheet ? section : null])

  const items = groups.flatMap((g) => g.items)
  // Discord's nested nav: the open page's own sections (its headings) listed under it, with a beam
  // beside the one in view that slides as the page scrolls or one is clicked.
  // Kept with the page they were read from: another page's never show under this one.
  const [found, setSubs] = useState<{ of: string | null; names: string[] }>({ of: null, names: [] })
  const subs = found.of === section ? found.names : []
  const [at, setAt] = useState(0)
  // A clicked section keeps the beam until he scrolls himself (the page may not scroll that far).
  const held = useRef(false)
  // The page settings opened on shows its sections at once; one picked later opens them, and so do sections that wait for the hub.
  const firstSection = useRef<string | null>(section)
  if (section !== firstSection.current) firstSection.current = null
  useEffect(() => {
    const timer = setTimeout(() => { firstSection.current = null }, 100)
    return () => clearTimeout(timer)
  }, [])
  const heads = () => [...(layer.current?.querySelectorAll<HTMLElement>('.settings-content h3.settings-heading:not(.outlines *)') ?? [])]
  // What scrolls the page: the dialog's body, or the full-screen layer's main column.
  const scroller = () => {
    const page = layer.current?.querySelector<HTMLElement>('.settings-content')
    return page?.closest<HTMLElement>('.settings-body') ?? page?.closest<HTMLElement>('.settings-main') ?? null
  }
  useLayoutEffect(() => {
    if (cameBack && !phone) scroller()!.scrollTop = cameBack.top
  }, [])
  // Another page begins at its top: the main column stays as its page changes.
  useLayoutEffect(() => {
    if (!phone && section !== firstSection.current) scroller()?.scrollTo(0, 0)
  }, [section])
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
      setAt(end && offTop(box) ? seen.at(-1)! : seen[0]!)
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
  // Picked while the last page still goes: that one comes back from where it is, and the list goes from where it is.
  const pick = (item: NavItem) => {
    if (item.run) return item.run()
    if (query.trim()) setSought((was) => ({ page: item.id, typed: query, exact: fit(query, pageCalled(item)) > 0, n: (was?.n ?? 0) + 1 }))
    if (off === null) onSection(item.id)
    else goesFromHere(() => flushSync(() => onSection(item.id)))
  }
  // What stands at the end of a row (settings.css draws it from here), read out after its name.
  const end = (item: NavItem, says = item.waits?.says) => ({ 'data-tone': item.waits?.tone, 'aria-label': says && item.label, 'aria-description': says })
  // Discord's settings search: the nav keeps the sections whose name or settings match.
  const [query, setQuery] = useState('')
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  // The group with the best one first, and in it the best one. What a press on a row does at once (Log Out) is found by its name.
  // The other list's pages only where this one has nothing of the kind.
  const among = (lists: NavGroup[]) => seek(lists.flatMap((group) => group.items.map((item) => ({ group, item }))), query, ({ item }) => pageCalled(item))
  const own = words.length ? among(groups) : null, hits = !own ? [] : own.hits.length && !own.guess ? own.hits : among([...groups, ...beside]).hits
  const shown = words.length ? [...new Set(hits.map((hit) => hit.group))].map((group) => ({ ...group, items: hits.filter((hit) => hit.group === group).map((hit) => hit.item) })) : groups
  // The page opens at the setting he looked for, unless he moves it himself before that is there.
  const [sought, setSought] = useState<{ page: string; typed: string; exact: boolean; n: number } | null>(null), [met, setMet] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setMet(null)
    const page = layer.current?.querySelector<HTMLElement>(phone ? '.settings-push.page .settings-content' : '.settings-content')
    if (!sought || sought.page !== section || !page) return
    const look = () => {
      const rows = [...page.querySelectorAll<HTMLElement>('.settings-heading, .settings-subhead, .settings-label')].filter((el) => el.offsetHeight && !el.closest('.outlines'))
      const { hits: [row], guess } = seek(rows, sought.typed, (el) => rowCalled(sought.page, (el.firstChild?.nodeType === Node.TEXT_NODE ? el.firstChild.textContent! : el.innerText).trim()))
      // The page is what he named, and no setting on it.
      if (guess && sought.exact) return
      const box = phone ? page : scroller()
      if (!row || !box) return
      stop()
      const at = row.getBoundingClientRect(), view = box.getBoundingClientRect()
      if (at.top < view.top || at.bottom > view.top + view.height / 2) box.scrollTop += at.top - view.top - view.height / 4
      setMet(row)
    }
    const grows = new MutationObserver(look), moves = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const
    const timer = window.setTimeout(() => stop(), 5000)
    function stop() {
      grows.disconnect()
      clearTimeout(timer)
      for (const type of moves) document.removeEventListener(type, stop, true)
    }
    grows.observe(page, { childList: true, subtree: true })
    for (const type of moves) document.addEventListener(type, stop, true)
    look()
    return stop
  }, [sought, section, phone])
  const search = (
    <label className="settings-search">
      <Icon name="search" size={16} />
      <input
        dir="auto"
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
    // Found by another word for it.
    if (met?.isConnected) { const r = new Range(); r.selectNodeContents(met.firstChild?.nodeType === Node.TEXT_NODE ? met.firstChild : met); ranges.push(r) }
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
  // The section a drawer opens on (Updates from the bar's arrow, Invite) is the root of its stack: it
  // rises with the drawer and is not pushed in from the right as well, which brought it in diagonally.
  // Once he leaves it, any section he picks is pushed as usual.
  const root = useRef(rises ? section : null)
  if (section !== root.current) root.current = null
  const rooted = section !== null && section === root.current
  // A pushed section taken off by a finger from the screen's left edge, as iOS's stack and Discord's
  // settings (SET0088): it follows the finger, the list rising beneath it; let go past a third (or
  // flicked) it goes the rest of the way and Back is said, else it springs back.
  // The list itself, pushed over its channel's page, is taken off the same way.
  const swiped = useRef(false)
  // After a swipe the list is already in place: none of its moves plays again.
  const settled = useRef(false)
  // The section he goes back from: kept in this very draw, or it was made anew to go off, from its top and with nothing read.
  const [was, setWas] = useState(section)
  const [off, setOff] = useState<string | null>(null)
  if (was !== section) {
    setWas(section)
    setOff(phone && section === null && motion() !== 'auto' ? was : null)
  }
  useEffect(() => {
    const el = layer.current
    if (!phone || (section === null && !pushes) || !el) return
    let letGo: ((settle: boolean) => void) | null = null
    let held = false
    // Where a let-go is taking it: caught on its way back by the next finger, not on its way off.
    let going: { off: boolean; runs: Animation[] } | null = null
    const list = el.querySelector<HTMLElement>('.settings-push.list')
    // The pages behind its rows, the last on top (SettingsKit.tsx).
    const behind = () => [...el.querySelectorAll<HTMLElement>('.settings-behind > .behind:not([data-leaving])')]
    const parts = () => {
      const over = behind(), own = el.querySelector<HTMLElement>('.settings-push.page')
      return over.length ? [over.at(-1)!, over.at(-2) ?? own] as const : section !== null ? [own, list] as const : [list, modal.below()] as const
    }
    // How bright the list is with the page this much of the way off it (--list-under, settings.css).
    const lit = (off: number) => `brightness(calc(var(--list-under) + (1 - var(--list-under)) * ${off}))`
    const width = () => el.clientWidth || 1
    const place = (x: number) => {
      const [page, list] = parts(), w = width()
      lift(page, list)
      if (page) page.style.transform = `translateX(${x}px)`
      if (list) { list.style.visibility = 'visible'; list.style.transform = `translateX(${-30 * (1 - x / w)}%)`; list.style.filter = lit(x / w) }
    }
    const clear = () => { lower(...parts()); for (const p of parts()) if (p) p.style.transform = p.style.visibility = p.style.filter = '' }
    const off = () => {
      const over = behind().at(-1)
      if (over) return takeBehind(over)
      swiped.current = true
      if (section === null) close()
      else returnToList()
    }
    /** From where the finger let it go, `x` px along: off the screen, or back to its place. */
    const slide = (x: number, gone: boolean) => {
      const [page, list] = parts(), w = width()
      const speed = motionAt(el, '--page', '--page-ease')
      const timing = { duration: Math.max(120, speed.ms * (gone ? 1 - x / w : x / w)), easing: speed.ease, fill: 'forwards' as const }
      const runs = [
        page?.animate([{ transform: `translateX(${x}px)` }, { transform: gone ? `translateX(${w}px)` : 'translateX(0)' }], timing),
        list?.animate([{ transform: `translateX(${-30 * (1 - x / w)}%)`, filter: lit(x / w) }, gone ? { transform: 'translateX(0)', filter: lit(1) } : { transform: 'translateX(-30%)', filter: lit(0) }].map((k) => ({ ...k, visibility: 'visible' })), timing),
      ].filter(Boolean) as Animation[]
      clear()
      going = { off: gone, runs }
      const rest = () => { for (const a of runs) a.cancel() }
      // A section: the app hears it as the page sets off, so the list is his at once, as after Back.
      const kept = gone && section !== null && !behind().length, shield = gone && !kept && page ? goingShield(page, list) : null
      if (kept) off()
      void Promise.all(runs.map((a) => a.finished)).then(() => {
        if (!gone) return going = null, rest()
        if (kept) setOff(null)
        else off()
        takenOff(() => !page?.isConnected, () => {
          swiped.current = false
          shield?.(false)
          slide(w, false)
          rest()
        }, () => { rest(); shield?.(true) })
      }, () => {
        // Cut short, it stands in its place again, and can be taken again.
        shield?.(false)
        if (going?.runs === runs) going = null
      })
    }
    const down = (e: TouchEvent) => {
      if (e.touches.length !== 1 || e.touches[0]!.clientX >= 24 || !modal.top()) return
      letGo = followSwipe(e, {
        way: 1,
        past: el.clientWidth / 3,
        take() {
          if (going?.off || el.querySelector('.behind[data-leaving]')) return false
          // Caught wherever it is on its way, in or back.
          const moving = parts().flatMap((p) => p?.getAnimations() ?? [])
          const at = moving.length ? asSeen(parts()[0] ?? el, (style) => new DOMMatrix(style.transform).m41) : 0
          for (const a of moving) a.cancel()
          going = null
          held = true
          return at
        },
        // (Caught on its way in, it can be pulled past the edge: what is beneath stops at its place.)
        move: (dx) => { if (motion() !== 'auto') place(Math.min(dx, width())) },
        end(dx, _velocity, goes, lifted) {
          held = false
          const gone = goes && lifted
          if (motion() !== 'auto') return slide(Math.min(dx, width()), gone)
          clear()
          if (gone) off()
        },
      })
    }
    const offDown = listen(el, 'touchstart', down, { passive: true })
    return () => {
      offDown()
      letGo?.(false)
      if (held) clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, section, pushes])
  // A channel's settings go with one pull down, as Discord's Thread Settings in its sheet (the
  // whole sheet gone in 217 ms): from anywhere on them, list or section, while what is
  // under the finger is at its top, they follow the finger down; let go past a quarter of the screen
  // or flicked they go the rest of the way, the page they were opened from with them, back to the
  // chat in one gesture; a lighter pull springs back.
  // Let the active list scroll first. Only travel beyond its top pulls the stack,
  // and reversing past rest puts the remaining travel back into the list.
  useEffect(() => {
    const el = layer.current
    if (!phone || (!sheet && !drawer) || !el) return
    return pullsAway(el, {
      may: () => modal.top(),
      // A menu's drawer stands lower: half its height, and a throw of some length.
      ...(drawer && { past: 1 / 2, flick: 24 }),
      dim: () => dimmed.current && { el: dimmed.current },
      along: modal.draw,
      // The page it came from goes at once, so the chat is what shows above it as it goes, as under
      // Discord's sheet.
      goes(clock) {
        const page = modal.below()
        // The page beneath a pushed one stays out of sight: it is going too.
        if (pushes && page) page.style.visibility = 'hidden'
        else modal.drop(clock)
        cover.current?.(false)
        fromRef.current?.()
      },
      gone() {
        modal.release()
        closeRef.current()
      },
      stays,
      waits: modal.waits,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, sheet, drawer, section])
  useLayoutEffect(() => {
    settled.current = section === null && swiped.current
    swiped.current = false
  }, [section])
  // The list is his at once: only what he presses on what is left of the section waits for the row that will stand there.
  useLayoutEffect(() => {
    const page = off !== null && layer.current?.querySelector('.settings-push.page'), end = page && goingShield(page, null, true)
    if (end) return () => end(true)
  }, [off])
  useEffect(() => {
    if (off === null) return
    // A page that draws no frames never ends its move.
    const timer = window.setTimeout(() => setOff(null), motionAt(layer.current!, '--page', '--page-ease').ms + 230)
    return () => window.clearTimeout(timer)
  }, [off])

  // What its open page holds goes along as a window made narrow or wide draws all of it another way (useKept),
  // from a phone's to a computer's by way of an iPad's, until he leaves that page.
  const holds = useRef<{ id: string; of: Held } | null>(null), open = section ?? off
  if (open !== null && holds.current?.id !== open) holds.current = { id: open, of: new Held() }
  // Not as it is drawn: for a moment there neither he nor the page going off is in it.
  useEffect(() => { if (open === null) holds.current = null }, [open])
  if (holds.current && !phone) holds.current.of.drawn = dialog ? 'dialog' : 'window'

  if (phone) {
    const top = open
    const going = section === null
    // Opened from a channel's page, it was pushed over it and goes Back; otherwise it closes (SheetDismiss).
    const goesBack = Boolean(from) && !compactFrame
    const dismiss = <SheetDismiss mode={goesBack ? 'pushed' : 'modal'} onClick={close} label={goesBack ? 'Back' : `Close ${label.toLowerCase()}`} />
    return createPortal(
      <>
        <div ref={layer} className={`settings-layer phone${sheet && !compactFrame ? ' as-sheet' : ''}${drawer ? ' menu-drawer' : ''}${pushes ? ' pushes' : rises ? ' rises' : ''}`} role="dialog" aria-modal="true" aria-label={label}>
          {compactFrame && <WindowFrame className="settings-window" />}
          <div className={`settings-push list${section !== null ? ` under${rooted ? ' root' : ''}` : swiped.current || settled.current ? ' still' : pushed.current ? ' back' : ''}`} data-away={section !== null || undefined} aria-hidden={section !== null || undefined}>
            <header className="settings-phone-head">
              {goesBack ? dismiss : <span />}
              <h1 tabIndex={-1} dir="auto">{label}</h1>
              {goesBack ? <span /> : dismiss}
            </header>
            <div className="settings-phone-list">
              {search}
              {shown.length === 0 && empty}
              {shown.map((group, i) => (
                <section key={i}>
                  {group.heading && <h2 className="settings-phone-heading" dir="auto">{group.heading}</h2>}
                  <div className="settings-phone-group">
                    {group.items.map((item) => (
                      <button key={item.id} className={`settings-phone-row${item.red ? ' red' : ''}`} data-icon={item.icon} onClick={e => {
                        if (!item.run) opener.current = e.currentTarget
                        pick(item)
                      }}
                        {...end(item, item.id === 'appearance' ? themeLabel : undefined)}>
                        {item.icon && <Icon name={item.icon} size={26} />}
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
            <div className={`settings-push page${going ? (swiped.current || settled.current ? ' still' : ' off') : rooted ? ' root' : ''}`} key={top} data-away={going || undefined} aria-hidden={going || undefined} onAnimationEnd={(e) => going && e.target === e.currentTarget && setOff(null)}>
              <header className="settings-phone-head">
                <SheetDismiss mode="pushed" onClick={() => { if (covered()) history.back(); else returnToList() }} label="Back" />
                <h1 dir="auto">{inner ?? items.find((i) => i.id === top)?.label ?? title}</h1>
                {compactFrame ? dismiss : <span />}
              </header>
              <PageHead.Provider value={setInner}>
                <BehindAt.Provider value={behind}><Content holds={holds.current?.of ?? null}>{going ? page.current?.body : children}</Content></BehindAt.Provider>
              </PageHead.Provider>
            </div>
          )}
          <div ref={setBehind} className="settings-behind" />
        </div>
        {rises && <div ref={dimmed} className="settings-dim" />}
      </>,
      document.body,
    )
  }

  const side = (
    <div className="settings-side">
      <nav className="settings-nav" aria-label={`${label} sections`}>
        {search}
        {shown.length === 0 && empty}
        {shown.map((group, i) => (
          <div key={i} className="settings-nav-group" role={group.heading ? 'group' : undefined} aria-label={group.heading}>
            {group.heading && <div className="settings-nav-head" dir="auto">{group.heading}</div>}
            {group.items.map((item) => (
              <Fragment key={item.id}>
                <button className={`settings-nav-item${item.red ? ' red' : ''}`} data-icon={item.icon} aria-current={item.id === section ? 'page' : undefined} {...end(item)} data-end={item.waits?.short ?? item.waits?.says} title={item.waits?.short && item.waits.says} onClick={() => pick(item)}>
                  {item.icon && <Icon name={item.icon} size={20} />}
                  <span dir="auto">{item.label}</span>
                </button>
                <SubNav label={item.label} names={item.id === section ? subs : NONE} at={at} still={section === firstSection.current} go={goSub} />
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
              <h2 dir="auto">{items.find((i) => i.id === section)?.label ?? title}</h2>
              <button className="icon-button" onClick={close} aria-label={`Close ${label.toLowerCase()}`} title="Close (Esc)">
                <Icon name="close" />
              </button>
            </header>
            <div className="settings-body" key={section}>
              <div className="settings-content"><PageHolds.Provider value={holds.current?.of ?? null}>{children}</PageHolds.Provider></div>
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
          <PageHolds.Provider value={holds.current?.of ?? null}>{children}</PageHolds.Provider>
        </div>
        <div className="settings-tools">
          <button className="settings-close" onClick={close} aria-label={`Close ${label.toLowerCase()}`} title="Close (Esc)">
            <Icon name="close" size={22} />
          </button>
          {desktop && <span aria-hidden="true">Esc</span>}
        </div>
      </div>
      <WindowFrame className="settings-window" />
    </div>,
    document.body,
  )
}

// --- user settings

// Writes to one profile field run in order, even across settings re-entry.
// The reply is a whole user, but only the field we sent is ours to apply.
type ProfileField = 'avatar' | 'global_name' | 'color' | 'bio'
const profileWrites = new Map<ProfileField, { owner: string; done: Promise<void> }>()
async function saveProfile(id: string, field: ProfileField, expected: string | number | null | undefined, write: () => Promise<{ user: User }>) {
  const access = store.data.viewerVersion
  const owner = store.settingsViewer()
  const viewer = store.viewerGuard()
  const current = () => {
    const state = store.data.state
    const person = state?.users.find(u => u.id === id)
    if (!viewer() || owner !== store.settingsViewer() || state?.me.id !== id || !person) throw new Error('Your profile changed. Check the current setting.')
    return person
  }
  const previous = profileWrites.get(field)
  const save = async () => {
    if (previous && previous.owner === owner) await previous.done.catch(() => {})
    const before = current()[field]
    if (access !== store.data.viewerVersion) throw new Error('Your profile changed. Check the current setting.')
    const { user } = await write()
    const live = current()
    // The server assigns the avatar hash. Every other receipt must confirm
    // the exact edit, even if an event already supplied the same profile.
    const confirmed = expected === undefined ? field === 'avatar' && !!user.avatar : user[field] === expected
    if (!confirmed || user.id !== id) throw new Error('Your profile changed. Check the current setting.')
    // A matching profile event can refresh access before its reply arrives.
    // Acknowledge the value without replaying the old profile.
    if (live[field] === user[field]) return
    if (access !== store.data.viewerVersion || live[field] !== before) throw new Error('Your profile changed. Check the current setting.')
    store.apply('USER_UPDATE', { ...live, [field]: user[field] })
  }
  const pending = { owner, done: save() }
  profileWrites.set(field, pending)
  try { await pending.done } finally {
    if (profileWrites.get(field) === pending) profileWrites.delete(field)
  }
}

// Both editors write the same device. A rename returns the entire list, but
// only the requested row can confirm it or update another open page.
const renamed = new Set<(id: string, name: string) => void>()
async function saveDeviceName(id: string, name: string, current: boolean) {
  const viewer = store.viewerGuard()
  const valid = () => viewer() && !!store.data.state && (store.data.state.device.id === id) === current
  const changed = new Error('Could not confirm the device name. Check it and try again.')
  if (!valid()) throw changed
  const { devices } = await api.renameDevice(id, name)
  const matches = devices?.filter(d => d.id === id)
  if (!valid() || matches?.length !== 1 || matches[0]?.current !== current || matches[0].name !== name) throw changed
  if (current) {
    // A refresh started before the reply cannot confirm this write, and a
    // newer accepted snapshot may have superseded our refresh.
    const refreshed = store.stateReadAfterNow()
    await store.loadState()
    if (!valid() || !refreshed() || store.data.state?.device.name !== name) throw changed
  }
  for (const update of renamed) update(id, name)
}

function AccountPage({ state, write }: { state: HubState; /** Opened to write about himself, the first time only. */ write: { current: boolean } }) {
  const me = state.users.find((u) => u.id === state.me.id)
  const name = me?.global_name ?? me?.username ?? 'You'
  // The picked colour before it is saved; null when untouched.
  const [color, setColor] = useState<string | null>(null)
  const current = me?.color != null ? hex(me.color) : null
  const avatar = useFeedback({ latestOnly: true })
  const colour = useFeedback({ latestOnly: true })
  const setAvatar = async (file: File | null) => {
    const was = file ? null : await pictureAt(avatarSrc(state.me.id, me?.avatar))
    const save = (to: File | null) => saveProfile(state.me.id, 'avatar', to ? undefined : null, () => api.setAvatar(to))
    if (await avatar.run(() => save(file), file ? 'Avatar updated.' : was ? undefined : 'Avatar removed.') && was) store.offerBack('Avatar removed', () => save(was), 'Your avatar is not back.')
  }
  const putColour = async (next: number | null) => {
    const was = me?.color, save = (to: number | null) => saveProfile(state.me.id, 'color', to, () => api.patchMe({ color: to }))
    await save(next)
    if (next === null && was != null) store.offerBack('Name colour set back', () => save(was), 'Your colour is not back.')
  }
  const setNameColour = (value: string | null) => colour.run(async () => {
    const next = value ? parseInt(value.slice(1), 16) : null
    await putColour(next)
    setColor(picked => picked === color ? null : picked)
  })
  const upload = (file: File) => {
    if (file.size > IMAGE_LIMIT) return void avatar.set({ ok: false, text: 'Pick an image under 4 MB.' })
    return setAvatar(file)
  }
  const roomy = useRoomy(), [choosing, setChoosing] = useState(false)
  const device = <TextSetting label="Device name" target={state.device.id} saveMode="recover" latestOnly value={state.device.name} max={64} onSave={(v) => saveDeviceName(state.device.id, v, true)} />
  const face = <span className="settings-profile-avatar"><Avatar id={state.me.id} size="panel" version={me?.avatar} immediate /></span>
  return (
    <Page title="My Account">
      <div className="settings-profile">
        <PictureEdit word="Avatar" name={name} has={!!me?.avatar} said={avatar.text} onPick={upload} onRemove={() => setAvatar(null)}>{face}</PictureEdit>
        <span className="settings-profile-name">
          <b dir="auto" style={current ? { color: current } : undefined}>{name}</b>
          <small dir="auto">{me?.username}</small>
        </span>
      </div>
      {roomy && <Feedback text={avatar.text} />}
      <Group title={roomy ? 'Profile' : undefined}>
        <TextSetting label="Display Name" saveMode="recover" latestOnly value={me?.global_name ?? ''} placeholder={me?.username} max={32} allowEmpty onSave={(v) => saveProfile(state.me.id, 'global_name', v || null, () => api.patchMe({ global_name: v || null }))} />
        {state.features?.includes(BIO_FEATURE) && <TextSetting label="Bio" first={write} saveMode="recover" latestOnly counted allowEmpty placeholder="Something about you. Links can be pressed." value={me?.bio ?? ''} max={BIO_MAX} onSave={(v) => saveProfile(state.me.id, 'bio', bioText(v) || null, () => api.patchMe({ bio: bioText(v) || null }))} />}
        {roomy ? (
          <Item label="Name colour">
            <div className="settings-actions">
              <input className="settings-color" type="color" value={color ?? current ?? '#e3e3e9'} aria-label="Name colour" onChange={(e) => setColor(e.target.value)} />
              {color !== null && color !== current && (
                <PressButton className="button success" onPress={() => setNameColour(color)}>Save colour</PressButton>
              )}
              {current && (
                <PressButton className="button" onPress={() => setNameColour(null)}>Reset</PressButton>
              )}
            </div>
          </Item>
        ) : <Item label="Name colour" value={current ? <span className="settings-value-colour" style={{ background: current }} role="img" aria-label={current} /> : 'Default'} opens={() => setChoosing(true)} />}
        {roomy ? <Feedback text={colour.text} /> : device}
      </Group>
      {roomy && <Group title="This device">{device}</Group>}
      {choosing && !roomy && (
        <Behind title="Name colour" onBack={() => setChoosing(false)}>
          <Thing picture={face} name={<span dir="auto" style={current ? { color: current } : undefined}>{name}</span>} />
          <Group><ColourChoice target="me" label="Name colour" value={current} onSave={putColour} /></Group>
        </Behind>
      )}
    </Page>
  )
}

// One machine: its name and the colour it has, with the colours to choose from folded under it, or on its page where there is no room.
function MachineColour({ name, machine, colour, children }: { name: string; machine: string; colour: string | null; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const choice = useId(), roomy = useRoomy()
  // The dot at its right is the colour: the name is white, as in every other row.
  if (!roomy)
    return (
      <>
        <Item lead={<MachineFace machine={machine} named />} label={name} value={<span className="settings-value-colour" style={{ background: colour ?? '#99aab5' }} role="img" aria-label={colour ?? 'Default colour'} />} opens={() => setOpen(true)} />
        {open && (
          <Behind title="Name colour" onBack={() => setOpen(false)}>
            <Thing picture={<MachineFace machine={machine} named />} name={name}>A role’s colour comes first</Thing>
            <Group>{children}</Group>
          </Behind>
        )}
      </>
    )
  return (
    <div className="settings-machine">
      <Item label={<span dir="auto" style={colour ? { color: colour } : undefined}>{name}</span>} note={machineLabel(machine)}>
        <button type="button" className="settings-machine-colour" aria-label={`${name}: change colour`} aria-expanded={open} aria-controls={choice} onClick={() => setOpen(!open)}>
          <span style={{ background: colour ?? '#99aab5' }} />
          <Icon name="down" size={16} />
        </button>
      </Item>
      <div id={choice} hidden={!open}>{open && children}</div>
    </div>
  )
}

// The hub owner's machines: each one's name colour, as a role colours a person (Discord's colours a
// bot by its role). Shown on its messages and its row in the member list.
function MachineColours() {
  const owner = useStore((d) => d.state?.hub_owner === true)
  const bots = useStore((d) => d.state?.machine_bots)
  const machines = Object.entries(bots ?? {}), roomy = useRoomy()
  if (!owner || !machines.length) return null
  const save = async (machine: string, id: string, color: number | null, active: () => boolean) => {
    const changed = new Error('Machine changed. Check the current colour and try again.')
    const current = () => {
      const state = store.data.state
      const bot = state?.machine_bots?.[machine]
      if (!active() || !state?.hub_owner || !bot || bot.discord_user_id !== id) throw changed
      return bot
    }
    const before = current()
    const reply = await api.machineColor(machine, color)
    const live = current()
    if (reply.machine !== machine || reply.discord_user_id !== id || reply.color !== color) throw changed
    // The live event can win the race. Never overwrite a newer colour or name.
    if (live.color === color) return
    if (live.color !== before.color) throw changed
    store.apply('MACHINE_BOTS_UPDATE', { machine, ...live, color })
  }
  const list = machines.map(([machine, bot]) => {
    const current = bot.color != null ? hex(bot.color) : null
    return (
      <MachineColour key={`${machine}:${bot.discord_user_id}`} name={bot.name} machine={machine} colour={current}>
        <ColourChoice target={`machine:${machine}`} machine={{ name: machine, id: bot.discord_user_id }} label={`${bot.name} colour`} value={current} onSave={(color, active) => save(machine, bot.discord_user_id, color, active)} />
      </MachineColour>
    )
  })
  return roomy ? <Group title="Machines" note="A role's colour comes first."><div className="settings-list">{list}</div></Group> : <Group title="Machines">{list}</Group>
}

/** The page behind the row that adds one. */
const NEW = 'new device'
function DevicesPage({ add }: { add?: { current: boolean } }) {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(() => knownDevices.get('') ?? null)
  useKnown(knownDevices, '', devices)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [revokingOthers, setRevokingOthers] = useState(false)
  const feedback = useFeedback({ latestOnly: true })
  const access = store.data.viewerVersion
  const viewer = store.viewerGuard()
  const mounted = useRef(false)
  const revision = useRef(0)
  const current = () => mounted.current && viewer() && store.data.viewerVersion === access
  // A rename started on another page may finish while this list is loading.
  const names = useRef(new Map<string, string>())
  const dismiss = () => {
    setRenaming(null)
    setRevoking(null)
    setRevokingOthers(false)
  }
  const entry = useBackEntry(renaming !== null, dismiss)
  useLayer(renaming !== null, entry.back)
  // A new list invalidates confirmations, including an unchanged count with
  // different devices. A late list must not reinstate a removed session.
  const [unread, setUnread] = useState<string | null>(null)
  const reload = useCallback((typing?: unknown) => {
    const request = ++revision.current
    if (typing === true) { setRevoking(null); setRevokingOthers(false) } else dismiss()
    if (!knownDevices.get('')) setUnread(null)
    return api.devices().then((result) => {
      if (!current() || request !== revision.current) return
      setDevices(result.devices.map(d => ({ ...d, name: names.current.get(d.id) ?? d.name })))
      setUnread(null)
    }, (e: unknown) => {
      if (current() && request === revision.current) setUnread(couldNotRead("Couldn't load your devices.", e))
    })
    // The page is keyed by access revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    mounted.current = true
    const update = (id: string, name: string) => {
      names.current.set(id, name)
      setDevices(list => list?.map(d => d.id === id ? { ...d, name } : d) ?? null)
    }
    renamed.add(update)
    reload()
    return () => { mounted.current = false; renamed.delete(update) }
  }, [reload])
  // A name he is writing stays in its field.
  useWhenCut(() => reload(true))
  const [busy, setBusy] = useState(false)
  const revoke = (targets: DeviceInfo[], done: string) => {
    if (busy || !current()) return
    setBusy(true)
    const request = ++revision.current
    return feedback.run(async () => {
      for (const device of targets) {
        // The list came anew meanwhile: those left are still logged in, which the page must not say otherwise.
        const same = () => { if (revision.current !== request) throw new Error('Your devices changed. Check who is still here.') }
        if (!current()) return
        same()
        const result = await api.revokeDevice(device.id)
        if (!current()) return
        if (result.signed_out && device.current) return startAnew()
        setDevices(list => list?.filter(d => d.id !== device.id) ?? null)
        same()
      }
    }, done).finally(() => { if (current() && revision.current === request) dismiss(); setBusy(false) })
  }
  // Every other device he paired (an open-access computer signs straight back in, so it stays).
  const others = devices?.filter((d) => !d.current && !d.open) ?? []
  const revokeOthers = () => revoke(others, `${others.length} ${others.length === 1 ? 'device is' : 'devices are'} logged out.${invited(others)}`)
  // Nothing of his is left then to make a code with.
  const only = devices?.length === 1, owner = store.data.state?.hub_owner !== false
  const from = (d: DeviceInfo) => { const by = devices?.find((x) => x.id === d.added_on); return by ? ` on ${inSentence(by.name)}` : '' }
  // Whoever held a lost device could have let another one in.
  const named = (names: string[]) => `${new Intl.ListFormat('en').format(names)} ${names.length === 1 ? 'was' : 'were'}`
  const letIn = (d: DeviceInfo) => { const names = devices?.filter((x) => x.added_on === d.id && !x.current).map((x) => x.name) ?? []; return names.length ? ` ${named(names)} added on it: log ${names.length === 1 ? 'that' : 'those'} out too if ${inSentence(d.name)} is lost.` : '' }
  const invited = (from: DeviceInfo[]) => {
    const names = [...new Set(from.flatMap((d) => d.invited ?? []))], passes = from.reduce((n, d) => n + (d.passes ?? 0), 0), on = from.length === 1 ? 'it' : 'them'
    return (names.length ? ` ${named(names)} invited on ${on}: if that wasn’t you, remove them.` : '') +
      (passes ? ` ${passes === 1 ? 'A pass was' : `${passes} passes were`} made on ${on}: if that wasn’t you, end ${passes === 1 ? 'it' : 'them'} in Passes.` : '')
  }
  // A date stays whole where the line breaks.
  const day = (at: string | number) => relative(at).replace(' ', '\u00a0')
  const facts = (d: DeviceInfo) => [d.open ? 'No sign-in needed: any browser on this computer opens the hub' : d.online ? 'Online now' : d.last_seen_at ? `Last seen ${day(d.last_seen_at)}` : 'Not used yet',
    d.push ? 'Notifications on' : 'Notifications off', ...(d.open ? [] : [`Added ${day(d.created_at)}${from(d)}`])]
  const rename = (d: DeviceInfo) => { dismiss(); setRenaming(d.id) }
  const asksOut = (d: DeviceInfo) => (
    <Confirm title={d.current ? only ? 'Log out your only device?' : 'Log out this device?' : `Log out ${inSentence(d.name)}?`} line={d.current ? only ? `To come back, ${owner ? 'run this on the hub’s computer:' : 'ask whoever runs this hub for a new code.'}` : 'You will need a new pairing code.' : 'It will need a new pairing code.'} action="Log Out" icon="signout" danger onClose={dismiss} onConfirm={() => revoke([d], `${inSentence(d.name)} is logged out.${letIn(d)}${invited([d])}`)} >
      {d.current && only && owner && <CommandLine text={`vocorum pair ${d.name.replace(/[^\p{L}\p{N} ._-]/gu, '')}`} />}
    </Confirm>
  )
  const nameField = (d: DeviceInfo) => <TextSetting target={d.id} saveMode="explicit" latestOnly label="Device name" value={d.name} max={64} disabled={busy} onSave={(v) => saveDeviceName(d.id, v, d.current)} onSaved={dismiss} />
  const sign = (d: DeviceInfo, size: number) => (
    <span className={`settings-device${d.online ? ' on' : ''}`} role="img" aria-label={d.online ? 'Online' : 'Offline'}>
      <DeviceSign name={d.name} platform={d.app?.platform} size={size} />
      {d.online && <i className="presence online" />}
    </span>
  )
  const roomy = useRoomy()
  const [behind, setBehind] = useState<string | null>(() => (add?.current && !roomy ? NEW : null))
  // What stands below the devices comes with them, as how many there are is not known before, and stays from then on.
  const listed = useRef(false)
  listed.current ||= !!(devices || unread)
  const opened = devices?.find((d) => d.id === behind)
  // One line each: the page behind it says the rest, and is where it is renamed and logged out.
  const line = (d: DeviceInfo) => (
    <Item key={d.id} check={d.current ? undefined : 'other-device'} lead={sign(d, 24)} label={d.name} when={!d.online && d.last_seen_at ? ageIn(hubNow() - new Date(d.last_seen_at).getTime()) : undefined} opens={() => { dismiss(); setBehind(d.id) }} />
  )
  const page = (d: DeviceInfo) => {
    const by = devices?.find((x) => x.id === d.added_on)
    return (
      <Behind title="Device" onBack={() => { dismiss(); setBehind(null) }}>
        <Thing picture={<ThingSign name={deviceIcon(d.name, d.app?.platform)} />} name={d.name}>{d.online ? <><i className="presence online" />Online</> : d.last_seen_at ? `Last seen ${day(d.last_seen_at)}` : 'Not used yet'}</Thing>
        <Group>
          <Item label="Notifications" value={d.push ? 'On' : 'Off'} />
          {d.open ? <Item label="Sign-in" value="Not needed" /> : <Item label="Added" value={dayMonth(d.created_at)} />}
          {by && <Item label="Added on" value={by.name} />}
        </Group>
        {!d.open && <Group>{renaming === d.id ? nameField(d) : <Act icon="pencil" onPress={() => rename(d)}>Rename</Act>}</Group>}
        {!d.open && <Group><Act last icon="signout" disabled={busy} onPress={() => { dismiss(); setRevoking(d.id) }}>Log Out</Act></Group>}
        {revoking === d.id && asksOut(d)}
        <Feedback text={feedback.text} />
      </Behind>
    )
  }
  const row = (d: NonNullable<typeof devices>[number]) => (
    <div key={d.id} className="settings-list-row">
      {renaming === d.id ? (
        <div className="settings-list-edit">
          {nameField(d)}
          <button className="button" onClick={() => setRenaming(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          {revoking === d.id && asksOut(d)}
          {sign(d, 24)}
          <div className="settings-item-text">
            <div className="settings-label" dir="auto">{d.name}</div>
            <div className="settings-item-note">{facts(d).join(' · ')}</div>
          </div>
          {/* Open access signs in again at once, and finds this row by its name. */}
          {!d.open && (
            <div className="settings-actions">
              <button className="button" disabled={busy} onClick={() => rename(d)}>
                Rename
              </button>
              <button className="button soft-danger" disabled={busy} onClick={() => { dismiss(); setRevoking(d.id) }}>
                Log Out
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
  const outOthers = <Confirm title={`Log out ${others.length} other ${others.length === 1 ? 'device' : 'devices'}?`} line="Each will need a new pairing code." action="Log Out" icon="signout" danger onClose={() => setRevokingOthers(false)} onConfirm={revokeOthers} />
  if (!roomy) {
    const here = devices?.filter((d) => d.current), rest = devices?.filter((d) => !d.current)
    return (
      <Page title="Devices">
        {/* The note comes and goes in the group of the first, which moves what is below it along. */}
        <Group {...(here?.length && { title: 'Current Device' })}>
          {unread && <NotLoaded line reads={reload} meanwhile={devices ? null : <Outlines of="device line" label="Loading your devices" />}>{unread}</NotLoaded>}
          {!devices && !unread && <Outlines of="device line" label="Loading your devices" />}
          {here?.map(line)}
        </Group>
        {!!rest?.length && <Group title="Other Devices">{rest.map(line)}</Group>}
        {listed.current && <><Group><Act icon="plus" opens onPress={() => { dismiss(); setBehind(NEW) }}>Add a device</Act></Group><MachineColours /></>}
        {others.length > 0 && <Group><Act last icon="signout" disabled={busy} onPress={() => { dismiss(); setRevokingOthers(true) }}>Log Out All Other Devices</Act></Group>}
        {revokingOthers && outOthers}
        {!opened && <Feedback text={feedback.text} />}
        {opened && page(opened)}
        {behind === NEW && <Behind title="Add a device" root={add?.current} onBack={() => setBehind(null)}><AddDevice onAdded={reload} first={add} titled /></Behind>}
      </Page>
    )
  }
  return (
    <Page title="Devices">
      <Group note="A device you log out needs a new pairing code to come back.">
        {unread && <NotLoaded line reads={reload} meanwhile={devices ? null : <Outlines of="device" label="Loading your devices" />}>{unread}</NotLoaded>}
        {!devices && !unread && <Outlines of="device" label="Loading your devices" />}
        {/* As Discord: the one in his hand first, then the rest. */}
        {([['Current Device', true], ['Other Devices', false]] as const).map(([title, current]) => {
          const list = devices?.filter((d) => d.current === current)
          return list?.length ? (
            <Fragment key={title}>
              <h4 className="settings-subhead">{title}</h4>
              <div className="settings-list" data-others={!current || undefined}>{list.map(row)}</div>
            </Fragment>
          ) : null
        })}
        {others.length > 0 &&
          <div className="settings-actions">
            <button className="button soft-danger" disabled={busy} onClick={() => { dismiss(); setRevokingOthers(true) }}>
              Log Out All Other Devices
            </button>
          </div>}
        {revokingOthers && outOthers}
        <Feedback text={feedback.text} />
      </Group>
      {/* A phone turned upright has the code he made here on the page it has for that. */}
      {listed.current && <><AddDevice onAdded={reload} first={add} onCode={(there) => setBehind((was) => (there ? NEW : was === NEW ? null : was))} /><MachineColours /></>}
    </Page>
  )
}

// A guild's own level: what channels and threads without a setting use.
function ServerDefault({ state, guildId, guildName }: { state: HubState; guildId: string; guildName: string }) {
  const n = state.notifications
  const feedback = useFeedback({ latestOnly: true, target: `level:${guildId}` })
  const level = n?.settings[guildId]?.level ?? n?.default_level ?? 'mentions'
  return (
    <Group title="Server default" note={`For chats in ${inSentence(guildName)} without their own setting.`}>
      <Radios name={`level-${guildId}`} label="Server default" value={level} options={LEVELS} onChange={(l) => void feedback.run(() => store.setNotification(guildId, { level: l }))} disabled={!n} />
      <Feedback text={feedback.text} />
    </Group>
  )
}

function scopeName(state: HubState, id: string): { name: string; where?: string } {
  const guild = store.guilds().find((g) => g.id === id)
  if (guild) return { name: guild.name, where: 'Server' }
  const c = store.channel(id)
  // The hub names only chats that are there: one the app does not hold is a thread closed long ago.
  if (!c) return { name: 'A closed thread' }
  if (THREAD_TYPES.has(c.type)) return { name: plain(c.name ?? '') || 'untitled', where: `Thread in ${inSentence(`#${parentName(store.data.state, c) ?? 'channel'}`)}` }
  if (c.type === 4) return { name: c.name ?? '', where: 'Category' }
  return { name: `#${c.name}`, where: 'Channel' }
}

function Overrides({ state, guildId }: { state: HubState; guildId?: string }) {
  const n = state.notifications
  const feedback = useFeedback()
  const now = hubNow()
  // The open server's own level has its control above, and on its own page its mute as well.
  const levelAbove = currentGuild(state).id, own = (id: string, level: NotifyLevel | null) => (id === levelAbove ? null : level)
  const entries = Object.entries(n?.settings ?? {}).filter(([id, s]) => (own(id, s.level) || (s.muted_until ?? 0) > now) && id !== guildId && (!guildId || store.guildOf(id) === guildId))
  return (
    <Group title="Custom settings" note="Channels and threads with their own level or mute.">
      {entries.length === 0 ? (
        <p className="settings-empty">Nothing has its own setting yet. Open a channel's Notification Settings to give it one.</p>
      ) : (
        <div className="settings-list">
          {entries.map(([id, s]) => {
            const scope = scopeName(state, id)
            return (
              <div key={id} className="settings-list-row">
                <div className="settings-item-text">
                  <div className="settings-label" dir="auto">{scope.name}</div>
                  <div className="settings-item-note">{sideBySide([scope.where, own(id, s.level) && LEVEL_TEXT[s.level!], mutedText(s.muted_until)])}</div>
                </div>
                <div className="settings-actions">
                  <button className="button" onClick={() => {
                    const put = (level: typeof s.level, muted_until: typeof s.muted_until) => store.setNotification(id, { ...(id !== levelAbove && { level }), muted_until })
                    void feedback.run(() => put(null, null).then(() => store.offerBack('Set back to default', () => put(s.level, s.muted_until), 'The setting is not back.')))
                  }} aria-label={`Reset ${scope.name}`}>
                    Reset
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      <Feedback text={feedback.text} />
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
      <Item label="Push notifications" edge={supported ? undefined : 'info'} note={supported ? undefined : 'This browser can’t receive push notifications. On iPhone, add Vocorum to the Home Screen first.'}>
        <Switch label="Push notifications on this device" checked={on} saving={busy} disabled={!supported && !on} onChange={(v) => void toggle(v)} />
      </Item>
      {on && (
        <Item label="Test">
          <button className="button" onClick={() => void feedback.run(async () => {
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

// Discord's swatch rows (Default Themes, Color Themes): plain squares, each named in its tooltip and
// to a screen reader, the one in use ringed and ticked. A finger has no tooltip and four of the
// themes are dark squares, so the row's heading names the one in use, and ours carries the V.
type Swatch = { id: string; label: string; fill: string; ours?: boolean; pair?: ActivityPair }
function PairDrawing({ pair }: { pair: ActivityPair }) {
  return (
    <span className="activity-pair" data-pair={pair}>
      <svg viewBox="0 0 48 48">
        <circle className="activity-pair-work" cy="14" r="7" />
        <circle className="activity-pair-ring" cy="14" r="9" />
        <circle className="activity-pair-waits" cy="34" r="7" />
        <path className="activity-pair-name" d="M20 12h16a2 2 0 0 1 0 4H20a2 2 0 0 1 0-4zM20 32h16a2 2 0 0 1 0 4H20a2 2 0 0 1 0-4z" />
      </svg>
    </span>
  )
}
function Swatches({ title, label, name, items, value, oneRow, onChange }: { title?: string; label: string; name: string; items: Swatch[]; value: string; oneRow?: boolean; onChange: (id: string) => void }) {
  return (
    <>
      {title && <h4 className="settings-subhead">
        {title}
        <span className="settings-subhead-value">{items.find((s) => s.id === value)?.label}</span>
      </h4>}
      <div className={`settings-themes swatches${oneRow ? ' one-row' : ''}`} role="radiogroup" aria-label={label}>
        {items.map((s) => (
          <label key={s.id} className={`settings-theme${value === s.id ? ' on' : ''}`} title={s.label}>
            <input type="radio" name={name} value={s.id} checked={value === s.id} aria-label={s.label} onChange={() => onChange(s.id)} />
            <span className="settings-theme-tile swatch" aria-hidden="true" style={{ background: s.fill }}>
              {s.ours && <VocorumGlyph size={32} />}
              {s.pair && <PairDrawing pair={s.pair} />}
              {value === s.id && (
                <svg className="settings-theme-check" viewBox="0 0 24 24">
                  <path d="M6 12.5l4 4L18 8" />
                </svg>
              )}
            </span>
          </label>
        ))}
      </div>
    </>
  )
}

// The app's icon, as Discord's App Icon row: the logo in each colourway, a ring on the one in use.
function AppIcons() {
  const home = useHomeIcon()
  const device = useAppIcon()
  const [inApp, setInApp] = useState(true)
  const { offered, current, pick } = inApp ? home : device
  const note = inApp ? 'The Direct Messages button. Theme follows your current colours.' :
    device.scope === 'home' ? 'The icon on your Home Screen.' : device.scope === 'running' ? 'The icon in the Dock or taskbar while Vocorum is open.' : native ? 'The device icon is unavailable in this app.' : 'The icon in this browser’s tab.'
  return (
    <Group title="App icon" note={note}>
      <PanelTabs radio label="Icon location" value={inApp ? 'app' : 'device'} onChange={(to) => setInApp(to === 'app')} tabs={[{ id: 'app', label: 'In app' }, { id: 'device', label: 'On device' }]} />
      <div className="settings-themes icons" role="radiogroup" aria-label="App icon">
        {offered.map((i) => (
          <label key={i.id} className={`settings-theme${current === i.id ? ' on' : ''}`}>
            <input type="radio" name="app-icon" value={i.id} checked={current === i.id} onChange={() => pick(i.id)} />
            <span className={`settings-theme-tile icon${i.id === THEME_ICON ? ' home-mark' : ''}`} aria-hidden="true" style={i.id === THEME_ICON ? undefined : { backgroundImage: `url("${iconUrl(i.id)}")` }}>
              {i.id === THEME_ICON && <VocorumGlyph size={56} />}
              {current === i.id && (
                <svg className="settings-theme-check" viewBox="0 0 24 24">
                  <path d="M6 12.5l4 4L18 8" />
                </svg>
              )}
            </span>
            <span className="settings-theme-label">{i.name}</span>
          </label>
        ))}
      </div>
      {!inApp && device.fewer && <p className="settings-note">More icons come with the next app update.</p>}
    </Group>
  )
}

/** The picture that stands there now, to be put back; null where it cannot be had soon: taking it off waits for this. */
const pictureAt = (url: string) => fetch(url, { signal: AbortSignal.timeout(4_000) }).then(async (r) => { const b = r.ok ? await r.blob() : null; return b?.size ? new File([b], 'picture', { type: b.type }) : null }).catch(() => null)

// A picture from this device behind the chat: choose, see it, dim it, remove it.
function Wallpaper() {
  const picture = useWallpaper(), roomy = useRoomy()
  const [dim, setDim] = useDeviceChoice(savedWallpaperDim, 'chatWallpaperDim'), [open, setOpen] = useState(false)
  const feedback = useFeedback()
  const file = useRef<HTMLInputElement>(null)
  const note = 'Stays on this device and goes when you log out.', word = picture ? 'Change picture' : 'Choose picture'
  const pick = () => file.current?.click(), remove = () => feedback.run(async () => {
    const back = await removeWallpaper()
    if (back) store.offerBack('Wallpaper removed', back, 'The wallpaper is not back.')
  })
  const input = (
    <input ref={file} type="file" accept="image/*" hidden aria-label="Wallpaper picture" onChange={(e) => {
      const picked = e.target.files?.[0]
      e.target.value = ''
      if (picked) void feedback.run(() => setWallpaper(picked))
    }} />
  )
  const dims = (
    <Item stack label="Dim the picture">
      <Slider label="Dim the picture" value={dim} stops={WALLPAPER_DIMS} unit="%" onChange={(d) => { setDim(d); setWallpaperDim(d) }} />
    </Item>
  )
  if (!roomy) return (
    <>
      <Item label="Wallpaper" value={picture ? <span className="settings-value-wallpaper" role="img" aria-label="Your picture" /> : 'None'} opens={() => setOpen(true)} />
      {!open && feedback.text?.ok === false && <Feedback text={feedback.text} />}
      {open && (
        <Behind title="Wallpaper" onBack={() => setOpen(false)}>
          <p className="settings-note">{note}</p>
          <Folds>{picture && <div className="wallpaper-preview" role="img" aria-label="Wallpaper preview" />}</Folds>
          <Group>
            <Act icon="image" onPress={pick}>{word}</Act>
            {picture && dims}
          </Group>
          {input}
          <Feedback text={feedback.text} />
          {picture && <Group><Act last icon="trash" onPress={remove}>Remove</Act></Group>}
        </Behind>
      )}
    </>
  )
  return (
    <>
      <Item label="Wallpaper" note={note}>
        {input}
        <div className="settings-actions">
          {picture && (
            <button className="button soft-danger" onClick={() => void remove()}>
              Remove
            </button>
          )}
          <button className="button" onClick={pick}>
            {word}
          </button>
        </div>
      </Item>
      {picture && (
        <>
          <div className="wallpaper-preview" role="img" aria-label="Wallpaper preview" />
          {dims}
        </>
      )}
      <Feedback text={feedback.text} />
    </>
  )
}

function AppearancePage({ state }: { state: HubState }) {
  const phone = usePhone()
  const helpBar = useFeedback()
  const [theme, setTheme] = useDeviceChoice(savedTheme, 'theme')
  // The accent, apart from the theme: a preset, a colour of his own, or (null) the theme's own.
  const [accent, setAccent] = useDeviceChoice(savedAccent, 'accentColour')
  const [hexText, setHexText] = useState<string | null>(null)
  const [activity, setActivity] = useDeviceChoice(savedActivityPair, 'activityColours')
  const shown = useShownTheme()
  const [backdrop, setBackdrop] = useDeviceChoice(savedChatBackground, 'chatDots', 'chatGradient')
  useLayoutEffect(() => setBackdrop(savedChatBackground()), [shown])
  const setChatBackground = (next: Partial<ChatBackground>) => {
    const value = { ...backdrop, ...next }
    saveChatBackground(value, backdrop)
    setBackdrop(value)
  }
  const columns = useColumns()
  const linked = useLinkedList()
  const timeFormat = useTimeFormat()
  const pick = (value: string | null) => {
    setAccent(value)
    setHexText(null)
    saveAccent(value)
  }
  const isCustom = accent !== null && !(accent in ACCENT_PRESETS)
  // Custom is open while a colour of his own is chosen, or once he clicks its swatch.
  const [customOpen, setCustomOpen] = useState(isCustom)
  // With nothing chosen the ring is on the theme's own colour.
  const ringed = chosenAccent(accent, shown)
  const customHex = isCustom ? accent : accentHex(ringed)
  const usual = usualPair(ringed), pair = activity ?? usual
  const pickPair = (id: string) => {
    const next = id === usual ? null : id as ActivityPair
    setActivity(next)
    saveActivityPair(next)
  }
  const typeHex = (text: string) => {
    setHexText(text)
    const clean = text.replace(/[^0-9a-f]/gi, '').toLowerCase()
    if (/^[0-9a-f]{6}$/.test(clean)) pick(`#${clean}`)
  }
  const pickTheme = (value: Theme) => {
    setGradient(null)
    setTheme(value)
    applyTheme(value)
  }
  // What this build can show: a theme is listed once its colours are in the app.
  const offered = themes()
  const colourThemes = gradients()
  const [auto, setAuto] = useDeviceChoice(sameAsDevice, 'themeAuto')
  const [gradient, setGradient] = useDeviceChoice(savedGradient, 'themeGradient')
  const pickGradient = (id: string | null) => {
    setGradient(id)
    applyGradient(id)
    setAuto(sameAsDevice())
    setTheme(savedTheme())
  }
  const side = columns.side
  return (
    <Page title="Appearance">
      <Group title="Themes">
        {offered.some((t) => t.light) && (
          <Item label="Same as Device Theme" note="Light in light mode, else the theme below.">
            <Switch label="Same as Device Theme" checked={auto} onChange={(on) => { setSameAsDevice(on); setAuto(sameAsDevice()); setGradient(savedGradient()); setTheme(savedTheme()) }} />
          </Item>
        )}
        <Swatches title="Default Themes" label="Theme" name="theme" items={offered.map((t) => ({ id: t.id, label: t.label, fill: t.chat, ours: t.id === 'vocorum' }))} value={theme} onChange={pickTheme} />
        {colourThemes.length > 0 && (
          <Swatches title="Colour Themes" label="Colour theme" name="theme-gradient" value={gradient ?? ''} onChange={(id) => pickGradient(id || null)}
            items={[{ id: '', label: 'None', fill: 'var(--bg-2)' }, ...colourThemes.map((g) => ({ id: g.id, label: g.label, fill: g.base === 'light' ? `linear-gradient(rgb(255 255 255 / 0.49) 0 0), ${g.swatch}` : g.swatch }))]} />
        )}
      </Group>
      <Group title="Accent colour" note={accent === null ? 'Follows the theme.' : 'The same in every theme.'} action={accent !== null ? <button className="button" onClick={() => (pick(null), setCustomOpen(false))}>Use the theme’s colour</button> : undefined}>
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
      <Group title="Activity colours" note={`${pairWords(pair).work} is an agent at work, ${pairWords(pair).waits} waits for you.`}>
        <Swatches oneRow label="Activity colours" name="activity" value={pair} onChange={pickPair}
          items={ACTIVITY_PAIRS.map((id) => ({ id, label: `${pairWords(id).work} and ${pairWords(id).waits}`, fill: 'var(--bg-1)', pair: id }))} />
      </Group>
      <Group title="Chat background">
        <Item label="Dot pattern">
          <Switch label="Dot pattern" checked={backdrop.dots} onChange={(dots) => setChatBackground({ dots })} />
        </Item>
        <Item label="Background gradient" note="Coloured for each channel.">
          <Switch label="Background gradient" checked={backdrop.gradient} onChange={(gradient) => setChatBackground({ gradient })} />
        </Item>
        <Wallpaper />
      </Group>
      <AppIcons />
      <Group title="Time format" note="Auto follows your device’s language.">
        <Radios
          name="time-format"
          label="Time format"
          value={timeFormat}
          onChange={saveTimeFormat}
          options={[
            { id: 'auto', label: 'Auto' },
            { id: '12', label: '12-hour' },
            { id: '24', label: '24-hour' },
          ]}
        />
      </Group>
      <Group title="Layout">
        {/* A phone has no columns to widen or fold. */}
        {!phone && <Item label="Column widths" note={`Channel list ${side.collapsed ? 'folded' : `${side.width} px`}, server list ${columns.rail.collapsed ? 'folded' : 'open'}.`}>
          <button className="button" onClick={resetColumns}>
            Reset
          </button>
        </Item>}
        <Item stack label="Linked sessions in the channel list" note="Folded shows a count until you click it.">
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
        {/* Where that bar is: a phone, a tablet and a browser have none. */}
        {chrome && state.help_in_bar !== undefined && <Item label="Help in the top bar" note="On all your computers. Also in this list, under Support.">
          <Switch label="Help in the top bar" checked={state.help_in_bar} onChange={(on) => void helpBar.run(() => store.setHelpInBar(on))} />
        </Item>}
        <Feedback text={helpBar.text} />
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
  const text = (t: ReactNode) => (
    <div className="markdown">
      <div className="paragraph">{t}</div>
    </div>
  )
  const first = (t: string) => (
    <div className="message">
      <div className="message-body">
        <div className="message-head">
          <span className="author-avatar">
            <Avatar id={state.me.id} size="inline" version={me?.avatar} />
          </span>
          <span className="author" dir="auto" style={me?.color != null ? { color: hex(me.color) } : undefined}>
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
        <div className="message-body">{text(<>A second message joins the same group. Here’s a link: <a href="https://example.com" target="_blank" rel="noreferrer noopener">https://example.com</a></>)}</div>
      </div>
      {first('A new group starts after the space you choose.')}
    </div>
  )
}

function TipsSwitch({ state }: { state: HubState }) {
  const feedback = useFeedback()
  return (
    <Group>
      <Item label="Tips" note="How things work, three times at most.">
        <Switch label="Tips" checked={tipsOn(state)} onChange={(on) => void feedback.run(() => store.setTips(on))} />
      </Item>
      <Feedback text={feedback.text} />
    </Group>
  )
}

function AccessibilityPage({ state }: { state: HubState }) {
  const [display, setDisplay] = useDeviceChoice(savedDisplay, 'messageDisplay', 'groupSpace', 'chatFont')
  const [underline, setUnderline] = useDeviceChoice(underlinesLinks, 'underlineLinks')
  const set = (next: Partial<Display>) => {
    const value = { ...display, ...next }
    setDisplay(value)
    saveDisplay(value)
  }
  return (
    <Page title="Accessibility">
      <div className="settings-preview-label">Preview</div>
      <Preview state={state} />
      <Group title="Text Readability">
        <Item stack label="Text size in chat">
          <Slider label="Text size in chat" value={display.chatFont} stops={CHAT_FONTS} onChange={(chatFont) => set({ chatFont })} />
        </Item>
        <Item label="Always underline links">
          <Switch label="Always underline links" checked={underline} onChange={(on) => { setUnderlineLinks(on); setUnderline(on) }} />
        </Item>
      </Group>
      <ReduceMotion />
      <Haptics />
      {state.tips && <TipsSwitch state={state} />}
      <Group title="Visual Density">
        <Item stack label="Chat Message Display" note="Compact hides avatars and has names in the line.">
          <Radios
            name="message-display"
            label="Chat Message Display"
            value={display.messages}
            onChange={(messages) => set({ messages })}
            options={[
              { id: 'default', label: 'Default' },
              { id: 'compact', label: 'Compact' },
            ]}
          />
        </Item>
        <Item stack label="Space Between Message Groups">
          <Slider label="Space Between Message Groups" value={display.groupSpace} stops={GROUP_SPACES} onChange={(groupSpace) => set({ groupSpace })} />
        </Item>
      </Group>
    </Page>
  )
}

function PrivacyPage({ state, server, onLeave }: { state: HubState; server?: string; onLeave: () => void }) {
  const draft = useStore(d => d.privacyDraft)
  const privacy = { show_presence: true, show_activity: true, ...state.privacy, ...draft }
  const feedback = useFeedback()
  return (
    <Page title={server ? W.privacySettings : 'Privacy'}>
      <Group note={server ? `These apply on every server on this hub, ${inSentence(server)} included.` : 'For people on this hub, not its bots or its owner’s services.'}>
        <Item label="Show my status" note="Off, you always look offline.">
          <Switch label="Show my status" checked={privacy.show_presence} saving={draft?.show_presence !== undefined} disabled={!state.privacy} onChange={(v) => void feedback.run(() => store.setPrivacy('show_presence', v))} />
        </Item>
        <Item label="Show where I am" note="Only for channels they can see too.">
          <Switch label="Show where I am" checked={privacy.show_activity} saving={draft?.show_activity !== undefined} disabled={!state.privacy || !privacy.show_presence} onChange={(v) => void feedback.run(() => store.setPrivacy('show_activity', v))} />
        </Item>
        <Feedback text={feedback.text} />
      </Group>
      {!server && canLock() && <AppLock />}
      {!server && <LinkPreviews state={state} />}
      {!server && <UseRecording state={state} onLeave={onLeave} />}
      {!server && recordsUse(state) && state.telemetry === true && <FeltWrong />}
    </Page>
  )
}

// Who is shown the recording switch: the hub's owner, on a hub that can record.
const recordsUse = (state: HubState) => state.hub_owner === true && state.features?.includes('telemetry') === true

// Recording how the hub's owner uses the app (docs/telemetry.md): his switch, off until he
// turns it on, and erasing what his hub kept. The switch shows the store's value, which follows the hub's
// TELEMETRY event, so a change made on another of his devices shows here at once; the hub's answer
// to his own change goes the same way, in case the event is late.
function TouchDisplay() {
  const [shown, setShown] = useState(showingTouches)
  return (
    <Item label="Show touches" note="For screen recordings, until you reload.">
      <Switch label="Show touches" checked={shown} onChange={(on) => { setShowTouches(on); setShown(showingTouches()) }} />
    </Item>
  )
}

function UseRecording({ state, onLeave }: { state: HubState; onLeave: () => void }) {
  const feedback = useFeedback()
  const [erasing, setErasing] = useState(false)
  if (!recordsUse(state)) return null
  return (
    <Group title="How you use the app">
      <Item label="Record how I use the app" note="Taps and scrolls, on your hub. Never text.">
        <Switch label="Record how I use the app" checked={state.telemetry === true} onChange={(on) => feedback.run(() => api.setTelemetry(on).then((answer) => store.apply('TELEMETRY', answer)))} />
      </Item>
      {hasTimeline() && (
        <button type="button" className="settings-item settings-leads" onClick={() => { onLeave(); openTimeline() }}>
          <span className="settings-item-text"><span className="settings-label">See the timeline</span></span>
          <Icon name="chevron" size={18} />
        </button>
      )}
      {state.telemetry === true && <TouchDisplay />}
      <Item label="Erase what was recorded">
        <button className="button soft-danger" onClick={() => setErasing(true)}>
          Erase
        </button>
      </Item>
      {erasing && <Confirm title="Erase everything recorded so far?" line="This can’t be undone." action="Erase" icon="trash" danger onClose={() => setErasing(false)} onConfirm={() => feedback.run(() => api.eraseTelemetry(), 'What was recorded is erased.')} />}
      <Feedback text={feedback.text} />
    </Group>
  )
}

// A gesture as the page timed it, a move the app timed itself (its kind starts with "native-"), or
// a sheet let go of: what it did, and what the page decided that on; or where a jump to the newest message had come.
const feltLine = (e: FeltMark['events'][number]) =>
  e.k === 'sheet-release'
    ? `${e.k}: ${e.s ?? 'unknown'} after ${e.dy ?? 0} px, last move ${e.sp ?? 0} px/ms, ${e.gap ?? 0} ms before the touch ended, ${e.moves ?? 0} ${e.moves === 1 ? 'move' : 'moves'}`
    : e.k === 'jump-landing'
    ? `${e.k}: ${e.dy ?? 0} px from the newest message a second after the press${{ his: ', moved by hand since', moved: ', moved without his hand', rows: ', let go as messages came in', jump: ', sent elsewhere since' }[e.s ?? ''] ?? ''}`
    : e.k.startsWith('native-')
    ? `${e.k.replace('-', ' ')}: ${e.ms ?? 0} ms, ${e.frames ?? 0} ${e.frames === 1 ? 'frame' : 'frames'}, ${e.late ?? 0} late, longest ${e.longestMs ?? 0} ms at ${e.hz ?? 0} Hz`
    : `${e.k}: ${e.ms === undefined ? 'no change' : `${e.ms} ms to the first change`}, ${e.c ?? 0} ${e.c === 1 ? 'frame' : 'frames'} lost`

// His "felt wrong" marks (a shake of the phone, telemetry.ts), the latest first, each with how the
// gestures of the seconds before it felt: from the touch to the first change, and the frames lost;
// and the app's own moves in them, as it timed them. Read once as the page opens; kinds and numbers only, as the hub keeps them.
function FeltWrong() {
  const [marks, setMarks] = useState<FeltMark[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true)
  const read = () => {
    setError(null)
    api.feltMarks().then((answer) => live.current && setMarks(answer.marks), (e) => live.current && setError(message(e)))
  }
  useEffect(() => { live.current = true; read(); return () => void (live.current = false) }, [])
  const gone = useHubGone()
  useWhenBack(error !== null, read)
  // Without the hub as before its first answer: nothing, also not the title.
  if (error !== null && gone) return null
  if (error !== null) return <Group title="Felt wrong"><NotLoaded line retry={read} detail={error}>Couldn't load the marks.</NotLoaded></Group>
  if (!marks?.length) return null
  return (
    <Group title="Felt wrong" note="The ten seconds before each shake of your phone.">
      {marks.map((mark) => (
        <Item key={`${mark.device}-${mark.at}`} stack label={`${clock(new Date(mark.at).toISOString())} · ${mark.name ?? 'a device'} · ${mark.app}${mark.ui ? ` · screens ${mark.ui.slice(0, 7)}` : ''}`} note={mark.events.length ? mark.events.map((e, i) => <div key={i}>{feltLine(e)}</div>) : 'No gesture in the ten seconds before.'} />
      ))}
    </Group>
  )
}

const setsPreviews = (state: HubState) => state.hub_owner === true && state.features?.includes('link-previews') === true
const showsPreviews = (state: HubState) => setsPreviews(state) || previewInfoHidden()

// Link previews the hub makes for messages sent here (its owner's switch), and the small notes on
// previews from outside the hub that this device can bring back after "Don't show again".
function LinkPreviews({ state }: { state: HubState }) {
  const feedback = useFeedback()
  const [notesHidden, setNotesHidden] = useState(previewInfoHidden)
  const hubSide = setsPreviews(state)
  if (!hubSide && !notesHidden) return null
  return (
    <Group>
      {hubSide && (
        <Item label="Link previews" note="Your hub visits the page, not your device.">
          <Switch label="Link previews" checked={state.link_previews !== false} onChange={(v) => feedback.run(() => api.setLinkPreviews(v).then(() => store.loadState()))} />
        </Item>
      )}
      {notesHidden && (
        <Item label="Notes on previews" note="The small i on previews is hidden on this device.">
          <button className="button" onClick={() => (showPreviewInfoAgain(), setNotesHidden(false))}>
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
  const checking = useStore(d => d.pendingAccess?.has('*') || d.pendingAccess?.has(guild.id))
  const allowed = !checking && can(P.MANAGE_GUILD, null, guild.id)
  const icon = useFeedback({ latestOnly: true, target: `icon:${guild.id}` })
  const imageRequest = useRef(0), roomy = useRoomy()
  const viewer = store.viewerGuard()
  const changed = () => new Error('Server settings changed. Check the current value and try again.')
  // Queued names belong to this server, even when another server is open by
  // the time they run. Check the original grant at both ends of each write.
  const current = () => {
    const live = store.guilds().find(g => g.id === guild.id)
    const pending = store.data.pendingAccess
    if (!live || !viewer() || pending?.has('*') || pending?.has(guild.id) || !can(P.MANAGE_GUILD, null, guild.id)) throw changed()
    return live
  }
  const rename = async (name: string) => {
    const before = current().name
    const access = store.data.viewerVersion
    const reply = await api.patchGuild(guild.id, { name })
    const live = current()
    if (reply.id !== guild.id || reply.name !== name) throw changed()
    if (live.name === name) return
    if (live.name !== before || access !== store.data.viewerVersion) throw changed()
    // A rename reply may carry an earlier icon. Omit it from the event.
    store.apply('GUILD_UPDATE', { id: guild.id, name })
  }
  const setIcon = async (file: File | null) => {
    const was = file || !guild.icon ? null : await pictureAt(`/client/guild-icons/${guild.id}?v=${guild.icon}`)
    if (await putIcon(file, !was) && was) store.offerBack('Icon removed', () => api.setGuildIcon(guild.id, was), 'The icon is not back.')
  }
  const putIcon = (file: File | null, says: boolean) => icon.run(async () => {
    const before = current().icon
    const access = store.data.viewerVersion
    const request = ++imageRequest.current
    const reply = await api.setGuildIcon(guild.id, file)
    const live = current()
    if (request !== imageRequest.current || reply.id !== guild.id || (file ? !reply.icon : reply.icon !== null)) throw changed()
    if (live.icon === reply.icon) return
    if (live.icon !== before || access !== store.data.viewerVersion) throw changed()
    store.apply('GUILD_UPDATE', { id: guild.id, name: live.name, icon: reply.icon })
  }, file ? 'Icon updated.' : says ? 'Icon removed.' : undefined)
  const upload = (file: File) => {
    if (file.size > IMAGE_LIMIT) return void icon.set({ ok: false, text: 'Pick an image under 4 MB.' })
    return setIcon(file)
  }
  return (
    <Page title="Overview">
      <Group note={allowed ? undefined : 'You need Manage Server to change these.'}>
        <div className="settings-server">
          <PictureEdit word="Icon" name={guild.name} has={!!guild.icon} said={icon.text} disabled={!allowed} onPick={upload} onRemove={() => setIcon(null)}>
            <span className="settings-server-icon"><GuildPicture guild={guild}><span><E>{firstSign(guild.name)}</E></span></GuildPicture></span>
          </PictureEdit>
          <span className="settings-profile-name"><b dir="auto">{guild.name}</b></span>
        </div>
        {roomy && <Feedback text={icon.text} />}
        <TextSetting target={guild.id} grantGuild={guild.id} saveMode="recover" label="Server Name" value={guild.name} max={100} disabled={!allowed} onSave={rename} />
      </Group>
      <HubDiscordCopy state={state} />
    </Page>
  )
}

function channelGroups(state: HubState, guild: string) {
  const inGuild = (c: Channel) => (c.guild_id ?? state.guild.id) === guild
  const categories = state.channels.filter(c => c.type === 4 && inGuild(c)).sort(byChannelOrder)
  const channels = state.channels.filter(c => c.type !== 4 && inGuild(c)).sort(byChannelOrder)
  const groups = [{ category: null as Channel | null, list: channels.filter(c => !categories.some(k => k.id === c.parent_id)) },
    ...categories.map(category => ({ category, list: channels.filter(c => c.parent_id === category.id) }))]
  return { categories, groups }
}

function ChannelsPage({ state }: { state: HubState }) {
  const guild = currentGuild(state), roomy = useRoomy()
  const [creating, setCreating] = useState<'channel' | 'category' | null>(null)
  const [menu, setMenu] = useState<{ id: string; at: SheetAt } | null>(null)
  const rows = useRef<HTMLDivElement>(null)
  useRowsGlide(rows)
  const feedback = useFeedback()
  useGrant(guild.id)
  const granted = grantGuard(guild.id)
  const checking = useStore(d => d.pendingAccess?.has(guild.id) || d.pendingAccess?.has('*'))
  const { categories, groups } = channelGroups({ ...state, channels: useArranged(state.channels) }, guild.id)
  const move = (channel: Channel, by: -1 | 1) => {
    if (!granted() || checking) return
    const parent = channel.type === 4 ? null : categories.find(c => c.id === channel.parent_id)?.id ?? null
    // A button means one place from this row's current position. A drop
    // or a refresh can change its neighbour while this action waits.
    const step = (source: Channel, channels: Channel[]) => {
      const live = store.data.state
      if (!live || currentGuild(live).id !== guild.id || source.parent_id !== channel.parent_id) return
      const now = channelGroups({ ...live, channels }, guild.id)
      const list = source.type === 4 ? now.categories : now.groups.find(g => (g.category?.id ?? null) === parent)?.list
      if (!list) return
      const index = list.findIndex(c => c.id === source.id)
      if (index < 0) return
      // Another move may have put it at the end first: say so, not nothing.
      if (!list[index + by]) throw new Error(`${inSentence(source.name)} is already ${by < 0 ? 'first' : 'last'}. Nothing was moved.`)
      list.splice(index, 1)
      list.splice(index + by, 0, source)
      return list.map((c, position) => ({ id: c.id, position }))
    }
    const key = choiceKey(channelTarget(channel, guild.id))
    void feedback.run(() => channelWriter(channel, guild.id, key, step, 'step')({ parent_id: parent }))
  }
  const all = groups.flatMap((g) => [...(g.category ? [g.category] : []), ...g.list]), shown = (id: string) => all.find((c) => c.id === id)
  const listOf = (c: Channel) => (c.type === 4 ? categories : groups.find((g) => g.list.includes(c))?.list ?? [])
  // Which way it can go by one place, in the list it stands in.
  const ways = (c: Channel) => {
    const list = listOf(c), index = list.indexOf(c), free = !checking && canArrange(list)
    return { up: free && index > 0, down: free && index < list.length - 1 }
  }
  const order = useRowOrder(rows, {
    on: !roomy && !checking, onLift: () => setMenu(null),
    stops: (id) => {
      const c = shown(id)
      if (!c || !can(P.MANAGE_CHANNELS, c)) return []
      if (c.type === 4) return canArrange(categories) ? categories.map((k) => ({ of: k.id, whole: true })) : [{ of: id, whole: true }]
      return groups.flatMap(({ category, list }) => ((!category || can(P.MANAGE_CHANNELS, category)) && canArrange(list) ? [...(category ? [{ of: category.id, into: true }] : []), ...list.map((x) => ({ of: x.id }))] : list.includes(c) ? [{ of: id }] : []))
    },
    onPlace: (id, { of, side }) => {
      const channel = shown(id), target = shown(of)
      if (!channel || !target || !granted()) return
      dropChannel(channel, guild.id, target, side === 'after')
      store.countTip('order', true)
    },
    onStep: (id, by) => { const c = shown(id); if (c && (by < 0 ? ways(c).up : ways(c).down)) move(c, by) },
  })
  // Where Settings is a stack of pages, a channel's own are the next ones: Back leads to this list again.
  const stack = useContext(BehindAt) !== null, [behind, setBehind] = useState<string | null>(null)
  const editable = (c: Channel) => can(P.MANAGE_CHANNELS, c) || can(P.MANAGE_ROLES, c), edit = (c: Channel) => (stack ? setBehind(c.id) : sessionActions.channelSettings?.(c.id))
  const holds = menu && shown(menu.id)
  const tip = useTip('order', !roomy && all.length > 1 && all.some((c) => can(P.MANAGE_CHANNELS, c)))
  const row = (c: Channel) => roomy ? (
    <div key={c.id} className={`settings-channel${c.type === 4 ? ' category' : ''}`}>
      {c.type !== 4 && <Icon name={channelIcon(c)} size={18} />}
      <div className="settings-item-text">
        <div className="settings-label" dir="auto">{c.name}</div>
        {topicText(c.topic) && <div className="settings-item-note" dir={directionOf(c.topic)}>{topicText(c.topic)}</div>}
      </div>
      <div className="settings-row-tools">
        <button className="icon-button" disabled={!ways(c).up} onClick={() => move(c, -1)} aria-label={`Move ${c.name} up`} title="Move up">
          <Icon name="down" className="settings-up" />
        </button>
        <button className="icon-button" disabled={!ways(c).down} onClick={() => move(c, 1)} aria-label={`Move ${c.name} down`} title="Move down">
          <Icon name="down" />
        </button>
        {editable(c) && <button className="icon-button" onClick={() => edit(c)} aria-label={`Edit ${c.name}`} title="Edit">
          <Icon name="gear" />
        </button>}
      </div>
    </div>
  ) : <ChannelLine key={c.id} channel={c} order={order} onHold={(at) => setMenu({ id: c.id, at })} opens={editable(c) ? () => edit(c) : undefined} />
  return (
    <Page title="Channels">
      {roomy ? (
        <Group
          note={`Channels and categories in ${inSentence(guild.name)}.`}
          action={(
            <>
              <button className="button" onClick={() => setCreating('category')}>
                {W.createCategory}
              </button>
              <button className="button success" onClick={() => setCreating('channel')}>
                {W.createChannel}
              </button>
            </>
          )}
        >
          <Feedback text={feedback.text} />
        </Group>
      ) : (
        <Group>
          <Act icon="plus" onPress={() => setCreating('channel')}>{W.createChannel}</Act>
          <Act icon="menu" onPress={() => setCreating('category')}>{W.createCategory}</Act>
          <Feedback text={feedback.text} />
        </Group>
      )}
      {tip && <p className="settings-note">Hold a channel to move it.</p>}
      <div ref={rows}>{groups.map(({ category, list }) =>
        !category && list.length === 0 ? null : (
          <section key={category?.id ?? 'none'} className="settings-channel-group" data-rows={category?.id} aria-label={category?.name ?? 'No category'}>
            {category ? row(category) : <div className="settings-channel-head">No category</div>}
            {list.map(row)}
            {category && list.length === 0 && <p className="settings-empty">No channels in this category.</p>}
          </section>
        ),
      )}</div>
      {menu && holds && !roomy && <Sheet opening={menu.at} onClose={() => setMenu(null)} spec={{ at: menu.at, title: holds.name ?? '', groups: [[
        ...(editable(holds) ? [{ label: holds.type === 4 ? W.editCategory : W.editChannel, icon: 'gear' as const, leads: true, run: () => edit(holds) }] : []),
        ...orderActions(ways(holds).up ? () => move(holds, -1) : null, ways(holds).down ? () => move(holds, 1) : null),
      ]] }} />}
      {creating && <CreateChannelDialog guildId={guild.id} category={creating === 'category'} categories={categories.filter((c) => can(P.MANAGE_CHANNELS, c))} onClose={() => setCreating(null)} />}
      {behind && <ChannelBehind key={behind} channelId={behind} onBack={() => setBehind(null)} />}
    </Page>
  )
}

/** A channel or a category where a row has room for one thing at its right: a press opens its settings, a hold its menu, and moving on from there takes it along. */
function ChannelLine({ channel, order, onHold, opens }: { channel: Channel; order: RowOrder; onHold: (at: SheetAt) => void; opens?: () => void }) {
  const hears = useOrderRow(channel.id, order, onHold)
  if (channel.type !== 4) return <Item line hears={hears} lead={<Icon name={channelIcon(channel)} size={26} />} label={channel.name} note={topicText(channel.topic) || undefined} opens={opens} />
  const inner = <><span className="settings-label" dir="auto">{channel.name}</span>{opens && <Icon name="chevron" size={18} />}</>
  return opens ? <button type="button" className="settings-channel category" {...hears} onClick={opens}>{inner}</button> : <div className="settings-channel category" {...hears}>{inner}</div>
}

function ServerNotificationsPage({ state }: { state: HubState }) {
  const guild = currentGuild(state)
  const own = state.notifications?.settings[guild.id]
  const muted = mutedText(own?.muted_until ?? null)
  return (
    <Page title={W.notificationSettings}>
      <ServerDefault state={state} guildId={guild.id} guildName={guild.name} />
      <Group title={W.mute('Server')} note="Whatever its channels say.">
        <MuteControl scopeId={guild.id} muted={muted} label={W.mute('Server')} />
      </Group>
      <Overrides state={state} guildId={guild.id} />
    </Page>
  )
}

function MuteControl({ scopeId, muted, label }: { scopeId: string; muted: string | null; label: string }) {
  const feedback = useFeedback({ latestOnly: true, target: `mute:${scopeId}` })
  const set = (until: number | null) => void feedback.run(() => store.setNotification(scopeId, { muted_until: until }))
  return (
    <>
      <Item label={muted ?? 'Not muted'}>
        {muted ? (
          <button className="button" onClick={() => set(null)}>
            Unmute
          </button>
        ) : (
          <select className="settings-input settings-select" aria-label={label} value="" onChange={(e) => e.target.value && set(hubNow() + Number(e.target.value))}>
            <option value="">Mute for…</option>
            {Object.entries(MUTE_FOR).map(([d, ms]) => (
              <option key={d} value={ms}>{d}</option>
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
  const [on, setOn] = useDeviceChoice(reduceMotionChosen, 'reduce-motion')
  const system = useReducedMotion() && !on
  return (
    <Group>
      <Item label="Reduce motion" note={on ? 'Animations and glides are off.' : system ? 'Your system asks for it already.' : 'Your system allows animations.'}>
        <Switch label="Reduce motion" checked={on} onChange={(v) => { setReduceMotion(v); setOn(v) }} />
      </Item>
    </Group>
  )
}

// The taps felt in the hand (haptics.ts). Not shown where there is nothing to feel.
function Haptics() {
  const [on, setOn] = useDeviceChoice(hapticsOn, 'haptics')
  if (!canFeel()) return null
  return (
    <Group title="Touch">
      <Item label="Haptics">
        <Switch label="Haptics" checked={on} onChange={(v) => { setHaptics(v); setOn(v) }} />
      </Item>
    </Group>
  )
}

// Discord's Advanced page: Developer Mode, kept on this device.
function VoiceSettingsPage() {
  const voice = useVoice()
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof outputs>>>([])
  const [microphones, setMicrophones] = useState<typeof devices>([])
  const [play, setPlay] = useDeviceChoice(playOnOpen, 'video:playOnOpen')
  const feedback = useFeedback()
  useEffect(() => {
    if (!navigator.mediaDevices) return
    const media = navigator.mediaDevices
    let latest = 0
    const update = async () => {
      const request = ++latest
      const [speakers, mics] = await Promise.all([outputs(), inputs()])
      if (request !== latest) return
      setDevices(speakers)
      setMicrophones(mics)
    }
    void update()
    media.addEventListener('devicechange', update)
    return () => { latest++; media.removeEventListener('devicechange', update) }
  }, [])
  return (
    <Page title="Voice & Video" stacked>
      <Group title="Voice calls">
        <Item label="Mute microphone" note={voice.listenOnly ? 'You joined this call as a listener.' : undefined}>
          <Switch label="Mute microphone" checked={voice.mute || voice.listenOnly} disabled={voice.listenOnly} onChange={setMute} />
        </Item>
        <Item label="Deafen" note="Turn off incoming call audio.">
          <Switch label="Deafen" checked={voice.deaf} onChange={setDeaf} />
        </Item>
      </Group>
      <Group title="Noise Suppression">
        <Radios name="noise" label="Noise Suppression" value={voice.noise} options={[{ id: 'standard', label: 'Standard' }, { id: 'none', label: 'None' }]} onChange={value => void feedback.run(() => setNoise(value))} />
      </Group>
      <Group title="Microphone" note={microphones.length > 1 ? 'For calls and voice messages.' : 'Calls and voice messages use the system microphone.'}>
        {microphones.length > 1 && <Radios name="input" label="Microphone" value={microphones.some(d => d.id === voice.input) ? voice.input : 'default'} options={microphones} onChange={id => void feedback.run(() => setInput(id))} />}
      </Group>
      <Group title="Audio Output" note={devices.length > 1 ? undefined : 'Calls use the system audio output.'}>
        {devices.length > 1 && <Radios name="output" label="Audio Output" value={devices.some(d => d.id === voice.output) ? voice.output : 'default'} options={devices} onChange={id => void feedback.run(() => setOutput(id))} />}
      </Group>
      <Group title="Video">
        <Item label="Play videos when opened">
          <Switch label="Play videos when opened" checked={play} onChange={v => { setPlayOnOpen(v); setPlay(v) }} />
        </Item>
      </Group>
      <Feedback text={feedback.text} />
    </Page>
  )
}

function KeybindsPage() {
  const [query, setQuery] = useState('')
  return (
    <Page title="Keybinds" stacked>
      <Group title="Keyboard shortcuts">
        <input dir="auto" type="search" className="settings-input" aria-label="Filter shortcuts" placeholder="Filter by key or action" value={query} onChange={e => setQuery(e.target.value)} />
        <ShortcutRows query={query} />
      </Group>
    </Page>
  )
}

const UPLOAD_QUALITIES: Array<{ id: UploadQuality; label: string }> = [
  { id: 'auto', label: 'Automatic' },
  { id: 'best', label: 'Best quality' },
  { id: 'saver', label: 'Data saver' },
]
function AdvancedPage() {
  const [on, setOn] = useDeviceChoice(developerMode, 'developer-mode')
  const noAgents = useStore(agentless)
  const [holds, setHolds] = useDeviceChoice(holdsUnsent, 'send:hold')
  const [joins, setJoins] = useDeviceChoice(joinsSends, 'send:join')
  const held = useHeldCount()
  const joining = useStore((d) => joiningOffered(d.state))
  const touch = useMediaQuery('(pointer: coarse)')
  const [quality, setQuality] = useDeviceChoice(uploadQuality, 'photos:quality')
  return (
    <Page title="Advanced">
      <Group>
        <Item label="Send when the hub is back" note={holds ? 'Unsent messages wait for you.' : 'Unsent messages go by themselves.'}>
          <Switch label="Send when the hub is back" checked={!holds} onChange={(v) => { setHoldsUnsent(!v); setHolds(!v) }} />
        </Item>
        {held > 0 && <Item label={held === 1 ? '1 message is waiting to send' : `${held} messages are waiting to send`}>
          <button className="button" onClick={sendHeld}>{held === 1 ? 'Send' : 'Send all'}</button>
        </Item>}
        {joining && !noAgents && <Item label="Join messages sent within seconds" note="Read together after the current step.">
          <Switch label="Join messages sent within seconds" checked={joins} onChange={(v) => { setJoinsSends(v); setJoins(v) }} />
        </Item>}
        {touch && <Item stack label="Image Upload Quality" note="Automatic: smaller on mobile data, whole on Wi-Fi.">
          <Radios name="image-quality" label="Image Upload Quality" value={quality} options={UPLOAD_QUALITIES} onChange={(q) => { setUploadQuality(q); setQuality(q) }} />
        </Item>}
        <Item label="Developer Mode" note="Copy Message ID and more in menus.">
          <Switch label="Developer Mode" checked={on} onChange={(v) => { setDeveloperMode(v); setOn(v) }} />
        </Item>
      </Group>
    </Page>
  )
}

// What a guest has settings for: his device and what he sees. The rest asks the hub for things it keeps from him.
const GUEST_SECTIONS = new Set(['devices', 'appearance', 'accessibility', 'notifications', 'advanced', 'keybinds', 'updates', 'server-notifications'])
const ALIASES: Record<string, string> = { overview: 'server', profile: 'account', 'my-account': 'account', invite: 'members', 'add-device': 'devices', bio: 'account' }
const toSection = (id?: string) => {
  const s = id ? (ALIASES[id] ?? id) : undefined
  return s && [...USER_SECTIONS, ...APP_SECTIONS, ...SERVER_SECTIONS].some((i) => i.id === s) ? s : null
}

export function Settings({ initial, onClose }: { initial?: string; onClose: () => void }) {
  const state = useStore((d) => d.state)
  const access = useStore(d => d.viewerVersion)
  const phone = usePhone()
  const desktop = useDesktop()
  // A phone opened on a server's section (its menu's Server Settings, Invite People): that server's own
  // list, as Discord's iOS app. It is the root, so one Back or a pull closes it. Server Settings opens
  // on the list itself; another section (Members) is pushed over it, with its arrow back to the list.
  const [serverList] = useState(() => isPhone() && SERVER_SECTIONS.some((i) => i.id === toSection(initial)))
  const [picked, setPicked] = useState<string | null>(() => (serverList && toSection(initial) === 'server' ? null : toSection(initial) ?? (isPhone() ? null : 'account')))
  // Opened to invite someone: the form is there at once, the first time only.
  const invite = useRef(initial === 'invite')
  // Opened to add a device: its code or this computer's download is there at once, too.
  const add = useRef(initial === 'add-device')
  // And to write about himself.
  const bio = useRef(initial === 'bio')
  // Windows share the persisted server selection. Never retarget an open
  // Members layer to the server another window has just selected.
  const [origin] = useState(() => ({ viewer: navigationViewer(state), guild: state && currentGuild(state).id }))
  const [needs, setNeeds] = useState(needsKnown), update = useUpdateAction()
  const moved = picked === 'members' && (!state || navigationViewer(state) !== origin.viewer || currentGuild(state).id !== origin.guild)
  useLayoutEffect(() => {
    if (picked !== 'members') return
    if (moved) { onClose(); return }
    const changed = (event: StorageEvent) => {
      if (event.key === null || (event.key === `guild:${origin.viewer}` && event.newValue !== origin.guild)) onClose()
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [picked, moved, origin, onClose])
  if (!state || moved) return null
  // A tablet can cross the phone breakpoint while Keybinds is open. Keep
  // its selection for the wide layout but never show a page missing from
  // the phone list (it would be titled just “Settings”).
  const section = phone && picked === 'keybinds' ? null : picked ?? (phone ? null : isGuest(state) ? 'devices' : 'account')
  const guild = currentGuild(state)
  const kept = (i: NavItem) => !isGuest(state) || GUEST_SECTIONS.has(i.id)
  const waiting = (i: NavItem): NavItem => i.id === 'health' && needs ? { ...i, waits: { says: `${needs} ${needs === 1 ? 'needs' : 'need'} you`, short: String(needs), tone: 'warn' } }
    : i.id === 'updates' && update ? { ...i, waits: { says: 'Ready', tone: 'ok' } } : i
  const user: NavGroup[] = [
    // Link previews and the owner's recording switch are not on everyone's Privacy: search knows their words only where they are.
    // Setup and health: the hub owner's alone, on a hub that has it.
    { heading: 'User Settings', items: USER_SECTIONS.filter(kept).filter((i) => i.id !== 'passes' || passesHere()).filter((i) => i.id !== 'health' || (state.hub_owner === true && state.features?.includes('setup-health') === true)).filter((i) => i.id !== 'backup' || state.features?.includes('backup') === true).map((i) => (i.id === 'privacy' ? { ...i, keywords: [i.keywords, canLock() && 'app lock face id touch id windows hello passcode', showsPreviews(state) && 'link previews notes on previews', recordsUse(state) && 'how you use the app record how i use the app recording show touches see the timeline erase what was recorded felt wrong'].filter(Boolean).join(' ') } : waiting(i))) },
    // Updates: this app's on desktop, the hub's own for its owner.
    { heading: 'App Settings', items: APP_SECTIONS.filter(kept).filter((i) => i.id === 'keybinds' ? !phone : i.id !== 'updates' || desktopUpdates || state.hub_owner === true).map((i) => (i.id === 'appearance' && chrome && state.help_in_bar !== undefined ? { ...i, keywords: `${i.keywords} help in the top bar` } : i)).map(waiting) },
    // Where Discord's phone app has its Support, too: what helps, before the way out.
    { heading: 'Support', items: [{ id: 'help', label: 'Help', icon: 'help', run: () => { onClose(); goTo('#/x/help') } }] },
    ...(signedIn.local ? [] : [{ items: [{ id: 'signout', label: 'Log Out', keywords: 'sign out', icon: 'signout' as const, red: true, run: askLogOut }] }]),
  ]
  // Channels, roles and permissions only for people who may manage them, like Discord.
  const server: NavGroup = { heading: guild.name, items: SERVER_SECTIONS.filter(kept).filter((i) => (i.id === 'channels' ? can(P.MANAGE_CHANNELS, null, guild.id) : i.id === 'roles' || i.id === 'permissions' ? can(P.MANAGE_ROLES, null, guild.id) : true)) }
  // Desktop splits them as Discord does: user settings in a dialog, server settings full-screen
  // (opened from the server menu). On a touch screen both are the whole page, as in Discord's iPad
  // app. Phones keep one list with both, or the server's alone from its menu.
  const serverSection = SERVER_SECTIONS.some((i) => i.id === section)
  const groups: NavGroup[] = phone ? (serverList ? [server] : [user[0]!, user[1]!, server, ...user.slice(2)]) : serverSection ? [server] : user
  const page =
    section === 'account' ? <AccountPage state={state} write={bio} />
    : section === 'devices' ? <DevicesPage key={access} add={add} />
    : section === 'notifications' ? <NotificationsPage state={state} />
    : section === 'appearance' ? <AppearancePage state={state} />
    : section === 'accessibility' ? <AccessibilityPage state={state} />
    : section === 'voice' ? <VoiceSettingsPage />
    : section === 'keybinds' ? <KeybindsPage />
    : section === 'updates' ? <UpdatesPage />
    : section === 'privacy' ? <PrivacyPage state={state} onLeave={onClose} />
    : section === 'secrets' ? <SecretsPage />
    : section === 'passes' ? <PassesPage />
    : section === 'backup' ? <BackupPage />
    : section === 'health' ? <SetupHealthPage onOpen={(id) => { add.current = id === 'devices'; setPicked(id) }} onNeeds={setNeeds} />
    : section === 'advanced' ? <AdvancedPage />
    : section === 'server' ? <ServerPage key={guild.id} state={state} />
    : section === 'channels' ? <ChannelsPage key={guild.id} state={state} />
    : section === 'server-notifications' ? <ServerNotificationsPage state={state} />
    : section === 'server-privacy' ? <PrivacyPage state={state} server={guild.name} onLeave={onClose} />
    : section === 'roles' ? <RolesPage state={state} />
    : section === 'members' ? <MembersPage key={guild.id} state={state} invite={invite} />
    : section === 'permissions' ? <ServerPermissionsPage key={guild.id} state={state} />
    : null
  return (
    <Shell label={serverList || (!phone && serverSection) ? W.serverSettings : phone ? 'Settings' : 'User Settings'} groups={groups} beside={phone ? [] : serverSection ? user : [server]} section={section} onSection={setPicked} title={serverList ? 'Server Settings' : 'Settings'} onClose={onClose} dialog={!serverSection && desktop} footer={(phone ? !serverList : !serverSection) && <AppVersion />}>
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

// A move or temporary loss of access keeps the draft. Explicit deletion ends
// this editor lifetime, even if the same id appears again before a save lands.
const deletedDrafts = new Map<string, number>()
const channelTarget = (channel: Channel, guild: string) => `${guild}:${channel.type}:${channel.id}:${deletedDrafts.get(channel.id) ?? 0}`
const choiceKey = (target: string) => JSON.stringify([store.settingsViewer(), target])

// Both controls replace a whole field. Keep the latest choice visible across
// reopen, but let the previous write settle before sending its replacement.
type ChannelChoice = { parent_id: string | null } | { applied_tags: string[] }
type ChannelWrite = { pick: ChannelChoice | null; done: Promise<void>; uncertain?: boolean; handedOff?: boolean }
const channelChoices = new Map<string, ChannelWrite>()
const channelOrders = new Map<string, ChannelWrite>()
// Whether a control showing that choice heard it.
const choiceListeners = new Set<(key: string, error?: string) => boolean>()
const tellChoice = (key: string, error?: string) => {
  let heard = false
  for (const show of choiceListeners) heard = show(key, error) || heard
  return heard
}
const ACCESS_CHANGED = 'Channel access changed. Check this edit again.'
// A hub refusal that reaches no open control, or arrives after another
// account took over, waits for its own person on the same target.
const parkedChoices = new Map<string, string>()
store.onViewerChange(() => {
  channelOrders.clear()
  for (const [key, entry] of channelChoices) {
    entry.handedOff = true
    channelChoices.delete(key)
    tellChoice(key)
  }
})

// The row menu and drop targets must also see a pending Settings move.
export function channelParent(channel: Channel, guild: string) {
  const pick = channelChoices.get(choiceKey(channelTarget(channel, guild)))?.pick
  return pick && 'parent_id' in pick ? pick.parent_id : channel.parent_id ?? null
}

type ChannelMove = { id: string; position: number; parent_id?: string | null }
/** `channels`: those of the state, or as they are shown with the moves still on their way. */
type OrderChannels = (source: Channel, channels: Channel[]) => ChannelMove[] | undefined

// Use listed rows only. A previously opened channel can still be cached
// after a full snapshot removes it from the list.
const listedChannel = (id: string) => {
  const state = store.data.state
  return state && byId(state.channels, id)
}

async function applyOrder(guild: string, moves: ChannelMove[], positions: Map<string, Channel>, current: () => Channel) {
  positions.clear()
  for (const move of moves) {
    const member = listedChannel(move.id)
    if (!member) throw new Error('The channel list changed. Move the channel again.')
    positions.set(move.id, member)
  }
  current()
  const { channels } = await api.reorderChannels(guild, moves)
  const source = current()
  // Validate the entire batch before merging any positions. The hub omits
  // unchanged rows, so accept an omission only at the confirmed position.
  const replies = new Map(channels.map(c => [c.id, c]))
  for (const move of moves) {
    const original = positions.get(move.id)!, live = listedChannel(move.id)!
    const result = replies.get(move.id) ?? live
    if ((result.guild_id ?? store.data.state?.guild.id) !== guild || result.type !== original.type ||
        result.position !== move.position || (move.parent_id !== undefined && result.parent_id !== move.parent_id) ||
        (live.position !== original.position && live.position !== move.position) ||
        (live.parent_id !== original.parent_id && (move.parent_id === undefined || live.parent_id !== move.parent_id))) {
      throw new Error('The channel list changed. Check the order again.')
    }
  }
  for (const { id, position } of moves) {
    const live = listedChannel(id)!
    if (live.position !== position) store.apply('CHANNEL_UPDATE', { ...live, position })
  }
  return replies.get(source.id) ?? current()
}

export function moveChannel(channel: Channel, guild: string, parent_id: string | null, order?: OrderChannels) {
  const key = choiceKey(channelTarget(channel, guild))
  channelWriter(channel, guild, key, order, 'sidebar')({ parent_id })
}

/** Where he let a channel or a category go: beside `target`, or, of a channel on a category, first in it. */
export function dropChannel(channel: Channel, guild: string, target: Channel, after: boolean) {
  const category = channel.type === 4, into = target.type === 4 && !category
  const inGuild = (c: Channel) => (c.guild_id ?? store.data.state?.guild.id) === guild
  const parentIn = (rows: Channel[]) => {
    const shown = new Set(rows.filter((c) => c.type === 4).map((c) => c.id))
    return (c: Channel) => (c.parent_id && shown.has(c.parent_id) ? c.parent_id : null)
  }
  const parent = category ? null : into ? target.id : parentIn(store.data.state?.channels.filter(inGuild) ?? [])(target)
  moveChannel(channel, guild, parent, (source, channels) => {
    // The preceding move can have changed the source's parent while
    // this drop was waiting. Rebuild one complete batch at dispatch.
    const rows = channels.filter(inGuild), currentParent = parentIn(rows)
    const list = category
      ? rows.filter((c) => c.id !== source.id && c.type === 4).sort(byChannelOrder)
      : rows.filter((c) => c.id !== source.id && c.type !== 4 && !THREAD_TYPES.has(c.type) && !isDm(c) && currentParent(c) === parent).sort(byChannelOrder)
    const index = list.findIndex((c) => c.id === target.id)
    if (!into && index < 0) return
    list.splice(into ? 0 : index + (after ? 1 : 0), 0, source)
    return list.flatMap((c, position) => {
      const reparent = c.id === source.id && !category && currentParent(c) !== parent
      return c.position !== position || reparent ? [{ id: c.id, position, ...(reparent ? { parent_id: parent } : {}) }] : []
    })
  })
}

function useChannelChoice(channel: Channel, guild: string, target: string) {
  const key = choiceKey(target)
  const [shown, setShown] = useState(() => ({ key, pick: channelChoices.get(key)?.pick, error: undefined as string | undefined }))
  useLayoutEffect(() => {
    const show = (changed: string, reason?: string) => {
      if (changed !== key) return false
      setShown({ key, pick: channelChoices.get(key)?.pick, error: reason })
      return true
    }
    const parked = parkedChoices.get(key)
    parkedChoices.delete(key)
    show(key, parked && `An earlier change was not saved. ${parked}`)
    choiceListeners.add(show)
    return () => { choiceListeners.delete(show) }
  }, [key])

  return { choose: channelWriter(channel, guild, key), pick: shown.key === key ? shown.pick : undefined, error: shown.key === key ? shown.error : undefined }
}

function channelWriter(channel: Channel, guild: string, key: string, order?: OrderChannels, origin: 'choice' | 'sidebar' | 'step' = 'choice') {
  return (pick: ChannelChoice) => {
    const viewer = store.viewerGuard()
    const step = origin === 'step'
    const tags = 'applied_tags' in pick
    const parent = tags ? channel.parent_id : pick.parent_id
    const previous = new Set<ChannelWrite>()
    const preceding = channelChoices.get(key)
    if (preceding) previous.add(preceding)
    // A button moves positions only. It must not publish a pending parent
    // or supersede a deliberate category selection waiting on this row.
    const position = channelOrders.get(choiceKey(`position:${guild}:${channel.id}`))
    if (position) previous.add(position)
    // A second move can shift a sibling even when its source differs.
    // Reserve the destination list and affected positions at gesture time,
    // including a sibling dragged out to a different list. Only wait for
    // earlier gestures, and recalculate the batch once those have settled.
    const positions = new Map<string, Channel>()
    const scopes: string[] = []
    if (order) {
      positions.set(channel.id, channel)
      let planned: ChannelMove[] = []
      // The plan can be refused only once earlier moves settle; send says why.
      try { planned = order(channel, store.data.state?.channels ?? []) ?? [] } catch { /* checked again in send */ }
      for (const move of planned) {
        const member = listedChannel(move.id)
        if (member) positions.set(member.id, member)
      }
      scopes.push(choiceKey(`order:${guild}:${channel.type === 4 ? 'categories' : parent ?? 'root'}`))
      for (const id of positions.keys()) scopes.push(choiceKey(`position:${guild}:${id}`))
      for (const scope of scopes) {
        const earlier = channelOrders.get(scope)
        if (earlier) previous.add(earlier)
      }
    }
    const current = () => !step && channelChoices.get(key) === entry
    const pending = () => store.data.pendingAccess?.has(guild) || store.data.pendingAccess?.has('*')
    // What authorised this write: the viewer's standing in the server and on
    // every row it touches. An access check that returns exactly this keeps it.
    const authority = () => {
      const state = store.data.state
      const server = state?.guilds?.find(g => g.id === guild)
      // Sorted: a write refills its positions in the order it sends them.
      const rows = [...new Set([channel.id, ...(parent ? [parent] : []), ...positions.keys()])].sort().map(id => {
        const row = order ? listedChannel(id) : store.channel(id)
        return row && [row.id, row.permissions ?? null, row.permission_overwrites ?? null]
      })
      return JSON.stringify([state?.me.id, server?.owner_id ?? null, server?.permissions ?? null, rows])
    }
    let granted = ''
    let checking = false
    let retired = false
    // Every waiting write that is retired tells the person: the control that
    // shows it if one does, a step through its own promise, else a notice.
    let untold = false
    const retire = () => {
      if (retired) return
      retired = true
      if (step) return
      if (current()) {
        entry.pick = null
        untold = !tellChoice(key, ACCESS_CHANGED)
      }
    }
    const sameGuild = (c: Channel) => (c.guild_id ?? store.data.state?.guild.id) === guild
    const liveRow = () => {
      const row = order ? listedChannel(channel.id) : store.channel(channel.id)
      const destination = parent ? (order ? listedChannel(parent) : store.channel(parent)) : undefined
      if (retired || !viewer() || pending() || !row || row.type !== channel.type || !sameGuild(row) ||
          (parent && (!destination || !sameGuild(destination)))) throw new Error('Channel access changed. Check this edit again.')
      if (tags) {
        if (row.parent_id !== parent || !destination || !FORUM_TYPES.has(destination.type) ||
            (!can(P.MANAGE_THREADS, row) && row.owner_id !== store.data.state?.me.id)) throw new Error('Check this post again.')
        const available = destination.available_tags ?? []
        const changed = available.filter(t => !!row.applied_tags?.includes(t.id) !== pick.applied_tags.includes(t.id))
        if (pick.applied_tags.some(id => !available.some(t => t.id === id)) ||
            (changed.some(t => t.moderated) && !can(P.MANAGE_THREADS, destination))) throw new Error('Check this post’s tags again.')
      } else if (!can(P.MANAGE_CHANNELS, row) || (destination && (destination.type !== 4 || (!step && !can(P.MANAGE_CHANNELS, destination))))) {
        throw new Error('Choose a current category in this server.')
      }
      for (const original of positions.values()) {
        const live = listedChannel(original.id)
        if (!live || !sameGuild(live) || live.type !== original.type || !can(P.MANAGE_CHANNELS, live)) {
          throw new Error('Channel access changed. Check this edit again.')
        }
      }
      return row
    }
    // A revoke and regrant may both happen while the panel is closed.
    // Check every accepted snapshot, even without an access event.
    const check = () => {
      try { liveRow() } catch { retire() }
      if (checking && !pending()) {
        checking = false
        if (authority() !== granted) retire()
      }
    }
    const snapshot = store.onSnapshot(check)
    const event = store.onEvent((type, data) => {
      if (type === 'RESYNC') retire()
      // The access check itself waits for its snapshot. Anything else that
      // lands while the check is out cannot be verified, so it retires.
      else if (pending()) {
        if ((type === 'ACCESS_CHANGED' || type === 'CHANNEL_PERMISSIONS_UPDATE') && !retired) checking = true
        else retire()
      } else if (data?.id === channel.id || data?.id === parent || positions.has(data?.id)) check()
    })
    // An access check still out when this write's turn comes: wait for its
    // snapshot rather than refuse, and retire if it never comes.
    const settled = () => new Promise<void>(resolve => {
      const finish = () => { clearTimeout(limit); off(); resolve() }
      const off = store.onSnapshot(() => { if (!pending()) finish() })
      const limit = setTimeout(() => { retire(); finish() }, 10_000)
    })
    const send = async () => {
      for (const earlier of previous) await earlier.done
      if (checking && pending() && !retired) await settled()
      // An order can also move siblings. A subsequent parent choice must
      // never discard that batch. Simple replacement choices may coalesce.
      if (retired || !viewer()) return
      if (!tags && [...previous].some(earlier => earlier.uncertain)) {
        entry.uncertain = true
        throw new Error('The previous move could not be confirmed. Check the channel and try again.')
      }
      if (!current() && !order) return
      const before = liveRow()
      const moves = order?.(before, store.data.state?.channels ?? [])
      if (order && !moves) throw new Error('The channel list changed. Move the channel again.')
      if (moves && !moves.length) return
      let result: Channel
      try {
        result = moves ? await applyOrder(guild, moves, positions, liveRow) : await api.patchChannel(channel.id, pick)
      } catch (e) {
        // A lost response does not establish whether the move committed.
        // Do not dispatch a waiting replacement on that assumption.
        if (!tags && (!(e instanceof ApiError) || !e.status || e.status >= 500)) entry.uncertain = true
        throw e
      }
      const live = liveRow()
      if (step || (order && channel.type === 4)) return
      const value = (row: Channel) => tags ? row.applied_tags ?? [] : row.parent_id ?? null
      const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
      const wanted = tags ? pick.applied_tags : pick.parent_id
      if (result.id !== channel.id || result.type !== channel.type || (result.guild_id ?? store.data.state?.guild.id) !== guild ||
          (tags && result.parent_id !== parent) || !equal(tags ? result.applied_tags : result.parent_id, wanted) ||
          (!equal(value(live), value(before)) && !equal(value(live), wanted))) throw new Error('This channel changed. Check this edit again.')
      // Keep the previous accepted value underneath the pending choice in
      // case its replacement is refused. Never copy unrelated receipt fields.
      if (!equal(value(live), wanted)) store.apply(tags ? 'THREAD_UPDATE' : 'CHANNEL_UPDATE', { ...live, ...pick })
    }
    // Where it stands on the page meanwhile, from where the page shows it now.
    const shownMoves = () => {
      if (!order) return [{ id: channel.id, parent_id: parent }]
      const shown = arranged(store.data.state?.channels ?? []), source = byId(shown, channel.id)
      try { return (source && order(source, shown)) ?? [] } catch { return [] }
    }
    let release: (() => void) | undefined
    let error: string | undefined
    // Only the hub's own refusal says the change was not made.
    let refused = false
    const entry: ChannelWrite = {
      pick,
      done: Promise.resolve().then(send).catch(e => {
        error = message(e)
        refused = e instanceof ApiError && e.status >= 400 && e.status < 500
      }).finally(() => {
        release?.()
        snapshot()
        event()
        for (const scope of scopes) if (channelOrders.get(scope) === entry) channelOrders.delete(scope)
        if (untold && viewer() && current()) store.fail(ACCESS_CHANGED)
        if (origin === 'choice' && refused && error && entry.handedOff) parkedChoices.set(key, error)
        if (!current()) return
        channelChoices.delete(key)
        if (!retired) {
          const heard = tellChoice(key, error)
          if (origin === 'sidebar' && error) store.fail(error)
          else if (origin === 'choice' && refused && error && !heard) parkedChoices.set(key, error)
        }
      }),
    }
    granted = authority()
    release = tags ? undefined : holdMoves(shownMoves())
    for (const scope of scopes) channelOrders.set(scope, entry)
    if (step) return entry.done.then(() => {
      if (!viewer()) return
      if (retired) throw new Error(ACCESS_CHANGED)
      if (error) throw new Error(error)
    })
    channelChoices.set(key, entry)
    tellChoice(key)
    return entry.done
  }
}

function ChannelOverview({ state, channel }: { state: HubState; channel: Channel }) {
  const thread = THREAD_TYPES.has(channel.type)
  const category = channel.type === 4
  const session = useStore((d) => d.sessions[channel.id])
  useGrant(channel.id)
  const granted = grantGuard(channel.id)
  const guild = channel.guild_id ?? state.guild.id
  const target = channelTarget(channel, guild)
  const { choose, pick, error } = useChannelChoice(channel, guild, target)
  useLayoutEffect(() => {
    const off = store.onEvent((type, data) => {
      if ((type === 'CHANNEL_DELETE' || type === 'THREAD_DELETE') && data.id === channel.id) {
        deletedDrafts.set(channel.id, (deletedDrafts.get(channel.id) ?? 0) + 1)
      }
    })
    return () => { off() }
  }, [channel.id])
  const noAgents = useStore(agentless)
  const checking = useStore(d => d.pendingAccess?.has(guild) || d.pendingAccess?.has('*'))
  const pending = () => store.data.pendingAccess?.has(guild) || store.data.pendingAccess?.has('*')
  // The thread starter may edit its role without permission to rename it.
  const mayEdit = (row: Channel, role = false) =>
    can(thread ? P.MANAGE_THREADS : P.MANAGE_CHANNELS, row) || (role && thread && row.owner_id === state.me.id)
  const saveField = async (field: 'name' | 'topic' | 'role_line', value: string | null) => {
    const matches = (row: Channel) => row.id === channel.id && row.type === channel.type && (row.guild_id ?? state.guild.id) === guild
    const current = () => {
      const live = store.channel(channel.id)
      if (!granted() || !live || !matches(live) || pending() ||
          !mayEdit(live, field === 'role_line')) throw new Error('Channel access changed. Check this edit again.')
      return live
    }
    const before = current()[field]
    const result = field === 'role_line'
      ? await api.patchThread(channel.id, { role_line: value })
      : await api.patchChannel(channel.id, field === 'name' ? { name: value! } : { topic: value })
    const live = current()
    // Thread roles come back as one line with spaces collapsed (ThreadNames.setRole).
    const confirmed = field === 'name' ? !!result.name
      : field === 'role_line' ? result.role_line === (value?.replace(/\s+/g, ' ') ?? null)
      : (result[field] ?? null) === value
    if (!matches(result) || !confirmed ||
        (live[field] !== before && live[field] !== result[field])) throw new Error('This channel changed. Check this edit again.')
    if (live[field] !== result[field]) store.apply(thread ? 'THREAD_UPDATE' : 'CHANNEL_UPDATE', { ...live, [field]: result[field] })
  }
  const categories = state.channels.filter((c) => c.type === 4 && (c.guild_id ?? state.guild.id) === guild).sort(byChannelOrder)
  const ws = workspace(state, channel)
  const works = useWorksIn(channel), machine = works?.machine ?? ws.machine, life = lifeOf(useLifecycle(channel.id), session)
  const editable = !checking && mayEdit(channel)
  const tagsFeedback = useFeedback({ target: `tags:${target}` })
  const parent = thread ? state.channels.find((c) => c.id === channel.parent_id) : undefined
  const forumPost = parent && FORUM_TYPES.has(parent.type) && parent.available_tags?.length ? parent : undefined
  const does = shownState(session, undefined, channel.id)
  const facts = thread
    ? [
        ['Project', session?.project],
        ['Machine', session?.machine && machineName(session.machine)],
        ['State', session && (does === 'unheard' ? unheardWords(session) : stateName(does, session))],
        ['Lifecycle', life ? `${LIFECYCLE_TEXT[life]}: ${LIFECYCLE_NOTE[life].toLowerCase()}` : undefined],
      ]
    : category || noAgents
      ? []
      : [
          ['Project folder', works?.directory ?? ws.folder],
          ['Machine', machine && machineName(machine)],
          ['Model', ws.model],
          ['Agent', ws.agent],
          ['Sessions', String(state.threads.filter((t) => t.parent_id === channel.id).length)],
        ]
  const shown = facts.filter((f): f is [string, string] => Boolean(f[1]))
  // Thread names that last: the first title, and (when there was more than that one) every name
  // before this one, oldest first.
  const named = Boolean(state.features?.includes('thread-names'))
  const was = thread ? wasTitle(channel) : null
  const earlier = thread ? (channel.title_history ?? []).slice(0, -1) : [], roomy = useRoomy(), tagsSaid = <Feedback text={tagsFeedback.text} />
  return (
    <Page title="Overview">
      <Group note={editable ? undefined : `You need ${thread ? 'Manage Threads' : 'Manage Channels'} to change these.`}>
        <TextSetting target={target} grantGuild={guild} saveMode="recover" label={thread ? 'Thread Name' : category ? 'Category Name' : 'Channel Name'} note={thread || category ? undefined : 'Lower case with dashes: “My Project” becomes my-project.'} value={channel.name ?? ''} max={100} disabled={!editable} onSave={(v) => saveField('name', v)} />
        {/* The first title under the name, unless the list of earlier names below already says it. */}
        {thread && was && earlier.length <= 1 && <div className="settings-was">was: {inSentence(was)}</div>}
        {thread && named && (
          <TextSetting target={target} grantGuild={guild} saveMode="recover" label="Role" note="Shown under the name in the channel list." value={channel.role_line ?? ''} max={200} allowEmpty disabled={checking || !mayEdit(channel, true)} placeholder="What this thread is for" onSave={(v) => saveField('role_line', v || null)} />
        )}
        {thread && earlier.length > 1 && (
          <Item label="Earlier names" stack>
            <ol className="settings-names">
              {earlier.map((t) => (
                <li key={t.at + t.name}>
                  <span dir="auto">{plain(t.name)}</span>
                  <time className="num" dateTime={t.at} title={`${shortDate(new Date(t.at))}, ${clockSeconds(t.at)}`}>{dayMonth(t.at)}</time>
                </li>
              ))}
            </ol>
          </Item>
        )}
        {!thread && !category && (
          <TextSetting target={target} grantGuild={guild} saveMode="recover" label="Topic" note="Shown in the channel header." value={channel.topic ?? ''} max={1024} multiline allowEmpty disabled={!editable} placeholder="What this channel is for" onSave={(v) => saveField('topic', v || null)} />
        )}
        {!thread && !category && (
          <Item label="Category">
            <select
              className="settings-input settings-select"
              aria-label="Category"
              disabled={!editable}
              value={(pick && 'parent_id' in pick ? pick.parent_id : channel.parent_id) ?? ''}
              onChange={(e) => choose({ parent_id: e.target.value || null })}
            >
              <option value="">No category</option>
              {categories.filter((c) => c.id === channel.parent_id || can(P.MANAGE_CHANNELS, c)).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Item>
        )}
        {forumPost && (
          <Item label="Tags" note={`Up to ${MAX_POST_TAGS} of the forum's tags.`} stack>
            <TagPicker forum={forumPost} picked={pick && 'applied_tags' in pick ? pick.applied_tags : channel.applied_tags ?? []} disabled={checking || (!editable && channel.owner_id !== state.me.id)} onChange={(ids) => choose({ applied_tags: ids })} />
          </Item>
        )}
        <Feedback text={error ? { ok: false, text: error } : null} />
      </Group>
      {FORUM_TYPES.has(channel.type) && (
        <Group title="Tags" note={can(P.MANAGE_CHANNELS, channel) ? `Up to ${MAX_FORUM_TAGS}. A Moderators only tag needs Manage Threads.` : 'You need Manage Channels to change the tags.'}>
          <ForumTagsEditor forum={channel} disabled={!can(P.MANAGE_CHANNELS, channel)} run={(save) => tagsFeedback.run(save)} said={tagsSaid} />
          {roomy && tagsSaid}
        </Group>
      )}
      {shown.length > 0 && (
        <Group title="Workspace" note={thread ? 'The agent session in this thread, from Kimaki.' : works ? undefined : 'Read from the topic and the category.'}>
          {roomy ? <dl className="settings-facts">
            {shown.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl> : shown.map(([k, v]) => <Item key={k} line label={k} value={v} />)}
        </Group>
      )}
      <ChannelDiscordCopy state={state} channel={channel} />
      {channel.type === 0 && state.features?.includes('channel-coordinator') && <OneConversation key={target} channel={channel} />}
    </Page>
  )
}

function ChannelNotifications({ state, channel }: { state: HubState; channel: Channel }) {
  const n = state.notifications
  const own = n?.settings[channel.id]
  const now = effective(state, channel)
  const feedback = useFeedback({ latestOnly: true })
  const parentLevel = effective({ ...state, notifications: n ? { ...n, settings: { ...n.settings, [channel.id]: { level: null, muted_until: null } } } : n }, channel).level
  type Choice = NotifyLevel | 'inherit'
  const options: Array<{ id: Choice; label: string; note?: string }> = [{ id: 'inherit', label: 'Use the Default', note: `${LEVEL_TEXT[parentLevel]}, from the ${channel.parent_id ? 'parent' : 'server'}.` }, ...LEVELS]
  return (
    <Page title="Notifications">
      <Group title="Notify me about">
        <Radios<Choice> name="channel-level" label="Notify me about" value={own?.level ?? 'inherit'} options={options} disabled={!n} onChange={(id) => void feedback.run(() => store.setNotification(channel.id, { level: id === 'inherit' ? null : id }))} />
        <Feedback text={feedback.text} />
      </Group>
      <Group title="Mute" note={now.mutedUntil && !(own?.muted_until && own.muted_until > hubNow()) ? 'Muted through its parent or the server.' : undefined}>
        <MuteControl scopeId={channel.id} muted={mutedText(own?.muted_until ?? null)} label={`Mute ${channel.name}`} />
      </Group>
    </Page>
  )
}

function ChannelOutput({ channel }: { channel: Channel }) {
  const output = useStore(() => store.isOutput(channel))
  return (
    <Page title="Output view">
      <Group note="On every device. A feed is compact, with no message box.">
        <Radios
          name="output"
          label="Output view"
          value={output ? 'feed' : 'chat'}
          onChange={(v) => store.setOutput(channel, v === 'feed')}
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
      <Group title="This thread" note="An archived thread comes back when someone posts.">
        <Item label={archived ? 'Archived' : 'Active'}>
          <PressButton className="button" onPress={() => feedback.run(() => orNotDone(api.patchThread(channel.id, { archived: !archived }), archived ? 'The thread was not unarchived.' : 'The thread was not archived.').then((c) => store.apply('THREAD_UPDATE', c)))}>
            {archived ? 'Unarchive' : 'Archive now'}
          </PressButton>
        </Item>
        <Feedback text={feedback.text} />
      </Group>
    </Page>
  )
}

/** The page and its button say what the menus' row that leads here says. */
const deleteWord = (c: Channel) => (THREAD_TYPES.has(c.type) ? W.deleteThread : c.type === 4 ? W.deleteCategory : W.deleteChannel)

function DeletePage({ state, channel }: { state: HubState; channel: Channel }) {
  const [typed, setTyped] = useState('')
  const feedback = useFeedback()
  const thread = THREAD_TYPES.has(channel.type)
  const name = channel.name ?? ''
  const threads = state.threads.filter((t) => t.parent_id === channel.id)
  const kind = thread ? 'thread' : channel.type === 4 ? 'category' : 'channel'
  const title = deleteWord(channel)
  const next = store.chatAfter(channel)
  const deleting = usePressed()
  const remove = () => void deleting.press(() =>
    feedback.run(async () => {
      await store.deleteChannel(channel, threads)
      if (location.hash === `#/c/${channel.id}` || threads.some((t) => location.hash === `#/c/${t.id}`)) goTo(next ? `#/c/${next}` : '#')
    }))
  return (
    <Page title={title}>
      <Group>
        <div className="settings-danger">
          <Icon name="warn" size={20} />
          <p>
            {kind === 'category'
              ? `Deleting ${inSentence(name)} keeps its channels; they move out of the category.`
              : `Deleting ${inSentence(thread ? plain(name) : `#${name}`)} removes it and all its messages${threads.length ? `, and its ${threads.length} ${threads.length === 1 ? 'thread' : 'threads'}` : ''}, for everyone and every bot. This can’t be undone.`}
          </p>
        </div>
        <label className="settings-field">
          <span className="settings-label">Type the {kind} name to confirm</span>
          <input dir="auto" className="settings-input" value={typed} placeholder={name} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && typed === name && remove()} />
        </label>
        <Feedback text={feedback.text} />
        <div className="settings-actions">
          <button className="button danger" disabled={typed !== name} aria-disabled={deleting.on || undefined} onClick={remove}>
            <Waits on={deleting.on} failed={deleting.failed}>{title}</Waits>
          </button>
        </div>
      </Group>
    </Page>
  )
}

/** The pages of a channel's settings, whoever draws their list; null once it is gone, which `onClose` hears. `section`: the open one, while he may. */
function useChannelPages(channelId: string, picked: string | null, onClose: () => void) {
  const state = useStore((d) => d.state)
  const live = useStore(() => store.channel(channelId))
  const [origin] = useState(() => ({ id: channelId, guild: live?.guild_id ?? state?.guild.id, type: live?.type }))
  const channel = live && live.id === origin.id && (live.guild_id ?? state?.guild.id) === origin.guild && live.type === origin.type ? live : undefined
  const phone = usePhone()
  const noAgents = useStore(agentless)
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
  const name = thread ? plain(channel.name ?? '') || 'untitled' : category ? (channel.name ?? '') : `#${channel.name}`
  const manage = can(thread ? P.MANAGE_THREADS : P.MANAGE_CHANNELS, channel)
  const archive = thread && (manage || channel.owner_id === state.me.id)
  const items: NavItem[] = [
    { id: 'overview', label: 'Overview', icon: 'info' },
    { id: 'notifications', label: 'Notifications', icon: 'bell' },
    ...(category || (noAgents && !store.isOutput(channel)) ? [] : [{ id: 'output', label: 'Output view', icon: 'feed' as const }]),
    // Overrides are for people who can change them (Discord shows the page to them only).
    ...(can(P.MANAGE_ROLES, channel) ? [{ id: 'permissions', label: 'Permissions', icon: 'key' as const }] : []),
    ...(archive ? [{ id: 'archive', label: 'Archive', icon: 'archive' as const }] : []),
  ]
  const remove: NavGroup[] = manage ? [{ items: [{ id: 'delete', label: deleteWord(channel), icon: 'trash' as const, red: true }] }] : []
  // A phone groups them as Discord's Thread Settings do: what it says and how it tells him, then what
  // it is and who may use it, then its removal.
  const first = new Set(['overview', 'notifications'])
  const groups: NavGroup[] = phone
    ? [{ heading: name, items: items.filter((i) => first.has(i.id)) }, { items: items.filter((i) => !first.has(i.id)) }, ...remove].filter((g) => g.items.length)
    : [{ heading: name, items }, ...remove]
  // A permission change can remove a page while its confirmation is open.
  const section = groups.some((group) => group.items.some((item) => item.id === picked)) ? picked : (phone ? null : 'overview')
  const page =
    section === 'overview' ? <ChannelOverview state={state} channel={channel} />
    : section === 'notifications' ? <ChannelNotifications state={state} channel={channel} />
    : section === 'output' ? <ChannelOutput channel={channel} />
    : section === 'permissions' && can(P.MANAGE_ROLES, channel) ? <ChannelPermissionsPage state={state} channel={channel} />
    : section === 'archive' ? <ArchivePage channel={channel} />
    : section === 'delete' ? <DeletePage state={state} channel={channel} />
    : null
  return { label: phone ? (thread ? 'Thread Settings' : category ? 'Category Settings' : 'Channel Settings') : 'Channel Settings', name, groups, section, page }
}

export function ChannelSettings({ channelId, initial, from, onClose }: { channelId: string; initial?: string; /** Opened from this channel's page: a pull down closes that too. */ from?: () => void; onClose: () => void }) {
  const [picked, setPicked] = useState<string | null>(() => initial ?? (isPhone() ? null : 'overview'))
  const its = useChannelPages(channelId, picked, onClose)
  // Forget a revoked selection, so restoring access cannot reopen the action.
  if (its && picked && picked !== its.section) setPicked(its.section)
  return its && (
    <Shell label={its.label} groups={its.groups} section={its.section} onSection={setPicked} title={its.name} onClose={onClose} sheet from={from}>
      {its.page}
    </Shell>
  )
}

/** The same behind its row in Settings: the list, and behind each row there its page. */
function ChannelBehind({ channelId, onBack }: { channelId: string; onBack: () => void }) {
  const [picked, setPicked] = useState<string | null>(null)
  const its = useChannelPages(channelId, picked, onBack)
  if (its && picked && picked !== its.section) setPicked(its.section)
  const open = its?.groups.flatMap((g) => g.items).find((item) => item.id === its.section)
  return its && (
    <Behind title={its.label} onBack={onBack}>
      {its.groups.map((group, i) => (
        <Group key={i} title={group.heading}>
          {group.items.map((item) => item.red
            ? <Act key={item.id} last icon={item.icon!} onPress={() => setPicked(item.id)}>{item.label}</Act>
            : <Item key={item.id} lead={<Icon name={item.icon!} size={26} />} label={item.label} opens={() => setPicked(item.id)} />)}
        </Group>
      ))}
      {open && <Behind title={open.label} onBack={() => setPicked(null)}>{its.page}</Behind>}
    </Behind>
  )
}

// A channel's settings opened from its page (ChannelPage): one pull down takes both away.
let openFrom: ((id: string, from: () => void) => void) | null = null
export const channelSettingsFrom = (id: string, from: () => void) => (openFrom ? openFrom(id, from) : sessionActions.channelSettings?.(id))

// Mounted once by the app: opens either layer through sessionActions.
export function SettingsHost() {
  // As an update ended the page before (update-press.ts) he was at Updates: this one opens there.
  const [open, setOpen] = useState<{ kind: 'user'; section?: string; n: number } | { kind: 'channel'; id: string; section?: string; from?: () => void; n: number } | null>(() => cameBack?.in === 'updates' ? { kind: 'user', section: 'updates', n: 0 } : null)
  useEffect(() => {
    sessionActions.settings = (section) => setOpen({ kind: 'user', section, n: Date.now() })
    // At one of its sections too (a channel start's Add members or roles opens its Permissions).
    sessionActions.channelSettings = (id: string, section?: string) => setOpen({ kind: 'channel', id, section, n: Date.now() })
    openFrom = (id, from) => setOpen({ kind: 'channel', id, from, n: Date.now() })
    // Back from Discord's sign-in for the server check (SettingsHealth.tsx): Setup and health.
    if (takeSetupReturn()) setOpen({ kind: 'user', section: 'health', n: Date.now() })
    return () => {
      delete sessionActions.settings
      delete sessionActions.channelSettings
      openFrom = null
    }
  }, [])
  if (!open) return null
  // Only this layer: a closing fade that ends after another layer opened leaves that one alone.
  const close = () => setOpen((now) => (now?.n === open.n ? null : now))
  return open.kind === 'user' ? <Settings key={open.n} initial={open.section} onClose={close} /> : <ChannelSettings key={open.n} channelId={open.id} initial={open.section} from={open.from} onClose={close} />
}
