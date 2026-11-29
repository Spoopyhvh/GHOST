import SwiftUI
import AVFoundation
import ImageIO

enum LocalArt {
  static func movie(_ url: URL) -> Bool {
    ["mp4", "mov", "m4v"].contains(url.pathExtension.lowercased())
  }
  static func asset(_ url: URL) -> AVURLAsset {
    AVURLAsset(url: url, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
  }
  static func readable(_ url: URL) async -> Bool {
    guard url.isFileURL,
          (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return false }
    if movie(url) {
      return (try? await asset(url).loadTracks(withMediaType: .video).isEmpty) == false
    }
    return await Task.detached {
      guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return false }
      return thumbnail(source, 0) != nil
    }.value
  }
  static func thumbnail(_ source: CGImageSource, _ index: Int) -> CGImage? {
    CGImageSourceCreateThumbnailAtIndex(source, index, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 1600,
      kCGImageSourceShouldCacheImmediately: true
    ] as CFDictionary)
  }
}

// Per-window visibility also covers Stage Manager, minimization and covered windows.
final class VisibilityProbe: NSView {
  var update: ((Bool) -> Void)?
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    NotificationCenter.default.removeObserver(self)
    if let window {
      NotificationCenter.default.addObserver(self, selector: #selector(changed),
        name: NSWindow.didChangeOcclusionStateNotification, object: window)
    }
    changed()
  }
  @objc private func changed() {
    let visible = window?.occlusionState.contains(.visible) == true
    DispatchQueue.main.async { [weak self] in self?.update?(visible) }
  }
}
struct ThemeWindowVisibility: NSViewRepresentable {
  @Binding var visible: Bool
  func makeNSView(context: Context) -> VisibilityProbe {
    let view = VisibilityProbe()
    view.update = { visible = $0 }
    return view
  }
  func updateNSView(_ view: VisibilityProbe, context: Context) {}
}

final class MovieSurface: NSView {
  let playerLayer = AVPlayerLayer()
  private var queue: AVQueuePlayer?
  private var looper: AVPlayerLooper?
  private var current: URL?
  private var playing = false
  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.addSublayer(playerLayer)
  }
  required init?(coder: NSCoder) { nil }
  override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    playerLayer.frame = bounds
    CATransaction.commit()
  }
  func configure(_ url: URL, play: Bool, mute: Bool, fill: Bool) {
    if current != url {
      stop()
      let player = AVQueuePlayer()
      player.isMuted = mute
      looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(asset: LocalArt.asset(url)))
      queue = player
      playerLayer.player = player
      current = url
    }
    playerLayer.videoGravity = fill ? .resizeAspectFill : .resizeAspect
    queue?.isMuted = mute
    if playing != play {
      playing = play
      if play { queue?.play() } else { queue?.pause() }
    }
  }
  func stop() {
    queue?.pause()
    looper?.disableLooping()
    looper = nil
    playerLayer.player = nil
    queue?.removeAllItems()
    queue = nil
    current = nil
    playing = false
  }
}
struct LoopingMovie: NSViewRepresentable {
  let url: URL, play: Bool, mute: Bool, fill: Bool
  func makeNSView(context: Context) -> MovieSurface { MovieSurface(frame: .zero) }
  func updateNSView(_ view: MovieSurface, context: Context) {
    view.configure(url, play: play, mute: mute, fill: fill)
  }
  static func dismantleNSView(_ view: MovieSurface, coordinator: ()) { view.stop() }
}

// Decode one bounded frame at a time, outside the main actor.
private actor PictureSource {
  private let source: CGImageSource?
  init(_ url: URL) { source = CGImageSourceCreateWithURL(url as CFURL, nil) }
  func frame(_ index: Int) -> (CGImage, Int, Double)? {
    guard let source, let image = LocalArt.thumbnail(source, index) else { return nil }
    let metadata = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
    let gif = metadata?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
    let delay = gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double ?? gif?[kCGImagePropertyGIFDelayTime] as? Double ?? 0.1
    return (image, gif == nil ? 1 : CGImageSourceGetCount(source), max(0.04, min(delay, 60)))
  }
}

private struct LocalPicture: View {
  let url: URL, play: Bool, fill: Bool, alignment: Alignment
  @FieldState private var image: CGImage?
  var body: some View {
    GeometryReader { geo in
      if let image {
        Image(decorative: image, scale: 1).resizable()
          .aspectRatio(contentMode: fill ? .fill : .fit)
          .frame(width: geo.size.width, height: geo.size.height, alignment: alignment)
          .clipped()
      }
    }.task(id: play) {
      let source = await Task.detached { PictureSource(url) }.value
      var i = 0
      while !Task.isCancelled, let (next, count, delay) = await source.frame(i) {
        guard !Task.isCancelled else { return }
        image = next
        guard play, count > 1 else { return }
        do { try await Task.sleep(for: .seconds(delay)) } catch { return }
        i = (i + 1) % count
      }
    }
  }
}

struct ThemeArtwork: View {
  let paths: [String], options: MediaPreferences, moving: Bool
  var decorativeOverlay = true
  @FieldState private var slide = 0
  private var alignment: Alignment {
    switch options.position {
    case "Top": return .top
    case "Bottom": return .bottom
    case "Left": return .leading
    case "Right": return .trailing
    default: return .center
    }
  }
  var body: some View {
    if !paths.isEmpty {
      let url = URL(fileURLWithPath: paths[slide % paths.count])
      ZStack {
        Group {
          if LocalArt.movie(url) {
            LoopingMovie(url: url, play: moving, mute: options.mute, fill: options.fill)
          } else {
            LocalPicture(url: url, play: moving, fill: options.fill, alignment: alignment).id(url)
          }
        }.blur(radius: decorativeOverlay ? options.blur : 0)
          .opacity(decorativeOverlay ? options.opacity : 1)
        if decorativeOverlay { Color.black.opacity(options.darkness) }
      }.clipped().allowsHitTesting(false).accessibilityHidden(true)
        .task(id: "\(moving)-\(options.interval)-\(paths)") {
          guard moving, paths.count > 1 else { return }
          while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(max(3, options.interval))) } catch { return }
            slide = (slide + 1) % paths.count
          }
        }
    }
  }
}
