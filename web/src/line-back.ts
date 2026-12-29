// The hub is there again, and nothing says so. A weak line keeps its name (the same Wi-Fi, the same mobile network), so no
// system tells of it, and the tries for the hub's events come ever further apart: on such a line the app knew of it up to
// twenty seconds late, under a notice that was not true any more. So while the events are gone and he looks, a small
// question goes out, and soon the next beside it. Any answer, to them or to anything else the page asked, is the sign: the
// notice goes, what stood on the dead line is asked again, and the events are asked for at once.

import { hubAnswers, lineBack, lineHeard, onAnswered, reconnectNow } from './api.ts'
import { tellGap } from './load-record.ts'
import { appCan, freshHub, native } from './native.ts'
import { store } from './store.ts'
import { seemsAsleep } from './why-away.ts'

/** From the loss on, or his last touch, how far apart the questions go out: often while it is most likely to end or he
 *  waits for it, seldom once it lasts. */
const PACE: Array<[until: number, every: number]> = [[180_000, 500], [600_000, 3000], [Infinity, 15_000]]
// A computer that sleeps answers none of them, and each stands until it is given up.
const ASLEEP_MS = 3000
// A weak line can take seconds to answer. A browser has six connections at most, and his own questions need them too.
const LIMIT_MS = 4000, MOST = native ? 8 : 3
// An answer holds this long: the events have that time to come, undisturbed by more questions.
const HOLDS_MS = 3000
// A try for the events is let be for this long. On the lines this is for, one needs some seconds itself, and would begin anew at
// each answer and never get through.
const TRY_MS = 15_000
// Back in the app, what was said of the line before is old. The first questions need a moment.
const RETURN_MS = 1500
// Answers, but no events for this long: not a gap any more. What is new does not come, and he is told.
const ANSWERS_MS = 30_000
// The app takes a line for a full one, and waits, while another question of the page is on its way: they end together.
const TOGETHER_MS = 300
// What was asked before the loss can still be answered as it happens: the hub said that while it was there. Later than this,
// only a line that stands brings it.
const BEFORE_MS = 1000
// The app carries his questions over one line, and one that died with the network answers none of them, also once there is
// another. With no word for `after` it is asked for new ones, no sooner again than `apart`: that ends a try on its way. An
// app that says "line-back" looks for new ones by itself.
const RENEW = { after: 3000, apart: 6000, late: 30_000 }

let hoped = false, answers = false, hopeTimer: number | undefined
const listeners = new Set<() => void>()
/** The hub has just answered, or he has just come back and it is being asked: nobody says now that it is out of reach. */
export const lineHoped = () => hoped
/** It has answered, and its events have their time to come. */
export const lineAnswers = () => answers
export const onLineHoped = (tell: () => void) => {
  listeners.add(tell)
  return () => void listeners.delete(tell)
}
const hope = (ms: number, answered = false) => {
  window.clearTimeout(hopeTimer)
  hopeTimer = ms ? window.setTimeout(hope, ms, 0) : undefined
  if (hoped === ms > 0 && answers === answered) return
  hoped = ms > 0
  answers = answered
  for (const tell of [...listeners]) tell()
}

/** The gap as it goes, on the page's clock; told once it is over (load-record.ts). */
let gap: { at: number; answer?: number; asked: number; pill: number; untrue: number; since?: number; left: boolean } | undefined
let timer: number | undefined
// Since when it answers, without a silence; when it last did; until when that holds; and when the events were last asked for.
let answering = 0, last = -Infinity, holds = -Infinity, tried = -Infinity
// Since when nothing has answered, and when the app was last asked for new lines. No network at all: nothing is asked.
let silent = 0, renewed = -Infinity, down = false
// What the pace counts from.
let wanted = 0
const asking = new Set<Promise<unknown>>()

const inView = () => document.visibilityState === 'visible'
/** No events: lost, or not there yet for a page that opened on what this device kept. */
const lost = () => { const { state, online, eventsClosed, keptAt } = store.data; return Boolean(state) && !online && (Boolean(eventsClosed) || keptAt !== undefined) }

const ask = () => {
  if (asking.size >= MOST) return
  const line = new AbortController(), limit = window.setTimeout(() => line.abort(), LIMIT_MS)
  const one = hubAnswers(line.signal).finally(() => { window.clearTimeout(limit); asking.delete(one) })
  asking.add(one)
  if (gap) gap.asked++
}
const pace = () => { const gone = performance.now() - wanted, every = PACE.find(([until]) => gone < until)![1]; return seemsAsleep() ? Math.max(every, ASLEEP_MS) : every }
const renew = () => {
  const now = performance.now()
  if (!native || appCan('line-back') || now - silent < RENEW.after || now - renewed < (pace() > PACE[0]![1] ? RENEW.late : RENEW.apart)) return
  renewed = now
  void freshHub().catch(() => {})
}
const next = (ms = pace()) => {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = undefined
    if (!lost() || !inView() || down) return
    ask()
    renew()
    next()
  }, ms)
}

const heard = (asked: number) => {
  if (!lost()) return
  if (gap && asked < gap.at && performance.now() - gap.at < BEFORE_MS) return
  const now = (silent = performance.now())
  if (gap) gap.answer ??= now
  watchMute()
  // Once, not at every answer: a long answer may be on its way, slowly, and would begin again each time.
  const first = now - last > Math.max(HOLDS_MS, pace()) + LIMIT_MS
  last = now
  if (now < holds) return
  if (first) answering = now
  if (now - answering > ANSWERS_MS) return
  holds = now + HOLDS_MS
  renewed = now
  hope(HOLDS_MS + RETURN_MS, true)
  if (first) lineHeard(asked)
  else lineBack()
  window.dispatchEvent(new Event('vocorum:line-heard'))
  // An app that says "line-back" has heard the answer too, and is trying: a renewal would end that.
  if (appCan('line-back') || (!first && now - tried < TRY_MS)) return next(HOLDS_MS)
  tried = now
  void Promise.race([Promise.allSettled(asking), new Promise((r) => setTimeout(r, TOGETHER_MS))]).then(() => { if (lost()) void reconnectNow() })
  next(HOLDS_MS)
}

// A page that never had one of the events, though the hub answers it: told while it stands so, as that may never end. Counted from the
// hub's first answer, in view alone (the app tells a page behind another nothing). Without a server there are none to come.
let mute: number | undefined, muteTold = false, muteAt: number | undefined
const watchMute = () => {
  const { state, online, keptAt } = store.data
  const answered = Boolean(state?.guild) && !online && !store.onlineAt && !muteTold && (keptAt === undefined || gap?.answer !== undefined)
  if (answered) muteAt ??= gap?.at ?? performance.now()
  if (!answered || !inView()) {
    window.clearTimeout(mute)
    mute = undefined
    return
  }
  mute ??= window.setTimeout(() => {
    muteTold = true
    const at = muteAt!, now = performance.now(), { answer = at, asked = 0, pill = 0, untrue = 0 } = gap ?? {}
    tellGap(at, 'never', now - at, { answer: answer - at, asked, pill, untrue })
  }, TRY_MS)
}

/** hub-away.ts: whether the notice says that the hub is out of reach. */
export const alarmSaid = (said: boolean) => {
  if (!gap) return
  const now = performance.now()
  if (said) gap.since ??= now
  else if (gap.since !== undefined) {
    gap.pill += now - gap.since
    if (gap.answer !== undefined) gap.untrue += now - Math.max(gap.since, gap.answer)
    gap.since = undefined
  }
}

const watch = () => {
  watchMute()
  if (lost()) {
    if (gap) return
    silent = wanted = performance.now()
    gap = { at: silent, asked: 0, pill: 0, untrue: 0, left: !inView() }
    return inView() ? next() : undefined
  }
  if (!gap || !store.data.online) return
  alarmSaid(false)
  const { at, answer, asked, pill, untrue, left } = gap, now = performance.now()
  gap = undefined
  last = holds = -Infinity
  window.clearTimeout(timer)
  timer = undefined
  hope(0)
  // Told as `never` while it stood.
  if (muteTold && muteAt === at) return
  tellGap(at, left ? 'left' : 'seen', now - at, { answer: (answer ?? now) - at, asked, pill, untrue })
}

// He is back (`returned`), or the network is another one: what was known of the line is old, and it is asked at once. What was
// said of it is old only where he was away. Before his eyes that stands until there is an answer, and an answer for its time.
const anew = (returned = false) => {
  if (!lost() || !inView() || down) return
  last = holds = -Infinity
  silent = wanted = performance.now()
  if (returned || (!answers && gap?.since === undefined)) hope(RETURN_MS)
  ask()
  next()
}
if (typeof document !== 'undefined') {
  store.subscribe(watch)
  onAnswered(heard)
  document.addEventListener('visibilitychange', () => {
    if (!inView() && gap) gap.left = true
    down = false
    watchMute()
    anew(true)
  })
  // He does something here after a long gap: it is looked for as at its beginning.
  window.addEventListener('pointerdown', () => {
    if (!lost() || down) return
    const slow = pace() > PACE[0]![1]
    wanted = performance.now()
    if (slow) (ask(), next())
  }, { capture: true, passive: true })
  for (const sign of ['vocorum:resumed', 'online']) window.addEventListener(sign, () => { down = false; anew(sign === 'vocorum:resumed') })
  // iOS says "down" when there is no network at all, and "up" when there is one.
  window.addEventListener('vocorum:network', (e) => {
    down = (e as CustomEvent<{ path?: string } | null>).detail?.path?.startsWith('down') ?? false
    anew()
  })
}
