#!/usr/bin/env python3
"""Adds alerts through Apple to the iPhone and iPad project that `cargo tauri ios init` has made.

    alerts/ios/project.py <version> <build number>       from apps/desktop/src-tauri, on a Mac

The app gets the push entitlement and a Keychain group, and carries the extension of this folder, which opens
the words of an alert (Service.swift). Without this step the app is built as before and asks Apple nothing
(photos/ios/Sources/Push.swift).

Building it for a phone needs a developer account with push switched on for the app's identifier. A build for
the Simulator needs nothing.
"""
import json
import plistlib
import re
import subprocess
import sys
from pathlib import Path

APP = "dev.xipz.vocorum"
NAME = "VocorumAlerts"
GROUP = f"$(AppIdentifierPrefix){APP}.alerts"

if len(sys.argv) != 3 or not re.fullmatch(r"\d+\.\d+\.\d+", sys.argv[1]) or not re.fullmatch(r"\d+(\.\d+)*", sys.argv[2]):
    sys.exit(__doc__)
version, build = sys.argv[1:]
root = Path.cwd()
gen = root / "gen/apple"
spec = (gen / "project.yml").read_text()
# Tauri names the target after the crate.
app = re.search(r"^targets:\n  ([\w-]+_iOS):", spec, re.M).group(1)
team = re.search(r"DEVELOPMENT_TEAM: *(\S+)", spec)

# The first group is where the app's own keys go: they stay the app's alone, as without this step.
own = f"$(AppIdentifierPrefix){APP}"
info = {
    "CFBundleDisplayName": "Vocorum", "CFBundleShortVersionString": version, "CFBundleVersion": build,
    "VocorumAlertGroup": GROUP,
    "NSExtension": {"NSExtensionPointIdentifier": "com.apple.usernotifications.service", "NSExtensionPrincipalClass": "$(PRODUCT_MODULE_NAME).Service"},
}
settings = {"PRODUCT_BUNDLE_IDENTIFIER": f"{APP}.alerts", "PRODUCT_NAME": NAME, "TARGETED_DEVICE_FAMILY": "1,2", "SWIFT_VERSION": "5.0", "SKIP_INSTALL": True}
if team:
    settings["DEVELOPMENT_TEAM"] = team.group(1)
(gen / "alerts.json").write_text(json.dumps({
    "include": ["project.yml"],
    "targets": {
        app: {
            "entitlements": {"path": f"{app}/{app}.entitlements", "properties": {"aps-environment": "development", "keychain-access-groups": [own, GROUP]}},
            "dependencies": [{"target": NAME}],
        },
        NAME: {
            "type": "app-extension", "platform": "iOS",
            "sources": [{"path": "../../alerts/ios/Service.swift"}, {"path": "../../photos/ios/Sources/Locked.swift"}, {"path": "../../photos/ios/Sources/Kept.swift"}, {"path": "../../photos/ios/Sources/Number.swift"}],
            "info": {"path": f"{NAME}/Info.plist", "properties": info},
            "entitlements": {"path": f"{NAME}/{NAME}.entitlements", "properties": {"keychain-access-groups": [GROUP]}},
            "settings": {"base": settings},
        },
    },
}, indent=2))
subprocess.run(["xcodegen", "generate", "--quiet", "--spec", "alerts.json"], cwd=gen, check=True)

# The app says it was built with this by naming the group (Kept.swift), and Apple may wake it for the red number (Push.swift).
plist = root / "Info.ios.plist"
words = plistlib.loads(plist.read_bytes())
words["VocorumAlertGroup"] = GROUP
words["UIBackgroundModes"] = sorted({*words.get("UIBackgroundModes", []), "remote-notification"})
plist.write_bytes(plistlib.dumps(words))
print(f"alerts through Apple: {NAME} added to {app}")
