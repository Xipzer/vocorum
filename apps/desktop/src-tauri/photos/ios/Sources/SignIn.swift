import SafariServices
import UIKit

struct SignInArgs: Decodable {
  let id: Int
  let url: String?
}

struct SignInClosed: Encodable {
  let byHim: Bool
}

// An AI maker's sign-in page over the app (sign_in.rs), in Safari's own page: the app stays in front and hears the answer,
// the maker's sign-in is kept there from one computer to the next, and Google's sign-in works, which refuses a web view.
// The app sees nothing of what is on it.
final class SignIn: NSObject, SFSafariViewControllerDelegate {
  static let shared = SignIn()
  private var id = 0
  private var page: SFSafariViewController?
  private var told: ((Bool) -> Void)?
  private var closedByHim = false

  func open(_ url: URL, id: Int, from parent: UIViewController, done: @escaping (Bool) -> Void) {
    end(byHim: false) { self.onceClosed(over: parent) {
      // Something else stands over the app: iOS would show nothing, and say nothing.
      guard parent.presentedViewController == nil else { return done(false) }
      let page = SFSafariViewController(url: url)
      page.delegate = self
      // Over the full screen iOS takes the web view out of the window, and its page would soon stand still: it has to pass
      // the answer on and give the next computer's address within seconds. A sheet he can swipe away without a word to us.
      page.modalPresentationStyle = .overFullScreen
      (self.id, self.page, self.closedByHim) = (id, page, false)
      parent.present(page, animated: true) { done(true) }
    } }
  }

  /// What was over the app may still be closing, the page before too, which he or we have just closed: iOS shows no other
  /// until it is gone.
  private func onceClosed(over parent: UIViewController, _ then: @escaping () -> Void) {
    guard let closing = parent.presentedViewController, closing.isBeingDismissed, let moves = closing.transitionCoordinator else { return then() }
    // It is gone once iOS has done all that ends with the movement.
    let waits = moves.animate(alongsideTransition: nil) { _ in DispatchQueue.main.async(execute: then) }
    if !waits { then() }
  }

  /// `done` once this page is closed: true when he did it.
  func whenClosed(_ id: Int, _ done: @escaping (Bool) -> Void) {
    guard id == self.id, page != nil else { return done(id == self.id && closedByHim) }
    told = done
  }

  func shut(_ id: Int) {
    if id == self.id { end(byHim: false) }
  }

  func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
    if controller === page { end(byHim: true) }
  }

  private func end(byHim: Bool, then: @escaping () -> Void = {}) {
    guard let page = page else { return then() }
    let told = self.told
    (self.page, self.told, closedByHim) = (nil, nil, byHim)
    told?(byHim)
    // iOS closes the one he closed.
    guard !byHim, let over = page.presentingViewController else { return then() }
    over.dismiss(animated: true, completion: then)
  }
}
