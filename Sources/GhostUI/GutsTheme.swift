import SwiftUI

enum GutsTheme {
  static let name = "GUTS"
  static let ink = Color(red: 0.075, green: 0.051, blue: 0.094)
  static let plum = Color(red: 0.17, green: 0.10, blue: 0.23)
  static let sleeve = Color(red: 0.30, green: 0.16, blue: 0.45)
  static let lilac = Color(red: 0.82, green: 0.70, blue: 1)
  static let silver = Color(red: 0.90, green: 0.88, blue: 0.94)
}

struct WorkspaceAppearance: ViewModifier {
  @AppStorage("appearance") private var appearance = GutsTheme.name

  @ObservedObject private var library = ThemeLibrary.shared
  private var themed: Bool { appearance == GutsTheme.name || appearance == "Custom" }

  func body(content: Content) -> some View {
    content
      .background(themed ? GutsTheme.ink : Color.clear)
      .preferredColorScheme(appearance == "System" ? nil : .dark)
      .tint(themed ? library.media.tint : violet)
  }
}

struct GutsMasthead: View {
  var body: some View {
    HStack(spacing: 10) {
      Text("Ghost").font(.custom("MarkerFelt-Wide", size: 25))
        .rotationEffect(.degrees(-4))
      Image(systemName: "sparkle").font(.system(size: 14, weight: .light))
      Spacer()
      HStack(spacing: 5) {
        ForEach(Array("GUTS".enumerated()), id: \.offset) { index, letter in
          Text(String(letter)).font(.system(size: 14, weight: .bold, design: .serif))
            .foregroundStyle(GutsTheme.ink)
            .frame(width: 23, height: 22)
            .background(LinearGradient(colors: [.white, GutsTheme.silver, .gray],
                                       startPoint: .topLeading, endPoint: .bottomTrailing),
                        in: RoundedRectangle(cornerRadius: 7))
            .rotationEffect(.degrees([-8.0, 4, -4, 8][index]))
        }
      }
    }
    .foregroundStyle(GutsTheme.silver)
    .padding(.horizontal, 18).frame(height: 45)
    .background(LinearGradient(colors: [GutsTheme.sleeve, GutsTheme.plum],
                               startPoint: .leading, endPoint: .trailing))
    .accessibilityElement(children: .ignore).accessibilityLabel("Ghost, GUTS appearance")
  }
}

struct VioletDisc: View {
  var moving = false
  var intensity = 0.75
  var body: some View {
    Group {
      if moving && intensity > 0 {
        TimelineView(.animation(minimumInterval: 1 / 24)) { timeline in
          let seconds = 12 / max(0.1, intensity)
          disc.rotationEffect(.degrees(timeline.date.timeIntervalSinceReferenceDate
            .truncatingRemainder(dividingBy: seconds) * 360 / seconds))
        }
      } else { disc.rotationEffect(.degrees(28)) }
    }.aspectRatio(1, contentMode: .fit).accessibilityHidden(true)
  }

  private var disc: some View {
      ZStack {
        Circle().fill(AngularGradient(colors: [GutsTheme.plum, .purple, GutsTheme.silver,
          GutsTheme.lilac, GutsTheme.sleeve, .white, GutsTheme.plum], center: .center))
        Canvas { context, size in
          let edge = min(size.width, size.height)
          for ring in 0..<24 {
            let inset = edge * (0.025 + Double(ring) * 0.013)
            context.stroke(Path(ellipseIn: CGRect(origin: .zero, size: size).insetBy(dx: inset, dy: inset)),
                           with: .color(.black.opacity(0.19)), lineWidth: 0.65)
          }
        }
        Circle().fill(GutsTheme.ink).scaleEffect(0.19)
          .overlay(Circle().stroke(GutsTheme.silver, lineWidth: 1).scaleEffect(0.24))
      }.shadow(color: GutsTheme.lilac.opacity(0.25 * intensity), radius: 9)
  }
}

private struct SleeveGrain: View {
  var body: some View {
    Canvas { context, size in
      var state: UInt64 = 23
      func sample() -> Double {
        state = 2862933555777941757 &* state &+ 3037000493
        return Double(state >> 32) / Double(UInt32.max)
      }
      for _ in 0..<Int(min(9000, size.width * size.height / 48)) {
        let point = CGPoint(x: sample() * size.width, y: sample() * size.height)
        context.fill(Path(CGRect(origin: point, size: CGSize(width: 1, height: 1))),
                     with: .color(.white.opacity(0.08)))
      }
    }.allowsHitTesting(false).accessibilityHidden(true)
  }
}

struct SleeveWelcome: View {
  let options: MediaPreferences, moving: Bool, guts: Bool, pick: () -> Void
  var body: some View {
    ZStack {
      RadialGradient(colors: [GutsTheme.sleeve, GutsTheme.ink], center: .topTrailing,
                     startRadius: 5, endRadius: 750)
      ThemeArtwork(paths: options.backgrounds, options: options, moving: moving)
      if guts { SleeveGrain() }
      VStack(spacing: 15) {
        if guts { VioletDisc().frame(width: 74, height: 74) }
        Text("GHOST").font(.system(size: 39, weight: .black, design: .rounded)).tracking(5)
        Text("Drop an executable to inspect its machine code.").foregroundStyle(.secondary)
        Button("Open binary…", action: pick).buttonStyle(.borderedProminent).controlSize(.large)
      }.padding(30).background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(.white.opacity(0.16)))
    }
  }
}

struct SleeveIntro: View {
  let options: MediaPreferences, moving: Bool, guts: Bool, skip: () -> Void
  @FieldState private var reveal = false
  var body: some View {
    ZStack {
      GutsTheme.ink
      RadialGradient(colors: [GutsTheme.sleeve, .clear], center: .center,
                     startRadius: 8, endRadius: 420)
      ThemeArtwork(paths: options.intro, options: options, moving: moving)
      VStack(spacing: 10) {
        Text("GHOST").font(.system(size: 58, weight: .black, design: .rounded))
          .tracking(reveal ? 6 : 2).shadow(color: .purple, radius: 10 * options.intensity)
        if guts && options.subtitle {
          Text("GUTS Edition").font(.custom("MarkerFelt-Wide", size: 23)).foregroundStyle(GutsTheme.lilac)
        }
      }.opacity(reveal ? 1 : 0)
      VStack { Spacer(); HStack { Spacer(); Button("Skip intro", action: skip).keyboardShortcut(.escape) } }
        .padding(20)
    }.onAppear {
      withAnimation(.easeOut(duration: 0.4)) { reveal = true }
    }
  }
}
