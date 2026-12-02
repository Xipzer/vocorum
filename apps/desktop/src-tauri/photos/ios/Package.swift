// swift-tools-version:5.7
import PackageDescription

let package = Package(
  name: "vocorum-photos",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v16),
  ],
  products: [
    .library(name: "vocorum-photos", type: .static, targets: ["vocorum-photos"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(name: "vocorum-photos", dependencies: [.byName(name: "Tauri")], path: "Sources")
  ]
)
