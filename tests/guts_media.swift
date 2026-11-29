// Build with the production AppearanceSettings, ThemeMedia and GutsTheme sources.
import SwiftUI
import AVFoundation

typealias FieldState<Value> = SwiftUI.State<Value>
let violet = Color.purple

@main struct MediaCheck {
  @MainActor static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    Task { @MainActor in
      do {
        try await verify()
        print("GUTS media checks passed")
        exit(0)
      } catch { fatalError(String(describing: error)) }
    }
    app.run()
  }

  @MainActor static func verify() async throws {
    let root = URL(fileURLWithPath: CommandLine.arguments[1])
    for name in ["still.png", "motion.gif", "loop.mp4", "loop.mov"] {
      let readable = await LocalArt.readable(root.appendingPathComponent(name))
      precondition(readable, name)
    }
    let missing = await LocalArt.readable(root.appendingPathComponent("missing.mov"))
    precondition(!missing)
    let suite = "studio.ghost.test." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let library = ThemeLibrary(defaults: defaults)
    library.media.sidebar = [root.appendingPathComponent("motion.gif").path]
    library.media.opacity = 0.42
    precondition(ThemeLibrary(defaults: defaults).media == library.media)
    let prefs = library.media
    precondition(prefs.animates(visible: true, reducedMotion: false, analyzing: false))
    precondition(!prefs.animates(visible: false, reducedMotion: false, analyzing: false))
    precondition(!prefs.animates(visible: true, reducedMotion: true, analyzing: false))
    precondition(!prefs.animates(visible: true, reducedMotion: false, analyzing: true))
    library.media.performance = false
    precondition(library.media.animates(visible: true, reducedMotion: false, analyzing: true))
    let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 320, height: 180),
                          styleMask: [.titled, .miniaturizable], backing: .buffered, defer: false)
    let probe = VisibilityProbe()
    var visible = false
    probe.update = { visible = $0 }
    window.contentView = probe
    window.orderFrontRegardless()
    try await Task.sleep(for: .milliseconds(900))
    precondition(visible, "Visible window did not enable decoration")
    window.miniaturize(nil)
    try await Task.sleep(for: .milliseconds(900))
    precondition(!visible, "Minimized window kept decoration enabled")
    window.deminiaturize(nil)
    try await Task.sleep(for: .milliseconds(900))
    precondition(visible, "Restored window did not resume decoration")
    window.orderOut(nil)
    let surface = MovieSurface(frame: CGRect(x: 0, y: 0, width: 320, height: 180))
    for name in ["loop.mp4", "loop.mov"] {
      let url = root.appendingPathComponent(name)
      surface.configure(url, play: true, mute: true, fill: true)
      let player = surface.playerLayer.player!
      precondition(player.isMuted)
      var last = 0.0, loops = 0
      for _ in 0..<90 {
        try await Task.sleep(for: .milliseconds(50))
        let now = player.currentTime().seconds
        if now + 0.4 < last { loops += 1 }
        last = now
        if loops == 2 { break }
      }
      precondition(loops == 2, "Could not observe two loop boundaries in " + name)
      surface.configure(url, play: false, mute: true, fill: false)
      try await Task.sleep(for: .milliseconds(150))
      let paused = player.currentTime().seconds
      try await Task.sleep(for: .milliseconds(250))
      precondition(player.rate == 0 && abs(player.currentTime().seconds - paused) < 0.01)
      surface.stop()
      precondition(surface.playerLayer.player == nil)
    }
    print("MP4/MOV two loops and pause, GIF/PNG acceptance, local-file validation and preference restoration passed")
  }
}
