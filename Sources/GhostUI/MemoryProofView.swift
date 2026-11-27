import AppKit
import SwiftUI
import UniformTypeIdentifiers

private struct MemoryProof: Decodable {
  struct Diagnostic: Decodable {
    let code, message: String
  }

  struct Alias: Decodable, Identifiable {
    let query: Int
    let leftObject, rightObject, status: String
    var id: Int { query }
  }

  struct Difference: Decodable {
    let kind, left, right: String
    let port: String?
    let index: Int?
    var label: String {
      if let port, let index { return "\(port)[\(index)]" }
      return "Scalar output"
    }
  }

  struct Counterexample: Decodable {
    let inputs: [String: String]
    let arrays: [String: [String]]
    let differences: [Difference]
    let replayVerified: Bool
  }

  struct InvalidAccess: Decodable {
    let location, index: String
    let length: Int
    let inputs: [String: String]
    let arrays: [String: [String]]
  }

  enum Assumption: Decodable {
    case identifier(String)
    case expression([Assumption])

    init(from decoder: Decoder) throws {
      let container = try decoder.singleValueContainer()
      if let identifier = try? container.decode(String.self) {
        self = .identifier(identifier)
      } else {
        self = .expression(try container.decode([Assumption].self))
      }
    }

    var text: String {
      switch self {
      case .identifier(let token): return token
      case .expression(let terms): return "(" + terms.map(\.text).joined(separator: " ") + ")"
      }
    }
  }

  let solver, model, scope, status: String
  let width, checksPerformed: Int
  let arrays: [String: Int]
  let assumptions: [Assumption]
  let diagnostics: [Diagnostic]
  let aliases: [Alias]
  let counterexample: Counterexample?
  let invalidAccess: InvalidAccess?
}

struct MemoryProofView: View {
  @Environment(\.dismiss) private var dismiss
  @FieldState private var specification: URL?
  @FieldState private var report: MemoryProof?
  @FieldState private var job: AnalysisJob?
  @FieldState private var failure = ""

  private var running: Bool { job != nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 15) {
      HStack(alignment: .center, spacing: 12) {
        Text("Memory proofs").font(.title2.weight(.semibold))
        Spacer()
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
      HStack(spacing: 10) {
        Button("Open Specification…", action: chooseSpecification).disabled(running)
        Button("Use Example", action: useExample).disabled(running)
        Spacer()
        if running {
          ProgressView().controlSize(.small).accessibilityLabel("Checking specification")
          Button("Cancel", action: cancel)
        }
        Button("Run Proof", action: verify)
          .buttonStyle(.borderedProminent)
          .disabled(specification == nil || running)
      }
      if let specification {
        Text(specification.lastPathComponent).font(.callout.monospaced()).textSelection(.enabled)
      }
      if !failure.isEmpty {
        Label(failure, systemImage: "exclamationmark.circle")
          .foregroundStyle(.orange).textSelection(.enabled)
      }
      Divider()
      if let report {
        ScrollView {
          VStack(alignment: .leading, spacing: 16) {
            resultHeader(report)
            if let witness = report.counterexample {
              VStack(alignment: .leading, spacing: 7) {
                sectionTitle(witness.replayVerified ? "Replayed counterexample" : "Counterexample")
                ForEach(Array(witness.differences.enumerated()), id: \.offset) { _, row in
                  Text("\(row.label)   Left \(row.left)   Right \(row.right)")
                    .font(.callout.monospaced()).textSelection(.enabled)
                }
                witnessValues(inputs: witness.inputs, arrays: witness.arrays)
              }
            }
            if let witness = report.invalidAccess {
              VStack(alignment: .leading, spacing: 7) {
                sectionTitle("Unproved index bounds")
                Text(
                  "\(witness.location) uses \(witness.index) in an array of \(witness.length) cells."
                )
                .font(.callout.monospaced()).textSelection(.enabled)
                witnessValues(inputs: witness.inputs, arrays: witness.arrays)
              }
            }
            if !report.diagnostics.isEmpty {
              VStack(alignment: .leading, spacing: 7) {
                sectionTitle("Diagnostics")
                ForEach(Array(report.diagnostics.enumerated()), id: \.offset) { _, item in
                  Text(item.message).font(.callout).textSelection(.enabled)
                }
              }
            }
            if !report.aliases.isEmpty {
              VStack(alignment: .leading, spacing: 7) {
                sectionTitle("Alias queries")
                ForEach(report.aliases) { alias in
                  Text("\(alias.leftObject) / \(alias.rightObject)   \(alias.status)")
                    .font(.callout.monospaced()).textSelection(.enabled)
                }
              }
            }
            VStack(alignment: .leading, spacing: 7) {
              sectionTitle("Assumptions")
              if report.assumptions.isEmpty {
                Text("No additional constraints.").foregroundStyle(.secondary)
              }
              ForEach(Array(report.assumptions.enumerated()), id: \.offset) { _, assumption in
                Text(assumption.text).font(.callout.monospaced()).textSelection(.enabled)
              }
            }
          }.frame(maxWidth: .infinity, alignment: .leading)
        }
      } else {
        Spacer(minLength: 0)
      }
    }.padding(22).frame(width: 710, height: 570)
      .onDisappear { job?.cancel() }
  }

  private func sectionTitle(_ title: String) -> some View {
    Text(title).font(.headline)
  }

  private func resultHeader(_ report: MemoryProof) -> some View {
    let status: (String, String, Color)
    switch report.status {
    case "proven-equivalent": status = ("Proven equivalent", "checkmark.circle.fill", .purple)
    case "proven-different": status = ("Proven different", "exclamationmark.circle.fill", .orange)
    default: status = ("Inconclusive", "questionmark.circle", .secondary)
    }
    return VStack(alignment: .leading, spacing: 6) {
      Label(status.0, systemImage: status.1).font(.title3.weight(.semibold)).foregroundStyle(
        status.2)
      Text(report.scope).font(.callout).foregroundStyle(.secondary)
      Text("\(report.solver)   \(report.width)-bit words   \(report.checksPerformed) solver checks")
        .font(.caption.monospaced()).foregroundStyle(.secondary)
    }.accessibilityElement(children: .combine)
  }

  private func witnessValues(inputs: [String: String], arrays: [String: [String]]) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      if !inputs.isEmpty {
        Text(inputs.keys.sorted().map { "\($0) = \(inputs[$0] ?? "")" }.joined(separator: "   "))
      }
      ForEach(arrays.keys.sorted(), id: \.self) { key in
        Text("\(key) = [\((arrays[key] ?? []).joined(separator: ", "))]")
      }
    }.font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
  }

  private func select(_ url: URL) {
    specification = url
    report = nil
    failure = ""
  }

  private func chooseSpecification() {
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.json]
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    if panel.runModal() == .OK, let picked = panel.url { select(picked) }
  }

  private func useExample() {
    guard
      let example = Bundle.main.url(forResource: "memory-disjoint", withExtension: "json")
    else {
      failure = "The bundled example is missing."
      return
    }
    select(example)
  }

  private func cancel() {
    job?.cancel()
    job = nil
  }

  private func verify() {
    guard let specification, !running else { return }
    let request = AnalysisJob()
    job = request
    report = nil
    failure = ""
    Task {
      defer { if job === request { job = nil } }
      do {
        let output = try await run(
          "GhostProof", ["compare-memory", specification.path], job: request)
        if job === request {
          report = try JSONDecoder().decode(MemoryProof.self, from: output)
        }
      } catch {
        if job === request { failure = error.localizedDescription }
      }
    }
  }
}
