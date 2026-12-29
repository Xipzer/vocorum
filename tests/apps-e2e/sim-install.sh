# Sourced into the shell scripts the Simulator tests run on the Mac (tests/apps-e2e and an edition's own
# scripts), so every install of an app in a Simulator goes through one place. The Simulator's microphone is
# the Mac's own: no app put in a Simulator by a test may have it. Each install takes the microphone from the
# app and reads the Simulator's own privacy store back; the run stops unless it says denied (auth_value 0).
# Nothing here opens the microphone or asks for it.
#   sim_app_install <udid> <app path> <bundle id>
#   sim_mic_deny <udid> <bundle id>          (an app that is built in, Safari: no install)
#   heavy <command ...>                      (a Simulator's start, or a build)

sim_mic_deny() {
  local udid=$1 bundle=$2 db v
  [[ $udid =~ ^[0-9A-F-]{36}$ && $bundle =~ ^[A-Za-z0-9.-]+$ ]] || { echo "sim_mic_deny: not a Simulator and a bundle id: '$udid' '$bundle'" >&2; exit 1; }
  xcrun simctl privacy "$udid" revoke microphone "$bundle" || { echo "the microphone could not be taken from $bundle in the Simulator: not run" >&2; exit 1; }
  db=$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/TCC/TCC.db
  v=$(sqlite3 "file:$db?mode=ro" "SELECT auth_value FROM access WHERE service = 'kTCCServiceMicrophone' AND client = '$bundle'" 2>/dev/null || true)
  [ "$v" = 0 ] || { echo "the microphone is not denied to $bundle in the Simulator (its privacy store says '${v:-nothing}'): not run" >&2; exit 1; }
}

sim_app_install() {
  xcrun simctl install "$1" "$2" || { echo "the app could not be installed in the Simulator: not run" >&2; exit 1; }
  sim_mic_deny "$1" "$3"
}

# One at a time on a Mac that has the folder for the lock; at once on any other.
heavy() {
  local lock=$HOME/vocorum-staging.noindex/heavy.lock
  if [ -d "${lock%/*}" ]; then lockf -k "$lock" "$@"; else "$@"; fi
}
