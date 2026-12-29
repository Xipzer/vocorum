// What is still on its way when he leaves the app. iOS lets an app run for about half a minute then (`hold`); what is not
// at the hub by the end of it goes to iOS itself (a background session), which goes on over a change of network, a cut line
// and the end of this app.
//
// away.rs decides what goes over and writes it into one file. Here that file becomes one request, as he begins to leave and
// the app is still in front: what an app starts from the background iOS sends when it sees fit, whatever `isDiscretionary`
// says, which on mobile data was hours
// (https://developer.apple.com/documentation/foundation/urlsessionconfiguration/isdiscretionary).
//
// Until the hold ends the app sends the same thing itself, and two senders would end each other's requests at the hub. So
// iOS's begins only shortly before that (`begins`: away.rs says why), and stands still at its first step: iOS has to ask the app
// whether the hub's certificate is the right one, before a byte goes. The app then stops, and iOS is told (`go`); only what will
// be up before the app is stopped, or in a call, the app brings to its end, and iOS waits.
//
// A line that breaks under iOS's request iOS may tell the app of only when he is back, minutes later. For that there is a
// second one (AwayNet.swift).
//
// What would take longer than the app runs on, iOS gets a second time, to begin at once (`early`): the app stops as soon as
// iOS asks, and what goes up in that half minute goes up once. While the app runs, away.rs looks whether it moves. It takes
// the place of the other one (`keep`) before that begins, or is ended, and the app goes on.
//
// When he is back, whatever still goes is taken back and the app goes on by itself. What an earlier start of the app gave
// to iOS stays with iOS: nobody else has it.

import UIKit

/// What Rust hears, by its place (photos/src/lib.rs).
private enum News: UInt8 { case leaves, gone, ends, front, back }

/// As away.rs writes it.
struct AwayJob: Codable {
  let name: String
  let method: String
  let url: String
  /// The hub's name in its certificate, and the authority that signed it: known to this app alone.
  let host: String
  let ca: String
  let file: String
  let headers: [String: String]
  /// Not before so many seconds.
  let later: Double?
  /// The same for what is asked as he leaves: from then on the app is not likely to run any more.
  let begins: Double?
  /// Under which the upload began at the hub.
  let key: String?
  /// Which of how many files, for the line about it.
  let nth: String?
  /// To begin at once, beside the one that waits until the app has stopped.
  let early: Bool?
}

/// What a request carries with it, for this app started anew: no key in it.
struct AwayMark: Codable {
  let upload: String
  let host: String
  let ca: String
  var file: String
  /// When it was made, how long after he began to leave, and whether the app was still in front. Not in one of an older app.
  var made: Double?
  var after: Int?
  var front: Bool?
  /// How many seconds iOS was to wait with it.
  var later: Double?
  var key: String?
  var nth: String?
  var early: Bool?
}

/// What Rust hears of an early one, by its place (photos/src/lib.rs); `waits`: of the other one.
private enum EarlyNews: UInt8 { case asks, sent, over, waits }

final class Away: NSObject, URLSessionDataDelegate {
  static let shared = Away()
  /// So long before iOS stops the app it is told to: a request is ended, and the word to iOS gets out.
  private static let last: TimeInterval = 5
  /// iOS waits for this after it woke the app (application:handleEventsForBackgroundURLSession:, crates/tao).
  private var woken = [String: () -> Void]()

  /// All of this on the main thread.
  private var isAway = false
  private(set) var leftAt = Date()
  /// When the app last was in the background.
  private var goneAt = Date.distantPast
  private var held = UIBackgroundTaskIdentifier.invalid
  private var clock: Timer?
  private var ours = Set<Int>()
  /// Those the app still sends itself, and iOS's question about the certificate for each.
  private var standing = Set<Int>()
  private var asked = [Int: [() -> Void]]()
  private var stopping = [Int: () -> Void]()
  /// The last request of each upload. One before it that ends says nothing to the app any more.
  private var newest = [String: Int]()
  /// In its place: the upload is the second request's (AwayNet.swift).
  private static let second = -1
  /// The early ones, until one takes the other's place or is over; and iOS's question for each.
  private var early = [Int: (upload: String, task: URLSessionTask)]()
  private var askedEarly = [Int: [() -> Void]]()
  /// The uploads an early one brought to their end in this start of the app: the other request of each would send its rest again.
  private var brought = Set<String>()
  /// For the line about each (`line`).
  private var steps = [Int: [String]]()
  private var metrics = [Int: URLSessionTaskMetrics]()
  /// When the hub last answered one of them, by iOS's own clock: the app may hear of it much later.
  private(set) var answeredAt = Date.distantPast

  private lazy var session = Away.session("away", self)

  static func session(_ name: String, _ delegate: URLSessionDelegate) -> URLSession {
    let how = URLSessionConfiguration.background(withIdentifier: "\(Bundle.main.bundleIdentifier ?? "vocorum").\(name)")
    how.sessionSendsLaunchEvents = true
    how.isDiscretionary = false
    how.httpCookieStorage = nil
    how.urlCache = nil
    return URLSession(configuration: how, delegate: delegate, delegateQueue: .main)
  }

  /// Before the app runs, also where iOS starts it in the background and no window is ever made.
  func start() {
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(launched), name: UIApplication.didFinishLaunchingNotification, object: nil)
    center.addObserver(self, selector: #selector(leaves), name: UIApplication.willResignActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(gone), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(front), name: UIApplication.willEnterForegroundNotification, object: nil)
    center.addObserver(self, selector: #selector(back), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(wakes), name: Notification.Name("TaoBackgroundSession"), object: nil)
  }

  /// From here on the app hears of it. iOS may have started it from behind, and nothing else says then that he is not here,
  /// nor what iOS still has.
  fileprivate func told() {
    if UIApplication.shared.applicationState == .background { gone() }
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        for task in tasks where task.state == .running && !ours.contains(task.taskIdentifier) {
          guard let mark = Away.mark(task) else { continue }
          earlier(mark)
        }
      }
    }
    AwayNet.shared.start { [self] in $0.forEach(earlier) }
  }

  private func earlier(_ mark: AwayMark) {
    mark.upload.withCString { name in (mark.key ?? "").withCString { vocorumAwayEarlier(name, $0) } }
  }

  // With the session its earlier requests are there again, and what became of them is told.
  @objc private func launched() {
    _ = session
    AwayNet.shared.start { _ in }
  }

  @objc private func wakes(_ note: Notification) {
    typealias Done = @convention(block) () -> Void
    guard let done = note.userInfo?["done"] else { return }
    let before = woken["\(note.object ?? "")"]
    woken["\(note.object ?? "")"] = unsafeBitCast(done as AnyObject, to: Done.self)
    before?()
    // Each of these makes iOS slower with what it is asked for next.
    NSLog("[vocorum] iOS woke the app, \(ago(leftAt)) after he left")
    launched()
    // iOS stopped the app without a word before: it sends nothing any more, and iOS may.
    if held == .invalid, !standing.isEmpty { vocorumAway(News.ends.rawValue) }
  }

  // MARK: he leaves, and is back

  @objc private func leaves() {
    if !isAway { (isAway, leftAt) = (true, Date()) }
    // Before anything else: iOS may stop the app before it has granted one that is asked for late.
    hold()
    // It asks for all it has before this ends (`give_all`). The way over the main thread's queue would come after `gone`.
    vocorumAway(News.leaves.rawValue)
    takeJobs()
  }

  @objc private func gone() {
    if !isAway { (isAway, leftAt) = (true, Date()) }
    goneAt = Date()
    hold()
    vocorumAway(News.gone.rawValue)
    // Asked under Control Centre: only now the app knows how long it has.
    asked.keys.forEach(tellWaits)
  }

  @objc private func front() { vocorumAway(News.front.rawValue) }

  @objc private func back() {
    isAway = false
    // Not what a leaving right after this gives iOS.
    let mine = ours
    vocorumAway(News.back.rawValue)
    rest()
    AwayNet.shared.drop(nil, "he was back")
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        for task in tasks where mine.contains(task.taskIdentifier) {
          step(task, "he was back")
          task.cancel()
        }
      }
    }
  }

  /// iOS lets the app run on until `rest`, or until its time is up.
  fileprivate func hold() {
    if held == .invalid {
      held = UIApplication.shared.beginBackgroundTask(withName: "Vocorum sends") { [self] in
        ends()
        // After what Rust has just asked for (`go`).
        DispatchQueue.main.async { [self] in rest() }
      }
    }
    guard clock == nil else { return }
    clock = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [self] _ in
      // Without an end while the app is in front, or in a call.
      if UIApplication.shared.backgroundTimeRemaining < Away.last { ends() }
    }
  }

  fileprivate func rest() {
    clock?.invalidate()
    clock = nil
    guard held != .invalid else { return }
    UIApplication.shared.endBackgroundTask(held)
    held = .invalid
  }

  private func ends() {
    guard clock != nil else { return }
    clock?.invalidate()
    clock = nil
    vocorumAway(News.ends.rawValue)
  }

  // MARK: the requests

  fileprivate func stop(_ upload: String, _ done: @escaping () -> Void) {
    AwayNet.shared.drop([upload], "the app was done") { [self] in stopFirst(upload, done) }
  }

  private func stopFirst(_ upload: String, _ done: @escaping () -> Void) {
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        // An earlier start of the app may have given it to iOS as well.
        let going = tasks.filter { Away.mark($0)?.upload == upload && $0.state != .completed }
        guard !going.isEmpty else { return done() }
        var left = going.count
        for task in going {
          let before = stopping[task.taskIdentifier]
          stopping[task.taskIdentifier] = {
            before?()
            left -= 1
            if left == 0 { done() }
          }
          step(task, "the app was done")
          task.cancel()
        }
      }
    }
  }

  /// What Rust asks for, from any thread, until the main thread gets to it.
  private static let door = NSLock()
  private static var jobs = [AwayJob]()

  fileprivate static func ask(_ job: AwayJob) {
    door.withLock { jobs.append(job) }
    DispatchQueue.main.async { shared.takeJobs() }
  }

  private func takeJobs() {
    let jobs = Away.door.withLock { defer { Away.jobs = [] }; return Away.jobs }
    jobs.forEach(send)
  }

  private func send(_ job: AwayJob) {
    let isFront = UIApplication.shared.applicationState != .background, now = Date()
    let mark = AwayMark(upload: job.name, host: job.host, ca: job.ca, file: job.file, made: now.timeIntervalSince1970, after: Int(now.timeIntervalSince(leftAt) * 1000), front: isFront, later: job.later, key: job.key, nth: job.nth, early: job.early)
    guard isAway, let url = URL(string: job.url), let written = try? JSONEncoder().encode(mark) else {
      if job.early == true { return overEarly(job.name, job.file, 0, "") }
      return over(job.name, job.file, 0, 0, 0, "")
    }
    var request = URLRequest(url: url)
    request.httpMethod = job.method
    job.headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
    Away.opens(job.file)
    let task = session.uploadTask(with: request, fromFile: URL(fileURLWithPath: job.file))
    task.taskDescription = String(decoding: written, as: UTF8.self)
    let wait = max(job.later ?? 0, job.begins ?? 0)
    if wait > 0 { task.earliestBeginDate = Date(timeIntervalSinceNow: wait) }
    ours.insert(task.taskIdentifier)
    if job.early == true {
      early[task.taskIdentifier] = (job.name, task)
      return task.resume()
    }
    standing.insert(task.taskIdentifier)
    newest[job.name] = task.taskIdentifier
    // One of an earlier start would only be in its way.
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        guard newest[job.name] == task.taskIdentifier else { return }
        for old in tasks where old.taskIdentifier != task.taskIdentifier && early[old.taskIdentifier] == nil && Away.mark(old)?.upload == job.name {
          step(old, "a newer one stands")
          old.cancel()
        }
      }
    }
    task.resume()
    // What is asked from behind iOS puts off anyway, and a second one with it.
    if isFront, let begins = job.begins, begins > 0 { AwayNet.shared.spread(request, mark, begins) }
  }

  /// iOS asks for it, and the app decides (away.rs `waited`).
  private func tellWaits(_ id: Int) {
    guard let upload = newest.first(where: { $0.value == id })?.key else { return }
    // In front there is no end to it.
    let left = min(UIApplication.shared.backgroundTimeRemaining - Away.last, 3600)
    tellEarly(upload, .waits, Int64(max(left, 0) * 1000))
  }

  // MARK: the early ones

  private func tellEarly(_ upload: String, _ news: EarlyNews, _ n: Int64 = 0, _ line: String = "") {
    upload.withCString { name in line.withCString { vocorumAwayEarly(name, news.rawValue, UInt64(clamping: n), $0) } }
  }

  private func overEarly(_ upload: String, _ file: String, _ status: Int, _ line: String) {
    try? FileManager.default.removeItem(atPath: file)
    tellEarly(upload, .over, Int64(status), line)
  }

  /// The app sends nothing of it any more.
  fileprivate func goEarly(_ upload: String) {
    for (id, one) in early where one.upload == upload { askedEarly.removeValue(forKey: id)?.forEach { $0() } }
  }

  fileprivate func stopEarly(_ upload: String) {
    for (id, one) in early where one.upload == upload {
      steps[id, default: []].append("the app goes on")
      one.task.cancel()
    }
  }

  /// It takes the place of the one that waits, which ends before it has begun.
  fileprivate func keepEarly(_ upload: String) {
    guard let (id, _) = early.first(where: { $1.upload == upload }) else { return }
    let first = newest[upload]
    early[id] = nil
    newest[upload] = id
    guard let first else { return }
    standing.remove(first)
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        for task in tasks where task.taskIdentifier == first {
          step(task, "the early one goes")
          task.cancel()
        }
      }
    }
  }

  /// iOS asks for one of an earlier start of the app. That may have been ended before it chose: the early one of the same
  /// upload would be ended at the hub by this one, which begins further back.
  private func unlessEarly(_ task: URLSessionTask, _ upload: String, _ yes: @escaping () -> Void, _ no: @escaping () -> Void) {
    session.getAllTasks { tasks in
      let other = tasks.first { $0.state == .running && $0.taskIdentifier != task.taskIdentifier && Away.mark($0).map { $0.early == true && $0.upload == upload } == true }
      guard let other else { return DispatchQueue.main.async { [self] in brought.contains(upload) ? no() : yes() } }
      let before = other.countOfBytesSent
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in
        if brought.contains(upload) { return no() }
        let goes = other.state == .running && other.countOfBytesSent > before
        // The end of the one that is let go is not the end of the upload: the app would take it from the one that goes.
        if newest[upload] == nil { newest[upload] = goes ? other.taskIdentifier : task.taskIdentifier }
        if goes { return no() }
        yes()
        step(other, "the other one goes")
        other.cancel()
      }
    }
  }

  /// An early one of an earlier start of the app came to nothing. Where the other one still waits the file is that one's: told as
  /// the end of the upload, the app would send it as well.
  private func unlessWaits(_ id: Int, _ mark: AwayMark, _ line: String, _ told: @escaping () -> Void) {
    session.getAllTasks { tasks in
      let waits = tasks.contains { $0.state == .running && $0.taskIdentifier != id && Away.mark($0)?.upload == mark.upload }
      DispatchQueue.main.async {
        guard waits else { return told() }
        try? FileManager.default.removeItem(atPath: mark.file)
        mark.upload.withCString { name in line.withCString { vocorumAwayLine(name, $0) } }
      }
    }
  }

  /// It is at the hub: the other request of it ends, and that end says nothing (`over`).
  private func broughtIt(_ upload: String) {
    brought.insert(upload)
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        for task in tasks where task.state != .completed && Away.mark(task)?.upload == upload {
          step(task, "the early one brought it")
          task.cancel()
        }
      }
    }
  }

  // MARK: for the second requests

  /// By request, how much of it has gone, of those that are not over; and which uploads they are of.
  func sent(_ told: @escaping ([Int: Int64], Set<String>) -> Void) {
    session.getAllTasks { tasks in
      let run = tasks.filter { $0.state == .running }
      let sent = Dictionary(uniqueKeysWithValues: run.map { ($0.taskIdentifier, $0.countOfBytesSent) }), of = Set(run.compactMap { Away.mark($0)?.upload })
      DispatchQueue.main.async { told(sent, of) }
    }
  }

  /// The app itself still sends.
  var appSends: Bool { !standing.isEmpty }

  /// The second request brings it, and no first one is there any more.
  func isSecond(_ upload: String) -> Bool { newest[upload] == Away.second }

  /// The second request brings it from here on.
  func yields(_ upload: String) {
    newest[upload] = Away.second
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        // He was back and left again: the one he left with now is not the one that stood still.
        guard newest[upload] == Away.second else { return }
        for task in tasks where Away.mark(task)?.upload == upload && task.state != .completed {
          step(task, "the second one took over")
          task.cancel()
        }
      }
    }
  }

  /// What became of a second request. Of one that never was more than a net nobody needs to hear. `alone`: it is from an
  /// earlier start of the app, which may have ended the first for it.
  func overSecond(_ upload: String, _ status: Int, _ sent: Int64, _ line: String, alone: Bool) {
    if newest[upload] == Away.second {
      newest[upload] = nil
      return tell(upload, status, sent, 0, line)
    }
    guard alone else { return }
    session.getAllTasks { tasks in
      let first = tasks.contains { Away.mark($0)?.upload == upload && $0.state != .completed }
      DispatchQueue.main.async { [self] in
        if !first, newest[upload] == nil { tell(upload, status, sent, 0, line) }
      }
    }
  }

  private func tell(_ upload: String, _ status: Int, _ sent: Int64, _ waited: Double, _ line: String) {
    upload.withCString { name in line.withCString { vocorumAwayOver(name, UInt16(clamping: status), UInt64(clamping: sent), UInt64(waited), $0) } }
  }

  /// The app sends nothing of it any more. Empty: of anything.
  fileprivate func go(_ which: String) {
    let ids = which.isEmpty ? Array(standing) : newest[which].map { [$0] } ?? []
    for id in ids where standing.remove(id) != nil {
      steps[id, default: []].append("let go \(ago(leftAt))")
      asked.removeValue(forKey: id)?.forEach { $0() }
    }
  }

  /// `line`: for the hub's log, or empty.
  private func over(_ upload: String, _ file: String, _ status: Int, _ sent: Int64, _ waited: Double, _ line: String, _ request: Int? = nil) {
    try? FileManager.default.removeItem(atPath: file)
    if status != 200, brought.contains(upload) { return }
    if let request, let last = newest[upload], last != request { return }
    guard request != nil else { return overNow(upload, status, sent, waited, line, false) }
    // In an app that has just started this may come before iOS has said which second ones it has, and one of them may be all
    // that is left of the file.
    AwayNet.shared.onceKnown { [self] in
      // He may have left again meanwhile, and a newer one stands. Or the early one is through.
      if status != 200, brought.contains(upload) { return }
      if let request, let last = newest[upload], last != request { return }
      overNow(upload, status, sent, waited, line, true)
    }
  }

  private func overNow(_ upload: String, _ status: Int, _ sent: Int64, _ waited: Double, _ line: String, _ made: Bool) {
    // Started from behind, the app has not been told yet that he is away.
    let away = isAway || UIApplication.shared.applicationState == .background
    if made, away, status == 0, AwayNet.shared.isDue(upload) {
      // iOS still has it: the second one goes.
      newest[upload] = Away.second
      upload.withCString { name in line.withCString { vocorumAwayLine(name, $0) } }
      return
    }
    // The app has heard of the first in time: through, or away.rs asks for it anew.
    if made { AwayNet.shared.drop([upload], "the app heard of the first") }
    newest[upload] = nil
    tell(upload, status, sent, waited, line)
  }

  /// Readable while the phone is locked, once it was opened since its start: iOS sends then. A film of the library may have come
  /// with a protection of its own.
  @discardableResult
  static func opens(_ file: String) -> Bool {
    (try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file)) != nil
  }

  static func mark(_ task: URLSessionTask) -> AwayMark? {
    task.taskDescription.flatMap { try? JSONDecoder().decode(AwayMark.self, from: Data($0.utf8)) }
  }

  // MARK: what became of each, in counts and codes

  static func has(_ steps: [String]?, _ word: String) -> Bool { steps?.contains { $0.hasPrefix(word) } == true }

  func ago(_ since: Date) -> String { "\(Int(Date().timeIntervalSince(since))) s" }

  private func step(_ task: URLSessionTask, _ what: String) { steps[task.taskIdentifier, default: []].append(what) }

  /// Seconds are counted from his leaving. None of a pull of Control Centre, which never became anything.
  private func line(_ task: URLSessionTask, _ mark: AwayMark, _ status: Int, _ error: NSError?) -> String {
    let id = task.taskIdentifier
    guard let made = mark.made, let after = mark.after, let front = mark.front else { return "" }
    guard !ours.contains(id) || !front || goneAt.timeIntervalSince1970 >= made || Away.has(steps[id], "refused") else { return "" }
    let left = Date(timeIntervalSince1970: made - Double(after) / 1000)
    let tries = metrics[id]?.transactionMetrics.filter { $0.requestStartDate != nil } ?? []
    let began = tries.first?.requestStartDate.map { "began \(Int($0.timeIntervalSince(left))) s" } ?? "never began"
    // iOS's own reason for ending it, where it gives one.
    let reason = (error?.userInfo[NSURLErrorBackgroundTaskCancelledReasonKey] as? Int).map { " by iOS \($0)" } ?? ""
    let code = error.map { "\($0.domain) \($0.code)\(reason)" } ?? "no error"
    // What matters most first: the hub cuts a long line.
    var of = ["status \(status), \(code)"]
    if let nth = mark.nth { of.append(nth) }
    if mark.early == true { of.append("early") }
    of.append("made \(front ? "in front" : "behind") \(after) ms")
    of.append("sent \(task.countOfBytesSent) of \(task.countOfBytesExpectedToSend)")
    of.append("\(began), \(tries.count) tries\(tries.last?.isCellular == true ? ", mobile" : "")")
    // By iOS's own clock: the app hears of it only as iOS wakes it, or as he is back.
    if let done = metrics[id]?.transactionMetrics.last?.responseEndDate { of.append("done \(Int(done.timeIntervalSince(left))) s") }
    of.append("over \(ago(left))")
    of += steps[id] ?? (ours.contains(id) ? [] : ["app new"])
    return of.joined(separator: "; ")
  }

  // MARK: URLSessionDataDelegate

  /// Only a certificate for this hub's name that this hub's own authority signed, as everywhere in the app (hub.rs).
  func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge, completionHandler done: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else { return done(.performDefaultHandling, nil) }
    // Ended for any reason it is the same -999. So each says its own word: this one "refused", the app's own "he was back",
    // "the app was done" or "a newer one stands", and what has none of them, nor "asked", iOS ended before it asked.
    if !Away.has(steps[task.taskIdentifier], "asked") { step(task, "asked \(ago(leftAt))") }
    let no = { [self] (why: String) in
      step(task, "refused: \(why)")
      done(.cancelAuthenticationChallenge, nil)
    }
    let (trust, wrong) = Away.trust(challenge, Away.mark(task))
    guard let trust else { return no(wrong) }
    let yes = { done(.useCredential, URLCredential(trust: trust)) }
    if let one = early[task.taskIdentifier] {
      askedEarly[task.taskIdentifier, default: []].append(yes)
      return tellEarly(one.upload, .asks)
    }
    // It is ended already, but iOS may have stopped the app before that got out.
    if let upload = Away.mark(task)?.upload {
      if brought.contains(upload) { return no("the early one brought it") }
      if let last = newest[upload], last != task.taskIdentifier { return no("another one brings it") }
    }
    if !ours.contains(task.taskIdentifier), let mark = Away.mark(task), mark.early != true { return unlessEarly(task, mark.upload, yes) { no("the early one goes") } }
    guard standing.contains(task.taskIdentifier) else { return yes() }
    asked[task.taskIdentifier, default: []].append(yes)
    tellWaits(task.taskIdentifier)
  }

  /// None, and why.
  static func trust(_ challenge: URLAuthenticationChallenge, _ mark: AwayMark?) -> (SecTrust?, String) {
    guard let trust = challenge.protectionSpace.serverTrust, let mark, let der = Data(base64Encoded: mark.ca), let ca = SecCertificateCreateWithData(nil, der as CFData) else { return (nil, "nothing to go by") }
    SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, mark.host as CFString))
    SecTrustSetAnchorCertificates(trust, [ca] as CFArray)
    SecTrustSetAnchorCertificatesOnly(trust, true)
    SecTrustSetNetworkFetchAllowed(trust, false)
    var error: CFError?
    return SecTrustEvaluateWithError(trust, &error) ? (trust, "") : (nil, "certificate \(error.map { CFErrorGetCode($0) } ?? 0)")
  }

  /// Over a line that is there already iOS does not ask: the app stops here.
  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    if let one = early[task.taskIdentifier] { return tellEarly(one.upload, .sent, totalBytesSent) }
    guard standing.remove(task.taskIdentifier) != nil, let mark = Away.mark(task) else { return }
    asked[task.taskIdentifier] = nil
    step(task, "unasked \(ago(leftAt))")
    mark.upload.withCString { vocorumAwayBegan($0) }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
    self.metrics[task.taskIdentifier] = metrics
  }

  /// Nowhere else than to his hub.
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler done: @escaping (URLRequest?) -> Void) { done(nil) }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let id = task.taskIdentifier, status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
    if status != 0, let done = metrics[id]?.transactionMetrics.last?.responseEndDate { answeredAt = max(answeredAt, done) }
    if status == 200, let mark = Away.mark(task), mark.early == true { broughtIt(mark.upload) }
    if let one = early.removeValue(forKey: id), let mark = Away.mark(task) {
      overEarly(one.upload, mark.file, status, line(task, mark, status, error as NSError?))
      // The end of the one that waits is told nobody: this is the end of both.
      if status == 200 { overNow(one.upload, status, task.countOfBytesSent, 0, "", true) }
    } else if let mark = Away.mark(task) {
      let said = line(task, mark, status, error as NSError?), sent = task.countOfBytesSent
      let told = { [self] in over(mark.upload, mark.file, status, sent, mark.later ?? 0, said, id) }
      mark.early == true && status != 200 && newest[mark.upload] != id ? unlessWaits(id, mark, said, told) : told()
    }
    ours.remove(id)
    standing.remove(id)
    (asked[id], askedEarly[id], steps[id], metrics[id]) = (nil, nil, nil, nil)
    stopping.removeValue(forKey: id)?()
  }

  /// Of the second requests' session too.
  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    let which = session.configuration.identifier ?? ""
    // The app may still have a word for the hub: that the file is whole.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [self] in
      guard let done = woken.removeValue(forKey: which) else { return }
      // It sleeps again: nothing it began meanwhile stays open. Not in a call, which goes on.
      if UIApplication.shared.applicationState == .background, held == .invalid, UIApplication.shared.backgroundTimeRemaining < 60 { vocorumAway(News.ends.rawValue) }
      done()
    }
  }
}

// Defined by the plugin's Rust side (photos/src/lib.rs), linked into the same app.
@_silgen_name("vocorum_away")
private func vocorumAway(_ news: UInt8)
@_silgen_name("vocorum_away_earlier")
private func vocorumAwayEarlier(_ which: UnsafePointer<CChar>, _ key: UnsafePointer<CChar>)
@_silgen_name("vocorum_away_began")
private func vocorumAwayBegan(_ which: UnsafePointer<CChar>)
@_silgen_name("vocorum_away_over")
private func vocorumAwayOver(_ which: UnsafePointer<CChar>, _ status: UInt16, _ sent: UInt64, _ waited: UInt64, _ line: UnsafePointer<CChar>)

@_silgen_name("vocorum_away_early")
private func vocorumAwayEarly(_ which: UnsafePointer<CChar>, _ news: UInt8, _ n: UInt64, _ line: UnsafePointer<CChar>)
@_silgen_name("vocorum_away_line")
private func vocorumAwayLine(_ which: UnsafePointer<CChar>, _ line: UnsafePointer<CChar>)

@_cdecl("vocorum_away_start")
func vocorumAwayStart() { Away.shared.start() }

@_cdecl("vocorum_away_told")
func vocorumAwayTold() { DispatchQueue.main.async { Away.shared.told() } }

/// `job`: an AwayJob as JSON. False: it cannot be read, and nothing goes.
@_cdecl("vocorum_away_send")
func vocorumAwaySend(_ job: UnsafePointer<CChar>) -> Bool {
  guard let job = try? JSONDecoder().decode(AwayJob.self, from: Data(String(cString: job).utf8)) else { return false }
  Away.ask(job)
  return true
}

@_cdecl("vocorum_away_go")
func vocorumAwayGo(_ which: UnsafePointer<CChar>) {
  let which = String(cString: which)
  DispatchQueue.main.async { Away.shared.go(which) }
}

/// `how`: 0 the app has stopped, and it may begin; 1 it takes the place of the one that waits; 2 it ends.
@_cdecl("vocorum_away_early_do")
func vocorumAwayEarlyDo(_ which: UnsafePointer<CChar>, _ how: UInt8) {
  let which = String(cString: which)
  DispatchQueue.main.async {
    switch how {
    case 0: Away.shared.goEarly(which)
    case 1: Away.shared.keepEarly(which)
    default: Away.shared.stopEarly(which)
    }
  }
}

@_cdecl("vocorum_away_hold")
func vocorumAwayHold() { DispatchQueue.main.async { Away.shared.hold() } }

@_cdecl("vocorum_away_rest")
func vocorumAwayRest() { DispatchQueue.main.async { Away.shared.rest() } }

@_cdecl("vocorum_away_stop")
func vocorumAwayStop(_ which: UnsafePointer<CChar>, _ done: @escaping @convention(c) (UnsafeMutableRawPointer?) -> Void, _ context: UnsafeMutableRawPointer?) {
  let which = String(cString: which)
  DispatchQueue.main.async { Away.shared.stop(which) { done(context) } }
}
