import XCTest

/// The phone's side button, which `simctl` does not have: pressed whenever the file "press" is there, for as long as the
/// folder is.
final class Hand: XCTestCase {
  func testHand() throws {
    let folder = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["HAND"])), press = folder.appendingPathComponent("press")
    let button = NSSelectorFromString("pressLockButton")
    XCTAssertTrue(XCUIDevice.shared.responds(to: button))
    FileManager.default.createFile(atPath: folder.appendingPathComponent("ready").path, contents: nil)
    while FileManager.default.fileExists(atPath: folder.path) {
      if (try? FileManager.default.removeItem(at: press)) != nil { XCUIDevice.shared.perform(button) }
      Thread.sleep(forTimeInterval: 0.02)
    }
  }
}
