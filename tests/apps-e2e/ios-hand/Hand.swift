import XCTest

/// What `simctl` cannot do to a phone, or not at once: its side button ("press"), the way to the Home Screen ("home"), and
/// Control Centre drawn down over the app and pushed up again ("pull", "push"), and the newest photo picked in the system's own
/// picker ("pick"), an alert tapped in Notification Centre ("alert") or as its banner comes ("banner"; the file holds words of it), "Allow"
/// answered to the question about alerts ("allow") and "Open" answered to iOS's
/// question about a link ("open"). Done whenever a file of that name is there,
/// for as long as the folder is.
final class Hand: XCTestCase {
  func testHand() throws {
    let folder = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["HAND"]))
    let button = NSSelectorFromString("pressLockButton"), screen = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    XCTAssertTrue(XCUIDevice.shared.responds(to: button))
    let draw = { (from: CGFloat, to: CGFloat) in
      let at = { (y: CGFloat) in screen.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: y)) }
      at(from).press(forDuration: 0.05, thenDragTo: at(to))
    }
    let pick = {
      let app = XCUIApplication(bundleIdentifier: "dev.xipz.vocorum")
      let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo' OR identifier BEGINSWITH 'PXGGridLayout'")).firstMatch
      if photo.waitForExistence(timeout: 20) { photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
      let add = app.buttons.matching(NSPredicate(format: "label IN {'Add', 'Done'}")).firstMatch
      if add.waitForExistence(timeout: 5) { add.tap() } else { try? app.debugDescription.write(to: folder.appendingPathComponent("picker.txt"), atomically: true, encoding: .utf8) }
    }
    let saw = { (name: String, what: String) in
      try? XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appendingPathComponent("\(name).png"))
      try? "\(what)\n\(screen.debugDescription)".write(to: folder.appendingPathComponent("\(name).txt"), atomically: true, encoding: .utf8)
    }
    let banner = { (words: String) in
      let one = screen.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
      if one.waitForExistence(timeout: 20) { one.tap() } else { saw("banner", "none") }
    }
    let allow = {
      let yes = screen.alerts.buttons["Allow"].firstMatch
      if yes.waitForExistence(timeout: 20) { yes.tap() } else { saw("allow", "none") }
    }
    let alert = { (words: String) in
      XCUIDevice.shared.press(.home)
      Thread.sleep(forTimeInterval: 1.5)
      let at = { (y: CGFloat) in screen.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: y)) }
      at(0.001).press(forDuration: 0.05, thenDragTo: at(0.8))
      let app = XCUIApplication(bundleIdentifier: "dev.xipz.vocorum"), named = NSPredicate(format: "label CONTAINS %@", words)
      // Those of before lie below the edge until they are pushed up. Of several a first tap only fans them out, and there
      // iOS opens one by a swipe to the right, not by a tap (its log: "Hinting side swipe instead of executing action").
      for turn in 1...5 where app.state != .runningForeground {
        let one = [screen.buttons, screen.otherElements, screen.staticTexts].map { $0.matching(named).firstMatch }.first { $0.waitForExistence(timeout: 2) && !$0.frame.isEmpty }
        saw("alerts-\(turn)", one.map { "\($0.elementType.rawValue) \($0.frame) \($0.label)" } ?? "none")
        guard let one else { at(0.8).press(forDuration: 0.05, thenDragTo: at(0.3)); continue }
        let on = { (x: CGFloat) in one.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)) }
        if turn % 2 == 1 { on(0.5).tap() } else { on(0.1).press(forDuration: 0.05, thenDragTo: on(0.95)) }
        if app.wait(for: .runningForeground, timeout: 4) { break }
        let yes = screen.buttons["Open"].firstMatch
        if yes.exists { yes.tap(); _ = app.wait(for: .runningForeground, timeout: 4) }
      }
    }
    let open = {
      let yes = screen.buttons["Open"].firstMatch
      if yes.waitForExistence(timeout: 15) { yes.tap() } else { saw("question", "none") }
    }
    let ways: [(String, () -> Void)] = [("press", { XCUIDevice.shared.perform(button) }), ("home", { XCUIDevice.shared.press(.home) }), ("pull", { draw(0.001, 0.7) }), ("push", { draw(0.999, 0.2) }), ("pick", pick), ("open", open), ("allow", allow)]
    FileManager.default.createFile(atPath: folder.appendingPathComponent("ready").path, contents: nil)
    while FileManager.default.fileExists(atPath: folder.path) {
      for (name, does) in ways where (try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))) != nil { does() }
      // Its words are read before the file goes.
      for (name, does) in [("alert", alert), ("banner", banner)] {
        let file = folder.appendingPathComponent(name)
        guard let words = try? String(contentsOf: file, encoding: .utf8) else { continue }
        try? FileManager.default.removeItem(at: file)
        does(words.trimmingCharacters(in: .whitespacesAndNewlines))
      }
      Thread.sleep(forTimeInterval: 0.02)
    }
  }
}
