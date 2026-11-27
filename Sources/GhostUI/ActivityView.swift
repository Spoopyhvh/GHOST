import AppKit
import SwiftUI

struct ActivityView: View {
  struct Event: Decodable {
    let time, tool, outcome: String
    let project, other: String?
  }
  @Environment(\.dismiss) private var dismiss
  @FieldState private var export: Data?
  @FieldState private var events: [Event] = []
  @FieldState private var failure = ""
  @FieldState private var query = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("MCP activity").font(.title2)
      TextField("Filter by tool or project", text: $query)
      if !failure.isEmpty { Text(failure).foregroundStyle(.secondary) }
      List {
        ForEach(Array(events.enumerated()), id: \.offset) { _, entry in
          if query.isEmpty
            || [entry.tool, entry.project, entry.other].compactMap({ $0 })
              .contains(where: { $0.localizedCaseInsensitiveContains(query) })
          {
            VStack(alignment: .leading, spacing: 3) {
              Text(entry.tool + "   " + entry.outcome).font(.body.monospaced())
              Text(
                [entry.time, entry.project, entry.other].compactMap { $0 }.joined(separator: "   ")
              )
              .font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
            }
          }
        }
      }
      HStack {
        Button("Refresh") { Task { await load() } }
        Button("Export JSON…", action: save).disabled(export == nil)
        Spacer()
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
    }.padding(20).frame(minWidth: 720, minHeight: 430)
      .task { await load() }
  }
  private func load() async {
    do {
      let data = try await run("ghost-project", ["audit"])
      events = try JSONDecoder().decode([Event].self, from: data)
      export = data
      failure = ""
    } catch { failure = error.localizedDescription }
  }
  private func save() {
    guard let export else { return }
    let panel = NSSavePanel()
    panel.nameFieldStringValue = "ghost-mcp-audit.json"
    if panel.runModal() == .OK, let url = panel.url {
      do { try export.write(to: url, options: .atomic) } catch {
        failure = error.localizedDescription
      }
    }
  }
}
