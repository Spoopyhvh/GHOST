import SwiftUI

struct CoverageView: View {
  let function: Routine?
  let architecture: String
  let visit: (String) -> Void

  var body: some View {
    ScrollView {
      if let function {
        VStack(alignment: .leading, spacing: 14) {
          Label("Analysis coverage", systemImage: "list.bullet.clipboard")
            .font(.title3.weight(.semibold))
          Text(architecture + " · " + function.name).font(.callout.monospaced())
          if let model = function.semantic {
            let reachable = (model.ir ?? []).filter { $0.reachable == true }
            let opaque = reachable.filter { $0.op == "opaque" }
            let legacy = model.ir?.contains(where: { $0.reachable != nil }) != true
            Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 9) {
              metric("Instruction model", legacy ? "Unavailable" :
                "\(reachable.count - opaque.count) recognized of \(reachable.count) reachable")
              metric("Unsupported instructions", legacy ? "Unavailable" : "\(opaque.count)")
              metric("Control flow", control(model.controlModel))
              metric("Memory", memory(model.memoryModel))
              metric("Pseudocode", function.integerLeafProjection ?? (function.stackFunctionLines != nil ? "Recovered stack value across a direct call" : reconstruction(model)))
              metric("Type evidence", model.valueBits.map { "\($0)-bit register projection" } ?? "Unavailable")
              metric("Function start", function.provenance + (function.confidence.map { " · " + $0 } ?? ""))
            }
            if let issue = function.firstBlocker {
              Text("First recovery blocker").font(.headline)
              Button(issue.address + "   " + issue.instruction) { visit(issue.address) }.buttonStyle(.link)
              Text(issue.reason)
            }
            if let scope = model.scope {
              Text(scope).font(.callout).foregroundStyle(.secondary)
            }
            if let inputs = model.inputs, !inputs.isEmpty {
              Text("Observed entry carriers  " + inputs.joined(separator: ", "))
                .font(.caption.monospaced())
            }
            ForEach(Array((model.limitations ?? []).enumerated()), id: \.offset) { _, limitation in
              Text(limitation).font(.caption).foregroundStyle(.secondary)
            }
            let diagnostics = model.diagnostics ?? []
            if !diagnostics.isEmpty {
              Divider()
              Text("Unresolved evidence").font(.headline)
              ForEach(Array(diagnostics.enumerated()), id: \.offset) { _, issue in
                Button {
                  visit(issue.address)
                } label: {
                  HStack(alignment: .firstTextBaseline) {
                    Text(issue.address).font(.caption.monospaced())
                    Text(issue.reason).multilineTextAlignment(.leading)
                  }
                }.buttonStyle(.link)
              }
            }
          } else {
            Text("Reanalyze this snapshot to inspect its instruction and memory model.")
              .foregroundStyle(.secondary)
          }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
      } else {
        ContentUnavailableView("Choose a function", systemImage: "scope")
      }
    }
  }

  private func metric(_ title: String, _ value: String) -> some View {
    GridRow {
      Text(title).foregroundStyle(.secondary)
      Text(value).textSelection(.enabled)
    }.font(.callout)
  }

  private func memory(_ value: String?) -> String {
    switch value {
    case "local-byte-ssa": "Local stack, byte-level SSA"
    case "local-slot-ssa": "Local stack, disjoint slot SSA"
    case "register-projection": "Register-only projection"
    case "partial": "Incomplete effects"
    default: "Unavailable for this snapshot"
    }
  }

  private func control(_ value: String?) -> String {
    switch value {
    case "closed-direct-graph": "Closed observed direct graph"
    case "open-or-unresolved": "Open or unresolved transfers"
    default: "Observed edges available in the inspector"
    }
  }

  private func reconstruction(_ model: SemanticView) -> String {
    if model.status == "modeled" {
      return model.style == "labels" ? "Whole function with explicit labels" : "Modeled whole function"
    }
    return model.status == "budget" ? "Analysis budget reached" : "Partial or unresolved"
  }
}
