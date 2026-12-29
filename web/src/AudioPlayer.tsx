// A sound file's player, in a message and in the Workspace, in the voice note's parts: the browser's own is
// drawn differently by every engine and takes no theme. The file plays in the page's own <audio>, so it goes
// on under a locked screen as the browser's did.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { NotLoaded } from './NotLoaded.tsx'
import { useFailed, useHubGone } from './hub-away.ts'
import { NotHere, notHere } from './NotHere.tsx'
import { SendMark } from './SendMark.tsx'
import { useOwnSound, useSoundWaits } from './sound-waits.ts'
import { Icon } from './icons.tsx'
import { handling } from './perf.ts'
import { playingFile } from './VoiceMini.tsx'
import { SPEEDS, voiceClock } from './waveform.ts'

export function AudioPlayer({ url, name, media, rate = 1, alone }: { url: string; name: string; /** The element, for who keeps its place. */ media?: RefObject<HTMLMediaElement | null>; /** The speed he had it at. */ rate?: number; /** The one thing in its panel. */ alone?: boolean }) {
  const own = useRef<HTMLAudioElement>(null)
  const audio = (media ?? own) as RefObject<HTMLAudioElement | null>
  const fill = useRef<HTMLElement>(null)
  const [playing, setPlaying] = useState(false)
  // Whole seconds: the line itself is drawn each frame, without a render.
  const [at, setAt] = useState(0)
  const [total, setTotal] = useState(0)
  const [speed, setSpeed] = useState(() => Math.max(0, SPEEDS.indexOf(rate)))
  const [muted, setMuted] = useState(false)
  const [failed, setFailed] = useFailed()
  const waits = useSoundWaits(audio, playing), file = useOwnSound(url, audio), gone = useHubGone()
  useEffect(() => { if (file.kept) setFailed(false) }, [file.kept])
  const draw = () => {
    const el = audio.current
    if (!el) return
    setAt(Math.floor(el.currentTime))
    if (fill.current) fill.current.style.width = `${el.duration > 0 && Number.isFinite(el.duration) ? (el.currentTime / el.duration) * 100 : 0}%`
  }
  useLayoutEffect(() => {
    if (!playing) return
    let frame = requestAnimationFrame(function tick() {
      draw()
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])
  const toggle = () => {
    const el = audio.current
    if (!el) return
    if (!el.paused) return el.pause()
    // Refused or called off, it can be pressed again; a file that cannot be played says so itself (onError).
    void el.play().catch(() => {})
  }
  const seek = (to: number) => {
    if (!audio.current || !total) return
    audio.current.currentTime = Math.min(total, Math.max(0, to))
    draw()
  }
  const seekAt = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    if (r.width) seek(((e.clientX - r.left) / r.width) * total)
  }
  if (failed && gone) return alone ? <div className="page-waits"><NotHere what="This sound is" /></div> : <span className="voice-unavailable" role="status">{notHere('This sound is')}</span>
  if (failed && alone) return <NotLoaded reads={() => setFailed(false)}>Couldn't play this file.</NotLoaded>
  if (failed) return <span className="voice-unavailable" role="status">Could not play this file here. <a href={url} download={name}>Download</a></span>
  return (
    <div className="audio-player" role="group" aria-label={name}>
      <button className="voice-play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} aria-busy={waits || undefined}>
        {waits ? <SendMark size={18} done={false} /> : <Icon name={playing ? 'pause' : 'play'} size={16} />}
      </button>
      <div
        className="audio-rail"
        role="slider"
        tabIndex={0}
        data-swipe="off"
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={Math.ceil(total)}
        aria-valuenow={at}
        aria-valuetext={`${voiceClock(at)} of ${voiceClock(total)}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          seekAt(e)
        }}
        onPointerMove={handling('pointermove', (e) => e.currentTarget.hasPointerCapture(e.pointerId) && seekAt(e))}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey) return
          const now = audio.current?.currentTime ?? 0
          const to = { ArrowRight: now + 5, ArrowUp: now + 5, ArrowLeft: now - 5, ArrowDown: now - 5, Home: 0, End: total }[e.key]
          if (to === undefined && e.key !== ' ') return
          e.preventDefault()
          if (to === undefined) toggle()
          else seek(to)
        }}
      >
        <span><i ref={fill} /></span>
      </div>
      <span className="voice-time">{total ? voiceClock(at > 0 ? total - at : total) : voiceClock(at)}</span>
      <button className="voice-speed" aria-label="Playback speed" onClick={() => {
        const next = (speed + 1) % SPEEDS.length
        setSpeed(next)
        if (audio.current) audio.current.playbackRate = SPEEDS[next]!
      }}>
        {SPEEDS[speed]}X
      </button>
      <button className="voice-volume" onClick={() => setMuted(!muted)} aria-label={muted ? 'Unmute' : 'Mute'} aria-pressed={muted}>
        <Icon name={muted ? 'speaker-off' : 'speaker'} size={20} />
      </button>
      <audio
        ref={audio}
        src={file.src}
        muted={muted}
        // WebKit forgets a mute pressed before the first play as it loads the sound.
        onVolumeChange={(e) => { if (e.currentTarget.muted !== muted) e.currentTarget.muted = muted }}
        preload="metadata"
        onError={() => { if (file.lose()) return; setPlaying(false); setFailed(true) }}
        onDurationChange={(e) => { setTotal(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0); draw() }}
        onPlay={(e) => {
          if (e.currentTarget.paused) return
          playingFile(e.currentTarget)
          file.heard()
          e.currentTarget.playbackRate = SPEEDS[speed]!
          setPlaying(true)
        }}
        onPause={() => { setPlaying(false); draw() }}
        onSeeked={draw}
        onEnded={(e) => { if (e.currentTarget.ended) e.currentTarget.currentTime = 0 }}
      />
    </div>
  )
}
