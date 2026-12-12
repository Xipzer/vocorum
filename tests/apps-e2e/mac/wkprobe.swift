// A page in the Mac's own web view (the engine the Mac app draws with), offscreen and with no input
// from the person: loads a URL at a given size, then runs steps read as JSON from stdin, each
// `{ "js": "<expression>", "wait": ms, "shot": "<file.png>", "until": "<expression>" }`, and prints
// each step's value as one JSON line. Used by mac-webkit.ts to measure the app's layout in WebKit.
//
//   swiftc -O wkprobe.swift -o wkprobe && wkprobe <url> <width> <height> [--fake-mic] < steps.json
//
// --fake-mic: getUserMedia answers with a silent stream, so a recording state can be drawn without
// a microphone or a permission prompt (a bare web view has no navigator.mediaDevices at all).

import Cocoa
import WebKit

let args = CommandLine.arguments
guard args.count >= 4, let url = URL(string: args[1]), let width = Double(args[2]), let height = Double(args[3]) else {
  FileHandle.standardError.write("usage: wkprobe <url> <width> <height> [--fake-mic] < steps.json\n".data(using: .utf8)!)
  exit(2)
}
struct Step: Decodable { let js: String?; let wait: Double?; let shot: String?; let until: String? }
let steps = try JSONDecoder().decode([Step].self, from: FileHandle.standardInput.readDataToEndOfFile())

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
if args.contains("--fake-mic") {
  let fake = """
  if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: { enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} }, configurable: true });
  navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0; const d = c.createMediaStreamDestination(); o.connect(g).connect(d); o.start(); return d.stream };
  """
  config.userContentController.addUserScript(WKUserScript(source: fake, injectionTime: .atDocumentStart, forMainFrameOnly: true))
}
let window = NSWindow(contentRect: NSRect(x: -6000, y: -6000, width: width, height: height), styleMask: [.borderless], backing: .buffered, defer: false)
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: height), configuration: config)
window.contentView = view
window.orderBack(nil)

func out(_ value: Any?) {
  let line = (try? JSONSerialization.data(withJSONObject: ["v": value ?? NSNull()], options: [.fragmentsAllowed])).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"v\":null}"
  print(line)
  fflush(stdout)
}

func eval(_ js: String, _ done: @escaping (Any?) -> Void) {
  view.callAsyncJavaScript("return await (async () => (\(js)))()", arguments: [:], in: nil, in: .page) { result in
    switch result {
    case .success(let v): done(v)
    case .failure(let e): done(["error": e.localizedDescription])
    }
  }
}

func run(_ i: Int) {
  guard i < steps.count else { exit(0) }
  let step = steps[i]
  let next = { DispatchQueue.main.asyncAfter(deadline: .now() + (step.wait ?? 0) / 1000) { shoot(step, i) } }
  if let until = step.until {
    let deadline = Date().addingTimeInterval(20)
    func poll() {
      eval("Boolean(\(until))") { v in
        if (v as? Bool) == true { next() } else if Date() > deadline { out(["error": "timed out waiting for \(until)"]); exit(1) } else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2, execute: poll) }
      }
    }
    poll()
  } else {
    next()
  }
}

func shoot(_ step: Step, _ i: Int) {
  let then = {
    guard let js = step.js else { return run(i + 1) }
    eval(js) { v in out(v); run(i + 1) }
  }
  guard let file = step.shot else { return then() }
  let c = WKSnapshotConfiguration()
  c.rect = view.bounds
  view.takeSnapshot(with: c) { image, _ in
    if let t = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: t), let png = rep.representation(using: .png, properties: [:]) {
      try? png.write(to: URL(fileURLWithPath: file))
    }
    then()
  }
}

final class Loaded: NSObject, WKNavigationDelegate {
  var started = false
  func webView(_ w: WKWebView, didFinish _: WKNavigation!) {
    if started { return }
    started = true
    run(0)
  }
  func webView(_ w: WKWebView, didFail _: WKNavigation!, withError e: Error) { out(["error": e.localizedDescription]); exit(1) }
  func webView(_ w: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError e: Error) { out(["error": e.localizedDescription]); exit(1) }
}
let loaded = Loaded()
view.navigationDelegate = loaded
view.load(URLRequest(url: url))
DispatchQueue.main.asyncAfter(deadline: .now() + 180) { out(["error": "gave up after 180 s"]); exit(1) }
app.run()
