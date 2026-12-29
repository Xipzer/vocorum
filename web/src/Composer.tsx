// Message composer: text, slash commands with autocomplete, file attachments,
// hold-to-record voice notes and replies. Discord's typing aids too: @, # and :
// suggestions, a formatting bar over a selection, Ctrl/Cmd+B/I/U, an emoji button,
// dropped files and a character count near the limit.

import { currentInput, draftOf, inputGeneration, inputHub } from './input-owner.ts'
import { beforeInvite, hasInvite, inviteOption, invitePrefix, inviteReplacement, type DraftRange } from './invite-input.ts'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type CSSProperties } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { hold } from './busy.ts'
import { Dialog } from './Dialog.tsx'
import { recentEmoji, rememberEmoji, savedTone, withTone } from './emoji-own.ts'
import { AttachSheet, EmojiDrawer, EmojiPicker, ImageEditor } from './parts.ts'
import { closedEmoji, suggestEmoji, type Standard } from './emoji-suggest.ts'
import { toldSession } from './kept-fleet.ts'
import { agentIn, authorName, byId, isDm, machineOf, shownAuthor, snowflakeGt, store, useStore } from './store.ts'
import { messageAuthorColor, peopleIn, rolesIn } from './scope.ts'
import { can, P } from './perms.ts'
import { friendIn } from './friends/connect.ts'
import { MOST_FILE, TOO_LARGE_FOR_FRIEND } from '../../src/connect-words.ts'
import { DropNotice, filesIn, useFileDrop } from './drop-files.tsx'
import { matchCommands } from './command-match.ts'
import { heldKey, readable, recordVoice, STORED, targetDraft, voiceFile, voiceKey as voiceKeyOf, voiceOwner, wholeTake, type TargetDraft, type VoiceDraft } from './voiceDraft.ts'
import { confirmedSend, setTargetSending, targetSending, useTargetSending, type SendTarget } from './target-send.ts'
import { reasonFor } from './ErrorNote.tsx'
import { ErrorRow } from './ErrorRow.tsx'
import { analyse, deliverVoice as sendVoice, discardVoice as dropVoice, keepVoice, noteTaken, offerBack, onVoiceOutcome, retireSending, sameFile, showSending, useVoiceNote } from './voice-outbox.ts'
import { keepCommand, keptCommand } from './command-draft.ts'
import { fromSlash, hasName, plainText } from './command-text.ts'
import { fadeEnds, wheelAlong } from './row-ends.ts'
import { clearLeftDraft, clearScheduledDraft, fileKind, onOtherDraft, readDraft, savedScheduleDraft, uploading, uploadName, useDraftFiles, writeDraft, type DraftFile } from './draft.ts'
import { keptAt } from './kept.ts'
import { useRecorder, type RecorderView } from './recorder.ts'
import { handleOf, motion, plain, timeZone } from './text.ts'
import { score } from './visits.ts'
import { earlierTitles } from './thread-names.ts'
import { motionAt, popSheetMotion, reducedMotion, sheetMotion } from './motion.ts'
import { editable } from './image-editable.ts'
import type { Drawn } from './ImageEditor.tsx'
import { pictureFile } from './image-menu.tsx'
import { NewThreadModel } from './NewThreadModel.tsx'
import { choiceFor, giveBack, namesAgent, setChoice, startsOnPicked, startsThreads, startWith, takesModel, type NewThreadChoice } from './new-thread-model.ts'
import { Avatar } from './Avatar.tsx'
import { placeInFoot } from './foot-grows.ts'
import { fitX } from './place.ts'
import { below, sessionActions, Sheet, useBackCloses, useLayerPress, usePress, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { cronLabel, remindSaid, timesSheet } from './remind.ts'
import { replyIn, setReply } from './reply.ts'
import { agentSoon, ApiError, api, reportWriting, stopWriting, type Attachment, type Command, type InteractionResult, type Message } from './api.ts'
import { Icon } from './icons.tsx'
import { Lightbox, type ToDraw } from './Media.tsx'
import { exportOwn } from './media-export.tsx'
import { SendMark } from './SendMark.tsx'
import { customName, customTag, emojify, emojiNow, expandEmoji, serverEmoji } from './emoji.tsx'
import type { CustomEmojiInfo } from './api.ts'
import { FORK, SEND_AGAIN, useDeliveryOffered, useSendChoice, type SendAgain, type Way } from './SendWay.tsx'
import { DESK, HoldTip, InlineWays, pickedWay, pickWay, SpokenWays, useHoldWays, wayOf } from './SendChoices.tsx'
import { followFork, forkTyped } from './queue.ts'
import * as outbox from './outbox.ts'
import { draftFiles, sendFiles, sendNote as sendSpoken, showNote } from './uploads.ts'
import { sizeSeen } from './sent-files.ts'
import { pressSend } from './join.ts'
import { matchesSchedule, scheduledFiles, type ScheduleRequest } from './schedule-receipt.ts'
import { keyOf, modOf } from './shortcut-keys.ts'
import { neverSent } from './writes.ts'
import { deliveryFields, joiningOffered, speaksWithFiles, threadTakesAdd, threadTakesDelivery, threadTakesMarks, type Delivery, type Going } from './busy-contract.ts'
import { keepCaret, PHONE, useDesktop, useMediaQuery } from './viewport.ts'
import { useHubRestarting } from './hub-away.ts'
import type { AttachAction } from './AttachSheet.tsx'
import { warmPhotos } from './warm-photos.ts'
import { photoLibrary, THUMB, type Photo, type PhotoLibrary } from './photos.ts'
import { KEYBOARD_EVENT, keyboardLift, keyboardOverlay, keyboardShell, keyboardStandIn, keyboardStandInYield, keyboardTakes, keyboardUp, likelyKeyboard, settleKeyboard, softwareReturn } from './keyboard.ts'
import { useLayer } from './layers.ts'
import { boxWords, sentWords, tidyNames } from './box-names.ts'
import { pastedWords } from './clipboard.tsx'
import { caretPoint, editBox, insertedInput, keepSelection, lentBox, takesCommands } from './message-box.ts'
import { levelByte, liveHeight } from './waveform.ts'
import { CommandCard, inviteCommand, isVocorum, vocorumCommandsFor, type VocorumCommand } from './vocorum-commands.tsx'
import { CommandPicker, noteUsed, pickerRows, revealChoice, typedCommands, useSlashCommand, type Listed } from './SlashCommand.tsx'
import { heldSpans, SecretGuard, type SecretSpan } from './SecretGuard.tsx'
import { secretSpans } from '../../src/secret-patterns.ts'
import { textHeight } from './text-height.ts'
import { haptic } from './haptics.ts'
import { useFittedLine } from './fit-line.ts'
import { listen, mark } from './perf.ts'
import { letGo } from './let-go.ts'
import { liveRows } from './live-rows.ts'
import { emojiData } from './emoji-data.ts'
import { WaitLine } from './WaitRing.tsx'
import { Tip } from './tips.tsx'
import { fits } from './window-fits.ts'
import { media } from './breakpoints.ts'
import { directionOf, inSentence, sideBySide } from './direction.ts'
import { useWordFirst } from './word-first.ts'
import { cutTo } from '../../src/signs.ts'
import { TYPED_NAME } from '../../src/letters.ts'
import { look } from '../../src/finder.ts'
import { AS_TYPED } from './keyboard-asks.ts'

const NO_FILES = 'You can’t attach files here'

// How far above where it pressed a holding finger is off Send's square (half its 36pt): rising to the lock.
const RISE_PX = 18
// How far the lock itself goes up with that finger.
const LOCK_RISE = 24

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
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!at) return
    setNow(performance.now())
    const tick = window.setInterval(() => setNow(performance.now()), 1000)
    return () => window.clearInterval(tick)
  }, [at])
  if (!at) return null
  const s = Math.ceil((at - now) / 1000)
  return (
    <span className="upload-retry-in num" role="timer" aria-live="off">
      {s > 0 ? (short ? `${s}s` : `Trying again in ${s}s`) : <WaitLine>{!short && 'Trying again'}</WaitLine>}
    </span>
  )
}

// The library says itself how big its items are; its thumbnail may be a square of them.
const pictureSize = (upload: Upload, el: HTMLImageElement | HTMLVideoElement) => {
  if (!upload.library) sizeSeen(upload.key, el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth, el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight)
}

// The image stays in the draft. Open its original object URL, not a copy
// scaled to the tile, and keep the preview separate from the file actions.
function ReviewImage({ url, name, alt }: { url: string; name: string; alt?: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="draft-enlarge" aria-label={`Preview ${name}`} aria-haspopup="dialog" title="Enlarge image" onClick={() => setOpen(true)}>
      <Icon name="expand" size={20} />
    </button>
    {open && <Lightbox items={[{ url, name, alt }]} start={0} onClose={() => setOpen(false)} />}
  </>
}

// While he speaks over his files (R249) each carries its number, and a tap on it marks that moment of the recording.
type Marking = { n: number; lit: boolean; at: () => number | undefined; mark: (at: number) => void }
// The moment is the finger's coming down, counted once it has gone up in place: a drag scrolls the row. An iPhone gives no
// click for a second finger, and the first may be holding the recording.
function useMarking(marking: Marking | undefined) {
  const down = useRef<{ id: number; x: number; y: number; at?: number } | null>(null)
  if (!marking) return undefined
  return {
    onPointerDown: (e: React.PointerEvent) => { if (e.button === 0) down.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: marking.at() } },
    onPointerUp: (e: React.PointerEvent) => {
      const d = down.current
      if (d?.id !== e.pointerId) return
      down.current = null
      if (d.at !== undefined && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 10) marking.mark(d.at)
    },
    onPointerCancel: () => { down.current = null },
    onMouseDown: keepCaret,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onClick: (e: React.MouseEvent) => { const at = marking.at(); if (!e.detail && at !== undefined) marking.mark(at) },
  }
}

function UploadTile({ upload, marking, onSpoiler, onEdit, onRemove, onRetry }: { upload: Upload; marking?: Marking; onSpoiler: () => void; onEdit: () => void; onRemove: () => void; onRetry: () => void }) {
  const press = useMarking(marking)
  const busy = uploading(upload)
  const up = useJustUp(busy, Boolean(upload.attachment))
  const restarting = useHubRestarting()
  // A library item's picture is the library's thumbnail, a still for a video too.
  const kind = upload.library ? 'image' : fileKind(upload), pictured = Boolean(upload.preview) && (kind === 'image' || kind === 'video')
  const ring = (busy || up) && <UploadProgress upload={upload} up={!busy} />
  return (
    <li className={`upload-tile${upload.spoiler ? ' spoilered' : ''}${upload.error ? ' failed' : ''}${upload.waiting ? ' waiting' : ''}${busy ? ' busy' : ''}${marking?.lit ? ' lit' : ''}`} aria-label={uploadName(upload)}>
      <div className="upload-preview">
        {upload.waiting ? (
          // Not failed: the hub could not be reached, and it goes up by itself when it can.
          <div className="upload-waiting" role="status">
            <Icon name="clock" size={24} />
            <span>{restarting ? 'The hub is restarting' : 'Waiting for connection'}</span>
            <RetryIn at={upload.retryAt} />
            <button className="button" onClick={onRetry}>
              Retry
            </button>
          </div>
        ) : upload.error ? (
          <div className="upload-error" role="alert">
            <Icon name="error" size={24} />
            {/* Why is under it, cut at three lines: whole on hover and for screen readers. */}
            <span title={upload.error} aria-label={`Upload failed: ${upload.error}`}>
              Upload failed
            </span>
            <small className="upload-reason" aria-hidden>
              {upload.error}
            </small>
            {!upload.final && (
              <button className="button" onClick={onRetry}>
                Retry
              </button>
            )}
          </div>
        ) : upload.preview && kind === 'image' ? (
          <img src={upload.preview} alt={upload.description || upload.name} draggable={false} onLoad={(e) => pictureSize(upload, e.currentTarget)} />
        ) : upload.preview && kind === 'video' ? (
          <video src={upload.preview} muted preload="metadata" onLoadedMetadata={(e) => pictureSize(upload, e.currentTarget)} />
        ) : (
          <div className="upload-file">
            <span className={`upload-sign${busy || up ? ' going' : ''}`}><Icon name="file" size={40} />{ring}</span>
            {extension(upload.name) && <span className="num">{extension(upload.name)}</span>}
          </div>
        )}
        {upload.spoiler && !upload.error && <span className="spoiler-pill">Spoiler</span>}
        {upload.preview && kind === 'image' && !upload.waiting && !upload.error && <ReviewImage url={upload.preview} name={upload.name} alt={upload.description} />}
        {(upload.waiting || upload.error || pictured) && ring}
      </div>
      <span className="upload-tile-name" dir="auto" title={upload.name}>
        {upload.name}
      </span>
      {marking ? <button className="upload-mark" aria-label={`Point at ${marking.n}, ${upload.name}`} aria-pressed={marking.lit} {...press}><span className="upload-number num">{marking.n}</span></button> : (
        <div className="upload-actions" data-row-action="" role="toolbar" aria-label="Attachment actions">
          <button className="icon-button" aria-pressed={upload.spoiler} aria-label={upload.spoiler ? 'Remove Spoiler' : 'Spoiler Attachment'} title={upload.spoiler ? 'Remove Spoiler' : 'Spoiler Attachment'} onClick={onSpoiler}>
            <Icon name={upload.spoiler ? 'eyeOff' : 'eye'} />
          </button>
          <button className="icon-button" aria-label="Modify Attachment" title="Modify Attachment" onClick={onEdit}>
            <Icon name="pencil" />
          </button>
          <button className="icon-button danger" aria-label="Remove Attachment" title="Remove Attachment" onClick={onRemove}>
            <Icon name="trash" />
          </button>
        </div>
      )}
    </li>
  )
}

function UploadProgress({ upload, up }: { upload: Upload; up: boolean }) {
  const value = upload.progress === undefined ? undefined : Math.round(upload.progress * 100)
  return (
    <span className={`upload-progress${value === undefined ? '' : ' known'}${up ? ' up' : ''}`} aria-hidden={up || undefined} role="progressbar" aria-label="Uploading" aria-valuenow={up ? 100 : value}>
      <SendMark size={22} progress={upload.progress} done={up} />
    </span>
  )
}
// Only a hub attachment completes an upload. A cancelled library transfer
// also stops being busy, but is still a draft waiting for its next Send.
const UP_MS = 550
function useJustUp(busy: boolean, complete: boolean) {
  const [was, setWas] = useState(busy)
  const [up, setUp] = useState(false)
  if (was !== busy) {
    setWas(busy)
    setUp(!busy && complete && !reducedMotion())
  }
  useEffect(() => {
    if (!up) return
    const id = window.setTimeout(() => setUp(false), UP_MS)
    return () => window.clearTimeout(id)
  }, [up])
  return up && complete
}

// The thumbnails in the row, and for a moment those just removed, so they can shrink away.
const thumbOut = () => motionAt(document.documentElement, '--move', '--ease-out')
const NO_UPLOADS: Upload[] = []
const NONE_TAKEN: ReadonlySet<string> = new Set()
// The second tap of a quick double one is the same mark.
const SAME_MARK = 0.4
function useLeaving(uploads: Upload[], revoked: ReadonlySet<string>) {
  const [gone, setGone] = useState<Array<{ u: Upload; at: number }>>([])
  // Worked out while rendering, so a thumbnail on its way out is never taken off the page and
  // put back: its picture stays the one already drawn (a removed file's preview is let go).
  const [last, setLast] = useState(uploads)
  if (last !== uploads) {
    setLast(uploads)
    const now = new Set(uploads.map((u) => u.key))
    const left = last.flatMap((u, at) => (now.has(u.key) || revoked.has(u.key) ? [] : [{ u, at }]))
    if (left.length && !reducedMotion()) setGone((g) => [...g.filter((x) => !now.has(x.u.key)), ...left])
  }
  useEffect(() => {
    if (!gone.length) return
    const id = window.setTimeout(() => setGone((g) => g.filter((x) => !gone.includes(x))), thumbOut().ms)
    return () => window.clearTimeout(id)
  }, [gone])
  const shown: Array<{ u: Upload; leaving: boolean }> = uploads.map((u) => ({ u, leaving: false }))
  for (const { u, at } of gone) if (!uploads.some((x) => x.key === u.key)) shown.splice(Math.min(at, shown.length), 0, { u, leaving: true })
  return shown
}

// Phones: Discord's thumbnail above the box. A tap opens the file's options; the round mark removes it.
// One that failed to upload is marked, and a tap tries again; why it failed is written under the row.
function UploadThumb({ upload, leaving, marking, onOpen, onRetry, onRemove }: { upload: Upload; leaving?: boolean; marking?: Marking; onOpen: (from: DOMRect) => void; onRetry: () => void; onRemove: () => void }) {
  const busy = uploading(upload)
  const up = useJustUp(busy, Boolean(upload.attachment))
  const restarting = useHubRestarting()
  const again = upload.waiting || (upload.error && !upload.final)
  const kind = fileKind(upload)
  const picture = !upload.final && upload.preview
  const seen = picture && (kind === 'image' || kind === 'video')
  // A library item's picture is the library's thumbnail, a still for a video too.
  const still = picture && (kind === 'image' || upload.library)
  const press = useMarking(marking)
  return (
    <li data-key={upload.key} inert={leaving || undefined} aria-hidden={leaving || undefined} className={`upload-thumb${leaving ? ' leaving' : ''}${seen ? '' : ' file'}${upload.spoiler ? ' spoilered' : ''}${upload.error ? ' failed' : ''}${upload.waiting ? ' waiting' : ''}${busy ? ' busy' : ''}${marking?.lit ? ' lit' : ''}`} aria-label={uploadName(upload)}>
      <button className="upload-thumb-open" inert={!!marking} aria-label={upload.error && again ? `Retry uploading ${upload.name}` : upload.waiting ? `${upload.name} is waiting for ${restarting ? 'the hub, which is restarting' : 'connection'}. Retry now` : `${upload.name}: attachment options`} aria-haspopup={again ? undefined : 'menu'} onClick={again ? onRetry : (e) => onOpen(e.currentTarget.getBoundingClientRect())} onContextMenu={(e) => { e.preventDefault(); onOpen(e.currentTarget.getBoundingClientRect()) }}>
        {still ? (
          <img src={upload.preview} alt={upload.description || upload.name} draggable={false} onLoad={(e) => pictureSize(upload, e.currentTarget)} />
        ) : seen ? (
          <video src={upload.preview} muted playsInline preload="metadata" onLoadedMetadata={(e) => pictureSize(upload, e.currentTarget)} />
        ) : (
          <>
            <Icon name="file" size={24} />
            <span className="upload-thumb-name" dir="auto">{upload.name}</span>
          </>
        )}
        {upload.error ? (
          <span className="upload-thumb-mark">
            <Icon name="error" size={20} />
            {!upload.final && <span className="upload-thumb-retry">Retry</span>}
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
      {marking ? <button className="upload-mark" aria-label={`Point at ${marking.n}, ${upload.name}`} aria-pressed={marking.lit} {...press}><span className="upload-number num">{marking.n}</span></button> : (
        <button className="upload-thumb-remove" data-row-action="" aria-label={`Remove ${upload.name}`} onMouseDown={keepCaret} onClick={onRemove}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 8 8M14 6l-8 8" />
          </svg>
        </button>
      )}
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
        }, Math.max(0, retryAt - performance.now()))
      }
    }
    const unavailable = () => {
      if (!image || !interrupted) return setFailed(true)
      retryAt = performance.now() + 1000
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
      letGo(el)
    }
  }, [image, video, failed])
  useLayoutEffect(() => {
    const slot = media.current, panel = slot?.closest<HTMLElement>('.sheet')
    if (!slot || !panel || reducedMotion()) return
    // The sheet is in viewport coordinates even when the chat foot is lifted.
    // Measure its final media slot once. The thumbnail is the starting point.
    const rect = slot.getBoundingClientRect(), bounds = panel.getBoundingClientRect()
    if (!rect.width || !rect.height || !from.width || !from.height) return
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
    const dx = from.left + from.width / 2 - x, dy = from.top + from.height / 2 - y
    const scale = Math.min(from.width / rect.width, from.height / rect.height)
    const timing = popSheetMotion()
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
      {image && !video && <ReviewImage url={image} name={name} alt={alt === name ? undefined : alt} />}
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
  // Closed by a pull or Escape it opens again as he left it; Cancel and Save are done with it.
  const [left] = useState(() => keptAt<{ name: string; description: string }>(`file:${upload.key}`))
  const [name, setName] = useState(left.get()?.name ?? upload.name)
  const [description, setDescription] = useState(left.get()?.description ?? upload.description)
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
        left.drop()
        onSave(name.trim(), description.trim())
      }}
      footer={(close) => (
        <>
          {/* A desktop's way to the picture editor (a phone has its row in the file's sheet). */}
          {onEditImage && (
            <button type="button" className="button upload-edit-image" onClick={() => { close(); onEditImage() }}>
              <Icon name="crop" size={18} /> Edit Image
            </button>
          )}
          <button type="button" className="button" onClick={() => { left.drop(); close() }}>
            Cancel
          </button>
          <button type="submit" className="button success" disabled={!valid}>
            Save
          </button>
        </>
      )}
    >
      <label className="field">
        <span className="field-label">File name</span>
        <input
          dir="auto"
          {...AS_TYPED}
          enterKeyHint="done"
          value={name}
          maxLength={200}
          autoFocus={focus !== 'description'}
          onFocus={(e) => {
            const dot = e.target.value.lastIndexOf('.')
            e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length)
          }}
          onChange={(e) => { setName(e.target.value); left.set({ name: e.target.value, description }) }}
        />
      </label>
      <label className="field">
        <span className="field-label">Description</span>
        <span className="field-description">Alt text for people using screen readers.</span>
        <input dir="auto" value={description} enterKeyHint="done" placeholder="Add a description" autoFocus={focus === 'description'} onChange={(e) => { setDescription(e.target.value); left.set({ name, description: e.target.value }) }} />
      </label>
    </Dialog>
  )
}

type Suggestion = { key: string; label: string; hint?: string; insert: string; glyph?: React.ReactNode; /** Nothing is called what he typed: Enter sends his words, and this only once he picks it. */ guess?: boolean }

let emojiIndex: Standard[] | null = null
const loadEmoji = async () => {
  const { groups, short } = await emojiData()
  return (emojiIndex ??= groups.flatMap((g) => g.emoji.map(([emoji, name]) => [emoji, name, short[emoji]] as const)))
}

/** Channels and threads for "#": this server's before those of his others, and of equal ones the last used. */
function placesNamed(hub: NonNullable<typeof store.data.state>, guildId: string | undefined, q: string, guess = false): Suggestion[] {
  const projects = new Map(hub.channels.map((c) => [c.id, c.name])), servers = new Map(store.guilds().map((g) => [g.id, g.name])), threads = new Set(hub.threads)
  const named = [...hub.channels.filter((c) => c.type === 0 || c.type === 5), ...hub.threads].flatMap((c) => {
    const guild = c.guild_id ?? hub.guild.id, here = guild === guildId
    if (!here && !q) return []
    const fits = Math.max(score(c.name ?? '', q, guess), ...(q && threads.has(c) ? earlierTitles(c).map((title) => score(title, q, guess) - 8) : []))
    return fits > 0 ? [{ c, here, guild, fits }] : []
  })
  if (q && !guess && !named.length) return placesNamed(hub, guildId, q, true)
  return named.sort((a, b) => b.fits - a.fits || Number(b.here) - Number(a.here) || (q ? (snowflakeGt(store.lasts[b.c.id] ?? b.c.id, store.lasts[a.c.id] ?? a.c.id) ? 1 : -1) : 0))
    .slice(0, 10)
    .map(({ c, here, guild }) => ({ key: c.id, label: plain(c.name ?? ''), hint: sideBySide([threads.has(c) && projects.get(c.parent_id ?? ''), !here && servers.get(guild)]) || undefined, insert: `<#${c.id}> `, glyph: threads.has(c) ? <Icon name="thread" size={16} /> : '#', guess }))
}

// The @, # or : word the caret is in, if any.
/** A person in the tone he chose in the picker. */
const toned = () => {
  const tone = savedTone()
  return (emoji: string) => (tone ? withTone([emoji, ''], tone)[0] : emoji)
}
function tokenAt(text: string, caret: number): { trigger: '@' | '#' | ':'; query: string; start: number } | null {
  const m = TYPED_NAME.exec(text.slice(0, caret))
  if (!m) return null
  const query = m[2] ?? m[3]!
  return { trigger: (m[1] ?? ':') as '@' | '#' | ':', query: query.toLowerCase(), start: caret - query.length - 1 }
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
  { key: 'q', label: 'Quote', wrap: ['> ', ''], line: true, glyph: <Icon name="quote" size={18} /> },
  { key: 'c', label: 'Code', wrap: ['`', '`'], glyph: <Icon name="code" size={18} /> },
  { key: 'p', label: 'Spoiler', wrap: ['||', '||'], glyph: <Icon name="eyeOff" size={18} /> },
]

export const clockSecs = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

// The live waveform, as Discord's: a dotted track that fills from the right with one level every
// 100ms, a bar where there was sound (waveform.ts liveHeight: Discord's heights, not the stored
// note's). The row slides left by one bar over each 100ms, the newest coming in from the right
// edge, and a new bar rises past its height and settles. With reduced motion the track stays still
// and only the bars at its end follow the level.
const WAVE_PITCH = 6
const WAVE_STEP_MS = 100
const STILL_SHAPE = [0.5, 0.8, 1, 0.8, 0.5]
type WaveBar = { id: number; height: number }
function Wave({ level, rests }: Pick<RecorderView, 'level' | 'rests'>) {
  const track = useRef<HTMLSpanElement>(null)
  const row = useRef<HTMLSpanElement>(null)
  const [slots, setSlots] = useState(0)
  const [samples, setSamples] = useState<WaveBar[]>([])
  const [still] = useState(reducedMotion)
  const lastAt = useRef(0), serial = useRef(0)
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
    if (!level || rests) return
    const sample = () => {
      // Over about the last 100ms (recorder.ts), on the note's own loudness scale.
      const bar = { id: ++serial.current, height: liveHeight(levelByte(level())) }
      setSamples((s) => (still ? [bar] : [...s.slice(-255), bar]))
    }
    // Show the first real level without waiting a full meter interval.
    const first = requestAnimationFrame(sample)
    const id = window.setInterval(sample, WAVE_STEP_MS)
    return () => { cancelAnimationFrame(first); window.clearInterval(id) }
  }, [level, still, rests])
  // A new bar drawn moves the row one pitch left: in the same commit the row is put back one pitch
  // right, and the glide is timed from here. Timed from the reading instead, a frame drawn before
  // React's commit put the old row a pitch right and the next took it back: every bar stepped
  // right and left, and seemed to swap heights with its neighbour (on an iPhone).
  useLayoutEffect(() => {
    if (still || !samples.length) return
    lastAt.current = performance.now()
    if (row.current) row.current.style.transform = `translateX(${WAVE_PITCH}px)`
  }, [samples, still])
  // The glide: one pitch over each step, written straight to the row (no render per frame).
  useEffect(() => {
    if (still) return
    let frame = 0
    const glide = () => {
      const phase = Math.min(1, (performance.now() - lastAt.current) / WAVE_STEP_MS)
      if (row.current) row.current.style.transform = `translateX(${(WAVE_PITCH * (1 - phase)).toFixed(2)}px)`
      frame = requestAnimationFrame(glide)
    }
    frame = requestAnimationFrame(glide)
    return () => cancelAnimationFrame(frame)
  }, [still])
  // Heights in whole device pixels, as Discord's thirds of a point on the iPhone.
  const pixel = window.devicePixelRatio || 1
  const sized = (h: number) => (h > 2 ? { height: `${Math.round(h * pixel) / pixel}px` } : undefined)
  const tall = samples[0]?.height ?? 2
  return (
    <span ref={track} className={`rec-wave${still ? ' still' : ''}`} aria-hidden>
      <span ref={row} className="rec-wave-row">
        {still
          ? Array.from({ length: slots }, (_, i) => {
            const shape = i >= slots - STILL_SHAPE.length ? STILL_SHAPE[i - slots + STILL_SHAPE.length]! : 0
            return <i key={i} style={shape ? sized(2 + (tall - 2) * shape) : undefined} />
          })
          // One more than fits: the newest is still coming in at the right edge.
          : samples.slice(-(slots + 1)).map((b) => <i key={b.id} style={sized(b.height)} />)}
      </span>
    </span>
  )
}

/** What a recording says of itself, in the box and in the agent's card. The press shows at once; the clock and the strip
 *  wait for the microphone, and stand still while something else has it. */
export function Recording({ rec }: { rec: RecorderView }) {
  return (
    <>
      <span className={`rec-dot${rec.rests ? ' rests' : ''}`} />
      <span className="num">{clockSecs(rec.seconds)}</span>
      {rec.phase === 'starting' ? <span className="subtext"><WaitLine>Preparing</WaitLine></span> : <Wave level={rec.level} rests={rec.rests} />}
      {rec.rests && <span className="subtext">Paused</span>}
    </>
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

// A send held back and approved must still own each tile and its uploaded bytes.
// Later picks belong to the next message.
function attachmentsChanged(draft: string, files: DraftFile[], receipts: Attachment[] | undefined, reviewing: string | null) {
  const live = draftFiles.list(draft)
  return files.some((file, i) => {
    const now = live.find(f => f.key === file.key)
    return reviewing === file.key || !now?.attachment || now.attachment.id !== receipts?.[i]?.id ||
      now.name !== file.name || now.description !== file.description || now.spoiler !== file.spoiler ||
      now.file !== (file.file ?? now.file) || now.library !== file.library
  })
}

// Watch the whole selection. Waiting in order could leave a failed or removed
// second item behind a stalled first one, then take a later retry as its own.
function uploadedBatch(draft: string, files: DraftFile[]) {
  const keys = new Set(files.map(f => f.key))
  return new Promise<Attachment[] | null>(resolve => {
    const finish = (result: Attachment[] | null) => {
      unsubscribe()
      resolve(result)
    }
    const check = () => {
      const selected = draftFiles.list(draft).filter(f => keys.has(f.key))
      if (selected.length !== files.length || selected.some(f => f.error || (!f.attachment && !f.waiting && !uploading(f)))) return finish(null)
      if (selected.every(f => f.attachment)) {
        const byKey = new Map(selected.map(f => [f.key, f.attachment!]))
        finish(files.map(f => byKey.get(f.key)!))
      }
    }
    const unsubscribe = draftFiles.subscribe(check)
    check()
  })
}

const sameUpload = (f: TargetDraft['files'][number], u: DraftFile) =>
  f.key === u.key && f.upload === u.attachment?.id && f.name === uploadName(u) && f.description === u.description

// Said by a hub from before it kept files with one.
const TEXT_ONLY = 'Scheduled messages are text only. Remove the files to schedule it.'

// A failed send's words are back in the box; the revision they get there is stamped once it is known.
const PUT_BACK = -2

// A destination of an edition's own in place of a channel. The box is
// the same box, with its files, emoji and commands; its words and files go to `send` (attachment
// ids, already on the hub), and `commands` follow Vocorum's in the slash list under their own `app` name. What
// only a channel has is not offered: replies, mentions, the ways to an agent and scheduling; voice
// notes only with `voice` (the note then goes to `send` as its one file). `channelId` names the
// draft ("x:<id>").
export type ComposerTarget = SendTarget & {
  commands?: VocorumCommand[]
  voice?: boolean
}

// Restoring the field does not author a draft. The reader may have returned
// unsaved words, a filtered preview or an empty fallback after a failed read.
function restoredDraft(key: string) {
  return { key, text: beforeInvite(readDraft(key)), revision: 0 }
}

// How the last box with nothing in it stood: the next chat's is drawn so from its first frame, and measured all the same.
const emptyBox: { height?: string; above?: string } = {}

export function Composer({
  channelId,
  placeholder,
  commands,
  channels,
  replyTo,
  replyPing,
  replies = 0,
  onReplyPing,
  onCancelReply,
  drawing,
  onDrawn,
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
  /** The replies he has started since the chat was opened: each puts the caret in the box; one met again there does not. */
  replies?: number
  onReplyPing: (ping: boolean) => void
  onCancelReply: () => void
  /** A picture from the chat being drawn on; Done attaches the drawing here. */
  drawing?: (ToDraw & { left?: Drawn }) | null
  onDrawn?: (done: boolean, left?: Drawn) => void
  onResult: (result: InteractionResult, name: string) => void
  onError: (why: unknown) => void
}) {
  const draftKey = draftOf(channelId)
  const generation = inputGeneration()
  const viewer = store.viewerGuard()
  const sameViewer = () => generation === inputGeneration() && viewer()
  // Keep local input out of the chat draft. Returned sends, replies, files and
  // interrupted recordings still belong to the chat, not to the invitation.
  const [entry, setEntry] = useState(() => restoredDraft(draftKey))
  const draft = entry.text
  const setText = useCallback((change: string | ((text: string) => string)) => {
    setEntry(previous => {
      if (previous.key !== draftKey) return previous
      const text = typeof change === 'function' ? change(previous.text) : change
      // A guarded clear that kept the old value has no write to make.
      if (text === previous.text && (typeof change === 'function' || !text)) return previous
      return { key: draftKey, text, revision: previous.revision + 1 }
    })
  }, [draftKey])
  const [inviteInput, setInviteInput] = useState<string | null>(null)
  const text = inviteInput ?? draft
  const underInvite = useRef<string | null>(null)
  const beforeEdit = useRef<DraftRange | null>(null)
  const replaced = useRef<DraftRange | null>(null)
  // Preedit belongs only to this field. The committed value is still the
  // source for draft storage and command arguments until compositionend.
  const composition = useRef<{ key: string; range: DraftRange; before: string; after: string; trusted: boolean; typed?: string } | null>(null)
  const [preedit, setPreedit] = useState<string | null>(null)
  // Recovery updates the kept draft immediately, but the IME is still
  // editing its original field. Remember which side each addition belongs
  // on, even when the same words occur more than once.
  const recoverText = (words: string, side: 'before' | 'after') => {
    const pending = composition.current
    if (pending?.key === draftKey && underInvite.current === null) {
      if (side === 'before') pending.before = `${words}\n${pending.before}`
      else pending.after += `\n${words}`
    }
    setText(t => side === 'before' ? (t ? `${words}\n${t}` : words) : (t.trim() ? `${t}\n${words}` : words))
  }
  // A composition is over and its text is the draft's: at its own end, or (`missed`) at the first
  // change the browser reports outside one when that end never came (the field or its keyboard went
  // mid-composition). Left open, every later change went to the preview alone: the draft, Send and
  // the box's height stayed as they were before it.
  const endComposition = (el: HTMLTextAreaElement, data: string | null, trusted: boolean, missed = false) => {
    const pending = composition.current
    composition.current = null
    delete el.dataset.composing
    setPreedit(null)
    beforeEdit.current = null
    if (!pending || pending.key !== draftKey || textarea.current !== el) return
    if (!data && !missed) {
      replaced.current ??= pending.range
      return
    }
    beforeEdit.current = pending.range
    editText(el.value, value => {
      // Chromium can end a composition with an event it does not call trusted: then the keys before it count.
      if ((trusted || (!missed && value === pending.typed)) && value !== pending.range.value) typed(el, value)
      const { before, after } = pending
      if (!before && !after) return setText(value)
      // Only an ordinary commit replaces the draft. A local
      // command or cancellation leaves the recovered copy alone.
      const { selectionStart, selectionEnd, selectionDirection } = el
      const merged = before + value + after
      setText(merged)
      el.value = merged
      el.setSelectionRange(selectionStart + before.length, selectionEnd + before.length, selectionDirection)
    })
  }
  const files = useDraftFiles(draftFiles, draftKey)
  // Those a voice note has taken along, whose recording is still being closed: in the chat already, and out of the box.
  const [taken, setTaken] = useState<ReadonlySet<string>>(NONE_TAKEN)
  const uploads = useMemo(() => (taken.size ? files.filter((u) => !taken.has(u.key)) : files), [files, taken])
  useEffect(() => void draftFiles.restore(draftKey), [draftKey])
  const [command, setCommand] = useState<Listed | null>(null)
  // A Vocorum command's card over the box (vocorum-commands.tsx).
  const [card, setCard] = useState<VocorumCommand | null>(null)
  const [cardArgs, setCardArgs] = useState('')
  const closeCard = useCallback(() => setCard(null), [])
  const inviting = card === inviteCommand
  underInvite.current = inviteInput !== null || inviting ? draft : null
  const selectedInput = inviteInput !== null && replaced.current ? inviteReplacement(text, replaced.current) : null
  const typedInvite = hasInvite(text) || Boolean(selectedInput && hasInvite(selectedInput))
  const editText = (next: string, commit: (value: string) => void = setText) => {
    const edit = beforeEdit.current, range = replaced.current ?? edit
    beforeEdit.current = null
    if (inviting) closeCard()
    if (inviteInput !== null && !next) return setInviteInput(null)
    const part = range && inviteReplacement(next, range)
    if (command && !part) next = inviteOption(next) ?? next
    const local = hasInvite(next)
    if (local || part || (!command && invitePrefix(next))) {
      // Select-all retires a generated prefix (even /inv) on the first '/'.
      // A populated form keeps its selection, picked values and uploads.
      const wholeForm = range?.start === 0 && range.end === range.value.length
      // Only spaces are no draft to keep under it.
      if (!draft.trim()) setText('')
      if (command && (!part || (wholeForm && !slash.populated))) { setCommand(null); setText('') }
      else if (part) replaced.current = range
      // Backspacing an ordinary query down to '/' (or '/i', '/in', ...)
      // must not park the just-deleted suffix as a draft to restore.
      else if (!local && inviteInput === null && text.length > next.length && text.startsWith(next)) commit('')
      else if (local && !command && inviteInput === null) {
        const earlier = beforeInvite(next)
        if (earlier.trim()) setText(earlier)
      }
      setInviteInput(next)
    } else {
      // Deleting the command name must not publish the arguments left behind
      // as a normal draft. Replacing the entire field is a fresh edit.
      const whole = edit && edit.start === 0 && edit.end === text.length
      if (inviteInput !== null && typedInvite && !whole && /\/invite\s+\S/i.test(selectedInput ?? text)) return setInviteInput(null)
      replaced.current = null
      setInviteInput(null)
      commit(next)
    }
  }
  useLayer(typedInvite && !inviting, () => setInviteInput(null), { typed: true })
  // A send held back as a secret (SecretGuard.tsx), here or by the hub: its words and how to send them again.
  // Without `resend` it never left the box, and goes from there as any send does, `way` as he pressed.
  const [guard, setGuard] = useState<{ nonce: string; text: string; spans: SecretSpan[]; way?: Way; resend?: (content: string, secretOk: boolean) => Promise<void> } | null>(null)
  const guardOwner = useRef<{ nonce: string; revision: number } | undefined>(undefined)
  const [pick, setPick] = useState(0)
  // The text Escape closed the command list on: it opens again once the text changes.
  const [slashClosed, setSlashClosed] = useState<string | null>(null)
  // A "/name" sent that ran nothing: before the bot's commands came (it runs when they come), or a
  // name no command has (said so; the same send again posts it as a message).
  const [heldName, setHeldName] = useState<{ name: string; text: string; why: 'loading' | 'unknown' } | null>(null)
  // Where the thread takes it, how a message reaches its agent (SendWay.tsx): a plain send
  // interrupts, as it always has; the send button offers queue and fork (SendChoices.tsx).
  // Offered in this thread (whether or not its agent works), and working now.
  const choice = useDeliveryOffered(channelId) && !target
  const busy = useSendChoice(channelId)
  const adds = useStore((d) => threadTakesAdd(d.state, toldSession(d, channelId))) && choice
  // How a message sent `way` goes: add and queue only while there is a run to add to or wait behind.
  const deliveryNow = (way?: Way): Delivery | undefined => (choice && way && way !== 'interrupt' && (way === 'fork' || (busy && (way !== 'add' || adds))) ? way : undefined)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const hub = useStore((d) => d.state)
  const guildId = (hub && (byId(hub.channels, channelId) ?? byId(hub.threads, channelId))?.guild_id) ?? hub?.guild.id
  const voiceKey = voiceKeyOf(hub && inputHub(hub) || undefined, hub?.me.id, channelId)
  const targetCurrent = voiceOwner(voiceKey)
  // `during`: read while its send was on its way, so once that is over it says nothing until read again.
  const [heldTarget, setHeldTarget] = useState<(TargetDraft & { revision: number; during?: boolean })>()
  // The kept send on its way, and why the last one stopped. On its way for the first time it is not
  // drawn: its destination can take minutes to confirm, and there is nothing to do about it.
  const targetState = useTargetSending(voiceKey)
  const targetGoing = targetState?.going ? targetState : undefined, targetFailed = targetState?.failed
  // He pressed Send on the next one while the last was still being handed over: it goes when that is done, unless the
  // last one failed or he has written on since. `start`: the model shown for it at the press, which the last one takes
  // with it as it goes. `late`: it takes long enough to say so.
  const [press, setPress] = useState<{ box: string; way: Way | undefined; start: NewThreadChoice | null; late?: true }>()
  const inBox = () => JSON.stringify([draftKey, text, uploads.map((u) => u.key)])
  // What is being handed over while it still stands in the box: Send pressed again on it is the same press.
  const handing = useRef<string>(undefined)
  const handOver = () => { sending.current = true; handing.current = inBox() }
  const handedOver = (ok: boolean) => {
    sending.current = false
    handing.current = undefined
    setPress((p) => (ok ? p && { ...p } : undefined))
  }
  useEffect(() => {
    if (!press) return
    if (press.box !== inBox()) return setPress(undefined)
    const last = targetSending(voiceKey)
    if (sending.current || last?.going || heldTarget?.during) return
    setPress(undefined)
    if (last) return
    giveBack(channelId, press.start ?? undefined)
    void send(press.way)
  })
  useEffect(() => {
    if (!press || press.late) return
    const timer = setTimeout(() => setPress((p) => (p === press ? { ...p, late: true } : p)), 1500)
    return () => clearTimeout(timer)
  }, [press])
  const hasTarget = !!target, isGoing = !!targetGoing
  useEffect(() => setHeldTarget(undefined), [voiceKey, hasTarget])
  // Read as the page opens, and when a send ends: one begun before this page opened tells only the store.
  useEffect(() => {
    let current = true
    const revision = textRevision.current
    if (hasTarget) void targetDraft(voiceKey).then(d => {
      if (current && targetCurrent()) setHeldTarget(held => held && (isGoing || (held.id === d?.id && !held.during)) ? held : d && { ...d, revision, during: isGoing })
    }).catch(() => {})
    return () => { current = false }
  }, [voiceKey, hasTarget, isGoing])
  const releaseTarget = async (id: string) => {
    if (!targetCurrent()) return false
    const kept = await targetDraft(voiceKey, { release: id })
    if (!targetCurrent()) return false
    setHeldTarget(kept && kept.id !== id ? { ...kept, revision: -1 } : undefined)
    return kept?.id === id
  }
  const deliverTarget = async (d: TargetDraft, revision: number) => {
    if (!target || !targetCurrent()) return
    const ids: string[] = []
    for (const f of d.files) {
      const response = await fetch(`/attachments/${f.upload}/${encodeURIComponent(f.name)}`, { method: 'HEAD', credentials: 'same-origin' })
      if (!targetCurrent()) return
      if (!response.ok && response.status !== 404) throw new Error('Could not check the attachment. Your draft is saved.')
      ids.push(response.status === 404 ? (await api.upload(f.bytes, f.name)).id : f.upload)
      if (!targetCurrent()) return
    }
    const kept = await targetDraft(voiceKey)
    if (!targetCurrent()) return
    if (kept?.id !== d.id) {
      setHeldTarget(kept && { ...kept, revision: -1 })
      return
    }
    await confirmedSend(target, d.body, ids, d.id)
    if (!await releaseTarget(d.id)) return
    if (textRevision.current === revision && readDraft(draftKey) === d.text) {
      writeDraft(draftKey, '')
      setText(t => t === d.text ? '' : t)
    }
    // Editing an image in place keeps its tile key. Only remove the exact
    // uploads sent, never a replacement or an attachment being edited.
    const sent = draftFiles.list(draftKey).filter(u => u.key !== reviewing.current && d.files.some(f => sameUpload(f, u)))
    if (sent.length) draftFiles.spent(draftKey, sent.map(u => u.key))
  }
  const goTarget = async (d: TargetDraft, revision: number, first: boolean) => {
    setTargetSending(voiceKey, { id: d.id, first, going: true, failed: first ? undefined : targetFailed })
    let failed: { why: unknown } | undefined
    try { await deliverTarget(d, revision) }
    catch (e) { failed = { why: e } }
    setTargetSending(voiceKey, failed && { id: d.id, first, going: false, failed: failed.why })
    return !failed
  }
  const retryTarget = async (d: TargetDraft & { revision: number }) => {
    if (sending.current || targetSending(voiceKey)?.going) return
    sending.current = true
    handedOver(await goTarget(d, d.revision, false))
  }
  // The chat's kept voice note and its sending live in voice-outbox.ts: the box shows them.
  // A note he sent is a row in the chat from then on; the box keeps only a recording that was never
  // sent (the microphone cut it short) or one for an agent's page.
  const { draft: retained, sending: voiceBusy } = useVoiceNote(voiceKey)
  const [saveUrl, setSaveUrl] = useState('')
  useEffect(() => { if (!retained) { setSaveUrl(''); return }; const url = URL.createObjectURL(retained.blob); setSaveUrl(url); return () => URL.revokeObjectURL(url) }, [retained])
  // What the recorder is doing, for screen readers, once the recording bar has gone.
  const [said, setSaid] = useState('')
  // Identical words or a reply to the same message can be a new draft by
  // the time an upload settles. Only the revision sent may clear the box.
  const textRevision = useRef(0)
  const replyRevision = useRef(0)
  useLayoutEffect(() => { textRevision.current++ }, [draftKey, text, entry.revision])
  // A press can call back into the render that saw its pointerdown. Only
  // that render's words may be paired with the live revision refs.
  const committed = useRef({ entry, text })
  useLayoutEffect(() => { committed.current = { entry, text } })
  useLayoutEffect(() => { replyRevision.current++ }, [draftKey, replyTo?.id, replyPing])
  // Words put back after a failed send are that send's until he edits them.
  useLayoutEffect(() => {
    if (heldTarget?.revision === PUT_BACK) setHeldTarget({ ...heldTarget, revision: textRevision.current })
  }, [heldTarget])
  // Bind approval after the refused words have been put back. An edit,
  // even back to the same words, retires both the bar and any pending send.
  useLayoutEffect(() => {
    guardOwner.current = guard && !composition.current ? { nonce: guard.nonce, revision: textRevision.current } : undefined
    return () => { guardOwner.current = undefined }
  }, [guard])
  useLayoutEffect(() => {
    if (guard && guardOwner.current?.revision !== textRevision.current) setGuard(null)
  }, [guard, draftKey, text, entry.revision])
  const deliverVoice = (d: VoiceDraft) => {
    setSaid('Sending the voice message.')
    return sendVoice(d, { via: target ? (body, ids, id) => confirmedSend(target, body, ids, id) : undefined })
  }
  // How a send ended, pressed for or by itself. A note in the chat says how it stands on its own row:
  // no notice, unless this device could not keep the recording.
  useEffect(() => onVoiceOutcome(channelId, (o) => {
    if (o.kind === 'sent') {
      setSaid('Voice message sent.')
      return
    }
    setSaid(o.waiting ? 'Voice message waiting to send.' : 'Voice message not sent.')
    if (!o.durable) onError('Recording not saved: keep this window open.')
    else if (!o.inChat) onError('Voice note not confirmed. Recording kept.')
  }), [channelId])
  // Voice notes, as Discord's. Touch: hold the mic to record and release to send; slide up
  // onto the lock to keep recording hands-free, or onto the bin to drop it. A quick tap only
  // shows how. A mouse click, the keyboard or the + menu start recording locked on: then
  // Send or Enter sends, the bin or Esc drops it. The lifecycle lives in recorder.ts.
  const trash = useRef<HTMLButtonElement>(null)
  const [tapped, setTapped] = useState(false)
  useEffect(() => {
    if (!tapped) return
    const id = window.setTimeout(() => setTapped(false), 2000)
    return () => window.clearTimeout(id)
  }, [tapped])
  // A voice note takes the files in the box with it (R249), and says at which word he tapped which of them.
  const speaksWith = useStore((d) => speaksWithFiles(d.state)) && !target
  const takesMarks = useStore((d) => { const machine = d.sessions[channelId]?.machine ?? agentIn(d.state, store.channel(channelId)); return threadTakesMarks(d.state, toldSession(d, channelId), d.machines.find((m) => m.name === machine)) }) && speaksWith
  type Marked = NonNullable<VoiceDraft['marks']>
  const marks = useRef<Marked>([])
  const [lit, setLit] = useState<string | null>(null)
  const markAt = (key: string, at: number) => {
    const last = marks.current.at(-1)
    haptic('light')
    setLit(key)
    if (last?.key === key && at - last.at < SAME_MARK) return
    marks.current = [...marks.current, { at: Math.round(at * 100) / 100, key }]
  }
  const numbered = (made: Marked, keys: string[]) => made.flatMap(({ at, key }) => (keys.includes(key) ? [{ at, n: keys.indexOf(key) + 1 }] : []))
  // The files each note took as he let go, until its recording is closed.
  const takenBy = useRef(new Map<string, { files: Upload[]; marks: Marked }>())
  const putBack = (gone: Upload[]) => setTaken((t) => new Set([...t].filter((key) => !gone.some((u) => u.key === key))))
  // Its row is in the chat already. What it cannot take goes back to the box: the files, and the recording as an unsent note.
  const deliverWith = async (d: VoiceDraft & { nonce: string }, gone: Upload[], going: Going) => {
    const keep = (why?: unknown) => {
      store.dropNonce(channelId, d.nonce)
      putBack(gone)
      giveBack(channelId, going.start)
      if (why) onError(why)
      return keepVoice({ ...d, reason: d.reason ?? (why instanceof Error ? why.message : typeof why === 'string' ? why : 'Recording kept.') })
    }
    let take = d
    try { take = { ...d, ...await wholeTake(await readable(d)) } } catch (e) { return keep(e) }
    if (take.reason && !d.reason) { d = take; return keep() }
    const meta = take.meta ?? await analyse(take.blob).catch(() => ({ durationSecs: 0, waveform: '' }))
    if (!targetCurrent()) return keep('Account changed. Recording kept.')
    const keys = gone.map((u) => u.key), now = draftFiles.list(draftKey).filter((u) => keys.includes(u.key))
    const result = sendSpoken({
      channelId, content: '', marks: numbered(d.marks ?? [], now.map((u) => u.key)),
      ...(d.reply && { reply: { id: d.reply, ping: d.ping ?? true } }), ...going,
    }, { nonce: d.nonce, file: new File([take.blob], take.name, { type: take.blob.type }), meta }, now, draftKey, replyTo ?? undefined)
    if (!result.saved) return keep(result.error)
    putBack(gone)
    void result.answer.then((posted) => { if (going.delivery === 'fork') followFork(channelId, posted.id) }, () => {})
    // Its pieces go once the message has the recording on this device, or the hub has the message.
    if (!await result.stored) await result.answer
    return STORED
  }
  const letBack = (nonce: string) => {
    putBack(takenBy.current.get(nonce)?.files ?? [])
    takenBy.current.delete(nonce)
  }
  const showWith = (nonce: string, gone: Upload[], made: Marked, seconds: number, delivery?: Delivery) => {
    setTaken((t) => new Set([...t, ...gone.map((u) => u.key)]))
    showNote({ nonce, channelId, delivery, marks: numbered(made, gone.map((u) => u.key)), ...(replyTo && { reply: { id: replyTo.id, ping: replyPing } }) }, seconds, gone)
  }
  // As he presses Send. With no way of its own the hub may join it to his last message (join.ts);
  // Interrupt picked while the agent works is a way of its own.
  const goingNow = (way?: Way): Going => {
    const delivery = deliveryNow(way)
    const joined = pressSend(channelId, !delivery && !target && joiningOffered(store.data.state) && !(busy && way === 'interrupt'))
    return { ...(delivery ? { delivery } : joined), ...startNow() }
  }
  // The model picked for the thread this message begins. It is that thread's: once the message is on its way the next one
  // begins on the channel's again.
  const startNow = () => {
    const start = startsHere && !target && startsOnPicked(channelId) ? choiceFor(channelId) : null
    return start ? { start } : {}
  }
  const started = (start: Going['start']) => { if (start) setChoice(channelId, null) }
  // How the note being recorded goes, as it is sent: a key with Enter or one of the ways in the box.
  const sendNote = (way: Way) => recorder.send(goingNow(way))
  const [recorder, rec] = useRecorder({
    journal: () => recordVoice(voiceKey, outbox.nonceNow(), () => onError('Could not save this recording on this device. Keep this window open.')),
    // The reply and its @, and the way it goes, are whatever the box shows now, as the note is sent.
    onNote: (audio, nonce, going) => {
      const along = takenBy.current.get(nonce)
      takenBy.current.delete(nonce)
      if (along) setSaid('Sending the voice message.')
      started(going.start)
      const sent = along ? deliverWith({ key: heldKey(voiceKey, nonce), nonce, blob: audio, name: voiceFile(audio), reply: replyTo?.id, ping: replyPing, marks: along.marks }, along.files, going) : deliverVoice({ key: heldKey(voiceKey, nonce), nonce, blob: audio, name: voiceFile(audio), reply: replyTo?.id, ping: replyPing, ...going })
      // As with words: the note has its reply with it, however long it waits, and what he sends next is no answer to the same.
      if (replyTo) onCancelReply()
      return sent
    },
    // Not a send: kept as the unsent note, for the person to send, save or discard.
    onLost: (audio, reason, nonce) => {
      setSaid(`Recording stopped. ${reason} It is kept as an unsent voice note.`)
      retireSending(heldKey(voiceKey, nonce), nonce)
      const along = takenBy.current.get(nonce)
      if (along) letBack(nonce)
      return keepVoice({ key: heldKey(voiceKey, nonce), nonce, blob: audio, name: voiceFile(audio), reason, ...((along || speaksWith && uploads.length) && { marks: along?.marks ?? marks.current }) })
    },
    onDiscard: (back) => {
      setSaid(back ? '' : 'Recording discarded.')
      if (!back) return
      const key = heldKey(voiceKey, back.nonce), made = speaksWith && uploads.length ? { marks: marks.current } : {}
      offerBack(key, async () => {
        const { audio, reason } = await back.audio
        await keepVoice({ key, nonce: back.nonce, blob: audio, name: voiceFile(audio), ...(reason && { reason }), ...made })
      })
    },
    // Through the hub's own send the note is a row in the chat from the moment it is sent, as
    // Discord's "Sending" one; an agent's page posts its own way, and shows none.
    onSending: (nonce, { delivery }, seconds) => {
      if (speaksWith && uploads.length) {
        takenBy.current.set(nonce, { files: uploads, marks: marks.current })
        return showWith(nonce, uploads, marks.current, seconds, delivery)
      }
      if (!target?.send) showSending({ key: heldKey(voiceKey, nonce), nonce, reply: replyTo?.id, ping: replyPing, delivery, durationSecs: seconds })
    },
    onEmpty: (nonce) => {
      if (nonce) retireSending(heldKey(voiceKey, nonce), nonce)
      if (nonce) letBack(nonce)
      setSaid('Nothing recorded.')
    },
    onTap: () => {
      setTapped(true)
      setSaid('Nothing recorded. Hold the button to record.')
    },
    onError: (message) => {
      setSaid('')
      onError(message)
    },
    // A tap as the finger comes onto the lock or the bin, as Discord's.
    onZone: (zone) => haptic(zone === 'lock' ? 'medium' : 'light'),
    bin: () => binAt(),
    onSlide: (dx, dy, button) => follow(dx, dy, button),
    going: (e) => goingNow(e && wayOf(e)),
  })
  // A finger holding counts from the hold itself, before the microphone has opened (recorder.ts).
  const recording = rec.phase === 'starting' || rec.phase === 'holding' || rec.phase === 'locked'
  const heldNow = rec.held && rec.seconds >= 1
  useEffect(() => { if (heldNow) store.countTip('record', true) }, [heldNow])
  const markingOf = (u: Upload) => (recording && takesMarks ? { n: uploads.indexOf(u) + 1, lit: lit === u.key, at: recorder.at, mark: (at: number) => markAt(u.key, at) } : undefined)
  // The box's parts fade back in once a recording has ended (composer.css .rec-back), and only then.
  const [recorded, setRecorded] = useState(false)
  if (recording && !recorded) setRecorded(true)
  // End the return with the controls that were present at release. Otherwise
  // every later switch from the mic to Send starts hidden again.
  useLayoutEffect(() => {
    if (!recorded || recording) return
    const fade = textarea.current?.getAnimations().find(a => (a as CSSAnimation).animationName === 'rec-back')
    if (!fade || text) { setRecorded(false); return }
    let live = true
    const finish = () => { if (live) setRecorded(false) }
    void fade.finished.then(finish, finish)
    return () => { live = false }
  }, [recorded, recording, text])
  // Not while a note waits to be sent or is on its way.
  const takesFiles = useStore(() => can(P.ATTACH_FILES, channelId))
  const takesVoice = takesFiles && (!target || Boolean(target.voice))
  const voiceSelection = useRef<ReturnType<typeof keepSelection>>(null)
  useLayoutEffect(() => {
    if (recording) return
    if (textarea.current) voiceSelection.current?.(textarea.current)
    voiceSelection.current = null
  }, [recording])
  const mayRecord = () => {
    if (!takesVoice) return false
    if (retained && !voiceBusy) onError('Retry or discard the unsent voice note first.')
    if (retained || voiceBusy) return false
    if (speaksWith && uploads.some((u) => u.error)) return onError('An attachment failed to upload. Retry or remove it first.'), false
    if (speaksWith && checkingPhotos.current && uploads.some((u) => u.library)) return onError('Checking photo access. Try again.'), false
    marks.current = []
    setLit(null)
    voiceSelection.current = keepSelection(textarea.current)
    setTapped(false)
    return true
  }
  const startRecording = () => {
    if (!mayRecord()) return
    recorder.start()
    soon()
  }
  // Until the field has a selection, a pick goes after the restored draft,
  // just like typing or pasting with no field focused.
  const [caret, setCaret] = useState(() => ({ start: text.length, end: text.length }))
  const editingInvite = inviteInput !== null
  // beforeinput runs before a paste or the first typed character collapses
  // the selection. Keep its direction through temporary local input.
  useLayoutEffect(() => {
    const el = textarea.current
    if (!el) return
    const remember = (e: InputEvent) => {
      const { value, selectionStart: start, selectionEnd: end, selectionDirection: direction } = el
      // Clearing temporary input is cancellation, not a deletion from the
      // underlying draft. Native Undo must not splice the two values together.
      if (editingInvite && !composition.current && e.cancelable && e.inputType.startsWith('delete') && start === 0 && end === value.length) {
        e.preventDefault()
        beforeEdit.current = null
        setInviteInput(null)
        return
      }
      beforeEdit.current = start !== end ? { value, start, end, direction } : null
      if (e.inputType !== 'insertText' || !e.data || !e.cancelable || composition.current || softwareReturn() || insertedInput(el)) return
      const next = value.slice(0, start) + e.data + value.slice(end), at = start + e.data.length
      if ((e.data === ':' && start === end && closing.current(next, at, true)) || placing.current(value, next, at)) e.preventDefault()
    }
    el.addEventListener('beforeinput', remember)
    return () => el.removeEventListener('beforeinput', remember)
  }, [recording, draftKey, editingInvite])
  useLayoutEffect(() => {
    const prior = replaced.current, el = textarea.current
    if (!prior || inviteInput !== null || inviting || preedit !== null) return
    replaced.current = null
    if (!el || el.value !== draft) return
    // A refused send can prepend words; a recovered draft can append them.
    const offset = draft.indexOf(prior.value)
    if (offset < 0) return
    el.setSelectionRange(offset + prior.start, offset + prior.end, prior.direction)
    setCaret({ start: el.selectionStart, end: el.selectionEnd })
  }, [draft, inviting, inviteInput, preedit])
  const [suggestAt, setSuggestPick] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [emojiReady, setEmojiReady] = useState(Boolean(emojiIndex))
  const [emojiAt, setEmojiAt] = useState<DOMRect | null>(null)
  const [dragging, setDragging] = useState(false)
  const [bar, setBar] = useState<{ x: number; y: number } | null>(null)
  const emojiButton = useRef<HTMLButtonElement>(null)

  const [editing, setEditing] = useState<string | null>(null)
  // The file whose picture is open in Edit Image.
  const [editingImage, setEditingImage] = useState<string | null>(null)
  const drawn = useRef(new Map<string, Drawn>())
  const reviewing = useRef<string | null>(null)
  reviewing.current = editing ?? editingImage
  const sending = useRef(false)
  // Sending, with photos from the phone's library still on their way to the hub.
  const [posting, setPosting] = useState<ReadonlySet<string> | null>(null)
  const phone = useMediaQuery(PHONE)
  const desktop = useDesktop()
  const startsHere = useStore(() => startsThreads(store.channel(channelId)))
  const picksWithAll = useStore(() => startsOnPicked(channelId))
  const revokedPhotos = useRef(new Set<string>())
  const rowUploads = desktop ? NO_UPLOADS : uploads
  const thumbs = useLeaving(rowUploads, revokedPhotos.current)
  // A neighbour can move a different button under the finger even if the
  // original file survives. Track the row's keys and actions, not progress.
  const thumbLayout = useMemo(() => JSON.stringify(rowUploads.map(u => [u.key, !!u.preview, !!u.error, !!u.waiting])), [rowUploads])
  const thumbPress = useLayerPress(thumbLayout)
  // Phones: the footer says where the files' row (and any failed files' reasons) ends, for the
  // suggestions to open above it (composer.css).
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
  const markEnds = useRef(() => {})
  useLayoutEffect(() => {
    const row = rowEnd.current
    if (!row) return
    const { mark, stop } = fadeEnds(row), offWheel = wheelAlong(row)
    markEnds.current = mark
    // A thumbnail going away shrinks for a moment: the ends are looked at again when it is gone.
    row.addEventListener('animationend', mark)
    return () => { stop(); offWheel?.(); row.removeEventListener('animationend', mark); markEnds.current = () => {} }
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
    const still = reducedMotion()
    const slide = thumbOut()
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
      el.animate([{ transform: `translateX(${from}px)` }, { transform: 'none' }], { id: 'thumb-slide', duration: slide.ms, easing: slide.ease })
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
    if (entry.key === draftKey) return
    setEntry(restoredDraft(draftKey))
    replaced.current = beforeEdit.current = null
    composition.current = null
    setPreedit(null)
    setInviteInput(null)
    setEditing(null)
    setCommand(null)
  }, [draftKey, entry.key])
  // The same chat's box in another window is this box: what is typed or sent there shows here, so nothing is
  // typed over it unseen. Its words are kept already, and this shows them without writing.
  // A bot's command is the window's he fills it in: another shows none of it, and one he has written on here stays.
  const filling = useRef(false)
  filling.current = Boolean(command) && entry.revision > 0
  useEffect(() => onOtherDraft(draftKey, () => {
    if (composition.current || filling.current) return
    const draft = restoredDraft(draftKey), kept = keptCommand(channelId, draft.text) ? { ...draft, text: '' } : draft
    setEntry(previous => previous.key !== draftKey || previous.text === kept.text ? previous : kept)
  }), [draftKey])
  // A send held back as a likely secret (outbox.ts; any other refusal stays in the chat, failed):
  // its words come back into the box, ahead of what is typed since.
  useEffect(() => outbox.onRefused(channelId, (content, error, cause, sent, files) => {
    // He took it back himself (Cancel, uploads.ts, which brings its files).
    giveBack(channelId, sent.start)
    if (!cause) {
      if (content) recoverText(content, 'before')
      return
    }
    if (files.length && sent.fileKey) {
      const key = sent.fileKey
      draftFiles.putBack(draftKey, files)
      void draftFiles.flushed().then(() => outbox.returnedFiles(key, draftKey, files)).catch(() => onError('Could not save the restored draft. Keep this window open.'))
    }
    // In the box they are as he typed them, "@silent " and all; the guard speaks of the words that went.
    const returned = beforeInvite(content)
    if (returned) recoverText(returned, 'before')
    if (returned !== content) return onError(error)
    // Held back as a secret: the words stay in the box and the bar asks what to do with them.
    const spans = heldSpans(cause)
    if (!spans) return onError(error)
    const answers = replyIn(channelId)
    const current = () => sameViewer() && guardOwner.current?.nonce === sent.nonce && guardOwner.current.revision === textRevision.current
    const changed = () => !current() || replyIn(channelId)?.id !== answers?.id || replyIn(channelId)?.ping !== answers?.ping ||
      attachmentsChanged(draftKey, files, sent.attachments, reviewing.current)
    setGuard({
      nonce: sent.nonce,
      text: sent.content,
      spans,
      resend: async (body, secretOk) => {
        if (!current() || sending.current) return
        if (files.length && changed()) {
          setGuard(null)
          return onError(outbox.attachmentChanged)
        }
        const revision = textRevision.current
        const typed = body === sent.content ? content : `${SILENT_PREFIX.exec(content)?.[0] ?? ''}${body}`
        const intent = { channelId, content: body, ...(typed !== body && { typed }), ...(sent.flags && { flags: sent.flags }), ...(sent.reply && { reply: sent.reply }), ...(sent.delivery && { delivery: sent.delivery }), ...startNow(), ...(sent.attachments && { attachments: sent.attachments, descriptions: sent.descriptions }), ...(secretOk && { secretOk }) }
        handOver()
        let ok = false
        try {
          const result = files.length ? await outbox.sendWithFiles(intent, files, undefined, changed) : outbox.send(intent)
          if (!current()) return
          if (!result.saved) {
            if (result.error === outbox.attachmentChanged) setGuard(null)
            return onError(result.error)
          }
          started(intent.start)
          if (files.length) draftFiles.spent(draftKey, files.map((u) => u.key))
          if (textRevision.current === revision) setText(t => t === content ? '' : t.startsWith(`${content}\n`) ? t.slice(content.length + 1) : t)
          if (sent.reply && replyIn(channelId)?.id === sent.reply.id) setReply(channelId, null)
          setGuard(null)
          ok = true
          void result.answer.catch(() => {})
        } finally { handedOver(ok) }
      },
    })
  }), [channelId])
  // Words put in the box from elsewhere: it is written in from their end as soon as it holds them.
  const toEnd = useRef(false)
  useLayoutEffect(() => {
    const el = textarea.current
    if (!toEnd.current || !el) return
    toEnd.current = false
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  })
  // "Send again" on a message that never ran: its text comes back here, after what is typed.
  useEffect(() => {
    const again = (event: Event) => {
      const { thread, text: back } = (event as CustomEvent<SendAgain>).detail
      if (thread !== channelId) return
      if (recording) return void store.fail('Finish the recording in the box first.')
      if (command) return void store.fail(`Send or remove /${command.name} in the box first.`)
      const returned = beforeInvite(boxWords(back, guildId))
      if (!returned) return
      recoverText(returned, 'after')
      if (underInvite.current !== null || composition.current) return
      toEnd.current = true
    }
    window.addEventListener(SEND_AGAIN, again)
    return () => window.removeEventListener(SEND_AGAIN, again)
  }, [channelId, command, recording])
  // A touch phone: the box, with what lies above it (the working line, the files), takes at most
  // 45% of the app's height, keyboard up or down, so the chat always shows above it and the box
  // never reaches the header. Past that the text scrolls inside the box, kept on the caret.
  // Asked as a query that is heard again when its answer changes: read once as the box was drawn, a
  // late or changed answer left the box on the other layout's rules until something else drew it.
  const touchPhone = useMediaQuery('(pointer: coarse)') && phone
  // The box is as tall as what it shows: the draft, or a composition's preview of it. (Fitted to the
  // draft alone, the box kept its height while a composition's text grew or went.)
  const shown = preedit ?? text
  const fit = useRef((_typed?: boolean) => {})
  // Said only where it is another height: the whole page's styles are gone through for what is written here.
  const tall = (el: HTMLTextAreaElement, px: number) => {
    const height = `${px}px`
    if (el.style.height !== height) el.style.height = height
    if (!shown) emptyBox.height = height
  }
  const [stands] = useState(() => (shown ? undefined : { ...emptyBox }))
  const previousText = useRef('')
  fit.current = (typed) => {
    const el = textarea.current
    // Not drawn now (he picks messages), it has no width to measure in: it is fitted as it is shown again.
    if (!el?.clientWidth) return
    // Skip the measuring copy only for an append that still fits. Replacing a
    // selection can remove whole lines even when there are more characters.
    const previous = previousText.current
    previousText.current = shown
    if (typed && shown.length > previous.length && el.scrollHeight <= el.clientHeight && shown.startsWith(previous)) return
    if (!phone) {
      // A desktop, as Discord's: the text is as tall as it is, and the box grows with it to half the
      // window, then scrolls as one (08-composer.css), keeping where it was and the caret in view.
      const scroller = el.closest<HTMLElement>('.composer'), kept = scroller?.scrollTop ?? 0
      tall(el, textHeight(el))
      if (scroller) {
        if (scroller.scrollTop !== kept) scroller.scrollTop = kept
        if (document.activeElement === el) {
          const view = scroller.getBoundingClientRect(), y = caretPoint(el, el.selectionEnd).y
          if (y + LINE + 13 > view.bottom) scroller.scrollTop += y + LINE + 13 - view.bottom
          else if (y - 13 < view.top) scroller.scrollTop -= view.top - (y - 13)
        }
      }
      return
    }
    if (!touchPhone) {
      tall(el, Math.min(textHeight(el), Math.round(window.innerHeight / 3)))
      return
    }
    const footer = el.closest<HTMLElement>('.footer'), app = el.closest<HTMLElement>('.app'), box = el.closest<HTMLElement>('.composer-box')
    const scroll = el.scrollTop, had = el.offsetHeight
    const full = textHeight(el)
    let room = Math.round(window.innerHeight / 3)
    if (footer && app && box) {
      // What the + sheet takes is the keyboard's room, not the box's.
      const sheet = footer.querySelector<HTMLElement>(':scope > .attach-sheet')
      // The line lies above the box, or over the top of the files' row, in its fade (composer.css).
      const line = footer.querySelector<HTMLElement>(':scope > .status-line')
      const top = Math.min(footer.getBoundingClientRect().top, line ? placeInFoot(line).top : Infinity), bottom = box.getBoundingClientRect().bottom, view = app.getBoundingClientRect()
      // Where the keyboard lies over the page (the app's overlay) the box rises over it: that room is not the box's.
      const visible = sheet ? sheet.getBoundingClientRect().top - view.top : view.height - keyboardLift(footer)
      const under = sheet ? 0 : footer.getBoundingClientRect().bottom - bottom
      room = Math.floor(visible * 0.45 - (bottom - top - el.offsetHeight) - under)
    }
    const height = Math.max(Math.min(full, room), Math.min(full, LINE + parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom)))
    tall(el, height)
    if (el.scrollTop !== scroll) el.scrollTop = scroll
    if (document.activeElement === el && (height !== had || full > height)) showCaret(el)
    // The suggestions open above the box, or above the files' row and the line under it, and stop
    // 8pt short of the header.
    const header = el.closest('.chat')?.querySelector('.chat-header')
    const highest = footer?.querySelector(':scope > .upload-row:not(.going)') ? footer.getBoundingClientRect().top : box?.getBoundingClientRect().top
    if (box && header && highest !== undefined) {
      const above = `${Math.max(120, Math.floor(highest - header.getBoundingClientRect().bottom - 16))}px`
      if (box.style.getPropertyValue('--above-box') !== above) box.style.setProperty('--above-box', above)
      if (!shown) emptyBox.above = above
    }
  }
  // Once for all that changed: both ways of it as a chat opened measured the box twice.
  const fittedIn = useRef<string>(undefined)
  useLayoutEffect(() => {
    const room = `${uploads.length} ${touchPhone} ${phone}`, typed = fittedIn.current === room
    fittedIn.current = room
    fit.current(typed)
  }, [shown, uploads.length, touchPhone, phone])
  // The text is measured in the font it is drawn in: one that arrives after the box was fitted (a
  // start with a kept draft, on a slow connection) wraps it anew, and the box is fitted again.
  useEffect(() => {
    const fonts = document.fonts
    if (!fonts?.addEventListener) return
    const again = () => fit.current()
    fonts.addEventListener('loadingdone', again)
    return () => fonts.removeEventListener('loadingdone', again)
  }, [])
  // The chat can narrow without a keystroke (a panel opens or a tablet turns).
  // Ignore our own height writes. Touch phones already watch the whole footer.
  useEffect(() => {
    const el = textarea.current
    if (!el) return
    if (!touchPhone) {
      let width = el.clientWidth
      const observer = new ResizeObserver(() => {
        if (width === el.clientWidth) return
        width = el.clientWidth
        fit.current()
      })
      observer.observe(el)
      return () => observer.disconnect()
    }
    // The room changes with the keyboard and the + sheet, and with the working line.
    const app = el.closest('.app'), footer = el.closest('.footer')
    if (!app || !footer) return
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
    if (replies) textarea.current?.focus()
  }, [replies])

  const slashQuery = !inviting && (!command || editingInvite) && !recording && /^\/(\S*)$/.exec(fromSlash(text) ?? '')?.[1]
  const schedulesOn = useStore((d) => d.reminders !== null)
  const servicesOn = useStore((d) => Boolean(d.services?.length))
  const checkingAccess = useStore(d => !(d.online || d.quiet) || !!d.pendingAccess)
  // Who else reads this chat sees that he types here (writing.ts): at his own keys only, never for a draft
  // that comes back or words put in for him, and over as soon as he sends, empties or leaves the box.
  const writer = !target && !recording && !editingInvite && !card && !command ? hub?.me.id : undefined
  // A message may be on its way: a key, the + or its sheet, a file, or a hand on the microphone.
  const soon = () => { if (machine) agentSoon(channelId) }
  const typed = (box: HTMLTextAreaElement, value: string) => {
    if (!writer || !sameViewer() || box !== textarea.current || box !== document.activeElement || insertedInput(box)) return
    if (!value.trim() || fromSlash(value)) return
    reportWriting(channelId, writer)
    soon()
  }
  useLayoutEffect(() => {
    if (!writer) return
    const stop = () => stopWriting(channelId)
    window.addEventListener('blur', stop)
    return () => { window.removeEventListener('blur', stop); stop() }
  }, [writer, channelId, draftKey])
  useLayoutEffect(() => {
    if (writer && (!text.trim() || fromSlash(text))) stopWriting(channelId)
  }, [writer, text, channelId])
  const own = useMemo(() => [...vocorumCommandsFor(channelId, !target), ...(target?.commands ?? [])], [channelId, hub, checkingAccess, schedulesOn, servicesOn, target])
  // The app a command is listed under: Vocorum, an edition's own, or the bot.
  const appOf = (c: Command) => (isVocorum(c) ? (c.app ?? 'Vocorum') : (app?.name ?? 'Bot'))
  useEffect(() => setPick(0), [slashQuery])
  // Who answers the commands: the agents' bot, named and pictured as its messages here are.
  const machine = useStore((d) => machineOf(d.state, store.channel(channelId)))
  const app = (() => {
    if (!hub) return null
    const user = hub.users.find((u) => u.id === hub.bot.id)
    return { id: hub.bot.id, name: authorName(hub.machine_bots, user ?? { bot: true, username: 'Bot' }, machine), avatar: user?.avatar, machine }
  })()

  // Reserve the name even on an empty or partial query. A hidden local
  // command must not expose a same-named bot command instead.
  const allCommands = () => [...own, ...typedCommands(commands)]
  const matches = pickerRows(typeof slashQuery === 'string' && slashClosed !== text
    ? matchCommands(typedInvite ? own.filter(c => c === inviteCommand) : allCommands(), slashQuery, appOf)
    : [], slashQuery)
  const exactCommand = (name: string) => allCommands().find((c) => c.name === name && (!typedInvite || c === inviteCommand))
  // The bot's command that the words begin with, its name whole and a space after it.
  const commandIn = (words: string) => {
    const line = fromSlash(words)?.toLowerCase()
    const c = line && allCommands().find((c) => line.length > c.name.length + 1 && hasName(line, `/${c.name}`))
    return c && !isVocorum(c) ? c : undefined
  }
  const named = heldName && !command && text === heldName.text ? heldName : null
  useEffect(() => {
    if (heldName && !named) setHeldName(null)
  }, [heldName, named])
  useEffect(() => {
    if (named?.why !== 'loading' || !commands.length) return
    // The words of one he was filling in: it is there again by itself, for him to run (SlashCommand.tsx).
    const known = keptCommand(channelId, text) ? undefined : exactCommand(named.name)
    setHeldName(known ? null : { ...named, why: 'unknown' })
    if (known) chooseCommand(known)
  }, [named, commands])
  const token = tokenAt(text, caret.start)
  useEffect(() => {
    if (token?.trigger === '@' || token?.trigger === '#') tidyNames(guildId)
  }, [token?.trigger, guildId])
  useEffect(() => {
    if (token?.trigger === ':' && !emojiReady) void loadEmoji().then(() => setEmojiReady(true), () => {})
  }, [token?.trigger, emojiReady])
  // The agents' bot is in this server: its commands are to come, even when none have yet.
  const botHere = Boolean(hub && guildId && hub.members?.[guildId]?.some((m) => m.user_id === hub.bot.id))
  const [serverList, setServerList] = useState<CustomEmojiInfo[]>([])
  useEffect(() => {
    if (token?.trigger === ':') void serverEmoji(guildId).then(setServerList)
  }, [token?.trigger, guildId])
  const placeQuery = token?.trigger === '#' ? token.query : null
  const places = useMemo(() => (hub && placeQuery !== null ? placesNamed(hub, guildId, placeQuery) : []), [placeQuery, guildId, hub?.channels, hub?.threads])
  const suggestions: Suggestion[] = (() => {
    if (inviting || typedInvite || command || !token || caret.start !== caret.end || dismissed === token.start || !hub) return []
    // A target is no channel: nobody and nothing to mention, emoji only.
    if (target && token.trigger !== ':') return []
    const q = token.query
    if (token.trigger === '@') {
      // Two alone need no word for everyone.
      const everyone = (isDm(store.channel(channelId)) ? [] : ['everyone', 'here']).filter((x) => x.startsWith(q)).map((x) => ({ key: x, label: x, hint: x === 'here' ? 'Everyone online' : 'Everyone in the channel', insert: `@${x} `, glyph: '@' }))
      // The roles this person may mention here, as Discord: a mentionable one, or any with Mention Everyone. Only who is
      // here, as Discord: this server's people, or the two of a direct message.
      const any = can(P.MENTION_EVERYONE, channelId)
      const here = [...peopleIn(hub, store.channel(channelId)).map((user) => ({ user, role: undefined, names: [user.global_name, user.username] })),
        ...rolesIn(hub, store.channel(channelId)).filter((r) => r.mentionable || any).map((role) => ({ role, user: undefined, names: [role.name] }))]
      const { hits, guess } = look(here, q, (one) => one)
      if (guess && everyone.length) return everyone
      const roles = hits.flatMap(({ role }) => role ?? []).slice(0, 3)
        .map((r) => ({ key: r.id, label: r.name, hint: 'Everyone with this role', insert: `<@&${r.id}> `, glyph: <span style={r.color ? { color: `#${r.color.toString(16).padStart(6, '0')}` } : undefined}>@</span>, guess }))
      // Ten rows in all, and the roles and @everyone keep theirs.
      const people = hits.flatMap(({ user }) => user ?? []).slice(0, 10 - roles.length - everyone.length)
        .map((u) => ({ key: u.id, label: u.global_name ?? u.username, hint: u.global_name && u.global_name !== u.username ? handleOf(u) : undefined, insert: `<@${u.id}> `, glyph: <Avatar immediate id={u.id} size="inline" version={u.avatar} />, guess }))
      return [...people, ...roles, ...everyone]
    }
    if (token.trigger === '#') {
      return places
    }
    if (!emojiIndex) return []
    return suggestEmoji(q, serverList.map((e) => ({ emoji: customTag(e), name: e.name })), emojiIndex, recentEmoji(), toned())
      .map(({ emoji, name, guess }) => ({ key: emoji, label: `:${name}:`, insert: customName(emoji) ? `:${name}: ` : `${emoji} `, glyph: emoji, guess }))
  })()
  const suggestPick = suggestAt ?? (suggestions[0]?.guess ? -1 : 0)
  useEffect(() => setSuggestPick(null), [token?.trigger, token?.query])
  const suggestList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    revealChoice(suggestList.current?.querySelector<HTMLElement>('[aria-selected=true]'))
  }, [suggestPick, suggestions.length])

  const replaceRange = (start: number, end: number, insert: string, select?: [number, number], from = text) => {
    const next = from.slice(0, start) + insert + from.slice(end)
    const [a, b] = select ?? [start + insert.length, start + insert.length]
    const direction = a === b ? undefined : textarea.current?.selectionDirection
    // Its input event brings the words here, as his typing does (onChange).
    if (textarea.current && from === text && textarea.current.value === text && editBox(textarea.current, start, end, insert)) {
      textarea.current.setSelectionRange(a, b, direction)
      return setCaret({ start: a, end: b })
    }
    if (textarea.current) {
      textarea.current.value = next
      textarea.current.setSelectionRange(a, b, direction)
    }
    editText(next)
    setCaret({ start: a, end: b })
  }
  // Words typed or pasted behind a picked command go into its options (SlashCommand.tsx `place`): `was`, what the field holds,
  // becomes `next` with each of them in its place. As a finished emoji: before the key is in, one step for Undo.
  const fillOptions = (was: string, next: string, at: number) => {
    // A space after its whole name takes a command as the list does, as in Discord; the words behind it are for its options.
    const spelled = command || localInput || uploads.length ? undefined : commandIn(next)
    if (spelled && spelled.name !== commandIn(text)?.name) {
      chooseCommand(spelled, { listed: true, typed: { text: next, at } })
      return true
    }
    const placed = command && !pausedForm ? slash.place(next, at) : null
    if (!placed) return false
    // Only what is new, whole characters, so that Undo leaves the caret where it was.
    const old = [...was], now = [...placed.text], most = Math.min(old.length, now.length)
    let same = 0, end = 0
    while (same < most && old[same] === now[same]) same++
    while (end < most - same && old.at(-1 - end) === now.at(-1 - end)) end++
    const start = old.slice(0, same).join('').length, changed = old.slice(same, old.length - end).join('').length
    replaceRange(start, start + changed, now.slice(same, now.length - end).join(''), [placed.at, placed.at], was)
    return true
  }
  const placing = useRef(fillOptions)
  placing.current = fillOptions
  // From a picker, where the caret was. A server's emoji reads as :name: while typing; sending turns it back into the emoji.
  const putEmoji = (emoji: string) => {
    const words = customName(emoji) ? `:${customName(emoji)}:` : emoji
    if (!fillOptions(text, text.slice(0, caret.start) + words + text.slice(caret.end), caret.start + words.length)) replaceRange(caret.start, caret.end, words)
  }
  // A command's text without the room round its chips, which is the box's own.
  const copyPlain = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const { value, selectionStart: start, selectionEnd: end } = e.currentTarget
    if (!command || start === end) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', plainText(value.slice(start, end)))
    if (e.type === 'cut') replaceRange(start, end, '')
  }
  // ":tada:" typed to its end is the emoji, as in Discord; a server's own stays its name until it is sent.
  // Before the colon is in (`typing`), so that it is one step for Undo; a screen's keyboard keeps its own
  // record of what it typed, and there the finished name is replaced.
  const closeEmoji = (value: string, at: number, typing = false) => {
    if (command) return
    if (!emojiIndex) {
      // The names are still on their way here: it has its turn when they come, if it still stands there.
      if (late.current?.key !== draftKey) late.current = { key: draftKey, upTo: [] }
      late.current.upTo.push(value.slice(0, at))
      return void loadEmoji().then(() => closeLate.current(), () => {})
    }
    const closed = closedEmoji(value, at, serverList, emojiIndex)
    if (!closed) return
    const emoji = toned()(closed.emoji)
    rememberEmoji(emoji)
    if (typing) replaceRange(closed.start, at - 1, emoji)
    else replaceRange(closed.start, at, emoji, undefined, value)
    return true
  }
  const late = useRef<{ key: string; upTo: string[] } | null>(null)
  const closeLate = useRef(() => {})
  closeLate.current = () => {
    const names = late.current?.key === draftKey && !command && !composition.current ? late.current.upTo : []
    late.current = null
    let now = text, from = 0, to = 0, { start, end } = caret
    // From the last to the first, so that the places of those before it stay; what he has typed on since keeps its caret.
    for (const upTo of names.reverse()) {
      const closed = now.startsWith(upTo) && closedEmoji(upTo, upTo.length, serverList, emojiIndex!)
      if (!closed) continue
      const emoji = toned()(closed.emoji), after = closed.start + emoji.length, less = upTo.length - after
      const moved = (at: number) => (at <= closed.start ? at : Math.max(after, at - less))
      rememberEmoji(emoji)
      now = now.slice(0, closed.start) + emoji + now.slice(upTo.length)
      start = moved(start); end = moved(end)
      from = closed.start; to ||= upTo.length
    }
    if (now !== text) replaceRange(from, to, now.slice(from, now.length - (text.length - to)), [start, end])
  }
  const closing = useRef(closeEmoji)
  closing.current = closeEmoji
  const chooseSuggestion = (s: Suggestion) => {
    if (!token) return
    if (token.trigger === ':') rememberEmoji(s.key)
    replaceRange(token.start, caret.start, boxWords(s.insert, guildId, text.slice(0, token.start).slice(-2), text.slice(caret.start, caret.start + 2)))
  }
  // A picked bot command in the box: its header, its chips and its Send (SlashCommand.tsx).
  // While the IME owns the field a pending command cannot treat its unchanged
  // value as consent to clear it. Check at acknowledgement, even before the
  // first input event. An unavailable field takes the normal revised-form path.
  const commandField = useMemo(() => ({
    get current() {
      const el = textarea.current
      return el?.dataset.composing === undefined && underInvite.current === null ? el : null
    },
  }), [])
  const pausedForm = command && (editingInvite || inviting)
  const slash = useSlashCommand({ command, setCommand, text: pausedForm ? draft : text, here: entry.key === draftKey, caret: pausedForm || preedit !== null ? 0 : caret.end, replaceRange, textarea: commandField, channelId, channels, desktop, app, onResult, onError })
  useEffect(() => {
    // One that is only shown again is not written. That it was run is a change of his too, with no key typed: left as it
    // was, it would stand here again without a word that it may have run.
    const ran = Boolean(command) && !slash.form
    if (entry.key !== draftKey || (!entry.revision && !ran)) return
    if (!entry.revision) setEntry(e => e.key === draftKey && !e.revision ? { ...e, revision: 1 } : e)
    keepCommand(channelId, slash.form)
    writeDraft(draftKey, command && !slash.form ? slash.draft : entry.text)
  }, [draftKey, entry, command, slash.form, slash.draft])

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
  // Recheck on focus and composition end even when the offsets did not change:
  // a modal may have taken the bar away while leaving the selection in place.
  useLayoutEffect(() => {
    const el = textarea.current
    if (!el || el.dataset.composing !== undefined || caret.start === caret.end || document.activeElement !== el || fits('(pointer: coarse)')) return setBar(null)
    const at = caretPoint(el, caret.start)
    const end = caretPoint(el, caret.end)
    setBar({ x: at.y === end.y ? (at.x + end.x) / 2 : at.x + 60, y: at.y })
  }, [caret])
  // It stays on the words picked while the window gets another size.
  const barred = bar !== null
  useEffect(() => {
    const el = textarea.current
    if (!barred || !el) return
    const again = () => setCaret({ start: el.selectionStart, end: el.selectionEnd })
    const sizes = new ResizeObserver(again)
    sizes.observe(el)
    window.addEventListener('resize', again)
    return () => { sizes.disconnect(); window.removeEventListener('resize', again) }
  }, [barred])

  // `listed`: picked from the list, not sent as a name. `typed`: the box with its name typed whole, and the caret.
  const chooseCommand = (c: Command, { args = '', listed = false, typed }: { args?: string; listed?: boolean; typed?: { text: string; at: number } } = {}) => {
    setInviteInput(null)
    setPick(0)
    if (!isVocorum(c)) return slash.pick(c, listed, typed)
    if (c !== inviteCommand || inviteInput === null) setText('')
    if (c !== inviteCommand || !pausedForm) setCommand(null)
    noteUsed(c)
    setCardArgs(args)
    if (c.Card) setCard(c)
    else c.run?.({ channelId, close: () => setCard(null), args })
  }

  // One pressed by its name in the chat comes as from the list, for him to run. What he has begun is never written over for it.
  useEffect(() => takesCommands(textarea.current, (name) => {
    const c = typedCommands(commands).find((c) => c.name === name)
    if (!c || command?.name === name) return
    if (command ? slash.populated : text.trim() || uploads.length || localInput || recording) return onError('Keep or clear your draft first.')
    chooseCommand(c, { listed: true })
  }))

  // Drops anywhere in the chat, pastes and the file picker share this intake.
  // A picked command owns the whole selection, even when it can't use it.
  const addFiles = (files: FileList | File[], preview?: string) => {
    if (!files.length) return
    if (preview && (command || !takesFiles)) URL.revokeObjectURL(preview)
    if (command) {
      if (!command.options.some(o => o.type === 11)) store.fail('This command doesn’t take files.')
      else if (files.length > 1) store.fail('No files added. Add one file at a time.')
      else if (!slash.takeFile(files[0]!)) store.fail('File not added. Choose a file option in the command.')
      return
    }
    if (!takesFiles) return void store.fail(`${NO_FILES}.`)
    // Said now, and not once all of it has gone up.
    if (friendIn(channelId) && [...files].some((f) => f.size > MOST_FILE)) return void store.fail(TOO_LARGE_FOR_FRIEND)
    glideRow.current = true
    draftFiles.add(draftKey, files, preview)
    soon()
  }
  const wordsAsFile = () => {
    const words = text, had = new Set(draftFiles.list(draftKey).map((u) => u.key)), mine = store.viewerGuard()
    addFiles([new File([words], 'message.txt', { type: 'text/plain' })])
    setText('')
    const made = draftFiles.list(draftKey).find((u) => !had.has(u.key))
    if (made) store.notice('Your message is a file now', { label: 'Undo', run: () => {
      if (!mine() || !draftFiles.list(draftKey).some((u) => u.key === made.key)) return
      draftFiles.remove(draftKey, [made.key])
      outbox.wordsInto(channelId, words)
    } }, { chat: channelId, here: true })
  }
  const addRef = useRef(addFiles)
  addRef.current = addFiles
  // Files dragged anywhere over this chat, as Discord: the notice, and the drop comes here.
  const dropping = useFileDrop(textarea, (files) => addRef.current(files))
  const changeUpload = (u: Upload, patch: Pick<Partial<Upload>, 'name' | 'description' | 'spoiler'>) => draftFiles.change(draftKey, u.key, patch)
  const removeUpload = (u: Upload) => {
    const at = draftFiles.list(draftKey).findIndex((x) => x.key === u.key), was = draftFiles.list(draftKey)[at], mine = store.viewerGuard()
    draftFiles.remove(draftKey, [u.key])
    if (was) store.notice('File removed', { label: 'Undo', run: () => {
      if (!mine()) return
      const now = draftFiles.again(draftKey, was, at)
      marks.current = marks.current.map((m) => (m.key === was.key ? { ...m, key: now } : m))
      sameFile(voiceKey, was.key, now)
    } })
  }

  // Right-click or hold Send: post it later instead (the hub posts it as you).
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const localInput = inviting || inviteInput !== null || typedInvite
  const canSchedule = schedulesOn && !target && !localInput
  const schedulesStart = useStore((d) => d.state?.features?.includes('schedule-start') === true)
  const schedulesFiles = useStore((d) => d.state?.features?.includes('schedule-files') === true)
  const canAttachText = takesFiles && !command && !localInput && text.trim()
  const scheduleChoice = useStore((d) => threadTakesDelivery(d.state, toldSession(d, channelId)))
  // Even if a peer changes the draft back to the submitted words, an
  // observed replacement invalidates any earlier permission to remove it.
  const peerRevision = useRef(0)
  useLayoutEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === draftKey || event.key === null) peerRevision.current++
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [draftKey])
  // The Add menu can retain a callback before its submenu even opens.
  // Keep the revision that goes with those words through every picker.
  const scheduleOrigin = () => ({
    revision: textRevision.current, field: textarea.current, peer: peerRevision.current,
    saved: committed.current.entry === entry && committed.current.text === text &&
      entry.key === draftKey && entry.text === text && !composition.current && savedScheduleDraft(draftKey, text),
  })
  // What goes as a message: each name as who it is, and a command's text with the spaces he typed.
  const wordsOut = (words: string) => quiet(sentWords(fromSlash(words) ? plainText(words) : words, guildId))
  // Every file of a message at the hub, as Send does it. Null when one was taken away or did not arrive.
  const filesUp = async (files: DraftFile[]) => {
    if (sending.current) return null
    handOver()
    setPosting(new Set(files.filter((u) => !u.attachment).map((u) => u.key)))
    try {
      draftFiles.begin(draftKey)
      const up = await uploadedBatch(draftKey, files)
      if (!up) throw new Error('An attachment failed to upload. Retry or remove it first.')
      if (attachmentsChanged(draftKey, files, up, reviewing.current)) throw new Error(outbox.attachmentChanged)
      return up.map((a, i) => ({ ...a, description: files[i]!.description.trim() }))
    } finally {
      handedOver(false)
      setPosting(null)
    }
  }
  const scheduleSheet = (at: SheetAt, origin = scheduleOrigin()): SheetSpec => {
    const content = text, files = uploads, { revision, field, peer, saved } = origin
    const answers = replyTo && { message_id: replyTo.id, ...(!replyPing && { ping: false as const }) }, answered = replyRevision.current
    const owned = () => sameViewer() && currentInput() && draftOf(channelId) === draftKey
    const schedule = async (when: ({ at: number } | { cron: string; at: number }) & { delivery?: 'queue' }) => {
      const { body, flags } = wordsOut(content)
      const expanded = await expandEmoji(body, guildId)
      if (!owned()) return
      const attached = files.length ? await filesUp(files) : []
      if (!attached || !owned()) return
      const going: Going = schedulesStart ? startNow() : {}
      const request: ScheduleRequest = {
        channel_id: channelId, content: expanded, ...(flags && { flags }),
        ...('cron' in when ? { cron: when.cron, zone: timeZone() } : { at: when.at }),
        ...deliveryFields({ ...when, ...going }), ...answers, ...(attached.length > 0 && scheduledFiles(attached)),
      }
      const uncertain = () => { store.fail('Could not confirm the schedule.', { action: { label: 'Check scheduled', run: () => sessionActions.scheduled?.(channelId) } }) }
      let s
      try {
        s = await api.schedule(request)
      } catch (error) {
        if (!owned()) return
        if (error instanceof ApiError && error.status >= 400 && error.status < 500 || neverSent(error)) throw error
        return uncertain()
      }
      if (!owned()) return
      if (!matchesSchedule(request, hub?.me.id, s)) return uncertain()
      if (saved && peerRevision.current === peer && field && textarea.current === field && field.isConnected && field.value === content &&
          !composition.current && textRevision.current === revision && clearScheduledDraft(draftKey, content)) {
        // The checked removal already committed. Reflect it without a second
        // write, and never replace an edit queued ahead of this update.
        setEntry(previous => previous === entry ? { key: draftKey, text: '', revision: 0 } : previous)
      } else if (attached.length && !field?.isConnected) {
        // He left the chat while its files went up: the words that went with them do not wait there alone.
        clearLeftDraft(draftKey, content)
      }
      // What was changed or added since stays for the next message.
      if (attached.length && !attachmentsChanged(draftKey, files, attached, reviewing.current)) draftFiles.spent(draftKey, files.map((u) => u.key))
      started(going.start)
      if (answers && replyRevision.current === answered) onCancelReply()
      store.upsertScheduled(s)
      store.notice('cron' in when ? `Scheduled: ${cronLabel(when.cron, s.next_at, s.zone)}.` : `Message scheduled for ${remindSaid(when.at)}.`)
    }
    return timesSheet(at, { now: () => void send(), repeat: true, choice: scheduleChoice, pick: schedule, onError })
  }
  // A long press runs the callback of the render that saw its pointerdown,
  // about half a second later. Bind its origin to that same moment.
  const pressOrigin = useRef<{ entry: typeof entry; origin: ReturnType<typeof scheduleOrigin> } | null>(null)
  const sendPress = usePress((at) => {
    const held = pressOrigin.current
    pressOrigin.current = null
    if (!canSchedule || !(text.trim() || uploads.length)) return
    if (uploads.length && !schedulesFiles) return onError(TEXT_ONLY)
    setSheet(scheduleSheet(at, held?.entry === entry ? held.origin : undefined))
  })
  // Where the thread takes them, a hold on Send offers the ways (SendChoices.tsx) and Schedule
  // stays in the + menu; elsewhere a hold still schedules. A computer with a mouse has no Send:
  // the ways sit in the box.
  const desk = useMediaQuery(DESK)
  // A voice note being recorded is just another body for the ways: the one Send, the one hold.
  const sendAs = (way: Way) => (recording ? sendNote(way) : void send(way))
  // A live upload's progress or the recording clock can change under a hold.
  // Replacing the actual message, its files, or its reply ends that press.
  const heldFiles = uploads.map(u => u.key).join(',')
  const holdBody = useMemo(() => ({}), [draftKey, text, preedit, command, heldFiles, posting, replyTo?.id, replyPing])
  const sendHold = useHoldWays(choice && !desk && !localInput, busy, adds, sendAs, rec.phase === 'locked', holdBody)
  // A touch can generate a compatibility click on the replacement button.
  // It belongs to the input visible when the finger first went down.
  const pressedLocal = useRef(false)
  const filled = Boolean(shown.trim() || uploads.length)
  const ready = filled && !posting
  // Files alone leave the mic beside Send: he can say what they are about. A computer has it beside words too.
  const micBeside = takesVoice && (desktop && !(desk && choice) || speaksWith && uploads.length > 0 && (desktop || !shown.trim()))
  // A way clicked with nothing to send is picked for this thread, on this device: every Enter goes
  // that way, across leaving and coming back, until a click on it unpicks it.
  // While it cannot be used (Queue with no run to wait behind) Enter is a plain send.
  const [wayPick, setWayPick] = useState<Way | null>(() => pickedWay(channelId))
  useEffect(() => setWayPick(pickedWay(channelId)), [channelId])
  const modeNow = !desk || !wayPick || (wayPick === 'fork' && !FORK) ? null : deliveryNow(wayPick) ?? null
  const chooseWay = (way: Way) => {
    const next = way === 'interrupt' || way === modeNow ? null : way
    setWayPick(next)
    pickWay(channelId, next)
  }
  const modeWords = modeNow && { add: 'Add a message for', queue: 'Queue a message to', fork: 'Ask in a fork of' }[modeNow]
  // Its edge would take the first letters of a name from right to left, and not the last.
  const fittedPlaceholder = useFittedLine(modeWords ? placeholder.replace(/^Message/, modeWords) : placeholder, textarea, phone || !!directionOf(placeholder))

  // The + menu: attach, schedule and record from one place, like Discord's.
  const attach = useRef<HTMLButtonElement>(null)
  const [plusMenu, setPlusMenu] = useState<SheetSpec | null>(null)
  const scheduleTyped = (at: SheetAt, origin?: ReturnType<typeof scheduleOrigin>) => {
    if (!text.trim() && !uploads.length) { onError('Write the message first, then schedule it.'); return textarea.current?.focus() }
    if (uploads.length && !schedulesFiles) return onError(TEXT_ONLY)
    setSheet(scheduleSheet(at, origin))
  }
  const openPlusMenu = () => {
    soon()
    const at = below(attach.current!, 'start')
    const revision = textRevision.current
    const origin = canSchedule && (uploads.length ? schedulesFiles : text.trim()) ? scheduleOrigin() : undefined
    const attachText = () => {
      if (generation !== inputGeneration() || !textarea.current) return
      if (revision !== textRevision.current || textarea.current.value !== text) return store.fail('The message changed. Open Add again to attach it.')
      wordsAsFile()
    }
    setPlusMenu({
      at,
      title: 'Add to message',
      plain: true,
      groups: [[
        ...(takesFiles || command ? [{ label: 'Upload a File', icon: 'file' as const, run: () => fileInput.current?.click() }] : [{ label: 'Upload a File', icon: 'file' as const, disabled: true, sub: NO_FILES, run: () => {} }]),
        // Discord's, offered once there are words: the draft leaves the box and stands in it as message.txt.
        ...(canAttachText ? [{ label: 'Upload Your Message as a File', icon: 'file' as const, run: attachText }] : []),
        ...(canSchedule ? [{ label: 'Schedule Message', icon: 'calendar' as const, run: () => scheduleTyped(at, origin), more: () => origin ? scheduleSheet(at, origin) : null }] : []),
        ...(!recording && !retained && takesVoice ? [{ label: 'Record Voice Message', icon: 'mic' as const, run: startRecording }] : []),
      ]],
    })
  }
  // With Shift, and by Ctrl+Shift+U: the choice of files at once. Where the box takes none, + says why.
  const chooseFiles = () => {
    if (takesFiles || command) fileInput.current?.click()
    return takesFiles || Boolean(command)
  }
  // Phones: + opens Discord's sheet under the box, where the keyboard was, and turns to an X.
  // The X or a tap in the box puts the keyboard back; the files stay above the box either way.
  const attachId = useId()
  const [sendSlot, setSendSlot] = useState<HTMLDivElement | null>(null)
  const [library, setLibrary] = useState<PhotoLibrary | null>(null)
  // The drawer refreshes its page on return, but the draft can contain older
  // photos or outlive the drawer. Validate those IDs, never infer revocation
  // from a missing thumbnail or a failed bridge call. A system picker copy
  // (pick-…) has its own permission, independent of library access.
  const checkingPhotos = useRef(false)
  useEffect(() => {
    if (!library) return
    let generation = 0
    const check = async () => {
      const mine = ++generation
      const items = draftFiles.list(draftKey).flatMap(u => u.library && !u.library.id.startsWith('pick-') ? [{ key: u.key, item: u.library }] : [])
      checkingPhotos.current = items.length > 0
      if (!items.length) return
      try {
        const access = await library.status()
        if (mine !== generation || access === 'undetermined') return
        const allowed = access === 'denied' ? [] : await library.get(items.map(u => u.item.id))
        if (mine !== generation) return
        const ids = new Set(allowed.map(p => p.id))
        const current = draftFiles.list(draftKey)
        const removed = items.filter(u => !ids.has(u.item.id) && current.some(v => v.key === u.key && v.library === u.item))
        if (!removed.length) return
        revokedPhotos.current = new Set(removed.map(u => u.key))
        draftFiles.remove(draftKey, [...revokedPhotos.current])
      } catch { /* A temporary failure is not a change of permission. */ }
      finally { if (mine === generation) checkingPhotos.current = false }
    }
    const front = () => { if (document.visibilityState === 'visible') void check() }
    document.addEventListener('visibilitychange', front)
    window.addEventListener('vocorum:resumed', front)
    return () => {
      generation++
      checkingPhotos.current = false
      document.removeEventListener('visibilitychange', front)
      window.removeEventListener('vocorum:resumed', front)
    }
  }, [library, draftKey])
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
  const canOpenDrawer = !desktop && !command && !recording
  const addingNow = canOpenDrawer ? adding : null
  const openAdding = (kind: 'attach' | 'emoji' = 'attach') => {
    soon()
    const keyboard = keyboardUp()
    const shell = keyboardShell()
    // As tall as the keyboard it takes over from, so the box does not move. On a short screen (a
    // phone on its side) never so tall that the header, the box and the row of files a pick will
    // add (with the line it brings down under it) would be pushed off the screen; at least the
    // handle and the bar.
    // (The list's own room: what a keyboard up now has taken from it, or this drawer still on its way out, is counted back in.)
    const chat = textarea.current?.closest('.chat')
    const list = chat?.querySelector<HTMLElement>('.messages')
    const room = chat && list ? list.getBoundingClientRect().height + keyboardTakes(chat) - 10 - (uploads.length ? 0 : 77 + 24) - 24 : Infinity
    const height = Math.round(Math.max(116, Math.min(likelyKeyboard(), window.innerHeight * 0.55, room)))
    textarea.current?.blur()
    settleKeyboard()
    setAdding({ height, phase: keyboard && !shell ? 'swap' : 'lift', kind })
  }
  // Where the keyboard lies over the page the sheet takes no room and the box is lifted over it
  // (keyboard.ts): closing lowers the box by that lift, and a keyboard on its way back keeps it.
  const closeAdding = (keyboard = false) => {
    if (keyboard) return void textarea.current?.focus()
    keyboardStandIn(0)
    setAdding((a) => (!a || reducedMotion() ? null : { ...a, phase: 'leaving' }))
  }
  // A tap in the box: the keyboard is on its way.
  const yieldAdding = () => {
    keyboardStandInYield()
    setAdding((a) => (!a || reducedMotion() ? null : a.phase === 'leaving' ? a : { ...a, phase: keyboardShell() ? 'leaving' : 'yielding' }))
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
  useEffect(() => setAdding(null), [draftKey, phone, command])
  // Open, and not on its way out.
  const opened = Boolean(addingNow && addingNow.phase !== 'leaving' && addingNow.phase !== 'yielding')
  // One drawer, two contents: the other's button swaps them in place, as Discord's does.
  const openedAs = opened ? addingNow!.kind : null
  // One button and one press owner, even when a file is still uploading.
  // Keep commands and text-only drafts with the visible message box.
  const inPhotos = openedAs === 'attach' && uploads.length > 0 && !localInput
  // A wider window's box is a card, and the drawer comes after it; a phone's stands in the bar with the box.
  const besideBox = (drawer: React.ReactElement) => {
    const foot = fits(media('(--phone)')) ? null : textarea.current?.closest('.chat-foot')
    return foot ? createPortal(drawer, foot) : drawer
  }
  const placeSend = (button: React.ReactElement) => inPhotos && sendSlot ? createPortal(button, sendSlot) : button
  // Let only the glyph fade out. An empty selection loses its action immediately.
  // The second tap of a quick double one lands on what is left there, not on the photo under it.
  const photoSend = (
    <>
      <div className="attach-quick" inert={!inPhotos}>
        <div ref={setSendSlot} />
        {!inPhotos && <span aria-hidden="true"><Icon name="sendKey" size={22} /></span>}
      </div>
      <div className="attach-quick-guard" aria-hidden="true" />
    </>
  )
  const toggleDrawer = (kind: 'attach' | 'emoji') => {
    if (openedAs === kind) return closeAdding(true)
    if (openedAs) return setAdding((a) => (a ? { ...a, kind } : a))
    openAdding(kind)
  }
  useBackCloses(opened, () => closeAdding())
  // A touch anywhere above the box (the chat, the header) puts the sheet away, as Discord's does;
  // the touch goes on to what it landed on. A button there takes its press first: the chat comes down
  // as the sheet goes, and the button was gone from under the finger before it had been pressed.
  useEffect(() => {
    if (!opened) return
    const off = new AbortController()
    let press: AbortController | undefined
    document.addEventListener('pointerdown', (e: PointerEvent) => {
      press?.abort()
      if (!(e.target instanceof Element) || e.target.closest('.footer, .sheet-layer, .modal-layer, [role=dialog]')) return
      if (!e.target.closest('button, a[href], [role=button]')) return closeAdding()
      press = new AbortController()
      const once = { capture: true, once: true, signal: press.signal }
      document.addEventListener('click', () => window.setTimeout(closeAdding), once)
      document.addEventListener('pointercancel', () => closeAdding(), once)
    }, { capture: true, signal: off.signal })
    return () => { off.abort(); press?.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])
  useLayer(Boolean(addingNow), () => closeAdding(), { late: true })
  // A photo ticked in the sheet's grid is in the draft by its id (draft.ts): the grid shows the
  // tick for as long as it is there, however it is removed, and it goes up when the message is sent.
  const picked = useMemo(() => new Set(uploads.flatMap((u) => (u.library ? [u.library.id] : []))), [uploads])
  // A system picker may return after a command was picked and even cancelled.
  // The same channel then has a new box, not the one that asked for the photos.
  const pickerTarget = useMemo(() => ({ draftKey, command }), [draftKey, command])
  const currentTarget = useRef<typeof pickerTarget | null>(null)
  const photoRequest = useRef<Promise<Photo[]> | null>(null)
  useLayoutEffect(() => () => { photoRequest.current = null }, [pickerTarget, openedAs])
  const fileTarget = useRef<typeof pickerTarget | null>(null)
  useLayoutEffect(() => {
    currentTarget.current = pickerTarget
    return () => { currentTarget.current = null }
  }, [pickerTarget])
  const addPhotos = (chosen: Photo[]) => {
    if (!library || !chosen.length) return false
    if (command || currentTarget.current !== pickerTarget) {
      store.fail('Photos not added. The message box changed. Choose them again.')
      return false
    }
    glideRow.current = true
    draftFiles.addLibraries(draftKey, chosen.map((item) => ({ item, preview: library.thumb(item.id, THUMB) })))
    return true
  }
  const receivePhotos = (request: Promise<Photo[]>) => {
    photoRequest.current = request
    void request.then(chosen => {
      if (!chosen.length || !sameViewer()) return
      if (photoRequest.current !== request) return store.fail('Photos not added. The message box changed. Choose them again.')
      addPhotos(chosen)
    }, () => {}).finally(() => { if (photoRequest.current === request) photoRequest.current = null })
  }
  const togglePhoto = (photo: Photo) => {
    const have = uploads.find((u) => u.library?.id === photo.id)
    // A second tap on it in the grid picks it again: only what he wrote about it is gone.
    if (have && (have.description || have.spoiler)) removeUpload(have)
    else if (have) draftFiles.remove(draftKey, [have.key])
    else addPhotos([photo])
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
      if ('key' in source || !addPhotos([source])) return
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
        upload?.error && !upload.final ? [{ label: 'Retry Upload', icon: 'retry', run: () => draftFiles.retry(draftKey, upload.key) }] : [],
        [
          { label: kind === 'image' ? 'Image Description' : kind === 'video' ? 'Video Description' : 'File Description', icon: 'image', chevron: true, run: withFile((u) => setEditing(u.key)) },
          { label: 'Mark as Spoiler', icon: 'eyeOff', check: true, checked: !!upload?.spoiler, run: withFile((u) => changeUpload(u, { spoiler: !u.spoiler })) },
          ...(editable(upload?.file) || (item?.kind === 'image' && library?.edit) ? [{ label: 'Edit Image', icon: 'crop' as const, chevron: true, run: withFile((u) => setEditingImage(u.key)) }] : []),
        ],
      ],
      wide: upload ? { label: 'Remove File', icon: 'trash', red: true, run: () => removeUpload(upload) }
        : { label: 'Add File', icon: 'image', green: true, run: () => { if ('id' in source) togglePhoto(source) } },
    })
  }
  const addActions: AttachAction[] = [
    { key: 'files', label: 'Files', icon: 'paperclip', run: () => fileInput.current?.click() },
    // Words in the box: they go as a file instead (Discord's Upload message as file, a computer's too).
    ...(canAttachText ? [{ key: 'as-file', label: 'As File', icon: 'file' as const, run: wordsAsFile }] : []),
    ...(canSchedule ? [{ key: 'schedule', label: 'Schedule', icon: 'calendar' as const, run: () => { closeAdding(); scheduleTyped(below(attach.current!, 'start')) } }] : []),
    ...(!retained && takesVoice ? [{ key: 'voice', label: 'Voice', icon: 'mic' as const, run: () => { closeAdding(); startRecording() } }] : []),
  ]
  // `way`: how this message reaches the thread's agent (KEYS in SendChoices.tsx).
  const startThread = async (body: string, choice: NewThreadChoice) => {
    handOver()
    const content = text, sentText = textRevision.current
    let ok = false
    try {
      const prompt = await expandEmoji(body, guildId)
      if (!sameViewer()) return
      const result = await startWith(channelId, prompt, choice)
      if (!sameViewer()) return
      if (!result.acknowledged) return onError('/new-session may have run. Check the channel.')
      ok = true
      if (textRevision.current === sentText) setText((t) => (t === content ? '' : t))
      setChoice(channelId, null)
      onResult(result, 'new-session')
    } catch (e) {
      if (sameViewer()) onError(e)
    } finally {
      handedOver(ok)
    }
  }
  const wordFirst = useWordFirst((way?: Way, checked?: string) => void send(way, checked))
  // `checked`: the words he let through at the bar, a key's name in its place or as they are.
  const send = async (way?: Way, checked?: string): Promise<unknown> => {
    // A held Enter or another delivery gesture still belongs to the card,
    // not the underlying message (which may consist solely of attachments).
    if (inviting) return
    if (wordFirst(way, checked)) return
    if (typedInvite) {
      if (!own.includes(inviteCommand)) return store.fail('You can’t invite people from this chat.')
      return chooseCommand(inviteCommand)
    }
    // A Vocorum command typed with words after it ("/add-device iPad") runs here, never sent.
    const typed = /^\/([\w-]+)\s+([\s\S]+)$/.exec(text.trim())
    const ownTyped = typed && own.find((c) => c.name === typed[1])
    if (ownTyped) return chooseCommand(ownTyped, { args: typed[2]!.trim() })
    if (matches.length && slashQuery !== '') {
      chooseCommand(matches[pick] ?? matches[0]!, { listed: true })
      return
    }
    // An exact command name runs, the list put away or not; never a message. Before the bot's
    // commands have come (a fresh install: "/login" went as text), it waits for them. A name no
    // command has is said so; sent again, it goes as a message.
    // So with the words of a command he was filling in, where that command is not here.
    const kept = keptCommand(channelId, text)
    const name = kept?.name ?? (!uploads.length && /^\/([\w-]+)$/.exec(text.trim())?.[1])
    if (name) {
      const known = !kept && exactCommand(name)
      if (known) return chooseCommand(known)
      if (botHere && !commands.length) return setHeldName({ name, text, why: 'loading' })
      if (named?.why !== 'unknown') return setHeldName({ name, text, why: 'unknown' })
      setHeldName(null)
    }
    if (localInput) return
    // Nor does a line with words after a command's name, there again by Undo or from before the commands came: it is in the
    // box as that command, for him to run.
    const line = !uploads.length && commandIn(text)
    if (line) return chooseCommand(line, { listed: true, typed: { text, at: text.length } })
    const files = uploads
    const { body, flags } = wordsOut(text)
    if (!body.trim() && files.length === 0) return
    if (sending.current || (target && targetGoing)) {
      const same = handing.current === inBox() || (targetGoing && !targetGoing.first && heldTarget?.text === text)
      return same ? undefined : setPress({ box: inBox(), way, start: choiceFor(channelId) })
    }
    if (checkingPhotos.current && files.some(u => u.library)) return onError('Checking photo access. Try sending again.')
    if (files.some((u) => u.error)) return onError('An attachment failed to upload. Retry or remove it first.')
    // To a bot that takes no model beside a message it goes as /new-session, and his words are no message then.
    const startModel = startsHere && !target && !files.length && !replyTo && !startsOnPicked(channelId) && takesModel(channelId) ? choiceFor(channelId) : null
    if (startModel) return startThread(body, startModel)
    // The words are kept before their emoji are looked up: a slow list must not hold them in the box.
    const drawn = emojiNow(checked ?? body, guildId), words = drawn ?? checked ?? body
    // Asked before anything leaves the box: what goes to the hub first empties it, and comes back a moment later.
    // A friend's pass is meant to be pasted here: the hub takes it out of the words before it looks for keys.
    if (!target && checked === undefined) {
      const spans = secretSpans(words).filter((s) => s.kind !== 'vocorum_pass')
      // Pressed again while he is asked: the bar stays, and what he lets through goes the way he pressed last.
      if (spans.length) return setGuard((g) => g ? { ...g, way } : { nonce: `box-${textRevision.current}`, text: words, spans, way })
    }
    if (writer) stopWriting(channelId)
    const going = goingNow(way)
    photoRequest.current = null
    const content = text
    const sentText = textRevision.current, sentReply = replyRevision.current
    if (!target) {
      // Of a key he moved to the vault nothing is kept, not even in what would come back to the box.
      const typed = checked === undefined || checked === guard?.text ? content : `${SILENT_PREFIX.exec(content)?.[0] ?? ''}${checked}`
      const intent = {
        channelId, content: words,
        ...(typed !== words && { typed }),
        ...(drawn === null && { emoji: guildId }),
        ...(flags && { flags }),
        ...(replyTo && { reply: { id: replyTo.id, ping: replyPing } }),
        ...(checked !== undefined && { secretOk: true }),
        ...going,
      }
      // With files too it is the outbox's from here, and in the chat: its box is free, however long they take.
      const result = files.length ? sendFiles(intent, files, draftKey, replyTo ?? undefined) : outbox.send(intent, replyTo ?? undefined)
      if (!result.saved) return onError(result.error)
      started(going.start)
      // At once, not with the next drawing: an app that ends in between would have the words in the chat and in the box.
      writeDraft(draftKey, '')
      setText((t) => (t === content ? '' : t))
      if (replyTo) onCancelReply()
      void result.answer.then((posted) => { if (going.delivery === 'fork') followFork(channelId, posted.id) }, () => {})
      return
    }
    handOver()
    let ok = false
    try {
      // Photos ticked in the library go up now, and the message goes when they are all there; so
      // does a file waiting for the connection to come back.
      if (files.some((u) => (u.library && !u.attachment) || u.missed)) {
        setPosting(new Set(files.filter(u => !u.attachment).map(u => u.key)))
      }
      draftFiles.begin(draftKey)
      // Wait for uploads still in flight (a rename or spoiler toggle just before sending).
      const uploaded = files.length ? await uploadedBatch(draftKey, files) : []
      if (!uploaded || !sameViewer()) return
      const attachments = uploaded.map((attachment, i) => ({ ...attachment, ...(files[i]!.description.trim() && { description: files[i]!.description.trim() }), ...(files[i]!.spoiler && { spoiler: true }) }))
      // An upload can finish while its editor is open, or after another file
      // was changed. Never commit an older snapshot and clear the newer edit.
      const changed = () => !sameViewer() || attachmentsChanged(draftKey, files, attachments, reviewing.current)
      if (changed()) return onError(outbox.attachmentChanged)
      // Once: what is typed or replied to while the hub answers belongs to the next message.
      const clear = () => {
        if (textRevision.current === sentText) setText((t) => (t === content ? '' : t))
        if (replyTo && replyRevision.current === sentReply) onCancelReply()
      }
      // A target must confirm a durable delivery before the device lets go of its copy. A reload
      // offers the original explicitly; it never dispatches the saved input on its own.
      try {
        if (!targetCurrent()) return
        // The words and files of a failed send, untouched since they came back: sending them is its Retry.
        if (heldTarget && heldTarget.revision === sentText && heldTarget.text === content && heldTarget.files.length === files.length && files.every(u => heldTarget.files.some(f => sameUpload(f, u)))) return void (ok = await goTarget(heldTarget, sentText, false))
        if (heldTarget) throw new Error('Retry or discard the earlier message first.')
        const saved = await Promise.all(files.map(async (file, i) => {
          const a = attachments[i]!
          let bytes: Blob | undefined = file.file
          if (!bytes) {
            const r = await fetch(`/attachments/${a.id}/${encodeURIComponent(a.filename)}`, { credentials: 'same-origin' })
            if (!r.ok) throw new Error('Could not save this file on your device. Try again.')
            bytes = await r.blob()
          }
          return { key: file.key, name: a.filename, bytes, upload: a.id, description: file.description }
        }))
        if (!targetCurrent()) return
        if (changed()) return onError(outbox.attachmentChanged)
        const id = crypto.randomUUID()
        const d = await targetDraft(voiceKey, { keep: { id, body, text: content, files: saved } })
        if (!targetCurrent()) return
        if (!d) throw new Error('Could not save your message on this device.')
        setHeldTarget({ ...d, revision: -1 })
        if (d.id !== id) throw new Error('Retry or discard the earlier message first.')
        // Kept: it leaves the box, as every message does at Send. One that fails comes back to it,
        // unless something newer is there.
        clear()
        handing.current = undefined
        if (readDraft(draftKey) === content) writeDraft(draftKey, '')
        if (files.length) draftFiles.spent(draftKey, files.map(u => u.key))
        ok = await goTarget(d, -1, true)
        if (ok || !targetCurrent()) return
        if (textarea.current?.value || readDraft(draftKey) || draftFiles.list(draftKey).length) return
        writeDraft(draftKey, content)
        setText(content)
        if (files.length) draftFiles.putBack(draftKey, files)
        setHeldTarget(held => held?.id === id ? { ...held, revision: PUT_BACK } : held)
      } catch (e) {
        if (targetCurrent()) onError(e)
      }
    } finally {
      handedOver(ok)
      setPosting(null)
    }
  }
  // A key goes to the vault first: by then the box may hold a file more, or other words, which are not what he let through.
  const letGo = useRef(async (_nonce: string, _words: string) => {})
  useLayoutEffect(() => {
    letGo.current = async (nonce, words) => {
      if (guard?.nonce !== nonce || guardOwner.current?.nonce !== nonce || guardOwner.current.revision !== textRevision.current || sending.current) return
      await send(guard.way, words)
    }
  })
  // A later pick belongs to the next draft and cannot move this send's ring.
  const going = posting ? uploads.filter(u => posting.has(u.key)) : []
  const posted = going.length ? going.reduce((sum, u) => sum + (u.attachment ? 1 : (u.progress ?? 0)), 0) / going.length : 0

  // The lock follows the holding finger. Send stays in its slot, ready for a
  // fresh press as soon as the finger lifts. Keyboard travel can move the bin
  // mid-gesture: use its current centre without counting its emphasis scale.
  const binAt = () => {
    const el = trash.current
    if (!el) return
    const box = el.getBoundingClientRect(), width = el.offsetWidth, height = el.offsetHeight
    return new DOMRect(box.x + (box.width - width) / 2, box.y + (box.height - height) / 2, width, height)
  }
  const lockPart = useRef<HTMLSpanElement>(null)
  const risen = useRef<Element | null>(null)
  const follow = (dx: number, dy: number, button: Element) => {
    // The bin grows as the finger nears the line the recorder cancels at (recorder.ts zone), full there.
    const near = Math.min(1, Math.max(0, -dx) / (recorder.cancelLine() ?? 200)), up = Math.min(1, Math.max(0, -dy) / 72)
    if (lockPart.current) {
      lockPart.current.style.translate = `0 ${Math.round(-LOCK_RISE * up)}px`
      lockPart.current.style.opacity = String(Math.max(0, 1 - 1.4 * near))
      lockPart.current.style.setProperty('--rec-up', String(1 - up))
    }
    if (trash.current) trash.current.style.scale = String(1 + 0.35 * near)
    // Off Send's square, rising to the lock: Discord's Send is its arrow alone, in one step.
    button.toggleAttribute('data-rising', -dy >= RISE_PX)
    risen.current = button
  }
  const pressMic = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!e.isPrimary || e.button !== 0) return
    e.preventDefault()
    if (!mayRecord() || recorder.read().phase !== 'idle') return
    // Asked for before the microphone, which the app opens at once.
    if (e.pointerType !== 'mouse') haptic('medium')
    recorder.press(e)
    soon()
  }
  // Let go (or locked, sent, dropped): the parts go back where they rest.
  const holding = rec.held
  // The lock floats over the end of the history. The players it reaches on its way up give it room while it is
  // there, on the way back down too; every other player stays as it is, and the history does not move.
  useLayoutEffect(() => {
    const lock = holding && lockPart.current, chat = lock && lock.closest('.chat')
    if (!lock || !chat) return
    const shut = lock.querySelector('.rec-shut')!.getBoundingClientRect(), foot = lock.getBoundingClientRect().bottom
    const reached = [...chat.querySelectorAll('.chat-history .voice-message')].filter((player) => {
      const box = player.getBoundingClientRect()
      return box.bottom > shut.top - LOCK_RISE && box.top < foot && box.right > shut.left
    })
    for (const player of reached) player.toggleAttribute('data-beside-lock', true)
    return () => { for (const player of reached) player.toggleAttribute('data-beside-lock', false) }
  }, [holding])
  useLayoutEffect(() => {
    if (holding) mark('mic-hold', { shown: true })
    if (holding) return
    risen.current?.removeAttribute('data-rising')
    if (trash.current) trash.current.style.scale = ''
  }, [holding])
  // One recorded over files takes those still in the box along, once.
  const resending = useRef<string | undefined>(undefined)
  const sendRetained = (d: VoiceDraft) => {
    if (resending.current === d.key) return
    // A note the microphone cut short, or one he took back, was never sent: it takes the reply as it stands now, and keeps its way.
    const { nonce, reason } = d, given = reason ? { key: d.key, blob: d.blob, name: d.name, nonce, ...(d.words && { words: d.words }), reply: replyTo?.id, ping: replyPing, ...(d.delivery && { delivery: d.delivery }), ...startNow() } : { ...d, ...(!d.reply && replyTo && { reply: replyTo.id, ping: replyPing }), ...(!d.start && startNow()) }
    // As from the microphone: the reply has gone with it.
    const answered = () => { if (replyTo && given.reply === replyTo.id) onCancelReply() }
    if (!speaksWith || !d.marks || !nonce || !uploads.length) {
      if (given.start !== d.start) started(given.start)
      answered()
      return void deliverVoice(given)
    }
    if (uploads.some((u) => u.error)) return onError('An attachment failed to upload. Retry or remove it first.')
    resending.current = d.key
    const gone = uploads, going = { ...(d.delivery && { delivery: d.delivery }), ...startNow() }
    showWith(nonce, gone, d.marks, d.meta?.durationSecs ?? 0, d.delivery)
    started(going.start)
    answered()
    void deliverWith({ ...given, nonce, marks: d.marks }, gone, going).then((is) => is === STORED ? noteTaken(d) : undefined).catch(() => {}).finally(() => { resending.current = undefined })
  }
  const discardVoice = (at: SheetAt) =>
    setSheet({
      at,
      title: 'Discard this recording?',
      confirm: true,
      groups: [[{ label: 'Discard', icon: 'trash', red: true, run: () => retained && void dropVoice(retained.key).catch(() => onError('Could not discard the draft.')) }]],
    })
  const heard = !recording ? said : rec.zone === 'lock' ? 'Over the lock. Release to keep recording.' : rec.zone === 'trash' ? 'Over the bin. Release to discard.' : rec.phase === 'starting' ? 'Preparing a voice message.' : rec.rests ? 'Paused.' : !rec.held ? 'Recording a voice message. Enter sends it, Escape discards it.' : 'Recording a voice message. Release to send it.'

  return (
    <>
      {/* A phone, and a touch tablet as Discord's iPad: thumbnails above the box, a tap opens the file's sheet. */}
      {!desktop && thumbs.length > 0 && (
        // A sideways drag here is the row's own, never the way back to the list.
        <ul ref={rowEnd} className={`upload-row${thumbs.every((t) => t.leaving) ? ' going' : ''}`} aria-label="Attachments" {...liveRows} data-swipe="off" onPointerDownCapture={thumbPress}>
          {thumbs.map(({ u, leaving }) => (
            <UploadThumb key={u.key} upload={u} leaving={leaving} marking={leaving ? undefined : markingOf(u)} onOpen={(from) => previewFile(u, from)} onRetry={() => draftFiles.retry(draftKey, u.key)} onRemove={() => removeUpload(u)} />
          ))}
        </ul>
      )}
      {uploads.some((u) => u.unsaved) && (
        <ul className="upload-reasons" role="status" aria-label="Unsaved attachments">
          {uploads.filter((u) => u.unsaved).map((u) => <li key={u.key}><Icon name="warn" size={14} /><span><strong dir="auto">{u.name}</strong>: Not yet saved. Keep this window open.</span></li>)}
        </ul>
      )}
      {/* Why each failed file failed, in the hub's words: a finger has no hover to read it from. */}
      {!desktop && uploads.some((u) => u.error) && (
        <ul ref={reasonsEnd} className="upload-reasons" role="alert" aria-label="Uploads that failed">
          {uploads.filter((u) => u.error).map((u) => (
            <li key={u.key}>
              <Icon name="error" size={14} />
              <span>
                <strong dir="auto">{u.name}</strong>: {u.error}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-box" style={stands?.above ? { '--above-box': stands.above } as CSSProperties : undefined}>
        {target && heldTarget && !(targetGoing ? targetGoing.first && targetGoing.id === heldTarget.id : heldTarget.during) && (
          <ErrorRow strip className="target-note" detail={targetFailed instanceof Error ? targetFailed.message : undefined} busy={!!targetGoing} retry={() => void retryTarget(heldTarget)}
            actions={[{ label: 'Discard', danger: true, disabled: !!targetGoing, run: e => setSheet({
              at: below(e.currentTarget), title: 'Discard the saved copy? This does not cancel a message already sent.', confirm: true,
              groups: [[{ label: 'Discard', icon: 'trash', red: true, run: async () => { if (!sending.current && !targetSending(voiceKey)?.going) await releaseTarget(heldTarget.id) } }]],
            }) }]}>
            {outbox.stands(targetFailed) ? 'Message not sent' : 'Message not confirmed'}
            {text === heldTarget.text ? '.' : `: ${inSentence(cutTo([heldTarget.text, ...heldTarget.files.map(f => f.name)].filter(Boolean).join(' · '), 100))}`}
          </ErrorRow>
        )}
        {startsHere && !target && (
          <NewThreadModel channelId={channelId} agent={namesAgent(text)} openSheet={setSheet}
            fixed={picksWithAll ? null : uploads.length || retained ? 'Attachments start with the channel’s model' : replyTo ? 'Replies start with the channel’s model' : null} />
        )}
        {retained && (
          <div className="footer-line voice-recovery" data-row-action="" role="group" aria-label="Voice recording">
            {voiceBusy ? <div className="voice-recovery-copy"><span><WaitLine>Sending voice note</WaitLine></span></div> : (
              // The red row (ErrorRow): what failed in a few words, its reason for a pointer resting on it.
              <ErrorRow strip className="voice-recovery-note" detail={retained.reason}
                retry={retained.final ? undefined : () => sendRetained(retained)}
                actions={[...(saveUrl && (!retained.final || retained.reason) ? [{ label: 'Save Audio', run: (e: ReactMouseEvent<HTMLElement>) => { if (exportOwn(retained.blob, retained.name, e.currentTarget)) e.preventDefault() }, href: saveUrl, download: retained.name }] : []), { label: 'Discard', danger: true, run: (e) => discardVoice(below(e.currentTarget, 'start')) }]}>
                {reasonFor(retained.reason) ? `Voice note not sent: ${reasonFor(retained.reason)}` : 'Voice note not sent.'}
              </ErrorRow>
            )}
          </div>
        )}
        {replyTo && (
          <div className="footer-line reply-bar" data-row-action="">
            <span>
              Replying to <strong dir="auto" style={{ color: messageAuthorColor(hub, store.channel(channelId), replyTo.author) }}>{shownAuthor(hub, channelId, replyTo.author)}</strong>
            </span>
            {/* In a direct message every answer is told to the other anyway. */}
            {replyTo.author.id !== hub?.me.id && !isDm(store.channel(channelId)) && (
              <button className={`reply-ping${replyPing ? ' on' : ''}`} aria-pressed={replyPing} onClick={() => onReplyPing(!replyPing)} title={replyPing ? 'Click to disable pinging the original author.' : 'Click to enable pinging the original author.'}>
                @ {replyPing ? 'ON' : 'OFF'}
              </button>
            )}
            <button className="icon-button" onClick={onCancelReply} aria-label="Cancel reply">
              <Icon name="clear" />
            </button>
          </div>
        )}
        {guard && <SecretGuard key={guard.nonce} text={guard.text} spans={guard.spans} channelId={channelId} onSend={guard.resend ?? ((words) => letGo.current(guard.nonce, words))} onCancel={() => setGuard(null)} />}
        {!pausedForm && slash.header}
        {press?.late && <div className="footer-line" data-row-action="" role="status"><span>Sends after the message above</span></div>}
        {named && (
          <div className="footer-line" data-row-action="" role="status">
            <span>{named.why === 'loading' ? `Commands are loading.${keptCommand(channelId, text) ? '' : ` /${named.name} runs when they come.`}` : `No command is called /${named.name} here. Send again to post it as a message.`}</span>
          </div>
        )}
        {card && <CommandCard command={card} channelId={channelId} args={cardArgs} onClose={closeCard} />}
        {matches.length > 0 && <CommandPicker rows={matches} pick={pick} onPick={setPick} onChoose={(c) => chooseCommand(c, { listed: true })} appOf={appOf} app={app} />}
        {suggestions.length > 0 && (
          <div className="palette suggest" role="listbox" ref={suggestList} aria-label={token?.trigger === '@' ? 'Members' : token?.trigger === '#' ? 'Channels' : 'Emoji'}>
            {suggestions.map((s, index) => (
              <button key={s.key} role="option" aria-selected={index === suggestPick} className={`slash-item${index === suggestPick ? ' on' : ''}`} onMouseEnter={() => setSuggestPick(index)} onMouseDown={(e) => e.preventDefault()} onClick={() => chooseSuggestion(s)}>
                {s.glyph && <span className={`suggest-glyph${token?.trigger === ':' ? ' emoji' : ''}`}>{token?.trigger === ':' ? emojify(String(s.glyph)) : s.glyph}</span>}
                <span className="slash-name" dir="auto">{s.label}</span>
                {s.hint && <span className="muted" dir="auto">{s.hint}</span>}
              </button>
            ))}
          </div>
        )}
        {bar &&
          createPortal(
            <div className="format-bar" role="toolbar" aria-label="Formatting" ref={(el) => { if (el) el.style.left = `${fitX(bar.x - el.offsetWidth / 2, el.offsetWidth)}px` }} style={{ top: bar.y }} onMouseDown={(e) => e.preventDefault()}>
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
            multiple
            guildId={guildId}
            onPick={putEmoji}
            onClose={() => setEmojiAt(null)}
          />
        )}
        {desktop && uploads.length > 0 && (
          <ul ref={wheelAlong} className="upload-tiles" aria-label="Attachments" {...liveRows}>
            {uploads.map((u) => (
              <UploadTile
                key={u.key}
                upload={u}
                marking={markingOf(u)}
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
              seen={u.library ? library?.thumb(u.library.id, 512) : u.preview}
              natural={u.library}
              load={load}
              left={drawn.current.get(u.key)}
              onClose={(left) => {
                setEditingImage(null)
                drawn.current.delete(u.key)
                if (left) store.notice('Changes discarded', { label: 'Undo', run: () => {
                  if (!draftFiles.list(draftKey).some((x) => x.key === u.key)) return
                  drawn.current.set(u.key, left)
                  setEditingImage(u.key)
                } }, { chat: channelId, here: true })
              }}
              onDone={(file, preview) => {
                draftFiles.replaceFile(draftKey, u.key, file, preview)
                drawn.current.delete(u.key)
                setEditingImage(null)
              }}
            />
          )
        })()}
        {drawing && onDrawn && (
          <ImageEditor
            start="draw"
            seen={drawing.seen}
            natural={drawing}
            load={() => pictureFile(drawing.url, drawing.name)}
            left={drawing.left}
            onClose={(left) => onDrawn(false, left)}
            onDone={(file, preview) => { addFiles([file], preview); onDrawn(true) }}
          />
        )}
        {dropping && (takesFiles || command) && <DropNotice to={/^Message (.+)$/.exec(placeholder)?.[1] ?? null} />}
          <div
            className={`composer${dragging ? ' dropping' : ''}${recorded && !recording ? ' rec-back' : ''}`}
            // Send, and a tap that misses it, keep the caret and its keyboard, as on Discord.
            onMouseDown={desktop ? undefined : keepCaret}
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
              addFiles(filesIn(e.dataTransfer))
            }}
          >
            {recording ? (
              // Its own element: the size a finger drew it to stays with it, and never passes to the + in its place.
              <button key="bin" ref={trash} data-row-action="" className={`icon-button rec-trash${rec.zone === 'trash' ? ' over' : ''}`} onClick={() => { haptic('light'); recorder.cancel() }} aria-label="Discard voice message" title="Discard (Esc)">
                <Icon name="trash" full />
              </button>
            ) : (
              !desktop ? (
                // The box keeps the keyboard until the sheet takes its place in the same frame.
                canOpenDrawer && <button ref={attach} onPointerDown={(e) => { e.preventDefault(); void warmPhotos(library) }} className={`icon-button attach${openedAs === 'attach' ? ' on' : ''}`} onClick={(e) => { if (e.shiftKey && chooseFiles()) return; if (takesFiles) toggleDrawer('attach'); else openPlusMenu() }} aria-label="Add to message" aria-controls={openedAs === 'attach' ? attachId : undefined} aria-expanded={openedAs === 'attach'}>
                  <Icon name="attach" />
                </button>
              ) : (
                <button ref={attach} className="icon-button attach" onClick={(e) => { if (e.shiftKey && chooseFiles()) setPlusMenu(null); else if (plusMenu) setPlusMenu(null); else openPlusMenu() }} aria-label="Add to message" aria-haspopup="menu" aria-expanded={Boolean(plusMenu)}>
                  <Icon name="attach" />
                </button>
              )
            )}
            <input ref={fileInput} type="file" multiple hidden onClick={() => { fileTarget.current = pickerTarget }} onChange={(e) => {
                const owner = fileTarget.current
                fileTarget.current = null
                if (owner && owner !== currentTarget.current && e.target.files?.length) store.fail('Files not added. The message box changed. Choose them again.')
                else if (e.target.files) addFiles(e.target.files)
                e.target.value = ''
              }} />
            {!recording && !pausedForm && slash.backdrop}
            {recording && (
              <div className="recording-label" aria-busy={rec.phase === 'starting'}>
                <Recording rec={rec} />
              </div>
            )}
            {
              // The field stays in the page under the recording (hidden, taking nothing in): a hold must not
              // move what is held. Taken out, it took the focus with it, an iPhone's keyboard went down at
              // the press, the box fell to the foot under the held finger and the bin went 300 pt from it
              // (the mic from y 570 to 893 within 0.35 s), so a slide to it missed.
              <textarea
                dir="auto"
                ref={textarea}
                style={stands?.height ? { height: stands.height } : undefined}
                data-guild={guildId}
                data-recording={recording || undefined}
                aria-hidden={recording || undefined}
                onCompositionStart={e => {
                  const { value, selectionStart: start, selectionEnd: end, selectionDirection: direction } = e.currentTarget
                  composition.current = { key: draftKey, range: { value, start, end, direction }, before: '', after: '', trusted: e.nativeEvent.isTrusted }
                  e.currentTarget.dataset.composing = ''
                  textRevision.current++
                  setGuard(null)
                  setBar(null)
                }}
                onCompositionEnd={e => {
                  const el = e.currentTarget, live = composition.current?.key === draftKey && textarea.current === el && Boolean(e.data)
                  endComposition(el, e.data, e.nativeEvent.isTrusted)
                  if (live && !fillOptions(el.value, el.value, el.selectionStart)) trackCaret()
                }}
                rows={1}
                value={preedit ?? text}
                placeholder={fittedPlaceholder}
                aria-label={modeWords ? placeholder.replace(/^Message/, modeWords) : placeholder}
                onInput={e => {
                  // React skips onChange when a selection is replaced by identical words.
                  const event = e.nativeEvent as InputEvent
                  if (beforeEdit.current && !recording && !composition.current && !event.isComposing &&
                      !command && underInvite.current === null && event.inputType?.startsWith('insert') &&
                      e.currentTarget.value === draft) editText(draft)
                }}
                onChange={(e) => {
                  // Under a recording it keeps the keyboard, not what is typed (the draft stays as it was).
                  if (recording) return
                  const pending = composition.current
                  if (pending) {
                    // The browser says of each change whether a composition is going on.
                    const input = e.nativeEvent as InputEvent
                    if (input.isComposing !== false) {
                      pending.typed = pending.trusted && input.isTrusted && input.inputType === 'insertCompositionText' && !insertedInput(e.currentTarget) ? e.target.value : undefined
                      return setPreedit(e.target.value)
                    }
                    endComposition(e.currentTarget, e.target.value, input.isTrusted, true)
                    return trackCaret()
                  }
                  const input = e.nativeEvent as InputEvent, { value: next, selectionStart: at } = e.target
                  const placed = (input.data === ':' && closeEmoji(next, at)) ||
                    (input.inputType?.startsWith('insert') && !insertedInput(e.currentTarget) && fillOptions(next, next, at))
                  if (!placed) editText(next, value => {
                    setText(value)
                    if (e.nativeEvent.isTrusted) typed(e.currentTarget, value)
                  })
                  if (e.target.value) forkTyped(channelId)
                  if (!placed) setCaret({ start: e.target.selectionStart, end: e.target.selectionEnd })
                  setDismissed(null)
                }}
                onSelect={trackCaret}
                onBlur={() => { setBar(null); if (writer) stopWriting(channelId) }}
                onFocus={() => {
                  trackCaret()
                  // WebKit (Safari, the Mac app, an iPad) puts a field's kept selection back only after
                  // its focus handlers, and says nothing: read here, it was empty, so a selection kept
                  // across a dialog came back with no Formatting bar.
                  requestAnimationFrame(trackCaret)
                  // The keyboard takes the sheet's place back.
                  yieldAdding()
                  void warmPhotos(library)
                }}
                onCopy={copyPlain}
                onCut={copyPlain}
                onPaste={(e) => {
                  if (e.clipboardData.files.length) {
                    e.preventDefault()
                    addFiles(filesIn(e.clipboardData))
                    return
                  }
                  // A copied mention is the name of who it means here too.
                  const { value, selectionStart: start, selectionEnd: end } = e.currentTarget, pasted = e.clipboardData.getData('text/plain')
                  const words = command ? plainText(pasted) : boxWords(pastedWords(pasted), guildId, value.slice(0, start).slice(-2), value.slice(end, end + 2))
                  if (fillOptions(value, value.slice(0, start) + words + value.slice(end), start + words.length)) return e.preventDefault()
                  if (words === pasted) return
                  e.preventDefault()
                  replaceRange(start, end, words)
                }}
                onKeyDown={(e) => {
                  // Under a recording a key is the recording's (recorder.ts: Enter sends, Esc drops).
                  if (recording) return
                  // Focus can return from a modal before compositionend. The
                  // confirming key may have lost its individual IME flag.
                  if (e.nativeEvent.isComposing || e.currentTarget.dataset.composing !== undefined) {
                    if (e.key === 'Enter' || e.key === 'Escape' || e.code === 'KeyB') e.stopPropagation()
                    return
                  }
                  // One press dismisses one thing. A repeat after the list
                  // disappears must not cancel the reply or mark the chat read.
                  if (e.key === 'Escape' && e.repeat) {
                    e.preventDefault()
                    e.stopPropagation()
                    return
                  }
                  if (!pausedForm && slash.keyDown(e)) return
                  if (suggestions.length) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault()
                      setSuggestPick(e.key === 'ArrowDown' ? (suggestPick + 1) % suggestions.length : suggestPick <= 0 ? suggestions.length - 1 : suggestPick - 1)
                      return
                    }
                    if ((e.key === 'Enter' && !e.shiftKey && suggestPick >= 0) || e.key === 'Tab') {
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
                  if (modOf(e) && !e.altKey && !e.shiftKey && !lentBox(e.currentTarget)) {
                    const f = FORMATS.find((x) => x.key === keyOf(e) && 'biu'.includes(x.key))
                    if (f) {
                      e.preventDefault()
                      e.stopPropagation()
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
                    if (!e.repeat) chooseCommand(matches[pick] ?? matches[0]!, { listed: true })
                    return
                  }
                  // Up in an empty box edits your last message, like Discord.
                  if (e.key === 'ArrowUp' && !text && !uploads.length && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
                    e.preventDefault()
                    window.dispatchEvent(new CustomEvent('vocorum:edit-last', { detail: channelId }))
                    return
                  }
                  // Shift+Enter is a new line, unless the keys held with it are a way this thread takes.
                  const way = wayOf(e), chosen = way && deliveryNow(way) ? way : undefined
                  if (e.key === 'Enter' && (!e.shiftKey || chosen)) {
                    if (softwareReturn()) return
                    e.preventDefault()
                    if (!e.repeat) void send(chosen ?? modeNow ?? undefined)
                  }
                  if (e.key === 'Escape' && replyTo) {
                    e.preventDefault()
                    onCancelReply()
                  }
                }}
              />
            }
            {!recording && (
              phone && touchPhone ? (
              // A phone: Discord's iPhone box, the picker in the keyboard's place; while it is open
              // the button is the keyboard's, and brings the keyboard back in its place.
              canOpenDrawer && <button ref={emojiButton} className="icon-button emoji-button" onPointerDown={(e) => e.preventDefault()} onClick={() => toggleDrawer('emoji')} aria-label={openedAs === 'emoji' ? 'Keyboard' : 'Emoji'} aria-controls={openedAs === 'emoji' ? attachId : undefined} aria-expanded={openedAs === 'emoji'}>
                <Icon name={openedAs === 'emoji' ? 'keyboard' : 'smile'} full={openedAs === 'emoji'} />
              </button>
              ) :
              <button ref={emojiButton} className="icon-button emoji-button" aria-label="Emoji" title="Emoji" aria-haspopup="dialog" aria-expanded={Boolean(emojiAt)} onMouseDown={(e) => e.preventDefault()} onClick={() => {
                  if (emojiAt) return setEmojiAt(null)
                  // Above the whole box, 8px clear of it, right edge on the button (Discord's spot).
                  const b = emojiButton.current!.getBoundingClientRect()
                  const box = (emojiButton.current!.closest('.footer') ?? emojiButton.current!.closest('.composer'))?.getBoundingClientRect() ?? b
                  setEmojiAt(new DOMRect(b.x, box.top, b.width, b.bottom - box.top))
                }}>
                <Icon name="smile" />
                <span className="emoji-hover" aria-hidden="true" />
              </button>
            )}
            {!pausedForm && slash.send}
            {desk && choice && <InlineWays key={localInput ? 'local' : 'draft'} busy={busy} adds={adds} ready={ready || (recording && !rec.held)} mode={modeNow} choose={chooseWay} send={sendAs} />}
            {recording ? (
              // The same element as the mic under the finger, so the press carries on.
              // Locked, where the thread takes them: a hold offers the ways, as for text. A hold let go
              // anywhere but a way sends nothing, and the recording goes on.
              <button className="icon-button mic send" onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0) return
              recorder.pressSend(rec.phase)
              if (rec.phase === 'locked') sendHold.props?.onPointerDown(e)
              }} onContextMenu={(e) => e.preventDefault()} onClick={(e) => (sendHold.swallow() ? recorder.heldSend() : recorder.click(e.detail))} data-holding={sendHold.open || undefined} aria-label="Send voice message" title={rec.phase === 'locked' && sendHold.props ? 'Send (hold for more ways)' : 'Send (Enter)'}>
                <Icon name="sendKey" />
              </button>
            ) : filled && !micBeside ? null : !takesVoice ? (
              // No voice notes here: a phone keeps its Send square, waiting for words.
              desktop ? null : <button className="icon-button send" disabled aria-label="Send"><Icon name="sendKey" /></button>
            ) : (
              <button className="icon-button mic" onContextMenu={(e) => e.preventDefault()} onPointerDown={pressMic} onClick={(e) => e.detail === 0 && startRecording()} aria-label="Record a voice message" title="Voice message: hold to record, or click">
                <Icon name="mic" />
              </button>
            )}
            {!recording && !desktop && filled && !(desk && choice) && (
              // A phone's and an iPad's Send square, as Discord's apps. A desktop (viewport.ts) has none,
              // as Discord's: Enter sends, and what to send later is in the + menu.
              placeSend(posting ? (
                <button className="icon-button send posting" aria-busy aria-label={`Sending, ${Math.round(posted * 100)}%`} aria-disabled>
                  <svg className="send-ring" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(posted * 100)}>
                    <circle cx="12" cy="12" r="9" opacity="0.3" />
                    <circle cx="12" cy="12" r="9" pathLength="1" strokeDasharray={`${Math.max(0.02, posted)} 1`} strokeLinecap="round" transform="rotate(-90 12 12)" />
                  </svg>
                </button>
              ) : (
              <button key={localInput ? 'local' : 'draft'} className="icon-button send" onPointerDownCapture={() => { pressedLocal.current = localInput }} {...(sendHold.props ?? { ...sendPress, onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
                pressOrigin.current = { entry, origin: scheduleOrigin() }
                sendPress.onPointerDown(e)
              } })} onClick={e => {
                if (sendHold.swallow() || (e.detail && pressedLocal.current !== localInput)) return
                void send()
              }} data-holding={sendHold.open || undefined} aria-label="Send" title={sendHold.props ? 'Send (hold for more ways)' : canSchedule ? 'Send (right-click to schedule)' : 'Send'}>
                <Icon name="sendKey" />
              </button>
              ))
            )}
            {rec.held && (
              <>
                <span className="rec-tip">{rec.zone === 'lock' ? 'Release to Lock' : rec.zone === 'trash' ? 'Release to Cancel' : 'Release to Send'}</span>
                <span ref={lockPart} className={`rec-lock${rec.zone === 'lock' ? ' on' : ''}`} aria-hidden>
              {/* The same zone controls the visible padlock, announcement and release. */}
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
            {sendHold.props && ((ready && !recording) || rec.phase === 'locked') && (
              <>
                <SpokenWays busy={busy} adds={adds} send={sendAs} />
              </>
            )}
            {sendHold.menu}
          </div>
        {/* Always on the page, so a change of text is announced. The tips are for the eye. */}
        <span className="rec-live" role="status">{heard}</span>
      </div>
      <Tip id="record" on={!recording && tapped} className="over-box">Hold to record, release to send</Tip>
      {sendHold.props && ready && !recording && !(sendSlot && inPhotos) && <HoldTip held={sendHold.open} />}
      {addingNow && besideBox(<AttachSheet onPreview={previewFile} id={attachId} library={addingNow.kind === 'emoji' ? null : library} height={addingNow.height} phase={addingNow.phase} keyboard={Math.round(likelyKeyboard())} actions={addActions} sendSlot={photoSend} picked={picked} onToggle={togglePhoto} onPicked={receivePhotos} onFiles={addFiles} onClose={() => closeAdding()} content={addingNow.kind === 'emoji' ? <EmojiDrawer guildId={guildId} empty={!text} onDelete={() => {
        // The key before the caret (a selection: the selection), a whole emoji at a time.
        const { start, end } = caret
        if (start !== end) return replaceRange(start, end, '')
        if (!start) return
        const before = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.slice(0, start))].at(-1)?.segment ?? ''
        replaceRange(start - before.length, start, '')
      }} onPick={(emoji) => {
        rememberEmoji(emoji)
        putEmoji(emoji)
      }} /> : undefined} />)}
      {plusMenu && <Sheet spec={plusMenu} onClose={() => setPlusMenu(null)} />}
      {sheet && (sheet.preview
        ? createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)
        : <Sheet spec={sheet} onClose={() => setSheet(null)} />)}
    </>
  )
}
