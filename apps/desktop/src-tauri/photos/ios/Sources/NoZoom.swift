// The app's page is never zoomed as a whole: a second guard beside the page's own (touch-action and the
// viewport's maximum-scale=1, user-scalable=no), so a page that drops those cannot be pinched smaller or
// larger (item 71). A picture in the viewer still zooms: that is the page's own touch handling, which
// moves the picture, not the web view.
//
// WebKit sets the scroll view's minimum and maximum zoom from the page's viewport at every layer tree
// commit (WKWebView _updateScrollViewForTransaction), so a value set once is gone at the next commit.
// The guard is held where WebKit writes them: each time either changes, both go back to 1. With
// minimum equal to maximum UIKit has no zoom to make (UIScrollView: the maximum must be above the
// minimum for a pinch to zoom). bouncesZoom is WebKit's once, at the start, and stays off.

import UIKit
import WebKit

final class NoZoom: NSObject {
  private var watching: [NSKeyValueObservation] = []

  init(webview: WKWebView) {
    super.init()
    let scroll = webview.scrollView
    scroll.bouncesZoom = false
    let hold: (UIScrollView) -> Void = { view in
      if view.minimumZoomScale != 1 { view.minimumZoomScale = 1 }
      if view.maximumZoomScale != 1 { view.maximumZoomScale = 1 }
      if view.zoomScale != 1 { view.zoomScale = 1 }
    }
    watching = [
      scroll.observe(\.minimumZoomScale, options: [.initial, .new]) { view, _ in hold(view) },
      scroll.observe(\.maximumZoomScale, options: [.initial, .new]) { view, _ in hold(view) },
    ]
  }
}
