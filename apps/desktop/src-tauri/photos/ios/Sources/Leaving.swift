// From the moment he begins to leave the app, a still picture lies over the page.
//
// At rest iOS draws only what changed. On the way to the app switcher or the Home Screen, and under Control Centre, it moves,
// shrinks, rounds or blurs the whole window, and puts all the page's layers together anew for each picture: with their masks and
// filters that took 40 to 80 ms each, on an iPhone that has 8. One picture is one layer.
//
// Only while the app is still in front and no longer active (willResignActive). With the background it is gone again: what iOS
// photographs for the switcher then, light and dark, is the page itself, or the lock's cover (Lock.swift), and coming back from
// there never meets it. The page is told nothing and goes on: WebKit calls a page hidden when its view is in no window or the
// app is in the background, and asks neither for its opacity (PageClientImplIOS.mm, isActiveViewVisible). So what lies under
// the picture is always the page as it is now, and needs no wait when the picture goes.

import AVFoundation
import UIKit
import WebKit

final class Leaving: NSObject {
  static let shared = Leaving()
  private var still = Still()
  private var picture: Picture?
  private weak var page: UIView?
  private var tell: (String) -> Void = { _ in }
  /// When it was laid, and what that took, ms.
  private var laid = 0.0, took = 0.0

  /// Before the first page's own parts: it is gone when they hear that he is back. `tell`: a line about each, once it is gone.
  func start(tell: @escaping (String) -> Void) {
    self.tell = tell
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(leaves), name: UIApplication.willResignActiveNotification, object: nil)
    let all: [(Notification.Name, String)] = [
      (UIApplication.didBecomeActiveNotification, "he was back"), (UIApplication.didEnterBackgroundNotification, "background"),
      (UIApplication.willEnterForegroundNotification, "foreground"), (UIApplication.didReceiveMemoryWarningNotification, "memory"),
    ]
    for (name, why) in all { _ = center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.ends(why) } }
  }

  @objc func leaves() {
    guard let (webview, host) = Page.seen, let view = host.view, let ground = view.superview else { return }
    var scene = Still.Scene()
    scene.phone = UIDevice.current.userInterfaceIdiom == .phone
    scene.covered = Lock.shared.covers
    scene.above = webview.superview !== view || host.presentedViewController != nil || view.window?.rootViewController?.presentedViewController != nil
    // A call, also one he only listens to or has muted; the microphone or camera the page has open (a voice note), and what the
    // app records by itself.
    let own = AVAudioSession.sharedInstance().category
    scene.live = vocorumInCall() || webview.cameraCaptureState != .none || webview.microphoneCaptureState != .none || own == .playAndRecord || own == .record
    scene.read = UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning
    let begun = CACurrentMediaTime()
    guard still.leaves(scene, at: begun) else { return }
    // The render server's own picture of what is on the screen: nothing is laid out, drawn or copied here.
    guard let drawn = view.snapshotView(afterScreenUpdates: false) else { _ = still.ends(); return }
    let picture = Picture(drawn, of: view) { [weak self] why in self?.ends(why) }
    UIView.performWithoutAnimation {
      ground.insertSubview(picture, aboveSubview: view)
      // Not hidden: with nothing to be seen of it iOS leaves all its layers out, and the keyboard stays with the page.
      view.alpha = 0
    }
    (self.picture, page) = (picture, view)
    (laid, took) = (begun, (CACurrentMediaTime() - begun) * 1000)
    DispatchQueue.main.asyncAfter(deadline: .now() + Still.longest + 0.1) { [weak self] in
      if let self = self, self.still.late(at: CACurrentMediaTime()) { self.ends("its time was over") }
    }
    // A film is known only by asking the page: the picture goes with the answer. Not requestMediaPlaybackState: to WebKit all
    // plays as long as one film or sound is there and none is paused, also one that was never begun, or a call that is over
    // (MediaSessionManagerInterface.cpp). A GIF, which loops without sound, may stand still.
    webview.evaluateJavaScript(Leaving.plays, in: nil, in: .defaultClient) { [weak self, weak picture] answer in
      if case .success(let plays) = answer, plays as? Bool == true, let picture = picture, self?.picture === picture { self?.ends("a film") }
    }
  }

  private static let plays = "[...document.querySelectorAll('video, audio')].some((m) => !m.paused && !m.ended && m.readyState > 2 && !(m.loop && m.muted))"

  func ends(_ why: String) {
    guard still.ends() else { return }
    UIView.performWithoutAnimation {
      page?.alpha = 1
      picture?.removeFromSuperview()
    }
    (picture, page) = (nil, nil)
    tell(String(format: "made in %.1f ms, lay %.0f ms: %@", took, (CACurrentMediaTime() - laid) * 1000, why))
  }
}

// Defined by the plugin's Rust side (photos/src/lib.rs), linked into the same app.
@_silgen_name("vocorum_in_call")
private func vocorumInCall() -> Bool

/// It goes by itself when it no longer shows what stands there: the phone was turned, or changed between light and dark.
private final class Picture: UIView {
  private weak var page: UIView?
  private let size: CGSize, style: UIUserInterfaceStyle, ends: (String) -> Void

  init(_ drawn: UIView, of page: UIView, ends: @escaping (String) -> Void) {
    (self.page, size, style, self.ends) = (page, page.bounds.size, page.traitCollection.userInterfaceStyle, ends)
    super.init(frame: page.frame)
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    accessibilityElementsHidden = true
    drawn.frame = bounds
    addSubview(drawn)
  }
  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.size != size { ends("turned") }
  }

  override func traitCollectionDidChange(_ before: UITraitCollection?) {
    super.traitCollectionDidChange(before)
    if window != nil, traitCollection.userInterfaceStyle != style { ends("light or dark") }
  }

  /// His finger is for the page.
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard let page = page else { return nil }
    let there = convert(point, to: page)
    ends("a touch")
    return page.hitTest(there, with: event)
  }
}
