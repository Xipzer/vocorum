// The screen's frames while something moves, timed by the app (item 90, feature "native-moves"): what
// the page's stall log (web/src/perf.ts) cannot see from inside the page.
//
// A display link, paused at rest, runs only while the keyboard moves (Keyboard.swift says when, and how
// long its animation is) and while a finger is down on the web view (a recogniser that never claims a
// touch: it neither cancels, delays nor stops anything the page or WebKit does with it). At the end of
// each move the page gets one window event, never one per frame:
//
//   vocorum:native-move  detail { kind, ms, frames, late, longestMs, hz, held? }
//     kind       "keyboard" (from the keyboard's announcement until its top has stopped) or "touch"
//                (from the first finger down until the last one is up)
//     ms         how long the move lasted
//     frames     screen frames the app's main thread was given a turn on (display link callbacks); 0
//                when it had none at all (a short tap while the main thread was held)
//     late       gaps longer than 1.5 frame times between the move's start, its frames and its end: a
//                stretch in which the app missed a frame
//     longestMs  the longest gap, whole ms (never more than ms)
//     hz         the screen's rate during the move (1 / the link's frame time): 60, or 120 on ProMotion
//     held       only when that is well under the best the screen was seen to offer, or 60 in Low Power Mode
//                or heat: what iOS says holds it down, "saving"
//                (Low Power Mode), "hot" or "warm" (the device's heat), or "none" when it names neither
//
// It times the app's main thread against the screen, which a stall in the app (or in UIKit's keyboard
// animation) shows. WebKit draws the page in its own processes; their frames are the page's to time.

import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

final class Moves: NSObject {
  private weak var webview: WKWebView?
  private var link: CADisplayLink?
  private var best = 60
  private var touch: Move?
  private var keyboard: Move?
  private var keyboardUntil: CFTimeInterval = 0
  private var keyboardTop: () -> CGFloat? = { nil }
  private var keyboardLast: CGFloat?
  private var keyboardStill = 0
  private var keyboardMoved = false

  private struct Move {
    let kind: String
    let start: CFTimeInterval
    var frames = 0
    var late = 0
    var longest: CFTimeInterval = 0
    var last: CFTimeInterval = 0
    var frameTime: CFTimeInterval = 1.0 / 60

    mutating func gap(to time: CFTimeInterval) {
      let gap = time - max(last, start)
      guard gap > 0 else { return }
      longest = max(longest, gap)
      if gap > 1.5 * frameTime { late += 1 }
      last = time
    }
  }

  init(webview: WKWebView) {
    self.webview = webview
    super.init()
    let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
    link.isPaused = true
    link.add(to: .main, forMode: .common)
    self.link = link
    rate()
    NotificationCenter.default.addObserver(self, selector: #selector(rate), name: UIApplication.didBecomeActiveNotification, object: nil)
    if let parent = webview.superview {
      let fingers = Fingers { [weak self] down in self?.fingers(down) }
      fingers.delegate = self
      parent.addGestureRecognizer(fingers)
    }
  }

  /// Asks for all the screen can do, anew each time the app comes to the front: what iOS allows may have changed.
  @objc private func rate() {
    let top = UIScreen.main.maximumFramesPerSecond
    best = max(best, top)
    link?.preferredFrameRateRange = CAFrameRateRange(minimum: Float(min(60, top)), maximum: Float(top), preferred: Float(top))
  }

  /// Its page is let go: the link holds this object.
  func end() {
    link?.invalidate()
  }

  /// The keyboard sets off for `duration` seconds (its announcement); `top` reads where its top is now.
  func keyboardMoves(duration: Double, top: @escaping () -> CGFloat?) {
    guard duration > 0 else { return }
    let now = CACurrentMediaTime()
    keyboardTop = top
    keyboardUntil = max(keyboardUntil, now + duration)
    if keyboard == nil {
      keyboard = Move(kind: "keyboard", start: now)
      keyboardLast = top()
      keyboardStill = 0
      keyboardMoved = false
    }
    run()
  }

  private func fingers(_ down: Int) {
    if down > 0, touch == nil {
      vocorumTouched()
      touch = Move(kind: "touch", start: CACurrentMediaTime())
      run()
    } else if down == 0, let move = touch {
      touch = nil
      send(move, at: CACurrentMediaTime())
      run()
    }
  }

  private func run() {
    link?.isPaused = touch == nil && keyboard == nil
  }

  @objc private func frame(_ link: CADisplayLink) {
    let tick = { (move: inout Move) in
      move.frameTime = link.targetTimestamp - link.timestamp
      // The first callback after a stall can carry a time from before the move began: gaps are counted
      // from the move's start.
      move.gap(to: link.timestamp)
      move.frames += 1
    }
    if touch != nil { tick(&touch!) }
    if var move = keyboard {
      tick(&move)
      // Ended when its animation's time is up and its top has held still for two frames; never past
      // a second beyond that.
      let y = keyboardTop()
      keyboardStill = y != nil && y == keyboardLast ? keyboardStill + 1 : 0
      if y != keyboardLast { keyboardMoved = true }
      keyboardLast = y
      let now = CACurrentMediaTime()
      if now >= keyboardUntil && (keyboardStill >= 2 || now > keyboardUntil + 1) {
        keyboard = nil
        keyboardUntil = 0
        // An announcement whose keyboard never moved on screen (the same frame again) is no move.
        if keyboardMoved { send(move, at: now) }
      } else {
        keyboard = move
      }
    }
    run()
  }

  private func send(_ move: Move, at end: CFTimeInterval) {
    // A move the main thread could not serve to its end (a tap that raised the keyboard held it for
    // 660 ms in the Simulator, with no frame between the finger down and up) counts that last stretch too.
    var move = move
    move.gap(to: end)
    let ms = Int(((end - move.start) * 1000).rounded())
    let longest = Int((move.longest * 1000).rounded())
    let hz = Int((1 / move.frameTime).rounded())
    let why = Moves.held()
    let held = move.frames > 0 && (4 * hz < 3 * best || hz <= 60 && (why == "saving" || why == "hot")) ? ", held: '\(why)'" : ""
    webview?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('vocorum:native-move', { detail: { kind: '\(move.kind)', ms: \(ms), frames: \(move.frames), late: \(move.late), longestMs: \(longest), hz: \(hz)\(held) } }))", completionHandler: nil)
  }

  private static func held() -> String {
    let device = ProcessInfo.processInfo
    if device.isLowPowerModeEnabled { return "saving" }
    switch device.thermalState {
    case .serious, .critical: return "hot"
    case .fair: return "warm"
    default: return "none"
    }
  }
}

extension Moves: UIGestureRecognizerDelegate {
  // Beside every other recogniser, never instead of one.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    true
  }
}

@_silgen_name("vocorum_touched")
private func vocorumTouched()

// Counts the fingers down and never recognises: it stays "possible" while any is down and fails when
// the last is up, so it holds back no other recogniser and the page sees every touch as before.
final class Fingers: UIGestureRecognizer {
  private(set) var down = 0
  // A recogniser that never changes state calls no action, so the count is told here.
  private let changed: (Int) -> Void

  init(changed: @escaping (Int) -> Void) {
    self.changed = changed
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    requiresExclusiveTouchType = false
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    down += touches.count
    report()
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    lift(touches.count)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    lift(touches.count)
  }

  private func lift(_ count: Int) {
    down = max(0, down - count)
    report()
    if down == 0 { state = .failed }
  }

  override func reset() {
    super.reset()
    if down != 0 { down = 0; report() }
  }

  private func report() {
    changed(down)
  }
}
