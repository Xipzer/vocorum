import XCTest

final class Strokes: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "dev.xipz.vocorum")
  let env = ProcessInfo.processInfo.environment

  func hold(_ name: String?) {
    guard let name, let way = ["upright": UIDeviceOrientation.portrait, "left": .landscapeLeft, "right": .landscapeRight][name] else { return }
    XCUIDevice.shared.orientation = way
    Thread.sleep(forTimeInterval: 3)
  }
  func testHold() { hold(env["HOLD"]) }

  // Safari's page over the app, closed as he does it (homes-sign-in.ts).
  func testDone() {
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
    for name in ["Done", "Close"] where app.buttons[name].firstMatch.waitForExistence(timeout: 5) {
      // The app's own page beneath may have a button of that name too, drawn for a screen reader alone: a point wide.
      let all = app.buttons.matching(identifier: name).allElementsBoundByIndex, free = all.filter { $0.isHittable && $0.frame.width >= 20 }
      print("\nPRESSED \(name): \(all.map { "\($0.frame) \(free.contains($0) ? "free" : "covered")" })")
      guard let one = free.first else { continue }
      one.tap()
      return Thread.sleep(forTimeInterval: 2)
    }
  }

  // A finger that draws the list slowly for some seconds, and one that throws it.
  func testFinger() {
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
    let at = { (y: CGFloat) in self.app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y)) }
    for (name, from, to, speed) in [("slow", 0.8, 0.3, 120), ("slow", 0.3, 0.8, 120), ("thrown", 0.8, 0.3, 2500)] as [(String, CGFloat, CGFloat, CGFloat)] {
      print("STROKE \(name) \(Int(Date().timeIntervalSince1970 * 1000))")
      at(from).press(forDuration: 0.02, thenDragTo: at(to), withVelocity: XCUIGestureVelocity(speed), thenHoldForDuration: 0)
      Thread.sleep(forTimeInterval: 3)
    }
  }

  // Each stroke's time is printed: the page's own record says which events belong to it. Three of a kind, since
  // XCTest's own scroll gets lost now and then (two events and no glide, in Safari too).
  func testStrokes() {
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
    hold(env["THEN"])
    print("FRAME \(Int(app.frame.width))x\(Int(app.frame.height))")
    for (name, dx, dy) in [("start", 0, -40), ("end", 0, 40), ("side", 40, 0)] {
      for _ in 0..<3 {
        print("STROKE \(name) \(Int(Date().timeIntervalSince1970 * 1000))")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).scroll(byDeltaX: CGFloat(dx), deltaY: CGFloat(dy))
        Thread.sleep(forTimeInterval: 2)
      }
    }
  }
}
