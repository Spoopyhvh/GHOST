import AppKit
import SwiftUI
import UniformTypeIdentifiers

extension LineTrust {
  // Each has at least 4.5:1 contrast on the workspace's light and dark
  // backgrounds. The symbol and the spoken label carry the same information.
  func color(_ scheme: ColorScheme) -> Color {
    let dark = scheme == .dark
    switch self {
    case .modeled: return dark ? Color(red: 0.45, green: 0.88, blue: 0.60) : Color(red: 0.09, green: 0.45, blue: 0.23)
    case .inferred: return dark ? Color(red: 0.50, green: 0.80, blue: 1.0) : Color(red: 0.05, green: 0.36, blue: 0.70)
    case .unverified: return dark ? Color(red: 1.0, green: 0.68, blue: 0.36) : Color(red: 0.68, green: 0.27, blue: 0.02)
    }
  }
}

enum PartialView: String, CaseIterable {
  case bestEffort = "Best effort"
  case readable = "Readable"
  case typed = "Typed"
  case blocks = "Block by block"

  // The lines this view shows, if there are any.
  func lines(_ listing: BestEffortListing?) -> BestEffortListing? {
    guard self == .readable || self == .typed else { return listing }
    guard let short = listing?.short.first, (short.typeHeader != nil) == (self == .typed) else { return nil }
    return short
  }
}

// The banner above a partial function: what it is, how much of it can be
// relied on, what the marks mean, and which view is shown.
struct PartialBanner: View {
  let listing: BestEffortListing?
  var explains = true  // the marks, when lines are shown or on their way
  @Binding var view: PartialView
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 12) { status; Spacer(minLength: 8); actions }
        VStack(alignment: .leading, spacing: 6) { status; actions }
      }
      if view == .typed, listing != nil {
        Text("Types and names are inferred. Choose a line to inspect its sources.")
          .font(.caption).foregroundStyle(.secondary)
      } else if view == .readable, listing != nil {
        Text("Shortened from the Best effort lines. Choose a line to see the lines behind it.")
          .font(.caption).foregroundStyle(.secondary)
      }
      if view != .blocks, explains {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 14) { legend }
          VStack(alignment: .leading, spacing: 2) { legend }
        }.accessibilityElement(children: .combine).accessibilityLabel("Legend. " + LineTrust.allCases
          .map { $0.title + ": " + $0.explanation(typed: view == .typed) + "." }.joined(separator: " "))
      } else if view == .blocks {
        Text("Partial analysis · block-local expressions").font(.caption).foregroundStyle(LineTrust.unverified.color(scheme))
      }
    }.padding(.horizontal, 12).padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.secondary.opacity(0.10))
  }

  private var status: some View {
    HStack(spacing: 12) {
      Text("Partial").font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 2)
        .overlay(Capsule().stroke(LineTrust.unverified.color(scheme), lineWidth: 1))
      if view != .blocks, let listing {
        ForEach(LineTrust.allCases, id: \.self) { trust in
          HStack(spacing: 4) {
            Image(systemName: trust.symbol)
            Text("\(listing.count(trust)) \(trust.rawValue)")
          }.font(.caption.weight(.semibold)).foregroundStyle(trust.color(scheme))
        }
      }
    }.fixedSize().accessibilityElement(children: .ignore).accessibilityLabel(spoken)
      .help("Lines of code with each label. Declarations are not counted.")
  }

  private var spoken: String {
    guard view != .blocks, let listing else { return "Partial function" }
    return "Partial function. " + LineTrust.allCases
      .map { "\(listing.count($0)) \($0.rawValue)" }.joined(separator: ", ") + " lines."
  }

  private var actions: some View {
    HStack(spacing: 8) {
      Picker("Pseudocode view", selection: $view) {
        ForEach(PartialView.allCases, id: \.self) { Text($0.rawValue) }
      }.pickerStyle(.segmented).labelsHidden().fixedSize()
      if view != .blocks {
        Button { copy() } label: { Label("Copy with labels", systemImage: "doc.on.doc") }
          .labelStyle(.iconOnly).help("Copy with labels").disabled(listing == nil)
        Button { export() } label: { Label("Export with labels", systemImage: "square.and.arrow.up") }
          .labelStyle(.iconOnly).help("Export with labels…").disabled(listing == nil)
      }
    }.controlSize(.small)
  }

  @ViewBuilder private var legend: some View {
    ForEach(LineTrust.allCases, id: \.self) { trust in
      HStack(spacing: 4) {
        Image(systemName: trust.symbol).foregroundStyle(trust.color(scheme))
        Text(trust.title + ": " + trust.explanation(typed: view == .typed)).foregroundStyle(.secondary)
      }.font(.caption)
    }
  }

  private func copy() {
    guard let listing else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(listing.labeledText, forType: .string)
  }

  private func export() {
    guard let listing else { return }
    let panel = NSSavePanel()
    let safe = String(listing.name.map { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") ? $0 : "_" }.prefix(80))
    panel.nameFieldStringValue = safe + (view == .typed ? "-typed.c" : view == .readable ? "-readable.c" : "-partial.c")
    panel.allowedContentTypes = [.cSource]
    panel.message = "Every line keeps its label."
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do { try Data(listing.labeledText.utf8).write(to: url, options: .atomic) } catch { NSAlert(error: error).runModal() }
  }
}

struct BestEffortPane: View {
  @ObservedObject var studio: Studio
  @ObservedObject var loader: BestEffortLoader
  let request: BestEffortRequest
  @Binding var view: PartialView
  @FieldState private var chosen: Int?
  @AppStorage("readableDeclarations") private var showsDeclarations = false

  var body: some View {
    Group {
      switch loader.state(for: request.key) {
      case .loading:
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text("Building best-effort output").foregroundStyle(.secondary)
        }.padding(20).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          .accessibilityElement(children: .combine)
      case .notice(let notice): message(notice)
      case .ready(let listing):
        if let shown = view.lines(listing) { code(shown).id(view) } else {
          message(.init(kind: .unavailable, text: listing.shortReason))
        }
      }
    }.task(id: request.key) {
      chosen = nil
      loader.open(request)
    }.onChange(of: view) { chosen = nil }
  }

  private func message(_ notice: BestEffortNotice) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Label(notice.title, systemImage: notice.symbol).font(.headline)
      Text(notice.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      HStack {
        if notice.canRetry { Button("Try again") { loader.open(request, again: true) } }
        if view == .typed || view == .readable, loader.state(for: request.key).listing != nil {
          Button("Show best effort") { view = .bestEffort }
        }
        Button("Show block by block") { view = .blocks }
        Button("Show assembly") { studio.tab = "Assembly" }
      }
    }.padding(20).frame(maxWidth: 560, alignment: .leading)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  // The chosen row, or the first line of code at the active address.
  private func selection(_ listing: BestEffortListing) -> Int? {
    if let chosen, listing.lines.indices.contains(chosen), listing.lines[chosen].address == studio.active { return chosen }
    return listing.lines.firstIndex { $0.counts && $0.ir != "label" && $0.address == studio.active }
  }

  private func code(_ listing: BestEffortListing) -> some View {
    let selected = selection(listing), foldable = listing.foldable
    let rows = showsDeclarations ? Array(listing.lines.indices) : listing.lines.indices.filter { !foldable.contains($0) }
    return VStack(alignment: .leading, spacing: 0) {
      ScrollViewReader { proxy in
        ScrollView([.vertical, .horizontal]) {
          LazyVStack(alignment: .leading, spacing: 1) {
            if let header = listing.typeHeader {
              Text(verbatim: header).font(.system(.body, design: .monospaced)).textSelection(.enabled).padding(.horizontal, 12)
            }
            if !foldable.isEmpty {
              Button { showsDeclarations.toggle() } label: {
                Label("\(foldable.count) declaration\(foldable.count == 1 ? "" : "s")",
                      systemImage: showsDeclarations ? "chevron.down" : "chevron.right")
                  .font(.caption).foregroundStyle(.secondary)
                  .padding(.horizontal, 10).padding(.vertical, 3).contentShape(Rectangle())
              }.buttonStyle(.plain).accessibilityHint(showsDeclarations ? "Hides the declarations" : "Shows the declarations")
            }
            ForEach(rows, id: \.self) { row in
              BestEffortRow(line: listing.lines[row], typed: view == .typed, selected: row == selected) {
                chosen = row
                studio.go(listing.lines[row].address)
              }
              .contextMenu {
                Button("Show assembly") {
                  studio.go(listing.lines[row].address)
                  studio.tab = "Assembly"
                }
              }.id(row)
            }
            if listing.typeHeader != nil { Text("}").font(.system(.body, design: .monospaced)).padding(.horizontal, 12) }
          }.padding(.vertical, 6)
        }.onChange(of: studio.active, initial: true) { _, address in
          guard address != listing.address, let row = selection(listing), row != chosen else { return }
          proxy.scrollTo(row, anchor: .center)
        }
      }
      Divider()
      BestEffortDetail(line: selected.map { listing.lines[$0] }, typed: view == .typed,
                       origins: selected.flatMap { listing.origins.indices.contains($0) ? listing.origins[$0] : nil } ?? [],
                       names: selected.map { listing.names(in: listing.lines[$0]) } ?? [],
                       instruction: studio.instruction) {
        studio.tab = "Assembly"
      }
    }
  }
}

private struct BestEffortRow: View {
  let line: BestEffortLine
  let typed: Bool
  let selected: Bool
  let choose: () -> Void
  @Environment(\.colorScheme) private var scheme

  private var tip: String {
    let text = line.why.map { ". " + $0 } ?? ": " + line.confidence.explanation(typed: typed)
    return line.confidence.title + text
  }
  private var spoken: String { line.confidence.title + ". " + line.text.trimmingCharacters(in: .whitespaces) }
  private var place: String {
    let reason = line.why.map { ". " + $0 } ?? ""
    return "Address " + line.address + reason
  }

  var body: some View {
    Button(action: choose) { label }.buttonStyle(.plain).help(tip)
      .accessibilityLabel(spoken).accessibilityValue(place)
      .accessibilityHint("Shows the instruction and its bytes")
      .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private var label: some View {
    HStack(spacing: 8) {
      Image(systemName: line.confidence.symbol).font(.system(size: 11))
        .foregroundStyle(line.confidence.color(scheme)).frame(width: 15)
      Text(line.address).foregroundStyle(.secondary)
      Text(line.text)
    }.font(.system(size: 12, design: .monospaced))
      .fixedSize(horizontal: true, vertical: false)
      .padding(.horizontal, 10).padding(.vertical, 3)
      .background(selected ? violet.opacity(0.17) : Color.clear)
      .contentShape(Rectangle())
  }
}

// The machine code behind the chosen line, and why the line has its label.
private struct BestEffortDetail: View {
  let line: BestEffortLine?
  let typed: Bool
  let origins: [BestEffortLine]
  let names: [ReadableReply.Name]
  let instruction: Instruction?
  let showAssembly: () -> Void
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      if let line {
        VStack(alignment: .leading, spacing: 5) {
          if let instruction, instruction.address == line.address { code(instruction) } else {
            Text(line.address + "   This instruction is past the limit of the open report.")
              .font(.caption).foregroundStyle(.secondary)
          }
          reason(line)
          ForEach(names, id: \.shown) { name in
            Text("\(name.shown): stack slot, \(name.type) at \(name.original)")
              .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
          }
          if !origins.isEmpty { sources }
        }
        Spacer(minLength: 0)
        Button("Show in Assembly", action: showAssembly).controlSize(.small)
      } else {
        Text("Choose a line to see its instruction and bytes.").font(.caption).foregroundStyle(.secondary)
      }
    }.padding(.horizontal, 12).padding(.vertical, 8)
      .frame(maxWidth: .infinity, minHeight: 50, alignment: .topLeading)
      .background(Color.secondary.opacity(0.10))
  }

  // The best-effort lines that a readable line stands for.
  private var sources: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 2) {
        Text("From").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        ForEach(origins.indices, id: \.self) { n in
          Text(origins[n].address + "   " + origins[n].text.trimmingCharacters(in: .whitespaces))
            .font(.system(size: 11, design: .monospaced)).textSelection(.enabled)
            .accessibilityLabel("From address \(origins[n].address). \(origins[n].text)")
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
    }.frame(height: min(110, 18 + 17 * CGFloat(origins.count)))
  }

  private func code(_ i: Instruction) -> some View {
    let text = i.operands.isEmpty ? i.mnemonic : i.mnemonic + " " + i.operands
    let bytes = spaced(i.bytes)
    return Text(i.address + "   " + bytes + "   " + text)
      .font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
      .accessibilityLabel("Instruction \(text). Bytes \(bytes). Address \(i.address)")
  }

  private func reason(_ line: BestEffortLine) -> some View {
    let meaning = line.confidence.explanation(typed: typed)
    let text = line.why ?? meaning.prefix(1).uppercased() + String(meaning.dropFirst()) + "."
    return HStack(alignment: .firstTextBaseline, spacing: 5) {
      Image(systemName: line.confidence.symbol)
      Text(line.confidence.title).fontWeight(.semibold)
      Text(text).foregroundStyle(Color.primary).fixedSize(horizontal: false, vertical: true)
    }.font(.caption).foregroundStyle(line.confidence.color(scheme))
      .accessibilityElement(children: .combine)
  }

  private func spaced(_ hex: String) -> String {
    stride(from: 0, to: hex.count, by: 2).map { start in
      let from = hex.index(hex.startIndex, offsetBy: start)
      return String(hex[from..<(hex.index(from, offsetBy: 2, limitedBy: hex.endIndex) ?? hex.endIndex)])
    }.joined(separator: " ")
  }
}

// Reads the loader, so that the counts appear with the lines they count.
struct PartialHeader: View {
  @ObservedObject var loader: BestEffortLoader
  let key: BestEffortKey
  @Binding var view: PartialView
  var body: some View {
    let state = loader.state(for: key)
    if case .notice = state {
      PartialBanner(listing: nil, explains: false, view: $view)
    } else {
      PartialBanner(listing: view.lines(state.listing), explains: state.listing == nil || view.lines(state.listing) != nil, view: $view)
    }
  }
}

// A saved project whose functions an older engine found.
struct OutdatedBar: View {
  @ObservedObject var studio: Studio
  @Environment(\.colorScheme) private var scheme
  var body: some View {
    HStack(alignment: .center, spacing: 12) {
      Image(systemName: "clock.arrow.circlepath").foregroundStyle(LineTrust.unverified.color(scheme))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text("An older GHOST engine saved this project").font(.callout.bold())
        Text(studio.reanalysisError ?? "Its functions may start or end elsewhere than in this version. Best-effort output is off until you analyze it again. Annotations and sharing are kept.")
          .font(.caption).fixedSize(horizontal: false, vertical: true)
      }.accessibilityElement(children: .combine)
      Spacer(minLength: 8)
      if studio.busy { ProgressView().controlSize(.small) }
      Button("Analyze again") { studio.reanalyze() }.disabled(studio.busy)
    }.padding(.horizontal, 12).padding(.vertical, 8)
      .background(Color.secondary.opacity(0.10))
  }
}
