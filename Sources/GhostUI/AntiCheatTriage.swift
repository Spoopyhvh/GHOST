import SwiftUI
import UniformTypeIdentifiers

struct AntiCheatTriage: Codable {
  struct Finding: Codable {
    let category, library, symbol, address: String
  }
  let schema, importCount, ordinalCount: Int
  let sha256, architecture, format, scope: String
  struct Visibility: Codable {
    struct Sample: Codable {
      let section, address: String
      let sampledBytes: Int
      let bitsPerByte: Double
    }
    let entryPoint, interpretation: String
    let executableFileBytes, executableVirtualBytes: Int
    let entropySamples: [Sample]
  }
  let visibility: Visibility?
  let findings: [Finding]

  func export(to url: URL) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(self).write(to: url, options: .atomic)
  }
}

struct AntiCheatTriageView: View {
  let report: AntiCheatTriage
  let compareReference: () -> Void
  let visit: (String) -> Void
  @FieldState private var exportError: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("Anti-cheat triage").font(.title3.bold())
        Spacer()
        Button("Compare reference…", action: compareReference)
        Button("Export JSON…") {
          let panel = NSSavePanel()
          panel.allowedContentTypes = [.json]
          panel.nameFieldStringValue = "ghost-triage-" + String(report.sha256.prefix(12)) + ".json"
          guard panel.runModal() == .OK, let url = panel.url else { return }
          do { try report.export(to: url); exportError = nil }
          catch { exportError = error.localizedDescription }
        }
      }
      Text(report.scope).font(.callout).foregroundStyle(.secondary)
      Text("SHA-256  " + report.sha256).font(.caption.monospaced()).textSelection(.enabled)
      Text("\(report.findings.count) matches across \(report.importCount) imports · \(report.ordinalCount) ordinal-only")
      if let v = report.visibility {
        DisclosureGroup("On-disk visibility") {
          ScrollView {
            VStack(alignment: .leading, spacing: 5) {
              Text(v.entryPoint)
              Text("\(v.executableFileBytes) of \(v.executableVirtualBytes) executable-section bytes are file-backed.")
              if report.importCount == report.ordinalCount {
                Text("The standard import table exposes no API names.").foregroundStyle(.orange)
              }
              Text(v.interpretation).foregroundStyle(.secondary)
              ForEach(Array(v.entropySamples.enumerated()), id: \.offset) { _, sample in
                Text(String(format: "%@  %@  ·  %.2f bits/byte over %d sampled bytes",
                            sample.section,sample.address,sample.bitsPerByte,sample.sampledBytes))
              }
            }.frame(maxWidth: .infinity, alignment: .leading)
          }.frame(maxHeight: 165).font(.caption)
        }
      }
      if let exportError { Text(exportError).foregroundStyle(.red) }
      if report.findings.isEmpty {
        Text("No named imports matched the triage rules.").foregroundStyle(.secondary)
      } else {
        let groups = Dictionary(grouping: report.findings, by: \.category)
        List {
          ForEach(groups.keys.sorted(), id: \.self) { category in
            SwiftUI.Section(category) {
              ForEach(Array((groups[category] ?? []).enumerated()), id: \.offset) { _, finding in
                Button {
                  visit(finding.address)
                } label: {
                  HStack {
                    Text(finding.library + "!" + finding.symbol)
                    Spacer()
                    Text(finding.address).foregroundStyle(.secondary)
                  }
                }.buttonStyle(.plain).font(.caption.monospaced())
                  .help("Show the import name in the hex view")
              }
            }
          }
        }
      }
      Spacer(minLength: 0)
    }.padding().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}
