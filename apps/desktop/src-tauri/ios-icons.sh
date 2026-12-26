#!/bin/bash
# The Home Screen icons of an iPhone and iPad build, for every script that builds one. Run in apps/desktop/src-tauri on the Mac.
#
#   ios-icons.sh install      after `tauri ios init`: this commit's icons into the Xcode project (gen/apple)
#   ios-icons.sh check <app>  after the build: the built app carries them
#
# `tauri ios init` gives the project Tauri's own logo. Ours are in icons/ios, written by apps/desktop/scripts/icons.mjs:
# AppIcon.appiconset is the app's own, with its dark and tinted pictures; AppIcon-<id>.appiconset are the choices as pictures;
# AppIcon-<id>.icon are the choices in layers, which iOS lights and tints itself. The build keeps all, so the app can switch by name.
set -euo pipefail
own=icons/ios/AppIcon.appiconset
[ -f "$own/Contents.json" ] || { echo "error: this commit has no iPhone icon ($own); the app would carry Tauri's logo"; exit 1; }
shopt -s nullglob
sets=(icons/ios/AppIcon-*.appiconset) layered=(icons/ios/AppIcon-*.icon)
case "${1:-} $#" in
'install 1')
  for set in "$own" ${sets[@]+"${sets[@]}"}; do
    rm -rf "gen/apple/Assets.xcassets/${set##*/}"; cp -R "$set" gen/apple/Assets.xcassets/
  done
  perl -pi -e 's/^(\s*)ENABLE_BITCODE: false\s*$/$1ENABLE_BITCODE: false\n$1ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS: YES\n/' gen/apple/project.yml
  # A layered icon is a file of the app beside the catalog, not in it.
  for icon in ${layered[@]+"${layered[@]}"}; do
    name=${icon##*/}; rm -rf "gen/apple/$name"; cp -R "$icon" gen/apple/
    NAME=$name perl -0pi -e 's/\n(\s*)- path: Assets\.xcassets\n/\n$1- path: Assets.xcassets\n$1- path: $ENV{NAME}\n$1  type: file\n$1  buildPhase: resources\n/' gen/apple/project.yml
  done
  # With the alert extension the project is made from a file that takes in project.yml (alerts/ios/project.py).
  spec=project.yml; [ ! -f gen/apple/alerts.json ] || spec=alerts.json
  (cd gen/apple && xcodegen generate --quiet --spec "$spec")
  for want in INCLUDE_ALL_APPICON_ASSETS ${layered[@]+"${layered[@]##*/}"}; do
    grep -qF "$want" gen/apple/*.xcodeproj/project.pbxproj || { echo "error: the Xcode project did not take the icons ($want)"; exit 1; }
  done
  echo "== icons: the app's own, ${#sets[@]} choices as pictures, ${#layered[@]} in layers"
  ;;
'check 2')
  held=$(xcrun assetutil --info "$2/Assets.car" | grep -o '"RenditionName" : "AppIcon[^"]*"' | sort -u)
  for name in AppIcon.png AppIcon-dark.png AppIcon-tinted.png ${layered[@]+"${layered[@]##*/}"}; do
    case $name in *.icon) name=${name}stack ;; esac
    grep -qF "\"$name\"" <<<"$held" || { echo "error: the built app does not hold the Vocorum icons (no $name in its catalog)"; exit 1; }
  done
  # What iOS lets the app switch to: the names in its Info.plist, on an iPhone and on an iPad.
  for list in CFBundleIcons CFBundleIcons~ipad; do
    names=$(/usr/libexec/PlistBuddy -c "Print $list:CFBundleAlternateIcons" "$2/Info.plist")
    for choice in ${sets[@]+"${sets[@]}"} ${layered[@]+"${layered[@]}"}; do
      n=${choice##*/}; n=${n%.*}
      grep -qE "^ *$n = " <<<"$names" || { echo "error: the built app lacks the icon choice $n ($list)"; exit 1; }
    done
  done
  echo "== icons: the Vocorum mark, dark and tinted, and every choice"
  ;;
*) echo "usage: ios-icons.sh install | check <app>" >&2; exit 2 ;;
esac
