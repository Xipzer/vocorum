// "Lock Vocorum" (Settings, Privacy) on an iPhone and iPad: after a time away the app asks for Face ID, Touch
// ID or the passcode before it shows a chat again. A computer's half is lock.rs, by the same rules.
//
// The cover is a window of its own over everything the app shows, sheets too. It goes up in the moment the app
// goes to the background, so the app switcher's picture is the cover and not a chat. The page below stays as
// it was, and a call, a recording or an upload goes on. The page chooses the time and two colours; nothing it
// can call takes the cover away.

import LocalAuthentication
import UIKit

struct LockArgs: Decodable {
  let minutes: Int?
}

struct LookArgs: Decodable {
  let ground: String
  let ink: String
}

struct LockState: Encodable {
  let minutes: Int?
  /// What this device asks with; none on a device without a passcode.
  let by: String?
}

final class Lock: NSObject {
  static let shared = Lock()
  private static let minutesKey = "vocorum-lock-minutes", lookKey = "vocorum-lock-look"

  private var minutes: Int? = UserDefaults.standard.object(forKey: Lock.minutesKey) as? Int
  private var since: UInt64?
  private var shut = false
  private var refused = false
  private var asking = false
  /// He came to the front while a question still stood there.
  private var again = false
  private var cover: UIWindow?
  private weak var under: UIWindow?

  /// True while the page must not take the keyboard back (Host.ready).
  var covers: Bool { cover != nil }

  /// The app starts shut.
  func start() {
    shut = minutes != nil
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(leave), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(back), name: UIApplication.willEnterForegroundNotification, object: nil)
    center.addObserver(self, selector: #selector(inFront), name: UIApplication.didBecomeActiveNotification, object: nil)
    // At a start the app's scene can come after the page is made.
    center.addObserver(self, selector: #selector(connected), name: UIScene.willConnectNotification, object: nil)
    back()
    center.addObserver(self, selector: #selector(taken), name: UIWindow.didBecomeKeyNotification, object: nil)
    // The app can be in front already before its page is made (an iPad's start).
    if UIApplication.shared.applicationState == .active { inFront() }
  }

  // MARK: away and back

  @objc private func leave() {
    guard minutes != nil else { return }
    if since == nil { since = Lock.now() }
    refused = false
    show()
  }

  /// A monitor connected while he is away has a scene too, and is not his coming back: the time away goes on.
  @objc private func connected(_ note: Notification) {
    if let scene = note.object as? UIScene, Lock.own(scene) { back() }
  }

  /// The device's own scene. A connected monitor's has another role: covered there, his chats would stand open here.
  private static func own(_ scene: UIScene) -> Bool { scene.session.role == .windowApplication }

  @objc private func back() {
    if let minutes = minutes, let since = since, Lock.now() - since >= UInt64(minutes) * 60_000_000_000 { shut = true }
    since = nil
    guard shut else { return lift() }
    show()
    // A hardware keyboard writes in the key window: not in the page below.
    cover?.makeKey()
  }

  /// The keys follow the cover.
  @objc private func taken(_ note: Notification) {
    guard shut, let cover = cover, let window = note.object as? UIWindow, window !== cover else { return }
    cover.makeKey()
  }

  @objc private func inFront() {
    back()
    again = asking
    if shut && !refused { open() }
  }

  @objc private func open() {
    guard !asking else { return }
    ask("open Vocorum") { [weak self] yes, ended in
      guard let self = self, self.shut else { return }
      // iOS ends a question when he leaves in the middle of it: that is no "no", and he is asked on his way back.
      // On an iPad he can be back before iOS says that it ended.
      self.refused = !yes && !ended
      guard yes else { return ended && self.again ? self.open() : () }
      (self.shut, self.since) = (false, nil)
      self.lift()
    }
  }

  /// The system's own check. A device whose passcode was taken away has nothing left to ask with: it opens, or
  /// he could never come in again.
  private func ask(_ reason: String, _ answer: @escaping (_ yes: Bool, _ ended: Bool) -> Void) {
    guard !asking else { return answer(false, false) }
    #if targetEnvironment(simulator)
    // What a test answers in his place (tests/apps-e2e/homes.ts): the system's own question cannot be refused there.
    if let said = UserDefaults.standard.string(forKey: "vocorum-lock-said") { return answer(said == "yes", false) }
    #endif
    (asking, again) = (true, false)
    let context = LAContext()
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason.prefix(1).uppercased() + reason.dropFirst()) { yes, error in
      DispatchQueue.main.async {
        self.asking = false
        let why = (error as? LAError)?.code
        answer(yes || why == .passcodeNotSet, why == .systemCancel || why == .appCancel)
      }
    }
  }

  /// Goes on while the device sleeps, and nobody can set it back.
  private static func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) }

  // MARK: the setting

  func state() -> LockState {
    let context = LAContext()
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return LockState(minutes: minutes, by: nil) }
    let own = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
    switch context.biometryType {
    case .faceID where own: return LockState(minutes: minutes, by: "Face ID")
    case .touchID where own: return LockState(minutes: minutes, by: "Touch ID")
    default: return LockState(minutes: minutes, by: "your passcode")
    }
  }

  /// A choice that locks less than the one before is asked for like an opening. Behind the cover nothing changes.
  func set(_ to: Int?, _ done: @escaping (LockState?, String?) -> Void) {
    guard !covers else { return done(nil, "Vocorum is locked.") }
    guard to == nil || state().by != nil else { return done(nil, "This device has no passcode to ask for. Set one up first.") }
    let keep = {
      self.minutes = to
      UserDefaults.standard.set(to, forKey: Lock.minutesKey)
      done(self.state(), nil)
    }
    guard let from = minutes, to == nil || to! > from else { return keep() }
    ask("change the lock of Vocorum") { yes, _ in yes ? keep() : done(nil, "Not confirmed.") }
  }

  func look(_ look: LookArgs) {
    UserDefaults.standard.set([look.ground, look.ink], forKey: Lock.lookKey)
  }

  // MARK: the cover

  private func show() {
    guard cover == nil else { return }
    let scenes = UIApplication.shared.connectedScenes.filter(Lock.own).compactMap { $0 as? UIWindowScene }
    guard let scene = scenes.first else { return }
    under = scene.windows.first { $0.isKeyWindow } ?? scene.windows.first
    let window = UIWindow(windowScene: scene)
    window.windowLevel = .alert + 1
    window.rootViewController = Cover(colours()) { [weak self] in self?.open() }
    window.accessibilityViewIsModal = true
    window.isHidden = false
    window.layoutIfNeeded()
    cover = window
    vocorumLockCovers(true)
  }

  private func lift() {
    guard let window = cover else { return }
    cover = nil
    vocorumLockCovers(false)
    let wasKey = window.isKeyWindow
    window.isHidden = true
    window.windowScene = nil
    // The page he sees now, which may be another than the one it was laid over.
    if wasKey { (Page.seen?.webview.window ?? under)?.makeKey() }
  }

  private func colours() -> (ground: UIColor, ink: UIColor) {
    let kept = UserDefaults.standard.stringArray(forKey: Lock.lookKey) ?? []
    return (Lock.colour(kept.first) ?? Keyboard.fallback, Lock.colour(kept.last) ?? .white)
  }

  private static func colour(_ text: String?) -> UIColor? {
    guard let text = text, text.count == 7, text.first == "#", let rgb = UInt32(text.dropFirst(), radix: 16) else { return nil }
    return UIColor(red: CGFloat(rgb >> 16 & 0xff) / 255, green: CGFloat(rgb >> 8 & 0xff) / 255, blue: CGFloat(rgb & 0xff) / 255, alpha: 1)
  }
}

// Defined by the plugin's Rust side (photos/src/lib.rs), linked into the same app.
@_silgen_name("vocorum_lock_covers")
private func vocorumLockCovers(_ covered: Bool)

/// The V, "Vocorum is locked", and the button for after a check that was refused.
private final class Cover: UIViewController {
  private let colours: (ground: UIColor, ink: UIColor)
  private let unlock: () -> Void

  init(_ colours: (ground: UIColor, ink: UIColor), unlock: @escaping () -> Void) {
    (self.colours, self.unlock) = (colours, unlock)
    super.init(nibName: nil, bundle: nil)
  }
  required init?(coder: NSCoder) { nil }

  override var preferredStatusBarStyle: UIStatusBarStyle {
    var white: CGFloat = 0
    colours.ink.getWhite(&white, alpha: nil)
    return white > 0.5 ? .lightContent : .darkContent
  }

  override func viewDidLoad() {
    view.backgroundColor = colours.ground
    // The same lines as the V in lock.html.
    let mark = CAShapeLayer(), path = UIBezierPath(), side: CGFloat = 72
    path.move(to: CGPoint(x: 12, y: 14.8)); path.addLine(to: CGPoint(x: 24, y: 34.8)); path.addLine(to: CGPoint(x: 36, y: 14.8))
    path.apply(CGAffineTransform(scaleX: side / 48, y: side / 48))
    mark.path = path.cgPath
    (mark.fillColor, mark.strokeColor, mark.lineWidth) = (nil, colours.ink.cgColor, 7 * side / 48)
    (mark.lineCap, mark.lineJoin) = (.round, .round)
    let logo = UIView()
    logo.layer.addSublayer(mark)

    let words = UILabel()
    words.text = "Vocorum is locked"
    words.font = UIFontMetrics(forTextStyle: .title3).scaledFont(for: .systemFont(ofSize: 20, weight: .semibold))
    words.adjustsFontForContentSizeCategory = true
    words.textColor = colours.ink

    var look = UIButton.Configuration.filled()
    look.title = "Unlock"
    look.baseBackgroundColor = UIColor(red: 0x58 / 255, green: 0x65 / 255, blue: 0xf2 / 255, alpha: 1)
    look.baseForegroundColor = .white
    look.background.cornerRadius = 8
    look.titleTextAttributesTransformer = .init { var a = $0; a.font = UIFont.systemFont(ofSize: 16, weight: .medium); return a }
    let button = UIButton(configuration: look, primaryAction: UIAction { [weak self] _ in self?.unlock() })

    let stack = UIStackView(arrangedSubviews: [logo, words, button])
    (stack.axis, stack.alignment, stack.spacing) = (.vertical, .center, 24)
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      logo.widthAnchor.constraint(equalToConstant: side), logo.heightAnchor.constraint(equalToConstant: side),
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: 160), button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      stack.centerXAnchor.constraint(equalTo: view.centerXAnchor), stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
    ])
  }
}
