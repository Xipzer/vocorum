// The sound of a call that rings: two notes, twice, then a pause; softer for the one who calls. Made here, not a
// file, so there is nothing to load as it starts. A page the browser has not let play yet stays quiet.

const NOTES = [[0, 587.33], [0.18, 880], [0.5, 587.33], [0.68, 880]] as const
const EVERY_MS = 3000

export function ring(own: boolean): () => void {
  if (typeof AudioContext === 'undefined') return () => {}
  const ctx = new AudioContext()
  void ctx.resume().catch(() => {})
  const once = () => {
    if (ctx.state !== 'running') return void ctx.resume().catch(() => {})
    for (const [after, pitch] of NOTES) {
      const at = ctx.currentTime + 0.02 + after
      const note = ctx.createOscillator(), loud = ctx.createGain()
      note.type = 'triangle'
      note.frequency.value = pitch
      loud.gain.setValueAtTime(0, at)
      loud.gain.linearRampToValueAtTime(own ? 0.05 : 0.2, at + 0.015)
      loud.gain.exponentialRampToValueAtTime(0.0001, at + 0.42)
      note.connect(loud).connect(ctx.destination)
      note.start(at)
      note.stop(at + 0.45)
    }
  }
  const timer = window.setInterval(once, EVERY_MS)
  // Straight away, or as soon as it may.
  ctx.onstatechange = () => { if (ctx.state === 'running') { ctx.onstatechange = null; once() } }
  if (ctx.state === 'running') ctx.onstatechange(new Event('statechange'))
  return () => {
    window.clearInterval(timer)
    ctx.onstatechange = null
    void ctx.close().catch(() => {})
  }
}
