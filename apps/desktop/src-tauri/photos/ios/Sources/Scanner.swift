import AVFoundation
import UIKit

// The camera for pairing and for connecting with somebody: a full-screen view that reads the first QR code it
// sees and closes. The page gets the text, whatever it is, or nothing when he cancels. The camera runs only
// while this view is open.
final class Scanner: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  // What stands over the picture, by the page's word for what he scans; any other word is one from a newer page.
  private static func hint(_ what: String?) -> String {
    switch what {
    case "connect": return "Point the camera at the code of the person you want to connect with"
    default: return "Point the camera at the code on the device that is signed in"
    }
  }

  private let session = AVCaptureSession()
  private var what: String?
  private var done: ((String?) -> Void)?
  private var preview: AVCaptureVideoPreviewLayer?

  static func show(from parent: UIViewController, what: String?, done: @escaping (Result<String?, ScanError>) -> Void) {
    func open() {
      let scanner = Scanner()
      scanner.what = what
      scanner.done = { text in done(.success(text)) }
      scanner.modalPresentationStyle = .fullScreen
      parent.present(scanner, animated: true)
    }
    guard AVCaptureDevice.default(for: .video) != nil else { return done(.failure(.noCamera)) }
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: open()
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .video) { granted in
        DispatchQueue.main.async { granted ? open() : done(.failure(.denied)) }
      }
    default: done(.failure(.denied))
    }
  }

  enum ScanError: Error { case denied, noCamera }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else {
      finish(nil)
      return
    }
    session.addInput(input)
    let output = AVCaptureMetadataOutput()
    guard session.canAddOutput(output) else { finish(nil); return }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = [.qr]
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    view.layer.addSublayer(layer)
    preview = layer

    let hint = UILabel()
    hint.text = Scanner.hint(what)
    hint.textColor = .white
    hint.font = .preferredFont(forTextStyle: .headline)
    hint.numberOfLines = 0
    hint.textAlignment = .center
    hint.translatesAutoresizingMaskIntoConstraints = false
    let cancel = UIButton(type: .system)
    cancel.setTitle("Cancel", for: .normal)
    cancel.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    cancel.tintColor = .white
    cancel.addTarget(self, action: #selector(cancelled), for: .touchUpInside)
    cancel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(hint)
    view.addSubview(cancel)
    NSLayoutConstraint.activate([
      hint.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
      hint.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
      hint.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),
      cancel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      cancel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
    ])
    DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview?.frame = view.bounds
  }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
    guard let code = objects.compactMap({ $0 as? AVMetadataMachineReadableCodeObject }).first?.stringValue, !code.isEmpty else { return }
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    finish(code)
  }

  @objc private func cancelled() { finish(nil) }

  private func finish(_ text: String?) {
    guard let done = done else { return }
    self.done = nil
    DispatchQueue.global(qos: .userInitiated).async { self.session.stopRunning() }
    dismiss(animated: true) { done(text) }
  }
}
