// swift-tools-version: 5.10
import PackageDescription

let package = Package(
  name: "GhostStudio", platforms: [.macOS(.v14)],
  targets: [
    .executableTarget(name: "GhostUI", path: "Sources/GhostUI")
  ])
