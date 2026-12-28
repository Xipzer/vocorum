// When the still picture lies and when it goes (Still.swift). On a Mac, in photos/ios/Sources:
// swiftc Still.swift ../Tests/main.swift -o t && ./t

import Foundation

var failed = 0
func check(_ name: String, _ ok: Bool) {
  print("\(ok ? "ok  " : "FAIL") \(name)")
  if !ok { failed += 1 }
}

var still = Still()
check("none before he leaves, and none to take away", !still.lies && !still.ends() && !still.late(at: 1_000_000))
check("it is laid as he begins to leave", still.leaves(.init(), at: 100) && still.lies)
check("a second word that he leaves lays no second one", !still.leaves(.init(), at: 101) && still.lies)
check("it is taken away once", still.ends() && !still.lies && !still.ends())
let without: [(String, Still.Scene)] = [
  ("on an iPad", Still.Scene(phone: false)), ("under the lock's cover", Still.Scene(covered: true)),
  ("under his photos or a question", Still.Scene(above: true)), ("in a call or a recording", Still.Scene(live: true)),
  ("while VoiceOver reads", Still.Scene(read: true)),
]
for (name, scene) in without { check("none \(name)", !still.leaves(scene, at: 200) && !still.lies) }
check("ten times quickly: laid and gone each time", (0..<10).allSatisfy { still.leaves(.init(), at: 300 + Double($0) / 4) && still.ends() } && !still.lies)
_ = still.leaves(.init(), at: 400)
check("not late before its time, and then it is", !still.late(at: 400 + Still.longest - 0.1) && still.late(at: 400 + Still.longest))
_ = still.ends()
_ = still.leaves(.init(), at: 409)
check("the clock of one before it does not end it", !still.late(at: 400 + Still.longest) && still.late(at: 409 + Still.longest))
exit(failed == 0 ? 0 : 1)
