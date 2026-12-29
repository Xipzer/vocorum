// A second request for each file iOS was given as he left (Away.swift), for the case that the first gets nowhere and nobody
// hears of it: over a line that broke iOS mostly wakes the app at once, which asks anew, or tries again itself; but sometimes
// the app was told only when he was back, minutes later. The second begins at a time of its own (`after`).
//
// Before a byte of it goes, iOS has to ask the app about the hub's certificate, over a line of these requests' own, for they
// are a session of their own. That one question is for all of them: the app then looks for some seconds whether the first
// ones move. If one does, or the app itself still sends, all the second ones are dropped; if not, they take the first ones'
// place. So never two send one file, and a file that is through has none any more.
//
// It costs one more waking where the first ones take longer than that, and none where they do not.

import Foundation

final class AwayNet: NSObject, URLSessionDataDelegate {
  static let shared = AwayNet()
  /// Seconds after iOS may begin the first. What goes through in that time wakes nobody for a second one. Once iOS has woken
  /// the app since he left, it begins a minute later than asked for, this too: seen in the Simulator.
  private static let after: TimeInterval = 60
  /// So long the first ones are looked at.
  private static let look: TimeInterval = 3

  /// `from`: when it may begin. `here`: made since the app started. `dropped`: ended by the app, and it counts no more.
  private struct One { let task: URLSessionTask, upload: String, from: Date, here: Bool; var dropped = false }

  /// All of this on the main thread.
  private var ones = [Int: One]()
  /// Whether iOS has said which it has from an earlier start of the app, and what waits for that.
  private var known = false
  private var waiting = [() -> Void]()
  private var steps = [Int: [String]]()
  private var metrics = [Int: URLSessionTaskMetrics]()
  private var ended = [Int: () -> Void]()
  private var asked = [(id: Int, trust: SecTrust, done: (URLSession.AuthChallengeDisposition, URLCredential?) -> Void)]()

  private lazy var session = Away.session("net", self)

  /// `told`: those iOS has from an earlier start of the app.
  func start(_ told: @escaping ([AwayMark]) -> Void) {
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        for task in tasks where task.state == .running { found(task) }
        known = true
        let then = waiting
        waiting = []
        then.forEach { $0() }
        told(ones.values.filter { !$0.here && !$0.dropped }.compactMap { Away.mark($0.task) })
      }
    }
  }

  private func found(_ task: URLSessionTask) {
    guard ones[task.taskIdentifier] == nil, let mark = Away.mark(task) else { return }
    ones[task.taskIdentifier] = One(task: task, upload: mark.upload, from: task.earliestBeginDate ?? .distantPast, here: false)
  }

  private var due: [Int: One] { ones.filter { !$1.dropped && $1.from <= Date() } }

  /// Its time has come: sooner than anything asked for now it takes the first one's place.
  func isDue(_ upload: String) -> Bool { due.values.contains { $0.upload == upload } }

  func spread(_ request: URLRequest, _ first: AwayMark, _ begins: Double) {
    // Another name for the same bytes: the first's goes with it.
    let file = "\(first.file).net"
    guard (try? FileManager.default.linkItem(atPath: first.file, toPath: file)) != nil else { return }
    var mark = first
    mark.file = file
    guard let written = try? JSONEncoder().encode(mark) else { return }
    drop([first.upload], "a newer one stands")
    let from = Date(timeIntervalSinceNow: begins + AwayNet.after)
    let task = session.uploadTask(with: request, fromFile: URL(fileURLWithPath: file))
    task.taskDescription = String(decoding: written, as: UTF8.self)
    task.earliestBeginDate = from
    ones[task.taskIdentifier] = One(task: task, upload: first.upload, from: from, here: true)
    task.resume()
  }

  /// At once, or as soon as iOS has said which it has.
  func onceKnown(_ run: @escaping () -> Void) { known ? run() : waiting.append(run) }

  /// `uploads`: none for all. Those there are now, not one that is made while iOS is still asked which it has. `done`: once
  /// iOS has let go of them.
  func drop(_ uploads: [String]?, _ why: String, _ done: @escaping () -> Void = {}) {
    let now = Set(ones.keys)
    onceKnown { [self] in end(ones.filter { id, one in (now.contains(id) || !one.here) && uploads?.contains(one.upload) ?? true }, why, done) }
  }

  private func end(_ those: [Int: One], _ why: String, _ done: @escaping () -> Void = {}) {
    guard !those.isEmpty else { return done() }
    var left = those.count
    for (id, one) in those {
      let before = ended[id]
      ended[id] = {
        before?()
        left -= 1
        if left == 0 { done() }
      }
      steps[id, default: []].append(why)
      ones[id]?.dropped = true
      one.task.cancel()
    }
  }

  /// iOS asks for the first of them: what about all that are due?
  private func decide() {
    let since = Date()
    Away.shared.sent { before, _ in
      DispatchQueue.main.asyncAfter(deadline: .now() + AwayNet.look) { [self] in
        Away.shared.sent { [self] now, firsts in
          let answers = asked, those = due
          // Its line broke after it took over, perhaps in an earlier start of the app: whatever moves now is of another file.
          let alone = those.filter { Away.shared.isSecond($1.upload) || (!$1.here && !firsts.contains($1.upload)) }
          asked = []
          let moves = Away.shared.appSends || Away.shared.answeredAt >= since || now.contains { id, sent in before[id].map { sent > $0 } ?? false }
          // None of them where he was back meanwhile: what he left with since has its own time.
          if answers.contains(where: { those[$0.id] != nil }) {
            NSLog("[vocorum] the second requests, \(Away.shared.ago(Away.shared.leftAt)) after he left: \(!moves ? "\(those.count) take over" : alone.isEmpty ? "dropped, the first still go" : "\(alone.count) go on alone, \(those.count - alone.count) dropped")")
            moves ? end(those.filter { alone[$0.key] == nil }, "the first still goes") : Set(those.values.map(\.upload)).forEach(Away.shared.yields)
          }
          // Only one whose first has just been ended: two would end each other at the hub, in turn.
          for one in answers {
            (moves ? alone : those)[one.id] != nil ? one.done(.useCredential, URLCredential(trust: one.trust)) : one.done(.cancelAuthenticationChallenge, nil)
          }
        }
      }
    }
  }

  // MARK: URLSessionDataDelegate

  func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge, completionHandler done: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else { return done(.performDefaultHandling, nil) }
    let (trust, wrong) = Away.trust(challenge, Away.mark(task))
    guard let trust else {
      steps[task.taskIdentifier, default: []].append("refused: \(wrong)")
      return done(.cancelAuthenticationChallenge, nil)
    }
    steps[task.taskIdentifier, default: []].append("asked \(Away.shared.ago(Away.shared.leftAt))")
    // Asked before iOS has said which it has.
    found(task)
    asked.append((task.taskIdentifier, trust, done))
    if asked.count == 1 { decide() }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
    self.metrics[task.taskIdentifier] = metrics
  }

  /// Nowhere else than to his hub.
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler done: @escaping (URLRequest?) -> Void) { done(nil) }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let id = task.taskIdentifier, status = (task.response as? HTTPURLResponse)?.statusCode ?? 0, away = Away.shared
    if let mark = Away.mark(task) {
      try? FileManager.default.removeItem(atPath: mark.file)
      var of = ["status \(status), \(error.map { "\(($0 as NSError).domain) \(($0 as NSError).code)" } ?? "no error")", "second request"]
      if let nth = mark.nth { of.append(nth) }
      of.append("sent \(task.countOfBytesSent) of \(task.countOfBytesExpectedToSend)")
      if let done = metrics[id]?.transactionMetrics.last?.responseEndDate { of.append("done \(Int(done.timeIntervalSince(away.leftAt))) s") }
      of.append("over \(away.ago(away.leftAt))")
      let one = ones[id]
      away.overSecond(mark.upload, status, task.countOfBytesSent, (of + (steps[id] ?? [])).joined(separator: "; "), alone: one?.here != true && one?.dropped != true)
    }
    (ones[id], steps[id], metrics[id]) = (nil, nil, nil)
    ended.removeValue(forKey: id)?()
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) { Away.shared.urlSessionDidFinishEvents(forBackgroundURLSession: session) }
}
