// Voice notes on the iPhone and iPad: the app opens the microphone, on a queue of its own. Asked for by the page
// (getUserMedia), iOS opens it on the page's main thread, which then draws nothing for about 0.4 s and up to 0.9 s
// under the finger that holds the button (measured on an iPhone).
//
// One take at a time. The sound goes out in pieces of one MP4 (AAC, as WebKit's own recorder makes), each written
// to the take's file before it is sent. The file stays until the page says it has the whole note (`forget`), so a
// note outlives the page and the app. The microphone opens only at a press, and stays open a moment after a take: the
// next one, very often right behind it, then records from its first word (opening it again takes some 480 ms).
// One that is taken for a while (a call, an alarm) it opens again by itself, for the take that waits (MicPause.swift).
//
// Beside each take's file lies its box: a text of the page's (which hub, account and chat), given back as it is.

import AVFoundation
import CallKit
import UIKit
import UniformTypeIdentifiers

final class Mic: NSObject, AVAssetWriterDelegate, CXCallObserverDelegate {
  // What the page hears of a take: asking, live, level, data and ended (src/mic.rs).
  typealias Say = ([String: Any]) -> Void

  private final class Take {
    let nonce: String, file: FileHandle, writer: AVAssetWriter, input: AVAssetWriterInput
    // Nobody hears it once its page is gone.
    var say: Say?
    var started = false, ending = false, keeps = true, frames: Int64 = 0, seq = 0, bytes = 0
    // How long each step of the opening took (ms), told with `live`; `began`: when the engine ran.
    var took: [String: Int] = [:], began = DispatchTime.now()
    // Set while the microphone is taken for a while and the take waits for it (MicPause.swift). `knows`: its page can hear of that.
    var pause: MicPause?, knows = false
    var loud: Float = 0, heard = 0, done: [(Result<[String: Any], Refusal>) -> Void] = []
    init(nonce: String, say: @escaping Say, file: FileHandle, writer: AVAssetWriter, input: AVAssetWriterInput) {
      self.nonce = nonce; self.say = say; self.file = file; self.writer = writer; self.input = input
    }
  }
  struct Refusal: Error { let why: String, word: String }

  private let queue = DispatchQueue(label: "vocorum.mic", qos: .userInitiated)
  private var engine: AVAudioEngine?
  // Told with how long the next opening took: whether another app played as it began, and when the engine last stopped.
  private var playing = false
  private var closed: DispatchTime?
  // Whether it runs with iOS's voice processing.
  private var filtered = false
  // Whether the page of the take being started knows `rests`.
  private var knows = false
  private var take: Take?
  // The next look at whether a take that waits may go on.
  private var watch: DispatchWorkItem?
  // Whether a hub's page is before the person's eyes, and whether any page holds the microphone. Asked on the main thread.
  private let pages: (String) -> (seen: Bool, holds: Bool)
  private lazy var calls: CXCallObserver = {
    let calls = CXCallObserver()
    calls.setDelegate(self, queue: queue)
    return calls
  }()
  // One that rings counts too.
  private var onCall: Bool { calls.calls.contains { !$0.hasEnded } }
  // Set while the microphone is open after a take: what closes it. Anything else that wants it ends that at once.
  private var resting: DispatchWorkItem?
  private static let rest = 2.5
  // Stopped, with their last pieces still on the way.
  private var ending: [Take] = []
  // The page holds the microphone itself (a voice room, or its own recording after an engine here hung): a second
  // session of the app's would cut it off, and so would ending ours. Known at once, also while `queue` is stuck.
  private let holding = NSLock()
  private var holds = false
  private var paged: Bool { holding.lock(); defer { holding.unlock() }; return holds }
  // The press that waits for the person's answer to iOS's question; let go meanwhile, nothing opens.
  private var asked: (nonce: String, say: Say)?
  // The app is at the back, where no microphone opens.
  private var away = false
  // The screen is being recorded (or shown elsewhere). Known beforehand: the screen answers on the main thread alone.
  private var filmed = false
  // Whatever the microphone gives (a headset, a car) is brought to this before it is written.
  private static let sound = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 1, interleaved: false)!
  private var before: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?

  init(pages: @escaping (String) -> (seen: Bool, holds: Bool)) {
    self.pages = pages
    super.init()
    let all = NotificationCenter.default
    all.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
    all.addObserver(self, selector: #selector(reset), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
    all.addObserver(self, selector: #selector(changed), name: .AVAudioEngineConfigurationChange, object: nil)
    all.addObserver(self, selector: #selector(hidden), name: UIApplication.didEnterBackgroundNotification, object: nil)
    all.addObserver(self, selector: #selector(shown), name: UIApplication.willEnterForegroundNotification, object: nil)
    all.addObserver(self, selector: #selector(active), name: UIApplication.didBecomeActiveNotification, object: nil)
    all.addObserver(self, selector: #selector(screen), name: UIScreen.capturedDidChangeNotification, object: nil)
    DispatchQueue.main.async { self.screen() }
  }

  @objc private func screen() {
    let filmed = UIScreen.main.isCaptured
    queue.async { self.filmed = filmed }
  }

  // MARK: The page's calls. Each answers at once or on the microphone's queue, never on the main thread.

  // A second start ends the first take and keeps it. A name that has a take here already is refused before anything
  // is touched, so whatever carries the name after that is this start's own.
  func start(_ nonce: String, box: String, filtered: Bool = false, rests: Bool = false, say: @escaping Say) {
    queue.async {
      if filtered != self.filtered, self.resting != nil { self.close() }
      let used = [Mic.url(nonce), Mic.box(nonce)].contains { FileManager.default.fileExists(atPath: $0.path) }
      guard !used, self.asked?.nonce != nonce else { return say(["t": "ended", "why": "failed", "words": "That recording exists already."]) }
      self.gone("failed")
      guard !self.away else { return say(["t": "ended", "why": "background"]) }
      self.filtered = filtered
      self.knows = rests
      if AVAudioSession.sharedInstance().recordPermission == .granted { return self.allowed(nonce, box, say) }
      self.asked = (nonce, say)
      // The person reads iOS's question now: the page waits with him, however long.
      if AVAudioSession.sharedInstance().recordPermission == .undetermined { say(["t": "asking"]) }
      AVAudioSession.sharedInstance().requestRecordPermission { yes in
        self.queue.async {
          guard self.asked?.nonce == nonce else { return }
          self.asked = nil
          guard yes else { return say(["t": "ended", "why": "denied"]) }
          self.allowed(nonce, box, say)
        }
      }
    }
  }

  private func allowed(_ nonce: String, _ box: String, _ say: @escaping Say) {
    guard !paged else { return say(["t": "ended", "why": "busy"]) }
    do { try open(nonce, box, say) } catch {
      close()
      take?.writer.cancelWriting()
      take = nil
      drop(nonce)
      let busy = (error as NSError).code == AVAudioSession.ErrorCode.isBusy.rawValue
      say(["t": "ended", "why": (error as? Refusal)?.word ?? (busy ? "busy" : "failed"), "words": (error as? Refusal)?.why ?? error.localizedDescription])
    }
  }

  func stop(_ nonce: String, done: @escaping (Result<[String: Any], Refusal>) -> Void) {
    queue.async {
      if self.asked?.nonce == nonce { self.asked = nil }
      guard let take = self.find(nonce) else { return done(.failure(Refusal(why: "No such recording.", word: "none"))) }
      take.done.append(done)
      self.finish(take, why: nil)
    }
  }

  func cancel(_ nonce: String) {
    queue.async {
      if self.asked?.nonce == nonce { self.asked = nil }
      if let take = self.find(nonce) { self.discard(take) }
      self.drop(nonce)
    }
  }

  // The page has the whole note.
  func have(_ nonce: String) {
    queue.async { if self.find(nonce) == nil { self.drop(nonce) } }
  }

  // Signed out of a hub: every take of it goes, also one being recorded.
  func forget(_ hub: String, done: @escaping () -> Void) {
    queue.async {
      if let asked = self.asked, Mic.hub(asked.nonce) == hub { self.asked = nil }
      for take in self.ending + [self.take].compactMap({ $0 }) where Mic.hub(take.nonce) == hub { self.discard(take) }
      if self.take == nil { self.close() }
      for url in Mic.files() where Mic.hub(url.deletingPathExtension().lastPathComponent) == hub { try? FileManager.default.removeItem(at: url) }
      done()
    }
  }

  func page(holds: Bool) {
    holding.lock(); self.holds = holds; holding.unlock()
    queue.async {
      if !holds { return self.look() }
      if self.take == nil { self.close() } else { self.pauses(.page) }
    }
  }

  // The page loads again or lost its process: nobody is left to end the take. It ends here and stays on the disk, where
  // the next page finds it (`left`).
  func pageGone(_ hub: String) {
    queue.async {
      if let asked = self.asked, Mic.hub(asked.nonce) == hub { self.asked = nil }
      for take in self.ending + [self.take].compactMap({ $0 }) where Mic.hub(take.nonce) == hub { take.say = nil }
      // Another hub's page is still there, with a press that waits or a take that runs.
      guard self.asked == nil, self.take.map({ Mic.hub($0.nonce) == hub }) ?? true else { return }
      self.gone("failed")
      self.close()
    }
  }

  private func find(_ nonce: String) -> Take? { take?.nonce == nonce ? take : ending.first { $0.nonce == nonce } }
  private func drop(_ nonce: String) { for url in [Mic.url(nonce), Mic.box(nonce)] { try? FileManager.default.removeItem(at: url) } }
  private func discard(_ take: Take) {
    if self.take === take { self.take = nil; linger() }
    ending.removeAll { $0 === take }
    if !take.ending { take.writer.cancelWriting() }
    try? take.file.close()
    take.done.forEach { $0(.failure(Refusal(why: "The recording was thrown away.", word: "failed"))) }
    take.done = []
  }

  // Takes the page never confirmed, newest first; empty ones and those older than a week go. A page asks when it is
  // new: a take that still runs is the one before it's, so it ends, and the list waits for its last piece.
  func left(_ hub: String, done: @escaping ([[String: Any]]) -> Void) {
    queue.async {
      if let take = self.take, Mic.hub(take.nonce) == hub { self.finish(take, why: "failed") }
      let last = DispatchGroup()
      for take in self.ending { last.enter(); take.done.append { _ in last.leave() } }
      var said = false
      let list = {
        guard !said else { return }
        said = true
        done(self.kept(hub))
      }
      last.notify(queue: self.queue, execute: list)
      // A writer that never says it is done does not keep the older ones from the page.
      if !self.ending.isEmpty { self.queue.asyncAfter(deadline: .now() + 2, execute: list) }
    }
  }

  private func kept(_ hub: String) -> [[String: Any]] {
    let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
    return Mic.files(Array(keys)).compactMap { url -> (Date, [String: Any])? in
      let nonce = url.deletingPathExtension().lastPathComponent
      guard url.pathExtension == "mp4", Mic.hub(nonce) == hub, self.find(nonce) == nil, let facts = try? url.resourceValues(forKeys: keys), let at = facts.contentModificationDate else { return nil }
      if facts.fileSize == 0 || at.timeIntervalSinceNow < -7 * 24 * 3600 { self.drop(nonce); return nil }
      return (at, ["nonce": Mic.said(nonce), "bytes": facts.fileSize ?? 0, "at": at.timeIntervalSince1970 * 1000, "box": (try? String(contentsOf: Mic.box(nonce), encoding: .utf8)) ?? ""])
    }.sorted { $0.0 > $1.0 }.map { $0.1 }
  }

  // What is in the take's file from a place on, also while it is recorded.
  func read(_ nonce: String, from: Int, done: @escaping (Data?) -> Void) {
    queue.async {
      guard let file = try? FileHandle(forReadingFrom: Mic.url(nonce)) else { return done(nil) }
      defer { try? file.close() }
      do {
        try file.seek(toOffset: UInt64(max(0, from)))
        done(try file.readToEnd() ?? Data())
      } catch { done(nil) }
    }
  }

  // MARK: Files. In the app's own folder, not in a backup, closed to everyone while the device is locked.

  // A further hub's take has the hub's id before its name; his own hub's has the name alone, as always.
  static func name(_ nonce: String, of hub: String) -> String { hub.isEmpty ? nonce : hub + "-" + nonce }
  private static func hub(_ name: String) -> String { name.range(of: "^[0-9a-f]{32}-", options: .regularExpression) == nil ? "" : String(name.prefix(32)) }
  private static func said(_ name: String) -> String { hub(name).isEmpty ? name : String(name.dropFirst(33)) }
  private static func files(_ keys: [URLResourceKey] = []) -> [URL] { (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys)) ?? [] }

  static func known(_ nonce: String) -> Bool { nonce.range(of: "^[A-Za-z0-9-]{8,64}$", options: .regularExpression) != nil && hub(nonce).isEmpty }
  private static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("voice-takes", isDirectory: true)
  private static func url(_ nonce: String) -> URL { folder.appendingPathComponent(nonce + ".mp4") }
  private static func box(_ nonce: String) -> URL { folder.appendingPathComponent(nonce + ".box") }

  private func fresh(_ nonce: String, _ box: String) throws -> FileHandle {
    try FileManager.default.createDirectory(at: Mic.folder, withIntermediateDirectories: true)
    var folder = Mic.folder, facts = URLResourceValues()
    facts.isExcludedFromBackup = true
    try folder.setResourceValues(facts)
    try Data().write(to: Mic.url(nonce), options: [.completeFileProtectionUnlessOpen, .withoutOverwriting])
    try Data(box.utf8).write(to: Mic.box(nonce), options: .completeFileProtectionUnlessOpen)
    return try FileHandle(forWritingTo: Mic.url(nonce))
  }

  // MARK: The microphone. All of it on `queue`.

  private func open(_ nonce: String, _ box: String, _ say: @escaping Say) throws {
    // Still open from the take before: this one has its first word.
    let warm = resting != nil && engine?.isRunning == true
    resting?.cancel()
    resting = nil
    var took: [String: Int] = [:], at = DispatchTime.now()
    let step = { (name: String) in
      let now = DispatchTime.now()
      took[name] = Int((now.uptimeNanoseconds - at.uptimeNanoseconds) / 1_000_000)
      at = now
    }
    // The file takes about 80 ms: cold, it is made while the microphone opens.
    let made = Later { try self.file(nonce, box, say) }
    if !warm {
      made.begin()
      // A microphone that does not open: what was begun is waited for, so nothing writes after its file is dropped.
      do { try cold(step) } catch { (try? made.get())?.writer.cancelWriting(); throw error }
    }
    // Sound that is there before the file waits for this queue: nothing of it is lost.
    let began = at, take = try made.get()
    take.knows = knows
    self.take = take
    // Made after the microphone: the press does not wait for it.
    queue.async { _ = self.calls }
    if warm {
      take.started = true
      say(["t": "live"])
    } else {
      step("file")
      let session = AVAudioSession.sharedInstance()
      took["haptics"] = session.allowHapticsAndSystemSoundsDuringRecording ? 1 : 0
      // The engine starts in 160 ms or in over 500 on the same iPhone, and the steps do not say why: so what it was
      // started on, as numbers. Whether another app played, which kind of device hears and plays, and the seconds since
      // the microphone was last open, at most 999.
      took["playing"] = playing ? 1 : 0
      took["hears"] = Mic.kind(session.currentRoute.inputs)
      took["speaks"] = Mic.kind(session.currentRoute.outputs)
      took["rested"] = closed.map { min(999, Int((began.uptimeNanoseconds - $0.uptimeNanoseconds) / 1_000_000_000)) } ?? 999
      take.took = took
      take.began = began
    }
  }

  // 1: of the device itself, 2: wireless, 3: by a cable, 4: another, 0: none.
  private static func kind(_ ports: [AVAudioSessionPortDescription]) -> Int {
    switch ports.first?.portType {
    case nil: return 0
    case .builtInMic?, .builtInSpeaker?, .builtInReceiver?: return 1
    case .bluetoothHFP?, .bluetoothA2DP?, .bluetoothLE?, .airPlay?, .carAudio?: return 2
    case .headsetMic?, .headphones?, .usbAudio?, .lineIn?, .lineOut?: return 3
    default: return 4
    }
  }

  // On any thread: touches nothing of the microphone's.
  private func file(_ nonce: String, _ box: String, _ say: @escaping Say) throws -> Take {
    let writer = AVAssetWriter(contentType: .mpeg4Movie)
    writer.outputFileTypeProfile = .mpeg4AppleHLS
    writer.preferredOutputSegmentInterval = CMTime(value: 1, timescale: 4)
    writer.initialSegmentStartTime = .zero
    writer.delegate = self
    let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64000])
    input.expectsMediaDataInRealTime = true
    writer.add(input)
    let take = Take(nonce: nonce, say: say, file: try fresh(nonce, box), writer: writer, input: input)
    guard writer.startWriting() else { throw writer.error ?? Refusal(why: "The recording did not start.", word: "failed") }
    writer.startSession(atSourceTime: .zero)
    return take
  }

  // Work that can begin on another thread before its result is wanted.
  private final class Later {
    private let work: () throws -> Take
    private var out: Result<Take, Error>?
    private let done = DispatchGroup()
    init(_ work: @escaping () throws -> Take) { self.work = work }
    func begin() { DispatchQueue.global(qos: .userInitiated).async(group: done) { self.out = Result(catching: self.work) } }
    func get() throws -> Take {
      done.wait()
      if out == nil { out = Result(catching: work) }
      return try out!.get()
    }
  }

  private func cold(_ step: (String) -> Void) throws {
    close()
    try arm(step)
  }

  private func arm(_ step: (String) -> Void = { _ in }) throws {
    let session = AVAudioSession.sharedInstance()
    playing = session.isOtherAudioPlaying
    if before == nil { before = (session.category, session.mode, session.categoryOptions) }
    // As WebKit's own recording: music from another app stops for the take and is told when it is over.
    // Not while the screen is recorded: a session that shares nothing takes the microphone from that recording, and the
    // rest of it has no voice. Shared, music goes on during the take.
    var options: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP, .allowAirPlay, .defaultToSpeaker]
    if filmed { options.insert(.mixWithOthers) }
    try session.setCategory(.playAndRecord, mode: .default, options: options)
    // Off by default: nothing is felt while the microphone is open, not the lock, not the next hold.
    try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
    // A call that only rings, as a banner, leaves the microphone where it is.
    try? session.setPrefersNoInterruptionsFromSystemAlerts(true)
    try session.setActive(true)
    step("session")
    // That can hang for seconds, and the page records by itself after three.
    guard !paged else { throw Refusal(why: "The page has the microphone.", word: "busy") }
    try listen(step)
  }

  // `step` hears when a part of it is done.
  private func listen(_ step: (String) -> Void = { _ in }) throws {
    guard AVAudioSession.sharedInstance().isInputAvailable else { throw Refusal(why: "No microphone answered.", word: "none") }
    let engine = AVAudioEngine()
    self.engine = engine
    // A page's recording goes through iOS's voice processing. It filters the echo of what plays, and nothing plays
    // during a take; with it the start takes 0.6 s. So only where the page asks for it.
    if filtered { try? engine.inputNode.setVoiceProcessingEnabled(true) }
    let format = engine.inputNode.outputFormat(forBus: 0)
    step("node")
    // There can be more channels than one; the voice is the first.
    guard format.sampleRate > 0, format.channelCount > 0, let voice = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false),
      let turn = AVAudioConverter(from: voice, to: Mic.sound)
    else { throw Refusal(why: "No microphone answered.", word: "none") }
    // No format named: one that no longer fits (a headset just then) would end the app, not throw.
    engine.inputNode.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 50), format: nil) { [weak self, weak engine] raw, _ in
      guard raw.format.sampleRate == voice.sampleRate, let sound = Mic.turned(raw, voice, by: turn) else { return }
      self?.queue.async { if let self, let engine, self.engine === engine, let take = self.take { self.heard(sound, take) } }
    }
    engine.prepare()
    step("ready")
    try engine.start()
    step("engine")
  }

  private static func turned(_ raw: AVAudioPCMBuffer, _ voice: AVAudioFormat, by turn: AVAudioConverter) -> AVAudioPCMBuffer? {
    let room = AVAudioFrameCount((Double(raw.frameLength) * sound.sampleRate / voice.sampleRate).rounded(.up)) + 64
    guard let first = raw.floatChannelData?[0], let one = AVAudioPCMBuffer(pcmFormat: voice, frameCapacity: raw.frameLength), let out = AVAudioPCMBuffer(pcmFormat: sound, frameCapacity: room) else { return nil }
    one.frameLength = raw.frameLength
    for i in 0..<Int(raw.frameLength) { one.floatChannelData![0][i] = first[i * raw.stride] }
    var given = false
    let end = turn.convert(to: out, error: nil) { _, status in
      status.pointee = given ? .noDataNow : .haveData
      defer { given = true }
      return given ? nil : one
    }
    return end == .error ? nil : out
  }

  private func heard(_ sound: AVAudioPCMBuffer, _ take: Take) {
    guard self.take === take, sound.frameLength > 0 else { return }
    if !take.started {
      take.started = true
      take.took["first"] = Int((DispatchTime.now().uptimeNanoseconds - take.began.uptimeNanoseconds) / 1_000_000)
      take.say?(["t": "live", "took": take.took])
      // The page took it while this one still opened.
      if paged { pauses(.page) }
    } else if take.pause != nil {
      take.pause = nil
      take.say?(["t": "live"])
    }
    if let samples = sound.floatChannelData?[0] {
      for i in 0..<Int(sound.frameLength) {
        take.loud += samples[i] * samples[i]; take.heard += 1
        guard take.heard == Int(Mic.sound.sampleRate) / 10 else { continue }
        take.say?(["t": "level", "v": (take.loud / Float(take.heard)).squareRoot()])
        take.loud = 0; take.heard = 0
      }
    }
    guard let sample = Mic.sample(sound, at: CMTime(value: take.frames, timescale: CMTimeScale(Mic.sound.sampleRate))) else { return }
    take.frames += Int64(sound.frameLength)
    if take.input.isReadyForMoreMediaData, !take.input.append(sample) { finish(take, why: "failed") }
  }

  // The writer's own thread: kept first, then sent.
  func assetWriter(_ writer: AVAssetWriter, didOutputSegmentData data: Data, segmentType: AVAssetSegmentType) {
    queue.async {
      guard let take = ([self.take].compactMap { $0 } + self.ending).first(where: { $0.writer === writer }) else { return }
      // A full disk: the page still gets every piece, and the file ends whole where it is.
      if take.keeps { do { try take.file.write(contentsOf: data) } catch { take.keeps = false } }
      take.say?(["t": "data", "seq": take.seq, "at": take.bytes, "bytes": data.base64EncodedString()])
      take.bytes += data.count
      take.seq += 1
    }
  }

  // Asked to stop (`why` nil), or the microphone went away: the last pieces go out, then the end.
  private func finish(_ take: Take, why: String?) {
    guard !take.ending else { return }
    take.ending = true
    ending.append(take)
    if self.take === take {
      self.take = nil
      if why == nil { linger() } else { close() }
    }
    let end = {
      self.queue.async {
        guard self.ending.contains(where: { $0 === take }) else { return }
        self.ending.removeAll { $0 === take }
        try? take.file.synchronize()
        try? take.file.close()
        // Ended before the first sound: nothing to keep.
        if take.bytes == 0 { self.drop(take.nonce) }
        if let why { take.say?(["t": "ended", "why": why]) }
        take.done.forEach { $0(.success(["bytes": take.bytes, "pieces": take.seq, "seconds": Double(take.frames) / Mic.sound.sampleRate])) }
      }
    }
    guard take.writer.status == .writing else { return end() }
    take.input.markAsFinished()
    take.writer.finishWriting(completionHandler: end)
  }

  // After a take he ended himself: open for the next one, and what is heard meanwhile goes nowhere.
  private func linger() {
    guard engine?.isRunning == true, !paged, !away else { return close() }
    let end = DispatchWorkItem { [weak self] in self?.close() }
    resting = end
    queue.asyncAfter(deadline: .now() + Mic.rest, execute: end)
  }

  private func close() {
    resting?.cancel()
    resting = nil
    letGo()
    // The session is the whole app's: ended now, it would take the microphone from the page. The next take's end puts
    // it back as it was.
    guard let before, !paged else { return }
    self.before = nil
    let session = AVAudioSession.sharedInstance()
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
    try? session.setCategory(before.0, mode: before.1, options: before.2)
    try? session.setAllowHapticsAndSystemSoundsDuringRecording(false)
    try? session.setPrefersNoInterruptionsFromSystemAlerts(false)
  }

  private func letGo() {
    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      closed = .now()
    }
    engine = nil
  }

  private static func sample(_ sound: AVAudioPCMBuffer, at: CMTime) -> CMSampleBuffer? {
    var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: CMTimeScale(sound.format.sampleRate)), presentationTimeStamp: at, decodeTimeStamp: .invalid)
    var out: CMSampleBuffer?
    guard CMSampleBufferCreate(allocator: nil, dataBuffer: nil, dataReady: false, makeDataReadyCallback: nil, refcon: nil, formatDescription: sound.format.formatDescription, sampleCount: CMItemCount(sound.frameLength), sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &out) == noErr, let out,
      CMSampleBufferSetDataBufferFromAudioBufferList(out, blockBufferAllocator: nil, blockBufferMemoryAllocator: nil, flags: 0, bufferList: sound.audioBufferList) == noErr
    else { return nil }
    return out
  }

  // MARK: Taken away.

  // On `queue`: the press that still waits, and the take that runs.
  private func gone(_ why: String) {
    if let asked {
      self.asked = nil
      asked.say(["t": "ended", "why": why])
    }
    if let take { finish(take, why: why) }
  }
  @objc private func interrupted(_ note: Notification) {
    let began = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue
    queue.async {
      guard began else {
        self.take?.pause?.given(at: Mic.now())
        return self.look()
      }
      if self.pauses(.taken) { return }
      self.gone("call")
      self.close()
    }
  }
  @objc private func reset() {
    queue.async {
      if self.take?.pause != nil, self.pauses(.taken) { return }
      self.gone("failed")
      self.close()
    }
  }
  // Another microphone (a headset put on or gone): the take goes on with it, and ends only when none answers.
  @objc private func changed(_ note: Notification) {
    queue.async {
      guard let old = self.engine, note.object as? AVAudioEngine === old else { return }
      guard let take = self.take, !take.ending else { return self.close() }
      old.inputNode.removeTap(onBus: 0)
      old.stop()
      do { try self.listen() } catch { if !self.pauses(.route) { self.finish(take, why: "route") } }
    }
  }
  @objc private func hidden() {
    queue.async {
      self.away = true
      if self.pauses(.background) { return }
      self.gone("background")
      self.close()
    }
  }
  @objc private func shown() { queue.async { self.away = false } }
  @objc private func active() { queue.async { self.take?.pause?.back(); self.look() } }
  func callObserver(_ calls: CXCallObserver, callChanged call: CXCall) { look() }

  // MARK: Taken for a while. All of it on `queue`.

  // The take keeps its file and its writer and waits; the microphone is closed. False: it does not, and ends.
  @discardableResult private func pauses(_ why: MicPause.Why) -> Bool {
    guard let take, !take.ending, MicPause.fits(why, knows: take.knows, heard: take.started, paused: take.pause != nil, call: onCall) else { return false }
    let now = Mic.now()
    if take.pause == nil {
      take.pause = MicPause(at: now)
      take.say?(["t": "rests"])
    } else { take.pause?.taken(at: now) }
    if why == .route { take.pause?.given(at: now) }
    // Taken by iOS, the session is left as it is: ended by the app, iOS says nothing when it gives it back.
    // And while a page holds the microphone, the session is the page's.
    if why == .taken || why == .page { letGo() } else { shut() }
    look()
    return true
  }

  // Nothing of the app's holds the microphone while a take waits.
  private func shut() {
    letGo()
    if !paged { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
  }

  // Whether it may go on is looked at while the app is in front, and at once as iOS says something of it.
  private func look(in ms: Int = 0) {
    guard let take, take.pause != nil else { return }
    let hub = Mic.hub(take.nonce)
    watch?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      let front = UIApplication.shared.applicationState == .active, (seen, holds) = self.pages(hub)
      // Asked anew each time: a page that is gone does not say that it holds it no more.
      self.holding.lock(); self.holds = holds; self.holding.unlock()
      self.queue.async { if self.take === take { self.goOn(take, front: front && !self.away, seen: seen) } }
    }
    watch = work
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms), execute: work)
  }

  private func goOn(_ take: Take, front: Bool, seen: Bool) {
    guard let step = take.pause?.look(.init(front: front, seen: seen, call: onCall, page: paged), at: Mic.now()) else { return }
    switch step {
    case .waits(let ms):
      if front { look(in: ms) }
    case .closes:
      shut()
      if front { look() }
    case .ends(let why):
      finish(take, why: why)
    case .opens:
      // iOS may have ended the writer while the app was asleep: what was written until then is kept.
      guard take.writer.status == .writing else { return finish(take, why: "failed") }
      do {
        try arm()
        take.pause?.opened(at: Mic.now())
      } catch {
        shut()
        take.pause?.failed(none: (error as? Refusal)?.word == "none", at: Mic.now())
      }
      look()
    }
  }

  // Goes on while the device sleeps.
  private static func now() -> Int { Int(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) / 1_000_000) }
}
