// Message composer: text, slash commands with autocomplete, file attachments,
// hold-to-record voice notes and replies. Discord's typing aids too: @, # and :
// suggestions, a formatting bar over a selection, Ctrl/Cmd+B/I/U, an emoji button,
// dropped files and a character count near the limit.

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { BOARD_CORRECT, correctedDraft, type BoardCorrection } from './board-document.ts'
import { hold } from './busy.ts'
import { Dialog } from './Dialog.tsx'
import { EmojiDrawer, EmojiPicker, rememberEmoji } from './EmojiPicker.tsx'
import { authorName, machineOf, shownAuthor, store, useStore } from './store.ts'
import { peopleIn, rolesIn } from './scope.ts'
import { can, P } from './perms.ts'
import { DropNotice, useFileDrop } from './drop-files.tsx'
import { Avatar } from './Avatar.tsx'
import { matchCommands } from './command-match.ts'
import { heldKey, loadFiles, recordVoice, saveFiles, voiceFile, voiceKey as voiceKeyOf, type VoiceDraft } from './voiceDraft.ts'
import { deliverVoice as sendVoice, discardVoice as dropVoice, keepVoice, onVoiceOutcome, useVoiceNote } from './voice-outbox.ts'
import { createDraftFiles, fileKind, readDraft, uploading, uploadName, useDraftFiles, writeDraft, type DraftFile, type Fetched } from './draft.ts'
import { useRecorder } from './recorder.ts'
import { motion } from './text.ts'
import { sheetMotion } from './motion.ts'
import { ImageEditor, editable } from './ImageEditor.tsx'
import { below, Sheet, useBackCloses, usePress, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { cronLabel, remindTime, whenPicker } from './remind.ts'
import { api, type Attachment, type Command, type CommandOption, type InteractionResult, type Message } from './api.ts'
import { Icon } from './icons.tsx'
import { customName, customTag, emojify, expandEmoji, serverEmoji } from './emoji.tsx'
import type { CustomEmojiInfo } from './api.ts'
import { FORK, SEND_AGAIN, useDeliveryOffered, useSendChoice, type SendAgain, type Way } from './SendWay.tsx'
import { DESK, HoldHint, InlineWays, pickedWay, pickWay, SpokenWays, useHoldWays } from './SendChoices.tsx'
import { followFork, forkTyped } from './queue.ts'
import * as outbox from './outbox.ts'
import { deliveryFields, threadTakesDelivery, type Delivery } from './busy-contract.ts'
import { PHONE, useDesktop, useMediaQuery } from './viewport.ts'
import { AttachSheet, type AttachAction } from './AttachSheet.tsx'
import { photoLibrary, THUMB, type Photo, type PhotoLibrary } from './photos.ts'
import { useBoxRoom } from './box-room.ts'
import { KEYBOARD_EVENT, keyboardHeight, keyboardLift, keyboardOverlay, keyboardShell, keyboardStandIn, keyboardStandInYield, keyboardTakes, keyboardUp, settleKeyboard, softKeyboardUp } from './keyboard.ts'
import { useLayer } from './layers.ts'
import { levelByte } from './waveform.ts'
import { CommandCard, isVocorum, vocorumCommandsFor, type VocorumCommand } from './vocorum-commands.tsx'
import { heldSpans, SecretGuard, type SecretSpan } from './SecretGuard.tsx'
import { haptic } from './haptics.ts'
import { listen, mark } from './perf.ts'

type Upload = DraftFile

// Discord's "@silent " prefix: sent without push notifications, and left out of the text.
const SILENT_PREFIX = /^@silent\s+/
export const SUPPRESS_NOTIFICATIONS = 1 << 12
const quiet = (text: string) => (SILENT_PREFIX.test(text) ? { body: text.replace(SILENT_PREFIX, ''), flags: SUPPRESS_NOTIFICATIONS } : { body: text, flags: 0 })

const reply = (id: string, ping: boolean) => ({ message_reference: { message_id: id }, allowed_mentions: { replied_user: ping } })
const extension = (name: string) => (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? '').toUpperCase()

// While a file waits for the hub, its timer's next try counted down: a file that only goes when
// the connection returns has no time to show (draft.ts sets retryAt with the timer itself).
function RetryIn({ at, short }: { at?: number; short?: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!at) return
    setNow(Date.now())
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [at])
  if (!at) return null
  const s = Math.ceil((at - now) / 1000)
  return (
    <span className="upload-retry-in num" role="timer" aria-live="off">
      {s > 0 ? (short ? `${s}s` : `Trying again in ${s}s`) : short ? '…' : 'Trying again…'}
    </span>
  )
}

function UploadTile({ upload, onSpoiler, onEdit, onRemove, onRetry }: { upload: Upload; onSpoiler: () => void; onEdit: () => void; onRemove: () => void; onRetry: () => void }) {
  const busy = uploading(upload)
  // A library item's picture is the library's thumbnail, a still for a video too.
  const kind = upload.library ? 'image' : fileKind(upload)
  return (
    <li className={`upload-tile${upload.spoiler ? ' spoilered' : ''}${upload.error ? ' failed' : ''}${upload.waiting ? ' waiting' : ''}${busy ? ' busy' : ''}`} aria-label={uploadName(upload)}>
      <div className="upload-preview">
        {upload.waiting ? (
          // Not failed: the hub could not be reached, and it goes up by itself when it can.
          <div className="upload-waiting" role="status">
            <Icon name="clock" size={24} />
            <span>Waiting for connection</span>
            <RetryIn at={upload.retryAt} />
            <button className="button" onClick={onRetry}>
              Retry
            </button>
          </div>
        ) : upload.error ? (
          <div className="upload-error" role="alert">
            <Icon name="warn" size={24} />
            {/* The tile is small: the short word here, the reason on hover and for screen readers. */}
            <span title={upload.error} aria-label={`Upload failed: ${upload.error}`}>
              Upload failed
            </span>
            {/* A touch screen has no hover: there the reason is written out (composer.css). */}
            <small className="upload-reason" aria-hidden>
              {upload.error}
            </small>
            <button className="button" onClick={onRetry}>
              Retry
            </button>
          </div>
        ) : upload.preview && kind === 'image' ? (
          <img src={upload.preview} alt={upload.description || upload.name} draggable={false} />
        ) : upload.preview && kind === 'video' ? (
          <video src={upload.preview} muted preload="metadata" />
        ) : (
          <div className="upload-file">
            <Icon name="file" size={40} />
            {extension(upload.name) && <span className="num">{extension(upload.name)}</span>}
          </div>
        )}
        {upload.spoiler && !upload.error && <span className="spoiler-pill">Spoiler</span>}
        {busy && <UploadProgress upload={upload} />}
      </div>
      <span className="upload-tile-name" title={upload.name}>
        {upload.name}
      </span>
      <div className="upload-actions" role="toolbar" aria-label="Attachment actions">
        <button className="icon-button" aria-pressed={upload.spoiler} aria-label={upload.spoiler ? 'Remove Spoiler' : 'Spoiler Attachment'} title={upload.spoiler ? 'Remove Spoiler' : 'Spoiler Attachment'} onClick={onSpoiler}>
          <Icon name={upload.spoiler ? 'eyeOff' : 'eye'} size={18} />
        </button>
        <button className="icon-button" aria-label="Modify Attachment" title="Modify Attachment" onClick={onEdit}>
          <Icon name="pencil" size={18} />
        </button>
        <button className="icon-button danger" aria-label="Remove Attachment" title="Remove Attachment" onClick={onRemove}>
          <Icon name="trash" size={18} />
        </button>
      </div>
    </li>
  )
}

// How far a file has gone up: a bar that fills once it is known, a sliding one until then. Each
// is its own element, so the filling one starts where it is told, not grown back from full.
// `up`: the file has just gone up, and the bar runs to its end and fades.
function UploadProgress({ upload, up }: { upload: Upload; up?: boolean }) {
  if (up) return <span key="known" className="upload-progress known up" aria-hidden style={{ '--done': 1 } as React.CSSProperties} />
  if (upload.progress === undefined) return <span key="sliding" className="upload-progress" role="progressbar" aria-label="Uploading" />
  return <span key="known" className="upload-progress known" role="progressbar" aria-label="Uploading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(upload.progress * 100)} style={{ '--done': upload.progress } as React.CSSProperties} />
}
// A file just up, for the moment its bar takes to finish (composer.css, upload-up). Not one that failed.
const UP_MS = 300
function useJustUp(busy: boolean, failed: boolean) {
  const [was, setWas] = useState(busy)
  const [up, setUp] = useState(false)
  if (was !== busy) {
    setWas(busy)
    setUp(!busy && !failed && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  }
  useEffect(() => {
    if (!up) return
    const id = window.setTimeout(() => setUp(false), UP_MS)
    return () => window.clearTimeout(id)
  }, [up])
  return up
}

// The thumbnails in the row, and for a moment those just removed, so they can shrink away.
const THUMB_OUT = 180
const NO_UPLOADS: Upload[] = []
function useLeaving(uploads: Upload[]) {
  const [gone, setGone] = useState<Array<{ u: Upload; at: number }>>([])
  // Worked out while rendering, so a thumbnail on its way out is never taken off the page and
  // put back: its picture stays the one already drawn (a removed file's preview is let go).
  const [last, setLast] = useState(uploads)
  if (last !== uploads) {
    setLast(uploads)
    const now = new Set(uploads.map((u) => u.key))
    const left = last.flatMap((u, at) => (now.has(u.key) ? [] : [{ u, at }]))
    if (left.length && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) setGone((g) => [...g.filter((x) => !now.has(x.u.key)), ...left])
  }
  useEffect(() => {
    if (!gone.length) return
    const id = window.setTimeout(() => setGone((g) => g.filter((x) => !gone.includes(x))), THUMB_OUT)
    return () => window.clearTimeout(id)
  }, [gone])
  const shown: Array<{ u: Upload; leaving: boolean }> = uploads.map((u) => ({ u, leaving: false }))
  for (const { u, at } of gone) if (!uploads.some((x) => x.key === u.key)) shown.splice(Math.min(at, shown.length), 0, { u, leaving: true })
  return shown
}

// Phones: Discord's thumbnail above the box. A tap opens the file's options; the round mark removes it.
// One that failed to upload is marked, and a tap tries again; why it failed is written under the row.
function UploadThumb({ upload, leaving, onOpen, onRetry, onRemove }: { upload: Upload; leaving?: boolean; onOpen: (from: DOMRect) => void; onRetry: () => void; onRemove: () => void }) {
  const busy = uploading(upload)
  const up = useJustUp(busy, Boolean(upload.error || upload.waiting))
  const kind = fileKind(upload)
  const seen = upload.preview && (kind === 'image' || kind === 'video')
  // A library item's picture is the library's thumbnail, a still for a video too.
  const still = upload.preview && (kind === 'image' || upload.library)
  return (
    <li data-key={upload.key} inert={leaving || undefined} aria-hidden={leaving || undefined} className={`upload-thumb${leaving ? ' leaving' : ''}${seen ? '' : ' file'}${upload.spoiler ? ' spoilered' : ''}${upload.error ? ' failed' : ''}${upload.waiting ? ' waiting' : ''}${busy ? ' busy' : ''}`} aria-label={uploadName(upload)}>
      <button className="upload-thumb-open" aria-label={upload.error ? `Retry uploading ${upload.name}` : upload.waiting ? `${upload.name} is waiting for connection. Retry now` : `${upload.name}: attachment options`} aria-haspopup={upload.error || upload.waiting ? undefined : 'menu'} onClick={upload.error || upload.waiting ? onRetry : (e) => onOpen(e.currentTarget.getBoundingClientRect())} onContextMenu={(e) => { e.preventDefault(); onOpen(e.currentTarget.getBoundingClientRect()) }}>
        {still ? (
          <img src={upload.preview} alt={upload.description || upload.name} draggable={false} />
        ) : upload.preview && kind === 'video' ? (
          <video src={upload.preview} muted playsInline preload="metadata" />
        ) : (
          <>
            <Icon name="file" size={24} />
            <span className="upload-thumb-name">{upload.name}</span>
          </>
        )}
        {upload.error ? (
          <span className="upload-thumb-mark">
            <Icon name="warn" size={20} />
            <span className="upload-thumb-retry">Retry</span>
          </span>
        ) : upload.waiting ? (
          <span className="upload-thumb-mark">
            <Icon name="clock" size={20} />
            <span className="upload-thumb-retry">Waiting</span>
            <RetryIn at={upload.retryAt} short />
          </span>
        ) : upload.spoiler ? (
          <span className="upload-thumb-mark" aria-label="Spoiler">
            <Icon name="eyeOff" size={22} />
          </span>
        ) : (
          seen && kind === 'video' && (
            <span className="upload-thumb-mark" aria-hidden>
              <Icon name="play" size={22} />
            </span>
          )
        )}
        {(busy || up) && <UploadProgress upload={upload} up={!busy} />}
      </button>
      <button className="upload-thumb-remove" aria-label={`Remove ${upload.name}`} onClick={onRemove}>
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="m6 6 8 8M14 6l-8 8" />
        </svg>
      </button>
    </li>
  )
}

// The same media slot for a grid hold and an attached tile. On older shells
// the library still serves a poster even when it cannot play the clip.
function FilePreview({ name, alt, image, video, from }: { name: string; alt: string; image?: string; video?: string; from: DOMRect }) {
  const media = useRef<HTMLDivElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    const el = player.current
    if (!el || !video || failed) return
    // Only a library clip has a poster. Backgrounding can cancel its local
    // preparation (503, Retry-After: 1). Media elements hide HTTP status and
    // may deliver the error after foregrounding, so remember the interruption
    // until metadata arrives. A playing clip keeps its position.
    let interrupted = Boolean(image && document.hidden)
    let retryAt = 0, timer: number | undefined
    const ready = () => { interrupted = false }
    const visibility = () => {
      window.clearTimeout(timer)
      if (document.hidden) {
        if (!el.readyState) interrupted = true
      } else if (retryAt) {
        timer = window.setTimeout(() => {
          if (document.hidden) return
          retryAt = 0
          interrupted = false
          el.load()
        }, Math.max(0, retryAt - Date.now()))
      }
    }
    const unavailable = () => {
      if (!image || !interrupted) return setFailed(true)
      retryAt = Date.now() + 1000
      visibility()
    }
    if (image) document.addEventListener('visibilitychange', visibility)
    el.addEventListener('loadedmetadata', ready)
    el.addEventListener('error', unavailable)
    el.src = video
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
      el.removeEventListener('loadedmetadata', ready)
      el.removeEventListener('error', unavailable)
      // Release the web player. The shell may still finish caching the clip.
      el.pause(); el.removeAttribute('src'); el.load()
    }
  }, [image, video, failed])
  useLayoutEffect(() => {
    const slot = media.current, panel = slot?.closest<HTMLElement>('.sheet')
    if (!slot || !panel || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // The sheet is in viewport coordinates even when the chat foot is lifted.
    // Measure its final media slot once. The thumbnail is the starting point.
    const rect = slot.getBoundingClientRect(), bounds = panel.getBoundingClientRect()
    if (!rect.width || !rect.height || !from.width || !from.height) return
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
    const dx = from.left + from.width / 2 - x, dy = from.top + from.height / 2 - y
    const scale = Math.min(from.width / rect.width, from.height / rect.height)
    const timing = sheetMotion()
    const animation = panel.animate([
      { transformOrigin: `${x - bounds.left}px ${y - bounds.top}px`, transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0.4 },
      { transformOrigin: `${x - bounds.left}px ${y - bounds.top}px`, transform: 'translate(0, 0) scale(1)', opacity: 1 },
    ], { id: 'attachment-open', duration: timing.move, easing: timing.ease })
    return () => animation.cancel()
  }, [from])
  if (image || video) return (
    <div ref={media} className="attachment-preview">
      {video && !failed ? (
        <video ref={player} poster={image} aria-label={alt} controls muted playsInline autoPlay onPointerDown={(e) => e.stopPropagation()} />
      ) : image && <img src={image} alt={alt} draggable={false} />}
      {failed && <span role="status">Video preview unavailable</span>}
    </div>
  )
  return (
    <span className="sheet-preview-file">
      <Icon name="file" size={48} />
      {extension(name) && <span className="num">{extension(name)}</span>}
    </span>
  )
}

function UploadEditor({ upload, focus, onSave, onClose, onEditImage }: { upload: Upload; focus?: 'description'; onSave: (name: string, description: string) => void; onClose: () => void; onEditImage?: () => void }) {
  const [name, setName] = useState(upload.name)
  const [description, setDescription] = useState(upload.description)
  const valid = name.trim().length > 0
  return (
    <Dialog
      title="Modify Attachment"
      heading={upload.name}
      className="upload-editor"
      grab={false}
      onClose={onClose}
      onSubmit={(close) => {
        if (!valid) return
        // Let go of the app first: saving puts focus back in the message box.
        close()
        onSave(name.trim(), description.trim())
      }}
      footer={(close) => (
        <>
          {/* A desktop's way to the picture editor (a phone has its row in the file's sheet). */}
          {onEditImage && (
            <button type="button" className="button medium upload-edit-image" onClick={() => { close(); onEditImage() }}>
              <Icon name="crop" size={18} /> Edit image
            </button>
          )}
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button medium success" disabled={!valid}>
            Save
          </button>
        </>
      )}
    >
      <label className="field">
        <span className="field-label">File name</span>
        <input
          value={name}
          maxLength={200}
          autoFocus={focus !== 'description'}
          onFocus={(e) => {
            const dot = e.target.value.lastIndexOf('.')
            e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length)
          }}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field">
        <span className="field-label">Description</span>
        <span className="field-description">Alt text for people using screen readers.</span>
        <input value={description} placeholder="Add a description" autoFocus={focus === 'description'} onChange={(e) => setDescription(e.target.value)} />
      </label>
    </Dialog>
  )
}

type Suggestion = { key: string; label: string; hint?: string; insert: string; glyph?: React.ReactNode }

let emojiIndex: Array<[string, string]> | null = null
const loadEmoji = async () => (emojiIndex ??= (await import('./emoji-data.ts')).EMOJI_GROUPS.flatMap((g) => g.emoji))

// The @, # or : word the caret is in, if any.
function tokenAt(text: string, caret: number): { trigger: '@' | '#' | ':'; query: string; start: number } | null {
  const m = /(^|[\s(])([@#:])([\w.-]{0,32})$/.exec(text.slice(0, caret))
  if (!m) return null
  const trigger = m[2] as '@' | '#' | ':'
  if (trigger === ':' && m[3]!.length < 2) return null
  return { trigger, query: m[3]!.toLowerCase(), start: caret - m[3]!.length - 1 }
}

// Pixel position of a caret offset inside a textarea (a mirror element with the same box).
function caretPoint(el: HTMLTextAreaElement, offset: number) {
  const style = getComputedStyle(el)
  const mirror = document.createElement('div')
  for (const prop of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize'] as const) mirror.style[prop] = style[prop]
  mirror.style.position = 'absolute'
  mirror.style.visibility = 'hidden'
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.overflowWrap = 'break-word'
  mirror.textContent = el.value.slice(0, offset)
  const mark = document.createElement('span')
  mark.textContent = '\u200b'
  mirror.appendChild(mark)
  document.body.appendChild(mirror)
  const r = el.getBoundingClientRect()
  const x = r.left + mark.offsetLeft - el.scrollLeft
  const y = r.top + mark.offsetTop - el.scrollTop
  mirror.remove()
  return { x, y }
}

// How tall a textarea's text is at the box's width, read from a hidden copy. Setting the box itself
// to height auto to read it made the footer shorter for that layout: the chat above grew, and a list
// at its newest message was pulled up to that layout's end (WebKit, which has no scroll anchoring)
// and stayed short of the end once the box had its height back.
function textHeight(el: HTMLTextAreaElement) {
  const style = getComputedStyle(el)
  const copy = document.createElement('textarea')
  for (const prop of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'whiteSpace', 'wordBreak', 'overflowWrap'] as const) copy.style[prop] = style[prop]
  Object.assign(copy.style, { position: 'absolute', top: '0', left: '0', visibility: 'hidden', boxSizing: 'border-box', width: `${el.clientWidth}px`, height: 'auto', minHeight: '0', maxHeight: 'none', border: '0', overflow: 'hidden' })
  copy.rows = 1
  copy.tabIndex = -1
  copy.setAttribute('aria-hidden', 'true')
  copy.value = el.value
  document.body.appendChild(copy)
  const height = copy.scrollHeight
  copy.remove()
  return height
}

// The message box's line height (styles/08-composer.css).
const LINE = 22
// Scroll a box that has stopped growing so the caret's line is in view, with its padding below.
function showCaret(el: HTMLTextAreaElement) {
  if (el.scrollHeight <= el.clientHeight) return
  const end = el.selectionEnd
  if (end >= el.value.length) {
    el.scrollTop = el.scrollHeight
    return
  }
  const box = el.getBoundingClientRect(), style = getComputedStyle(el)
  const top = caretPoint(el, end).y - box.top
  const above = parseFloat(style.paddingTop), below = parseFloat(style.paddingBottom)
  if (top < above) el.scrollTop += top - above
  else if (top + LINE > el.clientHeight - below) el.scrollTop += top + LINE - (el.clientHeight - below)
}

const FORMATS: Array<{ key: string; label: string; wrap: [string, string]; glyph: React.ReactNode; line?: boolean }> = [
  { key: 'b', label: 'Bold', wrap: ['**', '**'], glyph: <b>B</b> },
  { key: 'i', label: 'Italic', wrap: ['*', '*'], glyph: <i style={{ fontFamily: 'Georgia, serif' }}>I</i> },
  { key: 'u', label: 'Underline', wrap: ['__', '__'], glyph: <u>U</u> },
  { key: 's', label: 'Strikethrough', wrap: ['~~', '~~'], glyph: <s>S</s> },
  { key: 'q', label: 'Quote', wrap: ['> ', ''], line: true, glyph: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"><path d="M5 5v14M10 8h9M10 12h9M10 16h6" /></svg> },
  { key: 'c', label: 'Code', wrap: ['`', '`'], glyph: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="m8 7-5 5 5 5M16 7l5 5-5 5" /></svg> },
  { key: 'p', label: 'Spoiler', wrap: ['||', '||'], glyph: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-2.6 3.4M6.6 6.6A17 17 0 0 0 2.5 12S6 19 12 19a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg> },
]

const VALUE_TYPES = new Set([3, 4, 5, 6, 7, 8, 9, 10, 11])
// Users, channels, roles and mentionables are picked from the list; typing only filters it.
const PICKED_TYPES = new Set([6, 7, 8, 9])
type Choice = { name: string; value: string | number; hint?: string; glyph?: React.ReactNode }

function SlashForm({
  command,
  channelId,
  channels,
  onCancel,
  onResult,
}: {
  command: Command
  channelId: string
  channels: Array<{ id: string; name: string }>
  onCancel: () => void
  onResult: (result: InteractionResult, name: string) => void
}) {
  const subcommands = command.options.filter((o) => o.type === 1)
  const [sub, setSub] = useState<string | null>(subcommands[0]?.name ?? null)
  const options = (sub ? (subcommands.find((s) => s.name === sub)?.options ?? []) : command.options).filter((o) => VALUE_TYPES.has(o.type))
  const [values, setValues] = useState<Record<string, string>>({})
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [focused, setFocused] = useState<string | null>(null)
  const [choices, setChoices] = useState<Array<{ name: string; value: string | number }>>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uploading, setUploading] = useState<Record<string, boolean>>({})
  const [choicePick, setChoicePick] = useState<number | null>(null)
  const listId = useId()
  const timer = useRef<number | undefined>(undefined)
  const submitting = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const hub = useStore((d) => d.state)
  const guildId = hub?.channels.find((c) => c.id === channelId)?.guild_id ?? hub?.threads.find((c) => c.id === channelId)?.guild_id ?? hub?.guild.id ?? ''

  // An attachment option uploads the file as soon as it is picked; its value is the attachment id.
  // Only the file picked last counts: an earlier upload that finishes later is ignored.
  const picked = useRef<Record<string, File>>({})
  const attach = async (option: CommandOption, file: File) => {
    picked.current[option.name] = file
    const latest = () => picked.current[option.name] === file
    setUploading((u) => ({ ...u, [option.name]: true }))
    setValues((v) => { const { [option.name]: _, ...rest } = v; return rest })
    setLabels((l) => ({ ...l, [option.name]: file.name }))
    setError(null)
    try {
      const attachment = await api.upload(file, file.name)
      if (latest()) setValues((v) => ({ ...v, [option.name]: attachment.id }))
    } catch (e) {
      if (!latest()) return
      setLabels((l) => { const { [option.name]: _, ...rest } = l; return rest })
      setError(`Could not upload ${file.name}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      if (latest()) setUploading((u) => ({ ...u, [option.name]: false }))
    }
  }

  const typed = (option: CommandOption, raw: string) => (option.type === 4 ? Number.parseInt(raw, 10) : option.type === 10 ? Number(raw) : option.type === 5 ? raw === 'true' : raw)
  const built = (focus?: string) => {
    const list = options.filter((o) => values[o.name] !== undefined && (values[o.name] !== '' || o.name === focus)).map((o) => ({ name: o.name, type: o.type, value: typed(o, values[o.name]!), ...(o.name === focus && { focused: true }) }))
    return sub ? [{ name: sub, type: 1, options: list }] : list
  }

  const lookup = (option: CommandOption, value: string) => {
    window.clearTimeout(timer.current)
    if (!option.autocomplete) return
    timer.current = window.setTimeout(async () => {
      const opts = built(option.name).map((o) => o) as Array<Record<string, unknown>>
      const flat = sub ? ((opts[0]?.['options'] as Array<Record<string, unknown>>) ?? []) : opts
      const withValue = flat.some((o) => o['name'] === option.name) ? flat : [...flat, { name: option.name, type: option.type, value }]
      const payload = sub ? [{ name: sub, type: 1, options: withValue }] : withValue
      const result = await api.autocomplete(channelId, command.name, payload, option.name).catch(() => ({ choices: [] }))
      setChoices(result.choices)
    }, 200)
  }

  useEffect(() => {
    const first = options.find((o) => o.autocomplete)
    if (first) lookup(first, '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sub])

  // Text typed into a picked option that was never chosen from the list counts as missing too.
  const missing = options.filter((o) => !values[o.name] && (o.required || (PICKED_TYPES.has(o.type) && labels[o.name]?.trim())))
  // A file still on its way up is not in the command yet: running now would drop it.
  const sendingFile = Object.values(uploading).some(Boolean)
  const run = async () => {
    if (submitting.current || missing.length || sendingFile) return
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await api.command(channelId, command.name, built())
      if (!result.acknowledged) {
        setError(`The bot did not acknowledge /${command.name} within 3 seconds. Check the thread before trying again. Ref ${result.interactionId}.`)
        return
      }
      onResult(result, command.name)
      onCancel()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  // Choices for the focused option: static choices, true/false, channels, or the bot's autocomplete.
  const focusedOption = options.find((o) => o.name === focused)
  const typedText = focusedOption ? (labels[focusedOption.name] ?? values[focusedOption.name] ?? '').toLowerCase() : ''
  const mentionText = typedText.replace(/^@/, '')
  const members = hub?.members?.[guildId] ? new Set(hub.members[guildId]!.map((m) => m.user_id)) : null
  const people = (): Choice[] =>
    (hub?.users ?? [])
      .filter((u) => (!members || members.has(u.id)) && ((u.global_name ?? '').toLowerCase().includes(mentionText) || u.username.toLowerCase().includes(mentionText)))
      .slice(0, 10)
      .map((u) => ({ name: `@${u.global_name ?? u.username}`, value: u.id, hint: u.username, glyph: '@' }))
  const roles = (): Choice[] =>
    (hub?.roles?.[guildId] ?? [])
      .filter((r) => r.name.replace(/^@/, '').toLowerCase().includes(mentionText))
      .map((r) => ({ name: r.name.startsWith('@') ? r.name : `@${r.name}`, value: r.id, hint: 'Role', glyph: '@' }))
  const listed: Choice[] = !focusedOption
    ? []
    : focusedOption.choices?.length
      ? focusedOption.choices.filter((c) => c.name.toLowerCase().includes(typedText))
      : focusedOption.type === 5
        ? [{ name: 'True', value: 'true' }, { name: 'False', value: 'false' }]
        : focusedOption.type === 7
          ? channels.filter((c) => c.name.toLowerCase().includes(typedText.replace(/^#/, ''))).map((c) => ({ name: `#${c.name}`, value: c.id }))
          : focusedOption.type === 6
            ? people()
            : focusedOption.type === 8
              ? roles()
              : focusedOption.type === 9
                ? [...people(), ...roles()]
                : focusedOption.autocomplete
                  ? choices
                  : []
  // The highlighted choice, as in the mention suggestions: the one the arrows moved to, else
  // the one already chosen, else the first of a list that has to be picked from (a required
  // option, or one being searched). Free text and autocomplete start with none, so Enter
  // still runs the command with what was typed.
  const chosen = focusedOption ? values[focusedOption.name] : undefined
  const marked = choicePick ?? (chosen !== undefined ? listed.findIndex((c) => String(c.value) === chosen) : focusedOption && PICKED_TYPES.has(focusedOption.type) && (focusedOption.required || typedText) ? 0 : -1)
  useEffect(() => setChoicePick(null), [focused, typedText])
  const choose = (option: CommandOption, choice: Choice) => {
    setValues({ ...values, [option.name]: String(choice.value) })
    setLabels({ ...labels, [option.name]: choice.name })
    // Move on to the next empty option, as Discord does.
    const next = options.find((o) => o.name !== option.name && !values[o.name])
    setFocused(next?.name ?? null)
    if (next) setTimeout(() => form.current?.querySelector<HTMLInputElement>(`[data-option="${CSS.escape(next.name)}"]`)?.focus(), 0)
  }

  // The marked choice stays in view as the arrows move it, and when a field opens on the one it
  // holds. Only the list scrolls for it, never the chat behind.
  useEffect(() => {
    const row = marked >= 0 ? document.getElementById(`${listId}-${marked}`) : null, list = row?.parentElement
    if (!row || !list) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
  }, [listId, marked, focused])
  // A phone sizes the form and its choices from the room between the header and the keyboard (33-slash-commands.css).
  const wrap = useRef<HTMLDivElement>(null)
  useBoxRoom(wrap)

  // Discord's command line: the command as a chip, then each option inline as
  // "name: value", choices in a list above. Enter runs it; Backspace on an empty
  // first field drops the command; Escape cancels. A phone stacks it: a field a row,
  // then Send and Cancel with their words (33-slash-commands.css).
  return (
    <div className="slash-line-wrap" ref={wrap}>
      {focusedOption && listed.length > 0 && (
        <div key={focusedOption.name} className="palette" role="listbox" id={listId} aria-label={focusedOption.name}>
          <div className="palette-head" role="presentation">{focusedOption.name}: {focusedOption.description}</div>
          {listed.map((choice, index) => (
            <button key={String(choice.value)} type="button" id={`${listId}-${index}`} role="option" aria-selected={index === marked} tabIndex={-1} className={`slash-item${index === marked ? ' on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(focusedOption, choice)}>
              {choice.glyph && <span className="suggest-glyph">{choice.glyph}</span>}
              <span className="slash-name">{choice.glyph ? choice.name.replace(/^@/, '') : choice.name}</span>
              {choice.hint && <span className="muted">{choice.hint}</span>}
            </button>
          ))}
        </div>
      )}
      <form className="slash-line" ref={form} aria-busy={busy} onSubmit={(e) => { e.preventDefault(); void run() }} onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.repeat || e.nativeEvent.isComposing)) e.preventDefault()
        if (e.key === 'Escape' && !busy) { e.stopPropagation(); onCancel() }
      }}>
        <div className="slash-fields">
        <span className="slash-chip">/{command.name}</span>
        {subcommands.length > 0 &&
          subcommands.map((s) => (
            <button type="button" key={s.name} className={`slash-sub${s.name === sub ? ' on' : ''}`} onClick={() => setSub(s.name)}>
              {s.name}
            </button>
          ))}
        {options.map((option, i) => (
          <label key={option.name} className={`slash-arg${focused === option.name ? ' focus' : ''}${values[option.name] ? ' set' : ''}`}>
            <span className="slash-arg-name">
              {option.name}
              {option.required ? '' : '?'}:
            </span>
            {option.type === 11 ? (
              <>
                <input type="file" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void attach(option, file) }} />
                <button
                  type="button"
                  className="slash-file"
                  data-option={option.name}
                  autoFocus={i === 0}
                  aria-label={labels[option.name] ? `${option.name}: ${labels[option.name]}` : `Upload a file for ${option.name}`}
                  onFocus={() => setFocused(option.name)}
                  onBlur={() => setTimeout(() => setFocused((f) => (f === option.name ? null : f)), 150)}
                  onClick={(e) => e.currentTarget.parentElement?.querySelector<HTMLInputElement>('input[type=file]')?.click()}
                  onKeyDown={(e) => { if (e.key === 'Backspace' && i === 0 && !values[option.name]) onCancel() }}
                >
                  <Icon name="file" size={16} />
                  <span className={labels[option.name] ? '' : 'muted'}>{uploading[option.name] ? `Uploading ${labels[option.name]}…` : labels[option.name] ?? option.description}</span>
                </button>
              </>
            ) : (
            <input
              data-option={option.name}
              autoFocus={i === 0}
              value={labels[option.name] ?? values[option.name] ?? ''}
              placeholder={option.description}
              inputMode={option.type === 4 || option.type === 10 ? 'decimal' : 'text'}
              {...(focused === option.name && listed.length > 0 && { role: 'combobox', 'aria-expanded': true, 'aria-controls': listId, 'aria-activedescendant': listed[marked] ? `${listId}-${marked}` : undefined })}
              size={Math.max(4, Math.min(28, (labels[option.name] ?? values[option.name] ?? option.description ?? '').length + 1))}
              onFocus={() => {
                setFocused(option.name)
                lookup(option, values[option.name] ?? '')
              }}
              onBlur={() => setTimeout(() => setFocused((f) => (f === option.name ? null : f)), 150)}
              onChange={(e) => {
                setLabels({ ...labels, [option.name]: e.target.value })
                if (PICKED_TYPES.has(option.type)) { const { [option.name]: _, ...rest } = values; setValues(rest) }
                else setValues({ ...values, [option.name]: e.target.value })
                lookup(option, e.target.value)
              }}
              onKeyDown={(e) => {
                const open = focused === option.name && listed.length > 0
                if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                  e.preventDefault()
                  setChoicePick(e.key === 'ArrowDown' ? (marked + 1) % listed.length : marked <= 0 ? listed.length - 1 : marked - 1)
                  return
                }
                // Enter or Tab takes the highlighted choice; Enter also takes the only one left.
                if (open && !e.shiftKey && !e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === 'Tab')) {
                  const choice = listed[marked] ?? (e.key === 'Enter' && listed.length === 1 ? listed[0] : undefined)
                  if (choice && values[option.name] !== String(choice.value)) {
                    e.preventDefault()
                    if (!e.repeat) choose(option, choice)
                    return
                  }
                }
                if (e.key === 'Backspace' && i === 0 && !(labels[option.name] ?? values[option.name] ?? '')) onCancel()
              }}
            />
            )}
          </label>
        ))}
        </div>
        <div className="slash-foot">
        <span className={`slash-hint muted${busy || sendingFile || missing.length ? '' : ' keys'}`} role="status">{busy ? `Sending /${command.name}…` : sendingFile ? 'Uploading…' : missing.length ? `${missing.length} required` : 'Enter to run'}</span>
        <button type="submit" autoFocus={!options.length} className="icon-button send" disabled={busy || sendingFile || missing.length > 0} aria-label="Run command" title="Run (Enter)">
          <Icon name="send" />
          <span className="slash-word">Send</span>
        </button>
        <button type="button" disabled={busy} className="icon-button" onClick={onCancel} aria-label="Cancel command" title="Cancel (Esc)">
          <Icon name="close" size={18} />
          <span className="slash-word">Cancel</span>
        </button>
        </div>
      </form>
      {error && <div className="error slash-error" role="alert">{error}</div>}
    </div>
  )
}

const clockSecs = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

// The live waveform, as Discord's: a dotted track that fills from the right with one
// sample every 100ms, a bar where there was sound. With reduced motion the track stays
// still and only the bars at its end follow the level.
const WAVE_PITCH = 6
const STILL_SHAPE = [0.5, 0.8, 1, 0.8, 0.5]
function Wave({ analyser }: { analyser: AnalyserNode | null }) {
  const track = useRef<HTMLSpanElement>(null)
  const [slots, setSlots] = useState(0)
  const [samples, setSamples] = useState<number[]>([])
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useLayoutEffect(() => {
    const el = track.current
    if (!el) return
    const fit = () => setSlots(Math.max(0, Math.floor((el.clientWidth + WAVE_PITCH - 2) / WAVE_PITCH)))
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  useEffect(() => {
    const data = analyser ? new Float32Array(analyser.fftSize) : null
    const id = window.setInterval(() => {
      // The same loudness as the note's waveform, so the bars look alike before and after sending.
      let sum = 0
      if (analyser && data) {
        analyser.getFloatTimeDomainData(data)
        for (const v of data) sum += v * v
      }
      const level = data ? levelByte(Math.sqrt(sum / data.length)) / 255 : 0
      setSamples((s) => (still ? [level] : [...s.slice(-255), level]))
    }, 100)
    return () => window.clearInterval(id)
  }, [analyser, still])
  const shown = still ? Array.from({ length: slots }, (_, i) => (i >= slots - STILL_SHAPE.length ? (samples[0] ?? 0) * STILL_SHAPE[i - slots + STILL_SHAPE.length]! : 0)) : samples.slice(-slots)
  return (
    <span ref={track} className="rec-wave" aria-hidden>
      {shown.map((h, i) => (
        <i key={i} style={h >= 0.1 ? { height: `${Math.round(2 + h * 13)}px` } : undefined} />
      ))}
    </span>
  )
}

// Discord's filled glyphs for the voice note bar and the send button.
function SendGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4.2 3.9c-.6-.3-1.2.3-.9.9L7.8 12l-4.5 7.2c-.3.6.3 1.2.9.9l16.9-7.3c.6-.3.6-1.2 0-1.5Z" />
    </svg>
  )
}
function TrashGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M9.4 3h5.2l.7 1.6h3.4a1 1 0 0 1 0 2H5.3a1 1 0 0 1 0-2h3.4ZM5.8 8h12.4l-.9 11.6a2 2 0 0 1-2 1.9H8.7a2 2 0 0 1-2-1.9ZM9.8 10.6v7.4h1.5v-7.4Zm2.9 0v7.4h1.5v-7.4Z" />
    </svg>
  )
}
function Padlock({ open }: { open: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path d={open ? 'M8 10.5V6.6a4 4 0 0 1 7.9-.9' : 'M8 10.5V7.5a4 4 0 0 1 8 0v3'} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path fill="currentColor" fillRule="evenodd" d="M7.5 10h9a2.5 2.5 0 0 1 2.5 2.5v6a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18.5v-6A2.5 2.5 0 0 1 7.5 10ZM12 13.4a1.5 1.5 0 0 0-.8 2.8V18h1.6v-1.8a1.5 1.5 0 0 0-.8-2.8Z" />
    </svg>
  )
}



// Every chat's files, for the page's life and across reloads: shared by every message box
// (two panes on one chat show the same files); an upload carries on whichever chat is on screen.
const draftFiles = createDraftFiles({
  upload: (file, filename, progress) => api.upload(file, filename, undefined, progress),
  fetchBack: async (a, bytes): Promise<Fetched> => {
    try {
      const r = await fetch(`/attachments/${a.id}/${encodeURIComponent(a.filename)}`, { method: bytes ? 'GET' : 'HEAD', credentials: 'same-origin' })
      if (r.status === 404) return null
      if (!r.ok) return undefined
      return bytes ? await r.blob() : new Blob()
    } catch {
      return undefined
    }
  },
  keep: { load: loadFiles, save: saveFiles },
  // A file on its way up would be lost by a restart for an update or a move to a new build.
  hold: () => hold('upload'),
  onLost: (_draft, name) => store.notice(`${name} could not be restored to your draft.`),
  // No connection, or the hub restarting: the file waits and goes again, as a typed message does.
  unreached: outbox.unreached,
  library: async () => {
    const library = await photoLibrary()
    return library && { thumb: (id) => library.thumb(id, THUMB), still: async (ids) => (await library.get(ids)).map((p) => p.id), upload: library.upload }
  },
})

// The hub can be reached again: files that waited for it go up now.
if (typeof window !== 'undefined') outbox.onBack(() => draftFiles.resume())

// A destination of an edition's own in place of a channel (Vocorum Max: its assistant). The box is
// the same box, with its files, emoji and commands; its words and files go to `send` (attachment
// ids, already on the hub), and `commands` follow Vocorum's in the slash list under their own `app` name. What
// only a channel has is not offered: replies, mentions, the ways to an agent and scheduling; voice
// notes only with `voice` (the note then goes to `send` as its one file). `channelId` names the
// draft ("x:<id>").
export type ComposerTarget = {
  send: (content: string, attachmentIds: string[]) => Promise<void>
  commands?: VocorumCommand[]
  voice?: boolean
}

export function Composer({
  channelId,
  placeholder,
  commands,
  channels,
  replyTo,
  replyPing,
  onReplyPing,
  onCancelReply,
  onResult,
  onError,
  target,
}: {
  channelId: string
  placeholder: string
  target?: ComposerTarget
  commands: Command[]
  channels: Array<{ id: string; name: string }>
  replyTo: Message | null
  replyPing: boolean
  onReplyPing: (ping: boolean) => void
  onCancelReply: () => void
  onResult: (result: InteractionResult, name: string) => void
  onError: (message: string) => void
}) {
  const draftKey = `draft:${channelId}`
  const [text, setText] = useState(() => readDraft(draftKey))
  const uploads = useDraftFiles(draftFiles, draftKey)
  useEffect(() => void draftFiles.restore(draftKey), [draftKey])
  const [command, setCommand] = useState<Command | null>(null)
  // A Vocorum command's card over the box (vocorum-commands.tsx).
  const [card, setCard] = useState<VocorumCommand | null>(null)
  const [cardArgs, setCardArgs] = useState('')
  const closeCard = useCallback(() => setCard(null), [])
  // A send the hub held back as a secret (SecretGuard.tsx): its words and how to send them again.
  const [guard, setGuard] = useState<{ text: string; spans: SecretSpan[]; resend: (content: string, secretOk: boolean) => Promise<void> } | null>(null)
  const [pick, setPick] = useState(0)
  // The text Escape closed the command list on: it opens again once the text changes.
  const [slashClosed, setSlashClosed] = useState<string | null>(null)
  // Where the thread takes it, how a message reaches its agent (SendWay.tsx): a plain send
  // interrupts, as it always has; the send button offers queue and fork (SendChoices.tsx).
  // Offered in this thread (whether or not its agent works), and working now.
  const choice = useDeliveryOffered(channelId) && !target
  const busy = useSendChoice(channelId)
  // How a message sent `way` goes: queue only while there is a run to wait behind.
  const deliveryNow = (way?: Way): Delivery | undefined => (choice && way && way !== 'interrupt' && (busy || way !== 'queue') ? way : undefined)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const hub = useStore((d) => d.state)
  const voiceKey = voiceKeyOf(hub?.guild.id, hub?.me.id, channelId)
  // The chat's kept voice note and its sending live in voice-outbox.ts: the box shows them.
  // A note he sent is a row in the chat from then on; the box keeps only a recording that was never
  // sent (the microphone cut it short) or one for an agent's page.
  const { draft: retained, sending: voiceBusy } = useVoiceNote(voiceKey)
  const [saveUrl, setSaveUrl] = useState('')
  useEffect(() => { if (!retained) { setSaveUrl(''); return }; const url = URL.createObjectURL(retained.blob); setSaveUrl(url); return () => URL.revokeObjectURL(url) }, [retained])
  // What the recorder is doing, for screen readers, once the recording bar has gone.
  const [said, setSaid] = useState('')
  const replyNow = useRef(replyTo)
  replyNow.current = replyTo
  const deliverVoice = (d: VoiceDraft) => {
    setSaid('Sending the voice message.')
    return sendVoice(d, { via: target?.send })
  }
  // How a send ended, pressed for or by itself. A note in the chat says how it stands on its own row:
  // no notice, unless this device could not keep the recording.
  useEffect(() => onVoiceOutcome(channelId, (o) => {
    if (o.kind === 'sent') {
      setSaid('Voice message sent.')
      // The reply it answered is done; one chosen since belongs to the next message.
      if (o.draft.reply && replyNow.current?.id === o.draft.reply) onCancelReply()
      return
    }
    setSaid(o.waiting ? 'Voice message waiting to send.' : 'Voice message not sent.')
    if (!o.durable) onError('Voice note not sent. Keep this window open. Save audio or free some space and retry.')
    else if (!o.inChat) onError('Voice note not confirmed. Your recording is saved on this device.')
  }), [channelId])
  // Voice notes, as Discord's. Touch: hold the mic to record and release to send; slide up
  // onto the lock to keep recording hands-free, or onto the bin to drop it. A quick tap only
  // shows how. A mouse click, the keyboard or the + menu start recording locked on: then
  // Send or Enter sends, the bin or Esc drops it. The lifecycle lives in recorder.ts.
  const trash = useRef<HTMLButtonElement>(null)
  const [tip, setTip] = useState('')
  useEffect(() => {
    if (!tip) return
    const id = window.setTimeout(() => setTip(''), 2000)
    return () => window.clearTimeout(id)
  }, [tip])
  // How the note being recorded goes, as it is sent: Alt+Enter, Ctrl+Shift+Enter or one of the ways in the box.
  const sendNote = (way: Way) => recorder.send(deliveryNow(way))
  const [recorder, rec] = useRecorder({
    journal: () => recordVoice(voiceKey, outbox.nonceNow(), () => onError('Could not save this recording on this device. Keep this window open.')),
    // The reply and its @, and the way it goes, are whatever the box shows now, as the note is sent.
    onNote: (audio, nonce, delivery) => deliverVoice({ key: heldKey(voiceKey, nonce), nonce, blob: audio, name: voiceFile(audio), reply: replyTo?.id, ping: replyPing, delivery }),
    // Not a send: kept as the unsent note, for the person to send, save or discard.
    onLost: (audio, reason, nonce) => {
      setSaid(`Recording stopped. ${reason} It is kept as an unsent voice note.`)
      return keepVoice({ key: heldKey(voiceKey, nonce), nonce, blob: audio, name: voiceFile(audio), reason })
    },
    onDiscard: () => setSaid('Recording discarded.'),
    onTap: () => {
      setTip('Hold to record, release to send')
      setSaid('Nothing recorded. Hold the button to record.')
    },
    onError: (message) => {
      setSaid('')
      onError(message)
    },
    bin: () => trash.current?.getBoundingClientRect(),
    onEnter: (e) => deliveryNow((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey ? 'fork' : e.altKey ? 'queue' : undefined),
  })
  // A finger holding counts from the hold itself, before the microphone has opened (recorder.ts).
  const recording = rec.phase === 'starting' || rec.phase === 'holding' || rec.phase === 'locked'
  // Not while a note waits to be sent or is on its way.
  const takesVoice = !target || Boolean(target.voice)
  const mayRecord = () => {
    if (!takesVoice) return false
    if (retained && !voiceBusy) onError('Retry or discard the unsent voice note first.')
    if (retained || voiceBusy) return false
    setTip('')
    return true
  }
  const startRecording = () => {
    if (mayRecord()) recorder.start()
  }
  const [caret, setCaret] = useState<{ start: number; end: number }>({ start: 0, end: 0 })
  const [suggestPick, setSuggestPick] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [emojiReady, setEmojiReady] = useState(Boolean(emojiIndex))
  const [emojiAt, setEmojiAt] = useState<DOMRect | null>(null)
  const [dragging, setDragging] = useState(false)
  const [bar, setBar] = useState<{ x: number; y: number } | null>(null)
  const emojiButton = useRef<HTMLButtonElement>(null)

  const [editing, setEditing] = useState<string | null>(null)
  // The file whose picture is open in Edit Image.
  const [editingImage, setEditingImage] = useState<string | null>(null)
  const sending = useRef(false)
  // Sending, with photos from the phone's library still on their way to the hub.
  const [posting, setPosting] = useState(false)
  const phone = useMediaQuery(PHONE)
  const desktop = useDesktop()
  const thumbs = useLeaving(!desktop ? uploads : NO_UPLOADS)
  // Phones: the line above the box (who works or sleeps, the send choice) goes between the files'
  // row and the box, as his order has it: the footer says where the row (and any failed files'
  // reasons) ends, for the line to lie there (composer.css).
  const rowEnd = useRef<HTMLUListElement>(null)
  const reasonsEnd = useRef<HTMLUListElement>(null)
  const anyFailed = thumbs.some(({ u }) => u.error)
  useLayoutEffect(() => {
    const row = rowEnd.current, footer = row?.closest<HTMLElement>('.footer')
    if (!row || !footer) return
    const place = () => {
      const last = reasonsEnd.current ?? row
      footer.style.setProperty('--stack-h', `${last.offsetTop + last.offsetHeight + (last === row ? 0 : parseFloat(getComputedStyle(last).marginBottom))}px`)
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(row)
    if (reasonsEnd.current) watch.observe(reasonsEnd.current)
    return () => { watch.disconnect(); footer.style.removeProperty('--stack-h') }
  }, [thumbs.length > 0, anyFailed])
  // The row fades out at an end only while more of it lies past that end (composer.css).
  const markEnds = useRef(() => {})
  useLayoutEffect(() => {
    const row = rowEnd.current
    if (!row) return
    const mark = (markEnds.current = () => {
      const more = [row.scrollLeft > 1 && 'start', row.scrollLeft + row.clientWidth < row.scrollWidth - 1 && 'end'].filter(Boolean).join(' ')
      if (row.dataset['more'] !== more) row.dataset['more'] = more
    })
    mark()
    const watch = new ResizeObserver(mark)
    watch.observe(row)
    const offMark = listen(row, 'scroll', mark, { passive: true })
    // A thumbnail going away shrinks for a moment: the ends are looked at again when it is gone.
    row.addEventListener('animationend', mark)
    return () => { watch.disconnect(); offMark(); row.removeEventListener('animationend', mark); markEnds.current = () => {} }
  }, [thumbs.length > 0])
  useLayoutEffect(() => markEnds.current(), [thumbs])
  // A thumbnail removed shrinks away where it was, out of the row's flow, and the ones after it
  // slide over into its place: each is moved back to where it was by a transform and eased to
  // where it now is (FLIP), so nothing is laid out again while they move. Positions are the row's
  // layout (offsetLeft), not what a running slide shows; a slide cut short carries on from there.
  const placed = useRef(new Map<string, number>())
  const rowScroll = useRef(0)
  useLayoutEffect(() => {
    const row = rowEnd.current
    if (!row) return void placed.current.clear()
    const before = placed.current, then = rowScroll.current
    // Scrolled to the end, the row is shorter by the one going: it ends where it will end now, in
    // the same move, rather than once that one is gone.
    const last = [...row.querySelectorAll<HTMLElement>(':scope > .upload-thumb:not(.leaving)')].at(-1)
    const end = last ? Math.max(0, last.offsetLeft + last.offsetWidth + parseFloat(getComputedStyle(row).paddingRight) - row.clientWidth) : 0
    if (row.scrollLeft > end) row.scrollLeft = end
    const now = row.scrollLeft
    const left = row.getBoundingClientRect().left
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map<string, number>()
    for (const el of row.querySelectorAll<HTMLElement>(':scope > .upload-thumb')) {
      const key = el.dataset['key']!, was = before.get(key)
      if (el.classList.contains('leaving')) {
        if (was !== undefined && !el.style.left) el.style.left = `${was - then + now}px`
        continue
      }
      next.set(key, el.offsetLeft)
      if (was === undefined || still) continue
      const shown = el.getBoundingClientRect().left - left - (el.offsetLeft - now)
      const from = was - then - (el.offsetLeft - now) + shown
      if (Math.abs(from) < 0.5) continue
      for (const a of el.getAnimations()) if (a.id === 'thumb-slide') a.cancel()
      el.animate([{ transform: `translateX(${from}px)` }, { transform: 'none' }], { id: 'thumb-slide', duration: THUMB_OUT, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    }
    placed.current = next
    rowScroll.current = now
  }, [thumbs])
  useEffect(() => {
    const row = rowEnd.current
    if (!row) return
    const keep = () => { rowScroll.current = row.scrollLeft }
    const offKeep = listen(row, 'scroll', keep, { passive: true })
    return () => offKeep()
  }, [thumbs.length > 0])
  // A file the owner adds past the row's right end is brought into view: the row glides to its
  // end. Files that come back with a chat or a reload leave it where it starts.
  const glideRow = useRef(false)
  const shownKeys = useRef(new Set(uploads.map((u) => u.key)))
  useLayoutEffect(() => {
    const was = shownKeys.current
    shownKeys.current = new Set(uploads.map((u) => u.key))
    const row = rowEnd.current
    if (!glideRow.current || !uploads.some((u) => !was.has(u.key))) return
    glideRow.current = false
    if (row && row.scrollWidth > row.clientWidth + row.scrollLeft + 1) row.scrollTo({ left: row.scrollWidth - row.clientWidth, behavior: motion() })
  }, [uploads])

  useEffect(() => {
    setText(readDraft(draftKey))
    setEditing(null)
    setCommand(null)
  }, [draftKey])
  useEffect(() => writeDraft(draftKey, text), [draftKey, text])
  // A send held back as a likely secret (outbox.ts; any other refusal stays in the chat, failed):
  // its words come back into the box, ahead of what is typed since.
  useEffect(() => outbox.onRefused(channelId, (content, error, cause, sent, files) => {
    if (files.length && sent.fileKey) {
      const key = sent.fileKey
      draftFiles.putBack(draftKey, files)
      void draftFiles.flushed().then(() => outbox.returnedFiles(key, draftKey, files)).catch(() => onError('Could not save the restored draft. Keep this window open.'))
    }
    setText((t) => (t ? `${content}\n${t}` : content))
    // Held back as a secret: the words stay in the box and the bar asks what to do with them.
    const spans = heldSpans(cause)
    if (!spans) return onError(error)
    setGuard({
      text: content,
      spans,
      resend: async (body, secretOk) => {
        const intent = { channelId, content: body, ...(sent.flags && { flags: sent.flags }), ...(sent.reply && { reply: sent.reply }), ...(sent.delivery && { delivery: sent.delivery }), ...(sent.attachments && { attachments: sent.attachments, descriptions: sent.descriptions }), ...(secretOk && { secretOk }) }
        const result = files.length ? await outbox.sendWithFiles(intent, files) : outbox.send(intent)
        if (!result.saved) return onError(result.error)
        if (files.length) draftFiles.remove(draftKey, files.map((u) => u.key))
        setText((t) => (t.startsWith(content) ? t.slice(content.length).replace(/^\n/, '') : t))
        setGuard(null)
        void result.answer.catch(() => {})
      },
    })
  }), [channelId])
  useEffect(() => {
    const receive = (event: Event) => {
      const e = event as CustomEvent<BoardCorrection>, el = textarea.current
      if (e.defaultPrevented || e.detail?.thread !== channelId || !el || el.disabled || command || recording || editing || sending.current) return
      const next = correctedDraft(el.value, e.detail)
      e.preventDefault(); setText(next); setCaret({ start: next.length, end: next.length })
      requestAnimationFrame(() => { if (textarea.current === el && el.value === next) { el.focus(); el.setSelectionRange(next.length, next.length) } })
    }
    window.addEventListener(BOARD_CORRECT, receive)
    return () => window.removeEventListener(BOARD_CORRECT, receive)
  }, [channelId, command, recording, editing])
  // "Send again" on a message that never ran: its text comes back here, after what is typed.
  useEffect(() => {
    const again = (event: Event) => {
      const { thread, text: back } = (event as CustomEvent<SendAgain>).detail
      if (thread !== channelId || command || recording) return
      setText((t) => (t.trim() ? `${t}\n${back}` : back))
      requestAnimationFrame(() => { const el = textarea.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length) } })
    }
    window.addEventListener(SEND_AGAIN, again)
    return () => window.removeEventListener(SEND_AGAIN, again)
  }, [channelId, command, recording])
  // A touch phone: the box, with what lies above it (the working line, the files), takes at most
  // 45% of the app's height, keyboard up or down, so the chat always shows above it and the box
  // never reaches the header. Past that the text scrolls inside the box, kept on the caret.
  const touchPhone = phone && window.matchMedia('(pointer: coarse)').matches
  const fit = useRef((_typed?: boolean) => {})
  const typedLength = useRef(0)
  fit.current = (typed) => {
    const el = textarea.current
    if (!el) return
    // A key that added to text the box already holds: nothing to fit. Fitting measures a copy of the
    // box and reads where things are, which lays out the page again, on
    // every keystroke (on a phone at 4x, 13 ms of a 39 ms keystroke). A new line, a deleted
    // character, a file, the keyboard or the line above still fit it.
    const grew = el.value.length >= typedLength.current
    typedLength.current = el.value.length
    if (typed && grew && el.scrollHeight <= el.clientHeight) return
    if (!phone) {
      // A desktop, as Discord's: the text is as tall as it is, and the box grows with it to half the
      // window, then scrolls as one (08-composer.css), keeping where it was and the caret in view.
      const scroller = el.closest<HTMLElement>('.composer'), kept = scroller?.scrollTop ?? 0
      el.style.height = `${textHeight(el)}px`
      if (scroller) {
        scroller.scrollTop = kept
        if (document.activeElement === el) {
          const view = scroller.getBoundingClientRect(), y = caretPoint(el, el.selectionEnd).y
          if (y + LINE + 13 > view.bottom) scroller.scrollTop += y + LINE + 13 - view.bottom
          else if (y - 13 < view.top) scroller.scrollTop -= view.top - (y - 13)
        }
      }
      return
    }
    if (!touchPhone) {
      el.style.height = `${Math.min(textHeight(el), Math.round(window.innerHeight / 3))}px`
      return
    }
    const footer = el.closest<HTMLElement>('.footer'), app = el.closest<HTMLElement>('.app'), box = el.closest<HTMLElement>('.composer-box')
    const scroll = el.scrollTop, had = el.offsetHeight
    const full = textHeight(el)
    let room = Math.round(window.innerHeight / 3)
    if (footer && app && box) {
      // What the + sheet takes is the keyboard's room, not the box's.
      const sheet = footer.querySelector<HTMLElement>(':scope > .attach-sheet')
      // The line lies above the footer, or inside it under the files' row (composer.css).
      const line = footer.querySelector<HTMLElement>(':scope > .status-line')
      const inside = Boolean(footer.querySelector(':scope > .upload-row'))
      const top = footer.getBoundingClientRect().top - (inside ? 0 : (line?.offsetHeight ?? 0)), bottom = box.getBoundingClientRect().bottom, view = app.getBoundingClientRect()
      // Where the keyboard lies over the page (the app's overlay) the box rises over it: that room is not the box's.
      const visible = sheet ? sheet.getBoundingClientRect().top - view.top : view.height - keyboardLift(footer)
      const under = sheet ? 0 : footer.getBoundingClientRect().bottom - bottom
      room = Math.floor(visible * 0.45 - (bottom - top - el.offsetHeight) - under)
    }
    const height = Math.max(Math.min(full, room), Math.min(full, LINE + parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom)))
    el.style.height = `${height}px`
    el.scrollTop = scroll
    if (document.activeElement === el && (height !== had || full > height)) showCaret(el)
    // The suggestions open above the box, or above the files' row and the line under it, and stop
    // 8pt short of the header.
    const header = el.closest('.chat')?.querySelector('.chat-header')
    const highest = footer?.querySelector(':scope > .upload-row') ? footer.getBoundingClientRect().top : box?.getBoundingClientRect().top
    if (box && header && highest !== undefined) box.style.setProperty('--above-box', `${Math.max(120, Math.floor(highest - header.getBoundingClientRect().bottom - 16))}px`)
  }
  useLayoutEffect(() => fit.current(true), [text])
  useLayoutEffect(() => fit.current(), [uploads.length, touchPhone, phone])
  // The room changes with the keyboard and the + sheet, and with the working line.
  useEffect(() => {
    const app = textarea.current?.closest('.app'), footer = textarea.current?.closest('.footer')
    if (!touchPhone || !app || !footer) return
    const observer = new ResizeObserver(() => fit.current())
    observer.observe(app)
    observer.observe(footer)
    const line = new MutationObserver(() => fit.current())
    const status = footer?.querySelector(':scope > .status-line')
    if (status) line.observe(status, { childList: true })
    const moved = () => fit.current()
    window.addEventListener(KEYBOARD_EVENT, moved)
    return () => { observer.disconnect(); line.disconnect(); window.removeEventListener(KEYBOARD_EVENT, moved) }
  }, [touchPhone, recording, command])
  useEffect(() => {
    if (replyTo) textarea.current?.focus()
  }, [replyTo])

  const slashQuery = !command && !recording && /^\/(\S*)$/.exec(text)?.[1]
  // Vocorum's own commands first, then the bot's, each group best match first, as Discord lists
  // each app's commands together.
  // What decides which are offered can load after the box: the hub's schedules and services.
  const schedulesOn = useStore((d) => d.reminders !== null)
  const servicesOn = useStore((d) => Boolean(d.services?.length))
  const own = useMemo(() => [...vocorumCommandsFor(channelId, !target), ...(target?.commands ?? [])], [channelId, hub?.me.id, schedulesOn, servicesOn, target])
  const matches = typeof slashQuery === 'string' && slashClosed !== text ? [...matchCommands(own, slashQuery), ...matchCommands(commands, slashQuery)] : []
  // The app a command is listed under: Vocorum, an edition's own, or the bot.
  const appOf = (c: Command) => (isVocorum(c) ? (c.app ?? 'Vocorum') : (app?.name ?? 'Bot'))
  const grouped = new Set(matches.map((m) => (isVocorum(m) ? (m.app ?? 'Vocorum') : ''))).size > 1
  useEffect(() => setPick(0), [slashQuery])
  const commandList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    commandList.current?.querySelector<HTMLElement>('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [pick, matches.length])
  // Who answers the commands: the agents' bot, named and pictured as its messages here are.
  const app = (() => {
    if (!hub) return null
    const user = hub.users.find((u) => u.id === hub.bot.id)
    const machine = machineOf(hub, hub.channels.find((c) => c.id === channelId) ?? hub.threads.find((c) => c.id === channelId))
    return { id: hub.bot.id, name: authorName(hub.machine_bots, user ?? { bot: true, username: 'Bot' }, machine), avatar: user?.avatar, machine }
  })()

  const token = tokenAt(text, caret.start)
  useEffect(() => {
    if (token?.trigger === ':' && !emojiReady) void loadEmoji().then(() => setEmojiReady(true))
  }, [token?.trigger, emojiReady])
  const guildId = hub?.channels.find((c) => c.id === channelId)?.guild_id ?? hub?.threads.find((c) => c.id === channelId)?.guild_id ?? hub?.guild.id
  const [serverList, setServerList] = useState<CustomEmojiInfo[]>([])
  useEffect(() => {
    if (token?.trigger === ':') void serverEmoji(guildId).then(setServerList)
  }, [token?.trigger, guildId])
  const suggestions: Suggestion[] = (() => {
    if (!token || caret.start !== caret.end || dismissed === token.start || !hub) return []
    // A target is no channel: nobody and nothing to mention, emoji only.
    if (target && token.trigger !== ':') return []
    const q = token.query
    if (token.trigger === '@') {
      const everyone = ['everyone', 'here'].filter((x) => x.startsWith(q)).map((x) => ({ key: x, label: x, hint: x === 'here' ? 'Everyone online' : 'Everyone in the channel', insert: `@${x} `, glyph: '@' }))
      // The roles this person may mention here, as Discord: a mentionable one, or any with Mention Everyone.
      const any = can(P.MENTION_EVERYONE, channelId)
      const roles = rolesIn(hub, store.channel(channelId))
        .filter((r) => (r.mentionable || any) && r.name.toLowerCase().includes(q))
        .slice(0, 3)
        .map((r) => ({ key: r.id, label: r.name, hint: 'Everyone with this role', insert: `<@&${r.id}> `, glyph: <span style={r.color ? { color: `#${r.color.toString(16).padStart(6, '0')}` } : undefined}>@</span> }))
      // Only who is here, as Discord: this server's people, or the two of a direct message. Ten rows
      // in all, and the roles and @everyone keep theirs.
      const people = peopleIn(hub, store.channel(channelId))
        .filter((u) => (u.global_name ?? '').toLowerCase().includes(q) || u.username.toLowerCase().includes(q))
        .slice(0, 10 - roles.length - everyone.length)
        .map((u) => ({ key: u.id, label: u.global_name ?? u.username, hint: u.username, insert: `<@${u.id}> `, glyph: '@' }))
      return [...people, ...roles, ...everyone]
    }
    if (token.trigger === '#') {
      return [...hub.channels.filter((c) => c.type === 0 || c.type === 5), ...hub.threads]
        .filter((c) => (c.guild_id ?? hub.guild.id) === guildId && (c.name ?? '').toLowerCase().includes(q))
        .sort((a, b) => Number(!(a.name ?? '').toLowerCase().startsWith(q)) - Number(!(b.name ?? '').toLowerCase().startsWith(q)))
        .slice(0, 10)
        .map((c) => ({ key: c.id, label: c.name ?? '', hint: hub.channels.find((p) => p.id === c.parent_id)?.name ?? undefined, insert: `<#${c.id}> `, glyph: hub.threads.includes(c) ? <Icon name="thread" size={16} /> : '#' }))
    }
    if (!emojiIndex) return []
    const own = serverList
      .filter((e) => e.name.toLowerCase().includes(q))
      .map((e) => ({ key: e.id, label: `:${e.name}:`, insert: `:${e.name}: `, glyph: customTag(e) }))
    const starts = emojiIndex.filter(([, name]) => name.toLowerCase().replace(/\s+/g, '_').startsWith(q))
    const rest = emojiIndex.filter(([, name]) => !name.toLowerCase().replace(/\s+/g, '_').startsWith(q) && name.toLowerCase().includes(q.replace(/_/g, ' ')))
    return [...own, ...[...starts, ...rest].map(([emoji, name]) => ({ key: emoji, label: `:${name.toLowerCase().replace(/[\s:]+/g, '_')}:`, insert: `${emoji} `, glyph: emoji }))].slice(0, 10)
  })()
  useEffect(() => setSuggestPick(0), [token?.trigger, token?.query])

  const replaceRange = (start: number, end: number, insert: string, select?: [number, number]) => {
    const next = text.slice(0, start) + insert + text.slice(end)
    const [a, b] = select ?? [start + insert.length, start + insert.length]
    if (textarea.current) {
      textarea.current.value = next
      textarea.current.setSelectionRange(a, b)
    }
    setText(next)
    setCaret({ start: a, end: b })
    requestAnimationFrame(() => {
      const el = textarea.current
      // Only if nothing changed since: never move a caret the user has moved on from.
      if (!el || el.value !== next || el.selectionStart !== el.selectionEnd || el.selectionStart === a) return
      el.focus()
      el.setSelectionRange(a, b)
      setCaret({ start: a, end: b })
    })
  }
  const chooseSuggestion = (s: Suggestion) => {
    if (!token) return
    if (token.trigger === ':') rememberEmoji(s.key)
    replaceRange(token.start, caret.start, s.insert)
  }

  // Wrap (or unwrap) the selection in a Discord marker; quote prefixes each line.
  const format = (f: (typeof FORMATS)[number]) => {
    const el = textarea.current
    const { start, end } = el ? { start: el.selectionStart, end: el.selectionEnd } : caret
    const [open, close] = f.wrap
    const chosen = text.slice(start, end)
    if (f.line) {
      const lineStart = text.lastIndexOf('\n', start - 1) + 1
      const block = text.slice(lineStart, end)
      const quoted = block.split('\n').every((l) => l.startsWith('> '))
      const next = quoted ? block.replace(/^> /gm, '') : block.replace(/^/gm, '> ')
      replaceRange(lineStart, end, next, [lineStart, lineStart + next.length])
      return
    }
    // How many of the marker's characters already sit on each side: ** around a word
    // is bold, not italic, so Ctrl+I there adds a star instead of removing one.
    const run = (from: number, step: number) => {
      let n = 0
      while (text[from + n * step] === open[0]) n++
      return n
    }
    const before = run(start - 1, -1)
    const after = run(end, 1)
    const wrapped =
      open === '*' ? before === after && (before === 1 || before === 3) : open === '**' ? before === after && before >= 2 : text.slice(start - open.length, start) === open && text.slice(end, end + close.length) === close
    if (wrapped) {
      replaceRange(start - open.length, end + close.length, chosen, [start - open.length, end - open.length])
      return
    }
    replaceRange(start, end, open + chosen + close, [start + open.length, end + open.length])
  }
  const trackCaret = () => {
    const el = textarea.current
    if (!el) return
    setCaret({ start: el.selectionStart, end: el.selectionEnd })
  }
  // The formatting bar floats over the start of a selection (pointer devices only).
  useLayoutEffect(() => {
    const el = textarea.current
    if (!el || caret.start === caret.end || document.activeElement !== el || window.matchMedia('(pointer: coarse)').matches) return setBar(null)
    const at = caretPoint(el, caret.start)
    const end = caretPoint(el, caret.end)
    setBar({ x: at.y === end.y ? (at.x + end.x) / 2 : at.x + 60, y: at.y })
  }, [caret.start, caret.end])

  const chooseCommand = (c: Command, args = '') => {
    setText('')
    setPick(0)
    if (!isVocorum(c)) return setCommand(c)
    setCommand(null)
    setCardArgs(args)
    if (c.Card) setCard(c)
    else c.run?.({ channelId, close: () => setCard(null), args })
  }

  const addFiles = (files: FileList | File[]) => { glideRow.current = true; draftFiles.add(draftKey, files) }
  const addRef = useRef(addFiles)
  addRef.current = addFiles
  // Files dragged anywhere over this chat, as Discord: the notice, and the drop comes here.
  const dropping = useFileDrop(textarea, (files) => addRef.current(files))
  const changeUpload = (u: Upload, patch: Pick<Partial<Upload>, 'name' | 'description' | 'spoiler'>) => draftFiles.change(draftKey, u.key, patch)
  const removeUpload = (u: Upload) => draftFiles.remove(draftKey, [u.key])

  // Right-click or hold Send: post it later instead (text only; the hub posts it as you).
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const canSchedule = useStore((d) => d.reminders !== null) && !target
  const scheduleChoice = useStore((d) => threadTakesDelivery(d.state, d.sessions[channelId]))
  const schedule = async (when: ({ at: number } | { cron: string; at: number }) & { delivery?: 'queue' }) => {
    const content = text
    const { body, flags } = quiet(content)
    const s = await api.schedule({ channel_id: channelId, content: await expandEmoji(body, guildId), ...(flags && { flags }), ...('cron' in when ? { cron: when.cron } : { at: when.at }), ...deliveryFields(when.delivery) })
    store.upsertScheduled(s)
    setText((t) => (t === content ? '' : t))
    store.notice('cron' in when ? `Scheduled: ${cronLabel(when.cron, s.next_at)}.` : `Message scheduled for ${remindTime(when.at)}.`)
  }
  const scheduleSheet = (at: SheetAt): SheetSpec => {
    const now = new Date()
    const nine = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9).getTime()
    const options = [
      { label: 'In 1 hour', at: now.getTime() + 3_600_000 },
      { label: 'Tomorrow', at: nine(1) },
      { label: 'Next week', at: nine(((8 - now.getDay()) % 7) || 7) },
    ]
    const run = (when: { at: number }) => void schedule(when).catch((e: Error) => onError(e.message))
    return {
      at,
      title: 'Schedule message',
      groups: [
        [{ label: 'Send now', icon: 'send', run: () => void send() }],
        options.map((o) => ({ label: o.label, sub: remindTime(o.at).replace(/^Tomorrow /, ''), icon: 'clock' as const, run: () => run({ at: o.at }) })),
        [{ label: 'Pick a time', icon: 'pencil', run: () => whenPicker.open?.({ title: 'Schedule message', action: 'Schedule', repeat: true, choice: scheduleChoice, onPick: schedule }) }],
      ],
    }
  }
  const sendPress = usePress((at) => {
    if (!canSchedule || !text.trim()) return
    if (uploads.length) return onError('Scheduled messages are text only. Remove the files to schedule it.')
    setSheet(scheduleSheet(at))
  })
  // Where the thread takes them, a hold on Send offers the ways (SendChoices.tsx) and Schedule
  // stays in the + menu; elsewhere a hold still schedules. A computer with a mouse has no Send:
  // the ways sit in the box.
  const desk = useMediaQuery(DESK)
  // A voice note being recorded is just another body for the ways: the one Send, the one hold.
  const sendAs = (way: Way) => (recording ? sendNote(way) : void send(way))
  const sendHold = useHoldWays(choice && !desk, busy, sendAs)
  const ready = Boolean(text.trim() || uploads.length) && !posting
  // A way clicked with nothing to send is picked for this thread, on this device: every Enter goes
  // that way, across leaving and coming back, until a click on it unpicks it.
  // While it cannot be used (Queue with no run to wait behind) Enter is a plain send.
  const [wayPick, setWayPick] = useState<Way | null>(() => pickedWay(channelId))
  useEffect(() => setWayPick(pickedWay(channelId)), [channelId])
  const modeNow = !desk || !choice ? null : wayPick === 'queue' ? (busy ? 'queue' : null) : wayPick === 'fork' && FORK ? 'fork' : null
  const chooseWay = (way: Way) => {
    const next = way === 'interrupt' || way === modeNow ? null : way
    setWayPick(next)
    pickWay(channelId, next)
  }
  const modeWords = modeNow === 'queue' ? 'Queue a message to' : modeNow === 'fork' ? 'Ask in a fork of' : null

  // The + menu: attach, schedule and record from one place, like Discord's.
  const attach = useRef<HTMLButtonElement>(null)
  const [plusMenu, setPlusMenu] = useState<SheetSpec | null>(null)
  const scheduleTyped = (at: SheetAt) => {
    if (!text.trim()) { onError('Write the message first, then schedule it.'); return textarea.current?.focus() }
    if (uploads.length) return onError('Scheduled messages are text only. Remove the files to schedule it.')
    setSheet(scheduleSheet(at))
  }
  const openPlusMenu = () => {
    const at = below(attach.current!, 'start')
    setPlusMenu({
      at,
      title: 'Add to message',
      plain: true,
      groups: [[
        { label: 'Upload a file', icon: 'file', run: () => fileInput.current?.click() },
        // Discord's, offered once there are words: the draft leaves the box and stands in it as message.txt.
        ...(text.trim() ? [{ label: 'Upload your message as a file', icon: 'file' as const, run: () => { addFiles([new File([text], 'message.txt', { type: 'text/plain' })]); setText('') } }] : []),
        ...(canSchedule ? [{ label: 'Schedule message', icon: 'clock' as const, run: () => scheduleTyped(at), more: () => (text.trim() && !uploads.length ? scheduleSheet(at) : null) }] : []),
        ...(!recording && !retained && takesVoice ? [{ label: 'Record voice message', icon: 'mic' as const, run: startRecording }] : []),
      ]],
    })
  }
  // Phones: + opens Discord's sheet under the box, where the keyboard was, and turns to an X.
  // The X or a tap in the box puts the keyboard back; the files stay above the box either way.
  const attachId = useId()
  const [library, setLibrary] = useState<PhotoLibrary | null>(null)
  useEffect(() => {
    let live = true
    void photoLibrary().then((found) => { if (live) setLibrary(found) })
    return () => { live = false }
  }, [])
  // How the sheet comes and goes, so the box never jumps and the keyboard and the sheet never hold
  // the room under it at once. Where the keyboard lies over the page (a browser), the sheet takes
  // its room at once in its place and rises inside it (`swap`), and when the keyboard comes back
  // it keeps the room and slides away under it until the keyboard is up (`yielding`). In the app,
  // whose shell moves the window with the keyboard, the room the keyboard gives up as the window
  // grows is the room the sheet takes, on the keyboard's own clock (`lift`), and the room it gives
  // back as the keyboard comes is the room the window loses (`leaving`). With no keyboard at all,
  // the sheet lifts the box as it rises and lowers it as it goes. A turn taken halfway carries on
  // from where the sheet is.
  // What takes the keyboard's place under the box: the + sheet, or the emoji picker (Discord's
  // iPhone box has both; one stands in for the other in place, the keyboard key brings it back).
  const [adding, setAdding] = useState<{ height: number; phase: 'swap' | 'lift' | 'leaving' | 'yielding'; kind: 'attach' | 'emoji' } | null>(null)
  const addingNow = !desktop && !command && !recording ? adding : null
  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const openAdding = (kind: 'attach' | 'emoji' = 'attach') => {
    const keyboard = keyboardUp()
    const shell = keyboardShell()
    // As tall as the keyboard it takes over from, so the box does not move. On a short screen (a
    // phone on its side) never so tall that the header, the box and the row of files a pick will
    // add (with the line it brings down under it) would be pushed off the screen; at least the
    // handle and the bar.
    // (The list's own room: what a keyboard up now has taken from it is counted back in.)
    const chat = textarea.current?.closest('.chat')
    const list = chat?.querySelector<HTMLElement>('.messages')
    const room = chat && list ? list.clientHeight + keyboardTakes(chat) - 10 - (uploads.length ? 0 : 77 + 24) - 24 : Infinity
    const height = Math.round(Math.max(116, Math.min(keyboardHeight() || 336, window.innerHeight * 0.55, room)))
    textarea.current?.blur()
    settleKeyboard()
    setAdding({ height, phase: keyboard && !shell ? 'swap' : 'lift', kind })
  }
  // Where the keyboard lies over the page the sheet takes no room and the box is lifted over it
  // (keyboard.ts): closing lowers the box by that lift, and a keyboard on its way back keeps it.
  const closeAdding = (keyboard = false) => {
    if (keyboard) return void textarea.current?.focus()
    keyboardStandIn(0)
    setAdding((a) => (!a || still() ? null : { ...a, phase: 'leaving' }))
  }
  // A tap in the box: the keyboard is on its way.
  const yieldAdding = () => {
    keyboardStandInYield()
    setAdding((a) => (!a || still() ? null : a.phase === 'leaving' ? a : { ...a, phase: keyboardShell() ? 'leaving' : 'yielding' }))
  }
  useEffect(() => {
    if (adding?.phase === 'leaving') {
      // On the keyboard's clock where the app's shell moves the window (attach-sheet.css), else the
      // sheets' own: where the keyboard lies over the page the box carries the sheet down on it.
      const shell = keyboardShell() && !keyboardOverlay() && parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--kb-duration'))
      const id = window.setTimeout(() => setAdding(null), (shell || sheetMotion().out) + 30)
      return () => window.clearTimeout(id)
    }
    if (adding?.phase !== 'yielding') return
    const root = document.documentElement
    const up = () => root.dataset['keyboard'] === 'open'
    if (up()) return void setAdding(null)
    const watch = new MutationObserver(() => { if (up()) flushSync(() => setAdding(null)) })
    watch.observe(root, { attributes: true, attributeFilter: ['data-keyboard'] })
    // No keyboard came (a hardware keyboard, a computer): the sheet goes, lowering the box.
    const id = window.setTimeout(() => setAdding((a) => (a?.phase === 'yielding' ? { ...a, phase: 'leaving' } : a)), 700)
    return () => { watch.disconnect(); window.clearTimeout(id) }
  }, [adding?.phase])
  useEffect(() => setAdding(null), [draftKey, phone])
  // Open, and not on its way out.
  const opened = Boolean(addingNow && addingNow.phase !== 'leaving' && addingNow.phase !== 'yielding')
  // One drawer, two contents: the other's button swaps them in place, as Discord's does.
  const openedAs = opened ? addingNow!.kind : null
  const toggleDrawer = (kind: 'attach' | 'emoji') => {
    if (openedAs === kind) return closeAdding(true)
    if (openedAs) return setAdding((a) => (a ? { ...a, kind } : a))
    openAdding(kind)
  }
  useBackCloses(opened, () => closeAdding())
  // A touch anywhere above the box (the chat, the header) puts the sheet away, as Discord's does;
  // the touch goes on to what it landed on.
  useEffect(() => {
    if (!opened) return
    const away = (e: PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest('.footer, .sheet-layer, .modal-layer, [role=dialog]')) closeAdding()
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])
  useLayer(Boolean(addingNow), () => closeAdding(), { late: true })
  // A photo ticked in the sheet's grid is in the draft by its id (draft.ts): the grid shows the
  // tick for as long as it is there, however it is removed, and it goes up when the message is sent.
  const picked = useMemo(() => new Set(uploads.flatMap((u) => (u.library ? [u.library.id] : []))), [uploads])
  const togglePhoto = (photo: Photo) => {
    const have = uploads.find((u) => u.library?.id === photo.id)
    if (have) removeUpload(have)
    else if (library) { glideRow.current = true; draftFiles.addLibrary(draftKey, photo, library.thumb(photo.id, THUMB)) }
  }
  // Grid holds and draft taps share the same sheet and actions. Looking never
  // selects a photo. An edit on an unselected photo adds it by library id.
  const previewFile = (source: Upload | Photo, from: DOMRect) => {
    const item = 'key' in source ? source.library : source
    const upload = 'key' in source ? source : uploads.find((u) => u.library?.id === source.id)
    const kind = item?.kind ?? (upload && fileKind(upload))
    const image = item ? library?.thumb(item.id, 512) : kind === 'image' ? upload?.preview : undefined
    const video = kind === 'video' ? (item ? library?.video?.(item.id) : upload?.preview) : undefined
    const withFile = (apply: (u: Upload) => void) => () => {
      if (upload) return apply(upload)
      if ('key' in source || !library) return
      glideRow.current = true
      draftFiles.addLibrary(draftKey, source, library.thumb(source.id, THUMB))
      const added = draftFiles.list(draftKey).find((u) => u.library?.id === source.id)
      if (added) apply(added)
    }
    setSheet({
      tablet: true,
      headless: !!(image || video) && !upload?.error,
      title: kind === 'video' ? 'Video' : kind === 'image' ? 'Photo' : source.name,
      subtitle: upload?.error ? `Upload failed: ${upload.error}` : undefined,
      preview: <FilePreview name={source.name} alt={upload?.description || source.name} image={image} video={video} from={from} />,
      groups: [
        upload?.error ? [{ label: 'Retry upload', icon: 'retry', run: () => draftFiles.retry(draftKey, upload.key) }] : [],
        [
          { label: kind === 'image' ? 'Image Description' : kind === 'video' ? 'Video Description' : 'File Description', icon: 'image', chevron: true, run: withFile((u) => setEditing(u.key)) },
          { label: 'Mark as spoiler', icon: 'eyeOff', check: true, checked: !!upload?.spoiler, run: withFile((u) => changeUpload(u, { spoiler: !u.spoiler })) },
          ...(editable(upload?.file) || (item?.kind === 'image' && library?.edit) ? [{ label: 'Edit Image', icon: 'crop' as const, chevron: true, run: withFile((u) => setEditingImage(u.key)) }] : []),
        ],
      ],
      wide: upload ? { label: 'Remove file', icon: 'trash', red: true, run: () => removeUpload(upload) }
        : { label: 'Add file', icon: 'image', green: true, run: () => { if ('id' in source) togglePhoto(source) } },
    })
  }
  const addActions: AttachAction[] = [
    { key: 'files', label: 'Files', icon: 'file', run: () => fileInput.current?.click() },
    // Words in the box: they go as a file instead (Discord's Upload message as file, a computer's too).
    ...(text.trim() ? [{ key: 'as-file', label: 'As file', icon: 'file' as const, run: () => { addFiles([new File([text], 'message.txt', { type: 'text/plain' })]); setText('') } }] : []),
    ...(canSchedule ? [{ key: 'schedule', label: 'Schedule', icon: 'clock' as const, run: () => { closeAdding(); scheduleTyped(below(attach.current!, 'start')) } }] : []),
    ...(!retained && takesVoice ? [{ key: 'voice', label: 'Voice', icon: 'mic' as const, run: () => { closeAdding(); startRecording() } }] : []),
  ]
  // `way`: how this message reaches the thread's agent (Alt+Enter queues, Ctrl+Shift+Enter forks).
  const send = async (way?: Way) => {
    const delivery = deliveryNow(way)
    // A Vocorum command typed with words after it ("/add-device iPad") runs here, never sent.
    const typed = /^\/([\w-]+)\s+([\s\S]+)$/.exec(text.trim())
    const ownTyped = typed && own.find((c) => c.name === typed[1])
    if (ownTyped) return chooseCommand(ownTyped, typed[2]!.trim())
    if (matches.length && slashQuery !== '') {
      chooseCommand(matches[pick] ?? matches[0]!)
      return
    }
    const files = uploads
    const { body, flags } = quiet(text)
    if (!body.trim() && files.length === 0) return
    if (sending.current) return
    if (files.some((u) => u.error)) return onError('An attachment failed to upload. Retry or remove it first.')
    sending.current = true
    const content = text
    try {
      // Photos ticked in the library go up now, and the message goes when they are all there; so
      // does a file waiting for the connection to come back.
      if (files.some((u) => (u.library && !u.attachment) || u.waiting)) setPosting(true)
      draftFiles.begin(draftKey)
      // Wait for uploads still in flight (a rename or spoiler toggle just before sending).
      const attachments: Attachment[] = []
      const descriptions: Record<string, string> = {}
      for (const u of files) {
        const attachment = await draftFiles.settled(u.key)
        if (!attachment) return
        attachments.push({ ...attachment, ...(u.description.trim() && { description: u.description.trim() }), ...(u.spoiler && { spoiler: true }) })
        if (u.description.trim()) descriptions[attachment.id] = u.description.trim()
      }
      const expanded = await expandEmoji(body, guildId)
      // Once: what is typed or replied to while the hub answers belongs to the next message.
      const clear = () => {
        setText((t) => (t === content ? '' : t))
        onCancelReply()
      }
      // A target takes the words and the files itself. The box clears at once, as a channel's does
      // for words alone; refused, they come back to an empty box, and the files stay in it.
      if (target) {
        if (!files.length) clear()
        try {
          await target.send(body, attachments.map((a) => a.id))
          if (files.length) clear()
          draftFiles.remove(draftKey, files.map((u) => u.key))
        } catch (e) {
          if (!files.length) setText((t) => t || content)
          onError(e instanceof Error ? e.message : String(e))
        }
        return
      }
      // Uploaded file ids belong to the same durable send as the text. Until
      // its commit succeeds the composer still owns the complete draft.
      const intent = {
        channelId, content: expanded,
        ...(attachments.length && { attachments, descriptions }),
        ...(flags && { flags }),
        ...(replyTo && { reply: { id: replyTo.id, ping: replyPing } }),
        ...(delivery && { delivery }),
      }
      const result = files.length ? await outbox.sendWithFiles(intent, files, replyTo ?? undefined) : outbox.send(intent, replyTo ?? undefined)
      if (!result.saved) return onError(result.error)
      clear()
      if (files.length) draftFiles.remove(draftKey, files.map((u) => u.key))
      void result.answer.then((posted) => { if (delivery === 'fork') followFork(channelId, posted.id) }, () => {})
    } finally {
      sending.current = false
      setPosting(false)
    }
  }
  // While they go up, Send shows how far along they are, all together.
  const going = uploads.filter((u) => u.library)
  const posted = posting && going.length ? going.reduce((sum, u) => sum + (u.attachment ? 1 : (u.progress ?? 0)), 0) / going.length : 0

  // While a finger holds a recording, what it moves follows it, as on Discord's iPhone app: Send
  // under the finger goes with it (up to the lock, left to the bin), the lock rises to meet it
  // and its arrow fades, the bin grows as the finger nears it and the timer gives way. Written on
  // those parts directly at each move (a translate, a scale or an opacity each), never through a
  // render; let go, they spring back on their own transitions (composer.css).
  const pressAt = useRef<{ x: number; y: number } | null>(null)
  const lockPart = useRef<HTMLSpanElement>(null)
  const follow = (e: React.PointerEvent<HTMLButtonElement>) => {
    const from = pressAt.current
    if (!from || !recorder.read().held) return
    const dx = Math.min(0, e.clientX - from.x), dy = Math.min(0, e.clientY - from.y)
    const bin = trash.current?.getBoundingClientRect()
    const reach = bin ? Math.max(1, from.x - (bin.left + bin.width / 2)) : 200
    const near = Math.min(1, -dx / reach), up = Math.min(1, -dy / 72)
    e.currentTarget.style.translate = `${Math.max(dx, -reach)}px ${Math.max(dy, -72)}px`
    if (lockPart.current) {
      lockPart.current.style.translate = `0 ${Math.round(-24 * up)}px`
      lockPart.current.style.setProperty('--rec-up', String(1 - up))
    }
    if (trash.current) trash.current.style.scale = String(1 + 0.35 * near)
    const label = trash.current?.parentElement?.querySelector<HTMLElement>('.recording-label')
    if (label) label.style.opacity = String(Math.max(0, 1 - 1.4 * near))
  }
  const pressMic = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault()
    if (!mayRecord() || recorder.read().phase !== 'idle') return
    pressAt.current = { x: e.clientX, y: e.clientY }
    recorder.press(e)
    if (e.pointerType !== 'mouse') haptic('medium')
  }
  // Let go (or locked, sent, dropped): the parts go back where they rest.
  // A tap as the finger comes onto the lock or the bin, and when it locks, as Discord's.
  const zoneWas = useRef(rec.zone)
  useEffect(() => {
    if (rec.held && rec.zone !== zoneWas.current && rec.zone !== 'hold') haptic(rec.zone === 'lock' ? 'medium' : 'light')
    zoneWas.current = rec.zone
  }, [rec.zone, rec.held])
  const holding = rec.held
  useLayoutEffect(() => {
    if (holding) mark('mic-hold', { shown: true })
    if (holding) return
    pressAt.current = null
    for (const el of document.querySelectorAll<HTMLElement>('.composer .mic, .composer .rec-trash, .composer .recording-label, .composer .rec-lock')) {
      el.style.translate = ''
      el.style.scale = ''
      el.style.opacity = ''
    }
  }, [holding])
  // The holding pointer's handlers, on the mic and on Send: the same element under the finger.
  const held = {
    onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => { recorder.move(e); follow(e) },
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => { e.currentTarget.style.translate = ''; recorder.lift(e) },
    onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => { e.currentTarget.style.translate = ''; recorder.drop(e) },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    // A held key presses the button again and again: once is enough.
    onKeyDown: (e: React.KeyboardEvent) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault() },
  }
  const discardVoice = (at: SheetAt) =>
    setSheet({
      at,
      title: 'Discard this recording?',
      confirm: true,
      groups: [[{ label: 'Discard', icon: 'trash', red: true, run: () => retained && void dropVoice(retained.key).catch(() => onError('Could not discard the draft.')) }]],
    })
  const heard = !recording ? said : rec.phase === 'starting' ? 'Opening the microphone.' : rec.phase === 'locked' ? 'Recording a voice message. Enter sends it, Escape discards it.' : rec.zone === 'lock' ? 'Over the lock. Release to keep recording.' : rec.zone === 'trash' ? 'Over the bin. Release to discard.' : 'Recording a voice message. Release to send it.'

  return (
    <>
      {/* A phone, and a touch tablet as Discord's iPad: thumbnails above the box, a tap opens the file's sheet. */}
      {!desktop && thumbs.length > 0 && (
        // A sideways drag here is the row's own, never the way back to the list.
        <ul ref={rowEnd} className="upload-row" aria-label="Attachments" data-swipe="off">
          {thumbs.map(({ u, leaving }) => (
            <UploadThumb key={u.key} upload={u} leaving={leaving} onOpen={(from) => previewFile(u, from)} onRetry={() => draftFiles.retry(draftKey, u.key)} onRemove={() => removeUpload(u)} />
          ))}
        </ul>
      )}
      {uploads.some((u) => u.unsaved) && (
        <ul className="upload-reasons" role="status" aria-label="Unsaved attachments">
          {uploads.filter((u) => u.unsaved).map((u) => <li key={u.key}><Icon name="warn" size={14} /><span><strong>{u.name}</strong>: Not yet saved. Keep this window open.</span></li>)}
        </ul>
      )}
      {/* Why each failed file failed, in the hub's words: a finger has no hover to read it from. */}
      {!desktop && uploads.some((u) => u.error) && (
        <ul ref={reasonsEnd} className="upload-reasons" role="alert" aria-label="Uploads that failed">
          {uploads.filter((u) => u.error).map((u) => (
            <li key={u.key}>
              <Icon name="warn" size={14} />
              <span>
                <strong>{u.name}</strong>: {u.error}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-box">
        {retained && (
          <div className="footer-line" role="group" aria-label="Voice recording">
            <span>{voiceBusy ? 'Sending voice note…' : 'Unsent voice note'}</span>
            {!voiceBusy && (
              <>
                {retained.reason && <span>{retained.reason}</span>}
                {/* A note the microphone cut short was never sent: it takes the reply as it stands now, and keeps its way. */}
                <button className="button" onClick={() => deliverVoice(retained.reason ? { key: retained.key, blob: retained.blob, name: retained.name, nonce: retained.nonce, reply: replyTo?.id, ping: replyPing, ...(retained.delivery && { delivery: retained.delivery }) } : retained)}>Retry</button>
                {saveUrl && <a className="button" href={saveUrl} download={retained.name}>Save audio</a>}
                <button className="button soft-danger" onClick={(e) => discardVoice(below(e.currentTarget, 'start'))}>Discard</button>
              </>
            )}
          </div>
        )}
        {replyTo && (
          <div className="footer-line">
            <span>
              Replying to <strong>{shownAuthor(hub, channelId, replyTo.author)}</strong>
            </span>
            {replyTo.author.id !== hub?.me.id && (
              <button className={`reply-ping${replyPing ? ' on' : ''}`} aria-pressed={replyPing} onClick={() => onReplyPing(!replyPing)} title={replyPing ? 'Click to disable pinging the original author.' : 'Click to enable pinging the original author.'}>
                @ {replyPing ? 'ON' : 'OFF'}
              </button>
            )}
            <button className="icon-button" onClick={onCancelReply} aria-label="Cancel reply">
              <Icon name="close" size={16} />
            </button>
          </div>
        )}
        {guard && <SecretGuard key={guard.text} text={guard.text} spans={guard.spans} channelId={channelId} onSend={guard.resend} onCancel={() => setGuard(null)} />}
        {command && <SlashForm command={command} channelId={channelId} channels={channels} onCancel={() => setCommand(null)} onResult={onResult} />}
        {card && <CommandCard command={card} channelId={channelId} args={cardArgs} onClose={closeCard} />}
        {matches.length > 0 && (
          // Discord's list: a heading, then a row a command: the app's picture, the name over its
          // description, and the app's name at the end.
          <div className="palette commands" role="listbox" aria-label="Commands" ref={commandList}>
            {/* One heading level: with both groups listed, each group's name is its heading and its
                rows drop the app's name; with one, the list's heading and each row's app as before. */}
            {!grouped && <div className="commands-head" role="presentation">{slashQuery ? `Commands matching /${slashQuery}` : 'Commands'}</div>}
            {matches.map((c, index) => {
              const ours = isVocorum(c)
              // A group's name over its first row, when both groups have rows.
              const group = grouped && (index === 0 || appOf(c) !== appOf(matches[index - 1]!))
              return (
                <Fragment key={c.id}>
                  {group && <div className="commands-head commands-group" role="presentation">{appOf(c)}</div>}
                  <button role="option" aria-selected={index === pick} className={`slash-item command${index === pick ? ' on' : ''}${ours ? ' vocorum' : ''}`} onMouseEnter={() => setPick(index)} onMouseDown={(e) => e.preventDefault()} onClick={() => chooseCommand(c)}>
                    {ours ? <span className="command-glyph" aria-hidden="true"><Icon name={c.icon} size={18} /></span> : app && <Avatar id={app.id} name={app.name} size="panel" version={app.avatar} machine={app.machine} />}
                    <span className="command-text">
                      <span className="slash-name">/{c.name}</span>
                      {c.description && <span className="command-description">{c.description}</span>}
                    </span>
                    {!grouped && (ours ? <span className="command-app">{appOf(c)}</span> : app && <span className="command-app">{app.name}</span>)}
                  </button>
                </Fragment>
              )
            })}
          </div>
        )}
        {suggestions.length > 0 && (
          <div className="palette suggest" role="listbox" aria-label={token?.trigger === '@' ? 'Members' : token?.trigger === '#' ? 'Channels' : 'Emoji'}>
            {suggestions.map((s, index) => (
              <button key={s.key} role="option" aria-selected={index === suggestPick} className={`slash-item${index === suggestPick ? ' on' : ''}`} onMouseEnter={() => setSuggestPick(index)} onMouseDown={(e) => e.preventDefault()} onClick={() => chooseSuggestion(s)}>
                {s.glyph && <span className={`suggest-glyph${token?.trigger === ':' ? ' emoji' : ''}`}>{token?.trigger === ':' ? emojify(String(s.glyph)) : s.glyph}</span>}
                <span className="slash-name">{s.label}</span>
                {s.hint && <span className="muted">{s.hint}</span>}
              </button>
            ))}
          </div>
        )}
        {bar &&
          createPortal(
            <div className="format-bar" role="toolbar" aria-label="Formatting" style={{ left: bar.x, top: bar.y }} onMouseDown={(e) => e.preventDefault()}>
              {FORMATS.map((f, i) => (
                <button key={f.key} className={`format-button${i === 4 ? ' gap' : ''}`} aria-label={f.label} title={f.label} onClick={() => format(f)}>
                  {f.glyph}
                </button>
              ))}
            </div>,
            document.body,
          )}
        {emojiAt && (
          <EmojiPicker
            anchor={emojiAt}
            guildId={guildId}
            onPick={(emoji) => {
              rememberEmoji(emoji)
              // A server emoji reads as :name: while typing; sending turns it back into the emoji.
              replaceRange(caret.start, caret.end, customName(emoji) ? `:${customName(emoji)}:` : emoji)
              setEmojiAt(null)
            }}
            onClose={() => setEmojiAt(null)}
          />
        )}
        {desktop && uploads.length > 0 && (
          <ul className="upload-tiles" aria-label="Attachments">
            {uploads.map((u) => (
              <UploadTile
                key={u.key}
                upload={u}
                onSpoiler={() => changeUpload(u, { spoiler: !u.spoiler })}
                onEdit={() => setEditing(u.key)}
                onRemove={() => removeUpload(u)}
                onRetry={() => draftFiles.retry(draftKey, u.key)}
              />
            ))}
          </ul>
        )}
        {(() => {
          const u = uploads.find((x) => x.key === editing)
          return (
            u && (
              <UploadEditor
                upload={u}
                // A phone opens it from Image Description in the file's sheet.
                focus={phone ? 'description' : undefined}
                onEditImage={!phone && editable(u.file) ? () => setEditingImage(u.key) : undefined}
                onClose={() => setEditing(null)}
                onSave={(name, description) => {
                  changeUpload(u, { name, description })
                  setEditing(null)
                  if (!opened) textarea.current?.focus()
                }}
              />
            )
          )
        })()}
        {(() => {
          const u = uploads.find((x) => x.key === editingImage)
          const load = !u?.file && u?.library && library?.edit ? () => library.edit!(u.library!.id, u.name) : undefined
          return u && (u.file || load) && (
            <ImageEditor
              file={u.file}
              load={load}
              onClose={() => setEditingImage(null)}
              onDone={(file) => {
                draftFiles.replaceFile(draftKey, u.key, file)
                setEditingImage(null)
              }}
            />
          )
        })()}
        {dropping && <DropNotice to={/^Message (.+)$/.exec(placeholder)?.[1] ?? null} />}
        {!command && (
          <div
            className={`composer${dragging ? ' dropping' : ''}`}
            onDragOver={(e) => {
              if (![...e.dataTransfer.types].includes('Files')) return
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
            onDrop={(e) => {
              if (!e.dataTransfer.files.length) return
              e.preventDefault()
              setDragging(false)
              addFiles(e.dataTransfer.files)
            }}
          >
            {recording ? (
              <button ref={trash} className={`icon-button rec-trash${rec.zone === 'trash' ? ' over' : ''}`} onClick={() => recorder.cancel()} aria-label="Discard voice message" title="Discard (Esc)">
                <TrashGlyph />
              </button>
            ) : (
              !desktop ? (
                // The box keeps the keyboard until the sheet takes its place in the same frame.
                <button ref={attach} onPointerDown={(e) => e.preventDefault()} className={`icon-button attach${openedAs === 'attach' ? ' on' : ''}`} onClick={() => toggleDrawer('attach')} aria-label="Add to message" aria-controls={openedAs === 'attach' ? attachId : undefined} aria-expanded={openedAs === 'attach'}>
                  <Icon name="attach" size={20} />
                </button>
              ) : (
                <button ref={attach} className="icon-button attach" onClick={() => (plusMenu ? setPlusMenu(null) : openPlusMenu())} aria-label="Add to message" aria-haspopup="menu" aria-expanded={Boolean(plusMenu)}>
                  <Icon name="attach" size={20} />
                </button>
              )
            )}
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => {
                if (e.target.files) addFiles(e.target.files)
                e.target.value = ''
              }} />
            {recording ? (
              <div className="recording-label" aria-busy={rec.phase === 'starting'}>
                <span className="rec-dot" style={rec.phase === 'starting' ? { visibility: 'hidden' } : undefined} />
                <span className="num">{clockSecs(rec.seconds)}</span>
                <Wave analyser={rec.analyser} />
              </div>
            ) : (
              <textarea
                ref={textarea}
                rows={1}
                value={text}
                placeholder={modeWords ? placeholder.replace(/^Message/, modeWords) : placeholder}
                aria-label={modeWords ? placeholder.replace(/^Message/, modeWords) : placeholder}
                onChange={(e) => {
                  setText(e.target.value)
                  if (e.target.value) forkTyped(channelId)
                  setCaret({ start: e.target.selectionStart, end: e.target.selectionEnd })
                  setDismissed(null)
                }}
                onSelect={trackCaret}
                onBlur={() => setBar(null)}
                onFocus={() => {
                  trackCaret()
                  // The keyboard takes the sheet's place back.
                  yieldAdding()
                }}
                onPaste={(e) => {
                  if (e.clipboardData.files.length) {
                    e.preventDefault()
                    addFiles(e.clipboardData.files)
                  }
                }}
                onKeyDown={(e) => {
                  if (suggestions.length) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault()
                      setSuggestPick((p) => (p + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length)
                      return
                    }
                    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                      e.preventDefault()
                      chooseSuggestion(suggestions[suggestPick] ?? suggestions[0]!)
                      return
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setDismissed(token!.start)
                      return
                    }
                  }
                  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
                    const f = FORMATS.find((x) => x.key === e.key.toLowerCase() && 'biu'.includes(x.key))
                    if (f) {
                      e.preventDefault()
                      format(f)
                      return
                    }
                  }
                  if (matches.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                    e.preventDefault()
                    setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
                    return
                  }
                  if (matches.length && e.key === 'Escape') {
                    e.preventDefault()
                    setSlashClosed(text)
                    return
                  }
                  if (matches.length && !e.nativeEvent.isComposing && !e.shiftKey && (e.key === 'Tab' || e.key === 'Enter')) {
                    e.preventDefault()
                    if (!e.repeat) chooseCommand(matches[pick] ?? matches[0]!)
                    return
                  }
                  // Up in an empty box edits your last message, like Discord.
                  if (e.key === 'ArrowUp' && !text && !uploads.length && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
                    e.preventDefault()
                    window.dispatchEvent(new CustomEvent('vocorum:edit-last', { detail: channelId }))
                    return
                  }
                  // A touch screen's on-screen Return is a new line; a hardware keyboard's Enter (an
                  // iPad's Smart Keyboard) sends, as on Discord and a desktop.
                  const touch = window.matchMedia('(pointer: coarse)').matches && softKeyboardUp()
                  // Ctrl+Shift+Enter (Cmd on a Mac) in a thread that takes it: this one goes to a fork.
                  // Shift+Enter alone stays a new line.
                  const fork = choice && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey
                  if (e.key === 'Enter' && (!e.shiftKey || fork) && !touch && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    // Alt+Enter while the agent works: this one waits for the run to end.
                    void send(fork ? 'fork' : e.altKey && busy ? 'queue' : (modeNow ?? undefined))
                  }
                  if (e.key === 'Escape' && replyTo) onCancelReply()
                }}
              />
            )}
            {!recording && (
              phone && touchPhone ? (
              // A phone: Discord's iPhone box, the picker in the keyboard's place; while it is open
              // the button is the keyboard's, and brings the keyboard back in its place.
              <button ref={emojiButton} className="icon-button emoji-button" onPointerDown={(e) => e.preventDefault()} onClick={() => toggleDrawer('emoji')} aria-label={openedAs === 'emoji' ? 'Keyboard' : 'Emoji'} aria-controls={openedAs === 'emoji' ? attachId : undefined} aria-expanded={openedAs === 'emoji'}>
                <Icon name={openedAs === 'emoji' ? 'keyboard' : 'smile'} />
              </button>
              ) :
              <button ref={emojiButton} className="icon-button emoji-button" aria-label="Emoji" title="Emoji" onMouseDown={(e) => e.preventDefault()} onClick={() => {
                  if (emojiAt) return setEmojiAt(null)
                  // Above the whole box, 8px clear of it, right edge on the button (Discord's spot).
                  const b = emojiButton.current!.getBoundingClientRect()
                  const box = (emojiButton.current!.closest('.footer') ?? emojiButton.current!.closest('.composer'))?.getBoundingClientRect() ?? b
                  setEmojiAt(new DOMRect(b.x, box.top, b.width, b.bottom - box.top))
                }}>
                <Icon name="smile" />
              </button>
            )}
            {desk && choice && <InlineWays busy={busy} ready={ready || (recording && !rec.held)} mode={modeNow} choose={chooseWay} send={sendAs} />}
            {recording && desk && choice ? null : recording ? (
              // The same element as the mic under the finger, so the press carries on.
              // Locked, where the thread takes them: a hold offers the ways, as for text. A hold let go
              // anywhere but a way sends nothing, and the recording goes on.
              <button className={`icon-button mic send${rec.zone === 'lock' ? ' plain' : ''}`} {...held} onPointerDown={(e) => {
                recorder.press(e)
                if (rec.phase === 'locked') sendHold.props?.onPointerDown(e)
              }} onContextMenu={sendHold.props?.onContextMenu} onClick={(e) => (sendHold.swallow() ? recorder.heldSend() : recorder.click(e.detail))} data-holding={sendHold.open || undefined} aria-label="Send voice message" title={rec.phase === 'locked' && sendHold.props ? 'Send (hold for more ways)' : 'Send (Enter)'}>
                <SendGlyph />
              </button>
            ) : desk && choice && (text.trim() || uploads.length) ? null : !desktop && (text.trim() || uploads.length) ? (
              // A phone's and an iPad's Send square, as Discord's apps. A desktop (viewport.ts) has none,
              // as Discord's: Enter sends, and what to send later is in the + menu.
              posting ? (
                <button className="icon-button send posting" aria-busy aria-label={`Sending, ${Math.round(posted * 100)}%`} aria-disabled>
                  <svg className="send-ring" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(posted * 100)}>
                    <circle cx="12" cy="12" r="9" opacity="0.3" />
                    <circle cx="12" cy="12" r="9" pathLength="1" strokeDasharray={`${Math.max(0.02, posted)} 1`} strokeLinecap="round" transform="rotate(-90 12 12)" />
                  </svg>
                </button>
              ) : (
              <button className="icon-button send" {...(sendHold.props ?? { ...sendPress, onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
                // Send keeps the box's caret and its keyboard up, as on Discord: a touch does not take the focus.
                if (e.pointerType !== 'mouse' && document.activeElement === textarea.current) e.preventDefault()
                sendPress.onPointerDown(e)
              } })} onClick={() => sendHold.swallow() || void send()} data-holding={sendHold.open || undefined} aria-label="Send" title={sendHold.props ? 'Send (hold for more ways)' : canSchedule ? 'Send (right-click to schedule)' : 'Send'}>
                <SendGlyph />
                {sendHold.props && <HoldHint on />}
              </button>
              )
            ) : !takesVoice ? (
              // No voice notes here: a phone keeps its Send square, waiting for words.
              desktop ? null : <button className="icon-button send" disabled aria-label="Send"><SendGlyph /></button>
            ) : (
              <button className="icon-button mic" {...held} onPointerDown={pressMic} onClick={(e) => e.detail === 0 && startRecording()} aria-label="Record a voice message" title="Voice message: hold to record, or click">
                <Icon name="mic" />
              </button>
            )}
            {rec.held && (
              <>
                <span className="rec-tip">{rec.zone === 'lock' ? 'Release to Lock' : rec.zone === 'trash' ? 'Release to Discard' : rec.phase === 'starting' ? 'Opening microphone…' : 'Release to Send'}</span>
                <span ref={lockPart} className={`rec-lock${rec.zone === 'lock' ? ' on' : ''}`} aria-hidden>
                  {/* The open pill and the shut square are both there; the zone crossfades them. */}
                  <span className="rec-pill">
                    <Padlock open />
                    <svg className="rec-up" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m7.5 14 4.5-4.5 4.5 4.5" />
                    </svg>
                  </span>
                  <span className="rec-shut">
                    <Padlock open={false} />
                  </span>
                </span>
              </>
            )}
            {!recording && tip && <span className="rec-tip">{tip}</span>}
            {sendHold.props && ((ready && !recording) || rec.phase === 'locked') && (
              <>
                <SpokenWays busy={busy} send={sendAs} />
              </>
            )}
            {sendHold.menu}
          </div>
        )}
        {/* Always on the page, so a change of text is announced. The hints above are for the eye. */}
        <span className="rec-live" role="status">{heard}</span>
      </div>
      {addingNow && <AttachSheet onPreview={previewFile} id={attachId} library={addingNow.kind === 'emoji' ? null : library} height={addingNow.height} phase={addingNow.phase} keyboard={Math.round(keyboardHeight() || 336)} actions={addActions} picked={picked} onToggle={togglePhoto} onPicked={(chosen) => { glideRow.current = true; if (library) draftFiles.addLibraries(draftKey, chosen.map((item) => ({ item, preview: library.thumb(item.id, THUMB) }))) }} onFiles={addFiles} onClose={() => closeAdding()} content={addingNow.kind === 'emoji' ? <EmojiDrawer guildId={guildId} onDelete={() => {
        // The key before the caret (a selection: the selection), a whole emoji at a time.
        const { start, end } = caret
        if (start !== end) return replaceRange(start, end, '')
        if (!start) return
        const before = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.slice(0, start))].at(-1)?.segment ?? ''
        replaceRange(start - before.length, start, '')
      }} onPick={(emoji) => {
        rememberEmoji(emoji)
        // As the picker over the box does: where the caret was, a server emoji as :name: while typing.
        replaceRange(caret.start, caret.end, customName(emoji) ? `:${customName(emoji)}:` : emoji)
      }} /> : undefined} />}
      {plusMenu && <Sheet spec={plusMenu} onClose={() => setPlusMenu(null)} />}
      {sheet && (sheet.preview
        ? createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)
        : <Sheet spec={sheet} onClose={() => setSheet(null)} />)}
    </>
  )
}
