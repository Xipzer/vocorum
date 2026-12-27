import XCTest

/// What `simctl` cannot do to a phone, or not at once: its side button ("press"), the way to the Home Screen ("home"), and
/// Control Centre drawn down over the app and pushed up again ("pull", "push"), and the newest photo picked in the system's own
/// picker ("pick"). Done whenever a file of that name is there,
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
    let ways: [(String, () -> Void)] = [("press", { XCUIDevice.shared.perform(button) }), ("home", { XCUIDevice.shared.press(.home) }), ("pull", { draw(0.001, 0.7) }), ("push", { draw(0.999, 0.2) }), ("pick", pick)]
    FileManager.default.createFile(atPath: folder.appendingPathComponent("ready").path, contents: nil)
    while FileManager.default.fileExists(atPath: folder.path) {
      for (name, does) in ways where (try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))) != nil { does() }
      Thread.sleep(forTimeInterval: 0.02)
    }
  }
}
