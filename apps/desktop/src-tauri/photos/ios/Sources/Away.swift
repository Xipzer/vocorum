// A file that is still going up when he leaves the app. iOS lets an app run for about half a minute then; an upload
// handed to iOS itself (a background session) goes on, over a change of network, a cut line and the end of this app.
//
// away.rs decides what is handed over and writes what the hub lacks of it into one file. Here that file becomes one
// request. When he is back, whatever still goes is taken back and the app goes on by itself: two senders of one file
// would only be in each other's way. What an earlier start of the app gave to iOS stays with iOS: nobody else has it.

import UIKit

/// As away.rs writes it.
private struct AwayJob: Codable {
  let upload: String
  let url: String
  /// The hub's name in its certificate, and the authority that signed it: known to this app alone.
  let host: String
  let ca: String
  let file: String
  let headers: [String: String]
}

/// What a request carries with it, for this app started anew: no key in it.
private struct AwayMark: Codable {
  let upload: String
  let host: String
  let ca: String
  let file: String
}

final class Away: NSObject, URLSessionDataDelegate {
  static let shared = Away()
  /// iOS waits for this after it woke the app (application:handleEventsForBackgroundURLSession:, crates/tao).
  private var woken: (() -> Void)?

  /// All of this on the main thread.
  private var isAway = false
  private var ours = Set<Int>()
  private var stopping = [Int: () -> Void]()
  /// The last request of each upload. One before it that ends says nothing to the app any more.
  private var newest = [String: Int]()

  private lazy var session: URLSession = {
    let how = URLSessionConfiguration.background(withIdentifier: "\(Bundle.main.bundleIdentifier ?? "vocorum").away")
    how.sessionSendsLaunchEvents = true
    how.isDiscretionary = false
    how.httpCookieStorage = nil
    how.urlCache = nil
    return URLSession(configuration: how, delegate: self, delegateQueue: .main)
  }()

  /// Before the app runs, also where iOS starts it in the background and no window is ever made.
  func start() {
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(launched), name: UIApplication.didFinishLaunchingNotification, object: nil)
    center.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(back), name: UIApplication.willEnterForegroundNotification, object: nil)
    center.addObserver(self, selector: #selector(wakes), name: Notification.Name("TaoBackgroundSession"), object: nil)
  }

  // With the session its earlier requests are there again, and what became of them is told.
  @objc private func launched() { _ = session }

  @objc private func wakes(_ note: Notification) {
    typealias Done = @convention(block) () -> Void
    guard let done = note.userInfo?["done"] else { return }
    woken = unsafeBitCast(done as AnyObject, to: Done.self)
    _ = session
  }

  @objc private func left() {
    isAway = true
    vocorumAway(true)
  }

  @objc private func back() {
    guard isAway else { return }
    isAway = false
    vocorumAway(false)
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in tasks.filter { ours.contains($0.taskIdentifier) }.forEach { $0.cancel() } }
    }
  }

  fileprivate func stop(_ upload: String, _ done: @escaping () -> Void) {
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
          task.cancel()
        }
      }
    }
  }

  fileprivate func send(_ job: AwayJob) {
    guard isAway, let url = URL(string: job.url), let mark = try? JSONEncoder().encode(AwayMark(upload: job.upload, host: job.host, ca: job.ca, file: job.file)) else { return over(job.upload, job.file) }
    var request = URLRequest(url: url)
    request.httpMethod = "PUT"
    job.headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
    let task = session.uploadTask(with: request, fromFile: URL(fileURLWithPath: job.file))
    task.taskDescription = String(decoding: mark, as: UTF8.self)
    ours.insert(task.taskIdentifier)
    newest[job.upload] = task.taskIdentifier
    // One of an earlier start would only be in its way.
    session.getAllTasks { tasks in
      DispatchQueue.main.async { [self] in
        guard newest[job.upload] == task.taskIdentifier else { return }
        tasks.filter { $0.taskIdentifier != task.taskIdentifier && Away.mark($0)?.upload == job.upload }.forEach { $0.cancel() }
      }
    }
    task.resume()
  }

  private func over(_ upload: String, _ file: String, _ request: Int? = nil) {
    try? FileManager.default.removeItem(atPath: file)
    if let request, let last = newest[upload], last != request { return }
    newest[upload] = nil
    upload.withCString { vocorumAwayOver($0) }
  }

  private static func mark(_ task: URLSessionTask) -> AwayMark? {
    task.taskDescription.flatMap { try? JSONDecoder().decode(AwayMark.self, from: Data($0.utf8)) }
  }

  // MARK: URLSessionDataDelegate

  /// Only a certificate for this hub's name that this hub's own authority signed, as everywhere in the app (hub.rs).
  func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge, completionHandler done: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else { return done(.performDefaultHandling, nil) }
    guard let trust = challenge.protectionSpace.serverTrust, let mark = Away.mark(task), let der = Data(base64Encoded: mark.ca), let ca = SecCertificateCreateWithData(nil, der as CFData) else { return done(.cancelAuthenticationChallenge, nil) }
    SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, mark.host as CFString))
    SecTrustSetAnchorCertificates(trust, [ca] as CFArray)
    SecTrustSetAnchorCertificatesOnly(trust, true)
    SecTrustSetNetworkFetchAllowed(trust, false)
    SecTrustEvaluateWithError(trust, nil) ? done(.useCredential, URLCredential(trust: trust)) : done(.cancelAuthenticationChallenge, nil)
  }

  /// Nowhere else than to his hub.
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler done: @escaping (URLRequest?) -> Void) { done(nil) }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0, why = (error as NSError?).map { "\($0.domain) \($0.code)" } ?? "none"
    if (error as NSError?)?.code != NSURLErrorCancelled { NSLog("[vocorum] away: a file ended with status %d, error %@", status, why) }
    if let mark = Away.mark(task) { over(mark.upload, mark.file, task.taskIdentifier) }
    ours.remove(task.taskIdentifier)
    stopping.removeValue(forKey: task.taskIdentifier)?()
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    // The app may still have a word for the hub: that the file is whole.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [self] in
      woken?()
      woken = nil
    }
  }
}

// Defined by the plugin's Rust side (photos/src/lib.rs), linked into the same app.
@_silgen_name("vocorum_away")
private func vocorumAway(_ away: Bool)
@_silgen_name("vocorum_away_over")
private func vocorumAwayOver(_ upload: UnsafePointer<CChar>)

@_cdecl("vocorum_away_start")
func vocorumAwayStart() { Away.shared.start() }

/// `job`: an AwayJob as JSON. False: it cannot be read, and nothing goes.
@_cdecl("vocorum_away_send")
func vocorumAwaySend(_ job: UnsafePointer<CChar>) -> Bool {
  guard let job = try? JSONDecoder().decode(AwayJob.self, from: Data(String(cString: job).utf8)) else { return false }
  DispatchQueue.main.async { Away.shared.send(job) }
  return true
}

@_cdecl("vocorum_away_stop")
func vocorumAwayStop(_ upload: UnsafePointer<CChar>, _ done: @escaping @convention(c) (UnsafeMutableRawPointer?) -> Void, _ context: UnsafeMutableRawPointer?) {
  let upload = String(cString: upload)
  DispatchQueue.main.async { Away.shared.stop(upload) { done(context) } }
}
