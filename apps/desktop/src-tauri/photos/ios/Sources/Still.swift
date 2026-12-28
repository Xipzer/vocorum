// When a still picture lies over the page (Leaving.swift), apart from what draws it: tested by itself (../Tests/main.swift).

struct Still {
  /// What stands there as he begins to leave.
  struct Scene {
    /// An iPhone. An iPad's app can be inactive beside another one for as long as he likes, in full sight.
    var phone = true
    /// The lock's cover lies over everything (Lock.swift).
    var covered = false
    /// Something of iOS stands over the page: his photos, the camera, a question.
    var above = false
    /// A call, Talk or a recording: what moves there he may want to see. What only plays is known a moment later (Leaving.swift).
    var live = false
    /// VoiceOver or Switch Control is on: of a page that cannot be seen they lose their place.
    var read = false
  }

  /// Seconds. Control Centre can stay open for as long as he likes, over a chat that goes on under it.
  static let longest = 10.0

  private var since: Double?
  var lies: Bool { since != nil }

  /// Whether one is laid now.
  mutating func leaves(_ scene: Scene, at now: Double) -> Bool {
    guard !lies, scene.phone, !scene.covered, !scene.above, !scene.live, !scene.read else { return false }
    since = now
    return true
  }

  /// Whether there is one to take away.
  mutating func ends() -> Bool {
    defer { since = nil }
    return lies
  }

  /// Its time is over. Not that of a newer one, for which an older one's clock may ask.
  func late(at now: Double) -> Bool { since.map { now - $0 >= Still.longest } ?? false }
}
