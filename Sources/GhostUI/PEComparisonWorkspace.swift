import SwiftUI
import UniformTypeIdentifiers

extension PEComparisonInput {
  init(_ report: Report) throws {
    guard let triage = report.antiCheatTriage else { throw PEBuildComparison.Problem.incompatible }
    self.init(artifact: triage.sha256, architecture: triage.architecture, format: triage.format,
              functions: report.functions.map { PEFunctionFingerprint(address: $0.address, name: $0.name, sha256: $0.sha256) },
              imports: Set(report.symbols.filter { $0.kind == "import" }.map { Self.importKey($0.name) }),
              instructionLimitReached: report.info.instructionLimitReached,
              instructionBudget: report.info.instructionBudget,
              fileBytes: triage.visibility?.executableFileBytes, virtualBytes: triage.visibility?.executableVirtualBytes)
  }
}

struct PEComparisonWorkspace: View {
  let snapshot: Report
  let triage: AntiCheatTriage
  let visit: (String, Bool) -> Void
  @FieldState private var referenceURL: URL?

  var body: some View {
    AntiCheatTriageView(report: triage, compareReference: {
      let panel = NSOpenPanel()
      panel.title = "Choose the reference Windows binary"
      panel.allowsMultipleSelection = false
      panel.canChooseDirectories = false
      if panel.runModal() == .OK { referenceURL = panel.url }
    }, visit: { visit($0, false) })
    .sheet(isPresented: Binding(get: { referenceURL != nil }, set: { if !$0 { referenceURL = nil } })) {
      if let url = referenceURL {
        PEComparisonSheet(referenceURL: url, snapshot: snapshot) { address in
          referenceURL = nil
          visit(address, true)
        }
      }
    }
  }
}

private struct PEComparisonSheet: View {
  let referenceURL: URL
  let snapshot: Report
  let visit: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @FieldState private var result: PEBuildComparison?
  @FieldState private var failure: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("Reference comparison").font(.title2.bold())
        Spacer()
        if let result { Button("Export comparison…") { save(result) } }
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
      Text("Reference file  " + referenceURL.lastPathComponent)
      if let failure { Text(failure).foregroundStyle(.red).textSelection(.enabled) }
      if let result {
        Text("\(result.matches.count) unique byte matches · \(result.reference.discovered) reference functions · \(result.candidate.discovered) candidate functions")
        if result.reference.artifact == result.candidate.artifact {
          Text("Both files have the same SHA-256.").font(.callout)
        }
        if let before = result.reference.executableFileBytes, let after = result.candidate.executableFileBytes {
          Text("File-backed executable sections  ·  reference \(before) bytes  ·  candidate \(after) bytes").font(.caption)
        }
        Text(result.method).font(.caption).foregroundStyle(.secondary)
        if result.reference.instructionLimitReached || result.candidate.instructionLimitReached {
          Text("The instruction limit was reached. Comparison covers the decoded portion.").foregroundStyle(.orange)
        }
        List {
          DisclosureGroup("Matched functions (\(result.matches.count))") {
            ForEach(result.matches, id: \.candidate.address) { pair in
              Button(pair.reference.name + " " + pair.reference.address + " → " + pair.candidate.address) { visit(pair.candidate.address) }
                .buttonStyle(.link)
            }
          }
          DisclosureGroup("Ambiguous byte matches (\(result.ambiguous.count) groups)") {
            ForEach(result.ambiguous, id: \.digest) { group in
              Text(String(group.digest.prefix(12)) + "  ·  \(group.reference.count) reference, \(group.candidate.count) candidate")
            }
          }
          DisclosureGroup("Unmatched reference functions (\(result.unmatchedReference.count))") {
            ForEach(result.unmatchedReference, id: \.address) { f in Text(f.address + "  " + f.name) }
          }
          DisclosureGroup("Unmatched candidate functions (\(result.unmatchedCandidate.count))") {
            ForEach(result.unmatchedCandidate, id: \.address) { f in Button(f.address + "  " + f.name) { visit(f.address) }.buttonStyle(.link) }
          }
          DisclosureGroup("Imports added (\(result.addedImports.count))") {
            ForEach(result.addedImports, id: \.self) { Text($0) }
          }
          DisclosureGroup("Imports removed (\(result.removedImports.count))") {
            ForEach(result.removedImports, id: \.self) { Text($0) }
          }
        }
      } else if failure == nil { ProgressView("Analyzing reference…") }
    }.padding(20).frame(minWidth: 620, minHeight: 450)
    .task {
      let job = AnalysisJob()
      do {
        let comparison = try await withTaskCancellationHandler {
          try await Task.detached {
            let scoped = referenceURL.startAccessingSecurityScopedResource()
            defer { if scoped { referenceURL.stopAccessingSecurityScopedResource() } }
            let data = try await run("GhostCLI", [referenceURL.path,"auto","0",String(snapshot.info.instructionBudget ?? 32768)], job: job)
            let reference = try JSONDecoder().decode(Report.self, from: data)
            return try PEBuildComparison(reference: PEComparisonInput(reference), candidate: PEComparisonInput(snapshot))
          }.value
        } onCancel: { job.cancel() }
        if !Task.isCancelled { result = comparison }
      } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
  }

  private func save(_ comparison: PEBuildComparison) {
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.json]
    panel.nameFieldStringValue = "ghost-comparison-" + String(comparison.candidate.artifact.prefix(12)) + ".json"
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      let encoder = JSONEncoder()
      encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
      try encoder.encode(comparison).write(to: url, options: .atomic)
      failure = nil
    } catch { failure = error.localizedDescription }
  }
}
