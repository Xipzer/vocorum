// Where in the app iOS found it (Stacks.swift). On a Mac, in photos/ios/Sources:
// swiftc Stacks.swift ../Tests/stacks/main.swift -o t && ./t

import Foundation

var failed = 0
func check(_ name: String, _ ok: Bool) {
  print("\(ok ? "ok  " : "FAIL") \(name)")
  if !ok { failed += 1 }
}

func frame(_ whose: String, _ place: Int, _ times: Int, _ below: [[String: Any]] = []) -> [String: Any] {
  ["binaryName": whose, "offsetIntoBinaryTextSegment": place, "sampleCount": times, "subFrames": below]
}
func tree(_ stacks: [[String: Any]]) -> Data { try! JSONSerialization.data(withJSONObject: ["callStacks": stacks]) }

// An end by a fault: one way, on the thread that iOS names.
let fault = tree([
  ["threadAttributed": false, "callStackRootFrames": [frame("app", 1, 1)]],
  ["threadAttributed": true, "callStackRootFrames": [frame("libsystem", 9, 1, [frame("app", 2, 1, [frame("app", 3, 1)])])]],
])
let ended = Stacks.way(fault, own: "app")
check("a fault: the thread that ended it, first the last call", ended.places == [2, 3] && ended.through == ["libsystem", "app"])

// Looked at many times: the way taken most, at each turn.
let still = tree([["threadAttributed": true, "callStackRootFrames": [
  frame("app", 1, 2), frame("UIKitCore", 5, 9, [frame("app", 7, 3), frame("WebKit", 6, 6, [frame("app", 8, 6)])]),
]]])
let stood = Stacks.way(still, own: "app", inner: true)
check("the way taken most", stood.places == [8] && stood.through == ["UIKitCore", "WebKit", "app"])

// Such a tree begins with the app's own start, and where it stood comes last.
var start = frame("WebKit", 99, 5, [frame("app", 98, 5)])
for place in (0..<30).reversed() { start = frame(place % 3 == 0 ? "UIKitCore" : "app", place, 5, [start]) }
let end = Stacks.way(tree([["callStackRootFrames": [start]]]), own: "app", inner: true)
check("of a long way its inner end", end.places.count == 14 && end.places.last == 98 && end.through.count == 10 && end.through.suffix(2) == ["WebKit", "app"])

let wrapped = try! JSONSerialization.data(withJSONObject: ["callStackTree": ["callStacks": [["callStackRootFrames": [frame("app", 6, 1)]]]]])
check("in one more layer", Stacks.way(wrapped, own: "app").places == [6])

let even = Stacks.way(tree([["threadAttributed": true, "callStackRootFrames": [frame("app", 4, 1), frame("app", 5, 1)]]]), own: "app")
check("of two alike the first", even.places == [4])

var deep = frame("app", 40, 1)
for place in (0..<40).reversed() { deep = frame(place % 2 == 0 ? "app" : "UIKitCore", place, 1, [deep]) }
let long = Stacks.way(tree([["threadAttributed": true, "callStackRootFrames": [deep]]]), own: "app")
check("no longer than a line holds", long.places.count == 14 && long.through.count == 10)
check("nothing out of nothing", Stacks.way(Data(), own: "app").places.isEmpty && Stacks.way(tree([]), own: nil).through.isEmpty)
exit(failed == 0 ? 0 : 1)
