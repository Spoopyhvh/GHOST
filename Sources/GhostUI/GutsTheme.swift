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

  func body(content: Content) -> some View {
    content
      .background(appearance == GutsTheme.name ? GutsTheme.ink : Color.clear)
      .preferredColorScheme(appearance == "System" ? nil : .dark)
      .tint(appearance == GutsTheme.name ? GutsTheme.lilac : violet)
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
