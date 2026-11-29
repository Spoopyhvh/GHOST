import SwiftUI
import UniformTypeIdentifiers
import AVFoundation
import ImageIO

struct MediaPreferences: Codable, Equatable {
  var backgrounds = [String]()
  var sidebar = [String]()
  var intro = [String]()
  var loading = [String]()
  var opacity = 0.6
  var blur = 0.0
  var darkness = 0.35
  var intensity = 0.75
  var interval = 12.0
  var position = "Center"
  var fill = true
  var play = true
  var mute = true
  var showIntro = true
  var subtitle = true
  var panelWallpaper = false
  var performance = true
  var accent = [0.82, 0.70, 1.0]
  func animates(visible: Bool, reducedMotion: Bool, analyzing: Bool) -> Bool {
    visible && !reducedMotion && play && intensity > 0 && !(performance && analyzing)
  }
  var tint: Color {
    guard accent.count == 3 else { return GutsTheme.lilac }
    return Color(red: accent[0], green: accent[1], blue: accent[2])
  }
}

final class ThemeLibrary: ObservableObject {
  static let shared = ThemeLibrary()
  private let defaults: UserDefaults
  @Published var media: MediaPreferences {
    didSet {
      if let data = try? JSONEncoder().encode(media) {
        defaults.set(String(decoding: data, as: UTF8.self), forKey: "themeMediaV1")
      }
    }
  }
  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    media = defaults.string(forKey: "themeMediaV1").flatMap {
      try? JSONDecoder().decode(MediaPreferences.self, from: Data($0.utf8))
    } ?? MediaPreferences()
  }
}

struct AppearanceSettings: View {
  @AppStorage("appearance") private var appearance = GutsTheme.name
  @ObservedObject private var library = ThemeLibrary.shared
  @FieldState private var message = ""
  var body: some View {
    Form {
      SwiftUI.Section("Workspace") {
        Picker("Theme", selection: $appearance) {
          Text("Original Ghost").tag("Graphite")
          Text("System").tag("System")
          Text("GUTS Edition").tag(GutsTheme.name)
          Text("Custom").tag("Custom")
        }
        ColorPicker("Accent color", selection: Binding(get: { library.media.tint }, set: { color in
          if let rgb = NSColor(color).usingColorSpace(.sRGB) {
            library.media.accent = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent]
          }
        }), supportsOpacity: false)
      }
      SwiftUI.Section("Local artwork") {
        selector("Welcome wallpaper", \.backgrounds, multiple: true)
        selector("Sidebar artwork", \.sidebar, multiple: true)
        selector("Startup video or image", \.intro)
        selector("Loading artwork", \.loading, imagesOnly: true)
        if !message.isEmpty { Text(message).font(.caption).foregroundStyle(.secondary) }
        Toggle("Use welcome wallpaper behind the navigator", isOn: $library.media.panelWallpaper)
        Picker("Crop", selection: $library.media.fill) {
          Text("Fill").tag(true)
          Text("Fit").tag(false)
        }
        Picker("Position", selection: $library.media.position) {
          ForEach(["Center", "Top", "Bottom", "Left", "Right"], id: \.self) { Text($0) }
        }
        Stepper("Rotate pictures every \(Int(library.media.interval)) seconds",
                value: $library.media.interval, in: 3...60)
        Slider(value: $library.media.opacity, in: 0...1) { Text("Media opacity") }
        Slider(value: $library.media.blur, in: 0...20) { Text("Background blur") }
        Slider(value: $library.media.darkness, in: 0...0.9) { Text("Dark overlay") }
      }
      SwiftUI.Section("Playback") {
        Toggle("Play decorative media", isOn: $library.media.play)
        Toggle("Mute video", isOn: $library.media.mute)
        Toggle("Show startup animation", isOn: $library.media.showIntro)
        Toggle("Show GUTS Edition subtitle", isOn: $library.media.subtitle)
        Slider(value: $library.media.intensity, in: 0...1) { Text("Animation intensity") }
        Toggle("Performance Mode", isOn: $library.media.performance)
        Text("Motion pauses while the window is hidden and follows macOS Reduce Motion. Performance Mode also pauses motion during analysis.").font(.caption)
      }
      Button("Reset theme") {
        library.media = MediaPreferences()
        appearance = "Graphite"
        message = ""
      }
    }.formStyle(.grouped).frame(width: 570, height: 590)
  }

  private func selector(_ title: String, _ key: WritableKeyPath<MediaPreferences, [String]>,
                        multiple: Bool = false, imagesOnly: Bool = false) -> some View {
    LabeledContent(title) {
      let paths = library.media[keyPath: key]
      if let first = paths.first {
        Text(URL(fileURLWithPath: first).lastPathComponent + (paths.count > 1 ? " +\(paths.count - 1)" : ""))
          .lineLimit(1).truncationMode(.middle)
        Button("Clear") { library.media[keyPath: key] = [] }
      }
      Button("Choose…") {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = multiple
        panel.allowedContentTypes = [.png, .jpeg, .gif, .heic, .tiff] +
          (imagesOnly ? [] : [.mpeg4Movie, .quickTimeMovie])
        panel.begin { response in
          guard response == .OK else { return }
          let urls = panel.urls
          Task {
            for url in urls {
              guard await LocalArt.readable(url) else {
                message = "Could not read " + url.lastPathComponent
                return
              }
            }
            library.media[keyPath: key] = urls.map(\.path)
            message = ""
          }
        }
      }.accessibilityLabel("Choose " + title.lowercased())
    }
  }
}
