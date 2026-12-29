// When a voice note whose microphone was taken goes on (MicPause.swift), with no microphone. On a Mac, in photos/ios/Sources:
// swiftc MicPause.swift ../Tests/mic/main.swift -o t && ./t

import Foundation

var failed = 0
func check(_ name: String, _ ok: Bool) {
  print("\(ok ? "ok  " : "FAIL") \(name)")
  if !ok { failed += 1 }
}

typealias Look = MicPause.Look
let free = Look(), call = Look(call: true), away = Look(front: false)

// Which take rests.
func rests(_ why: MicPause.Why, knows: Bool = true, heard: Bool = true, paused: Bool = false, call: Bool = false) -> Bool {
  MicPause.fits(why, knows: knows, heard: heard, paused: paused, call: call)
}
check("a take whose microphone is taken rests", rests(.taken) && rests(.route) && rests(.page))
check("one whose page does not know the word ends as before", ![.taken, .route, .page, .background].contains { rests($0, knows: false, call: true) })
check("one with no sound in it yet ends as before", !rests(.taken, heard: false) && !rests(.route, heard: false) && !rests(.background, heard: false, call: true))
check("the app simply put away ends a take", !rests(.background))
check("put away by a call it rests, whichever word came first", rests(.background, call: true) && rests(.background, paused: true))

// The app as it goes on: looked at when the pause says so, each opening ended by `opens`.
struct Run {
  var pause: MicPause, now: Int, opened: [Int] = [], closed = 0, end: String?, endedAt = 0
  init(at now: Int = 0) { pause = MicPause(at: now); self.now = now }
  enum Way { case sound, silent, refused, none }
  /// Until `to`, or a first sound, or the end. True: it goes on.
  mutating func on(to: Int, _ look: Look, _ way: Way = .sound) -> Bool {
    while now <= to {
      switch pause.look(look, at: now) {
      case .waits(let ms):
        precondition(ms > 0 && ms <= 500)
        now += ms
      case .closes: closed += 1
      case .ends(let why): (end, endedAt) = (why, now); return false
      case .opens:
        opened.append(now)
        switch way {
        case .sound: pause.opened(at: now); return true
        case .silent: pause.opened(at: now)
        case .refused, .none: pause.failed(none: way == .none, at: now)
        }
      }
    }
    return false
  }
}

var r = Run()
check("nothing opens while a call is on", !r.on(to: 3_000_000, call) && r.opened.isEmpty && r.end == nil)
check("a call that is over: at once", r.on(to: 3_100_000, free) && r.opened.count == 1 && r.opened[0] - 3_000_000 <= 500)

// The longest rest.
let hour = MicPause.longest
r = Run()
_ = r.on(to: 1_000, call)
r.now = hour - 1
check("just under an hour: it goes on", hour == 3_600_000 && r.on(to: hour, free) && r.opened == [hour - 1])
r = Run()
_ = r.on(to: hour + 1_000, call)
check("a call of an hour: an end, with what was said until then", r.end == "call" && r.endedAt == hour && r.opened.isEmpty)
for back in [false, true] {
  // No look while the app sleeps; the first one is as it is in front again.
  r = Run(at: 5_000)
  _ = r.on(to: 6_000, away)
  r.now = 5_000 + hour + (back ? 7_200_000 : 0)
  if back { r.pause.back(); r.pause.given(at: r.now) }
  check("over while the app slept\(back ? ", by hours" : ""): the first look ends it, and nothing opens", !r.on(to: r.now + 60_000, free) && r.end == "call" && r.endedAt == r.now && r.opened.isEmpty)
}

for (name, look) in [("the app is not in front", away), ("a lock or another hub's page is over it", Look(seen: false)), ("the page holds the microphone", Look(page: true))] {
  r = Run()
  check("never while \(name)", !r.on(to: 600_000, look) && r.opened.isEmpty && r.end == nil)
  check("and after that at once", r.on(to: 700_000, free) && r.opened[0] - 600_000 <= 500)
}

r = Run()
_ = r.on(to: 1_000, free)
check("in front, iOS's word is waited for first", r.opened.isEmpty)
r.now = 1_200
r.pause.given(at: 1_200)
check("its word: at once", r.on(to: 2_000, free) && r.opened == [1_200])

r = Run()
check("the word never comes: asked by itself after some seconds", r.on(to: 10_000, free) && r.opened == [3_000])

r = Run()
_ = r.on(to: 2_000, away)
r.pause.back()
check("back in the app without its word: at once", r.on(to: 10_000, free) && r.opened[0] <= 2_500)

r = Run()
_ = r.on(to: 600_000, free, .refused)
check("refused each time: a dozen tries, further and further apart, and an end", r.end == "call" && r.opened.count == 12 && zip(r.opened, r.opened.dropFirst()).map { $1 - $0 } == [300, 700, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000, 15_000])
check("the end comes in about a minute and a half", (80_000...100_000).contains(r.endedAt))

r = Run()
_ = r.on(to: 600_000, free, .none)
check("no microphone at all: an end in some seconds, and the word for it", r.end == "none" && r.opened.count == 6 && r.endedAt < 12_000)

r = Run()
_ = r.on(to: 600_000, free, .silent)
check("open but silent counts as refused, and is closed each time", r.end == "call" && r.opened.count == 12 && r.closed == 12)

r = Run()
_ = r.on(to: 5_000, free, .refused)
let before = r.opened.count
_ = r.on(to: 9_000, away)
check("away: no try is made or counted", r.opened.count == before && r.end == nil)
_ = r.on(to: 600_000, free, .refused)
check("back: as many tries as the first time", r.opened.count == before + 12)

// What comes while it is being opened.
var p = MicPause(at: 0)
p.given(at: 0)
check("opened", p.look(free, at: 0) == .opens)
p.given(at: 10)
p.back()
check("a second word that it is free opens no second one", p.look(free, at: 20) == .waits(500))
check("a call that comes then closes it", p.look(call, at: 30) == .closes && p.look(call, at: 40) == .waits(500))
check("and it is opened anew after that", p.look(free, at: 50) == .opens)
p.taken(at: 60)
check("taken in the middle of it: a try that failed", p.look(free, at: 70) == .waits(290) && p.look(free, at: 360) == .opens)
p = MicPause(at: 0)
p.given(at: 100)
p.taken(at: 110)
check("said to be gone twice changes nothing", p.look(free, at: 120) == .opens)

// iOS that gives it back and takes it again without end.
p = MicPause(at: 0)
var times = 0, now = 0, over = false
while !over, now < 1_000_000 {
  p.given(at: now)
  switch p.look(free, at: now) {
  case .opens: times += 1; p.taken(at: now + 1)
  case .ends: over = true
  default: break
  }
  now += 10
}
check("given and taken again and again comes to an end", over && times == 12)

print(failed == 0 ? "a microphone taken for a while: passed" : "a microphone taken for a while: \(failed) FAILED")
exit(failed == 0 ? 0 : 1)
