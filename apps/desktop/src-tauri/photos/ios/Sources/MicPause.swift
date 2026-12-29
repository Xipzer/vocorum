// A voice note whose microphone was taken for a while: by a call, an alarm, Siri, another app. It rests, and goes on by
// itself. Here is only what is decided: which take may rest, when the microphone is asked for again, how often, and when
// that is over. The microphone itself is Mic.swift's. All times in ms, on a clock that also runs while the device sleeps.

struct MicPause {
  /// What took it. `page`: a page holds it itself, for a call or a talk. `background`: the app is put away.
  enum Why { case taken, route, page, background }

  /// Whether a take rests, or ends as one always did. `knows`: its page can hear of that. `heard`: there is sound in it.
  /// iOS does not say which comes first as a call is answered, its word that the microphone is gone or the app put away: so
  /// an app put away with a `call` on was not simply left.
  static func fits(_ why: Why, knows: Bool, heard: Bool, paused: Bool, call: Bool) -> Bool {
    knows && heard && (why != .background || paused || call)
  }

  /// The microphone is asked for only with all of it so: the app in front, the take's page before the person's eyes (no lock over
  /// it, no other hub's page), no call that rings or goes on, and no page that holds the microphone itself.
  struct Look {
    var front = true, seen = true, call = false, page = false
    var free: Bool { front && seen && !call && !page }
  }
  /// `waits`: look again after so long at most. `closes`: it was opened, and gives no sound or may not stay open.
  enum Step: Equatable { case waits(Int), opens, closes, ends(String) }

  /// The longest rest. After it the note is long forgotten, and the microphone must not open because the app does.
  static let longest = 3_600_000
  /// iOS does not always say that the microphone is given back. With the app in front all the while, that word is waited for so long.
  private static let grace = 3_000
  /// How long an open one may take to its first sound.
  private static let silent = 3_000
  /// Between one try and the next. About a minute and a half in front of the person; with no microphone at all, some seconds.
  private static let paces = [300, 700, 1_000, 2_000, 4_000, 8_000, 15_000]
  private static let most = 12, mostNone = 6
  private static let turn = 500

  private let since: Int
  private var next: Int
  private var tries = 0, none = false, blocked = false
  /// Open, and its first sound awaited until then.
  private var until: Int?

  init(at now: Int) { since = now; next = now + MicPause.grace }

  mutating func look(_ look: Look, at now: Int) -> Step {
    // Before all else: the time may have run out while the app slept.
    guard now - since < MicPause.longest else { return .ends("call") }
    guard look.free else {
      blocked = true
      guard until != nil else { return .waits(MicPause.turn) }
      until = nil
      return .closes
    }
    if blocked { (blocked, tries, none, next) = (false, 0, false, now) }
    if let until {
      guard now >= until else { return .waits(min(MicPause.turn, until - now)) }
      failed(none: false, at: now)
      return .closes
    }
    guard tries < (none ? MicPause.mostNone : MicPause.most) else { return .ends(none ? "none" : "call") }
    guard now >= next else { return .waits(min(MicPause.turn, next - now)) }
    tries += 1
    until = now + MicPause.silent
    return .opens
  }

  /// It opened, which can take seconds.
  mutating func opened(at now: Int) { if until != nil { until = now + MicPause.silent } }

  /// It did not. `none`: no microphone answered.
  mutating func failed(none: Bool, at now: Int) {
    until = nil
    self.none = none
    next = now + MicPause.paces[min(max(tries, 1), MicPause.paces.count) - 1]
  }

  /// Taken once more. Said again of one that is gone already, it changes nothing.
  mutating func taken(at now: Int) { if until != nil { failed(none: false, at: now) } }

  /// iOS says that it is given back.
  mutating func given(at now: Int) { if until == nil { next = now } }

  /// The person is back in the app: tried at once, and as often as the first time.
  mutating func back() { if until == nil { blocked = true } }
}
