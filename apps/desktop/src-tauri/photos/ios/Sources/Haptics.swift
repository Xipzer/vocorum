// Taps the person can feel, with Apple's own feedback generators only. Each generator is kept and
// prepared ahead, and prepared again after it plays, so a tap is felt with the touch, not after it.
// iOS itself plays nothing on an iPad or a phone without a Taptic Engine, and nothing when the
// person has turned System Haptics off; so there is no setting of our own.

import UIKit

final class Haptics {
  private let selection = UISelectionFeedbackGenerator()
  private let notification = UINotificationFeedbackGenerator()
  private var impacts = [String: UIImpactFeedbackGenerator]()
  private var last = [String: CFTimeInterval]()

  static let kinds = ["selection", "light", "medium", "heavy", "soft", "rigid", "success", "warning", "error"]

  init() {
    let styles: [String: UIImpactFeedbackGenerator.FeedbackStyle] = ["light": .light, "medium": .medium, "heavy": .heavy, "soft": .soft, "rigid": .rigid]
    for (name, style) in styles { impacts[name] = UIImpactFeedbackGenerator(style: style) }
    selection.prepare()
    impacts["light"]?.prepare()
  }

  // Must run on the main thread.
  func prepare(_ kind: String) {
    switch kind {
    case "selection": selection.prepare()
    case "success", "warning", "error": notification.prepare()
    default: impacts[kind]?.prepare()
    }
  }

  // A repeat of the same kind within 40 ms is dropped (a slider dragged fast plays one per step).
  func play(_ kind: String, intensity: Double?) -> Bool {
    let now = CACurrentMediaTime()
    if let then = last[kind], now - then < 0.040 { return true }
    last[kind] = now
    switch kind {
    case "selection":
      selection.selectionChanged()
    case "success":
      notification.notificationOccurred(.success)
    case "warning":
      notification.notificationOccurred(.warning)
    case "error":
      notification.notificationOccurred(.error)
    default:
      guard let impact = impacts[kind] else { return false }
      if let intensity = intensity {
        impact.impactOccurred(intensity: CGFloat(min(max(intensity, 0), 1)))
      } else {
        impact.impactOccurred()
      }
    }
    prepare(kind)
    return true
  }
}
