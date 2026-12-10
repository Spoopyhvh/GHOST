import SwiftUI

private struct Candidate: Decodable { let name, address: String }
private struct DiffCell: Decodable {
  let address: String
  let text, mnemonic, operands: String?
}
private struct DiffRow: Decodable {
  let ordinal: Int
  let change: String?
  let before, after: DiffCell?
}
private struct DiffPage: Decodable {
  let ambiguous: Bool?
  let limitations: [String]?
  let total: Int
  let next: Int?
  let items: [DiffRow]
}
struct DiffView: View {
  @ObservedObject var studio: Studio
  @Environment(\.dismiss) private var dismiss
  @FieldState private var target = ""
  @FieldState private var selected = ""
  @FieldState private var functions: [Candidate] = []
  @FieldState private var mode = "assembly"
  @FieldState private var offset = 0
  @FieldState private var page: DiffPage?
  @FieldState private var error = ""
  private var requestKey: String {
    [studio.savedID ?? "", studio.current?.address ?? "", target, selected, String(offset), mode]
      .joined(
        separator: "|")
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Compare functions").font(.title2)
      Text((studio.documentName) + "    " + (studio.current?.name ?? "")).font(
        .system(.body, design: .monospaced))
      Picker("Compare with", selection: $target) {
        Text("Choose saved project").tag("")
        ForEach(studio.projects) { p in Text(p.name + "  " + String(p.id.prefix(8))).tag(p.id) }
      }
      Picker("Function", selection: $selected) {
        Text("Choose function").tag("")
        ForEach(functions, id: \.address) { f in Text(f.name + "  " + f.address).tag(f.address) }
      }
      Picker("Compare", selection: $mode) {
        Text("Assembly").tag("assembly")
        Text("Pseudocode").tag("pseudocode")
      }.pickerStyle(.segmented)
      if let page {
        Text("\(page.total) aligned edits").font(.headline)
        if page.ambiguous == true { Text("More than one alignment is possible.").font(.caption) }
        ForEach(page.limitations ?? [], id: \.self) { Text($0).font(.caption) }
        List(page.items, id: \.ordinal) { r in
          HStack {
            Text(r.change ?? String(r.ordinal)).foregroundStyle(.secondary)
            cell(r.before)
            cell(r.after)
          }
        }
        HStack {
          Button("Previous") { offset = max(0, offset - 64) }.disabled(offset == 0)
          Button("Next") { offset = page.next ?? offset }.disabled(page.next == nil)
        }
      }
      if !error.isEmpty { Text(error).foregroundStyle(.secondary) }
      Spacer()
      Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
    }.padding(20).frame(minWidth: 720, minHeight: 420)
      .task { await studio.refresh() }
      .task(id: target) {
        selected = ""
        functions = []
        page = nil
        error = ""
        offset = 0
        guard !target.isEmpty else { return }
        do {
          let data = try await run("ghost-project", ["inventory", target])
          try Task.checkCancellation()
          functions = try JSONDecoder().decode([Candidate].self, from: data)
          selected =
            functions.first(where: { $0.name == studio.current?.name })?.address ?? functions.first?
            .address ?? ""
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
      .onChange(of: mode) { _, _ in offset = 0 }
      .onChange(of: selected) { _, _ in offset = 0 }
      .task(id: requestKey) {
        page = nil
        error = ""
        guard let id = studio.savedID, let f = studio.current, !selected.isEmpty, !target.isEmpty
        else { return }
        do {
          let data = try await run(
            "ghost-project", ["diff", id, f.address, target, selected, String(offset), mode])
          try Task.checkCancellation()
          page = try JSONDecoder().decode(DiffPage.self, from: data)
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
  }
  private func cell(_ i: DiffCell?) -> some View {
    Text(
      i.map {
        $0.address + "   "
          + ($0.text ?? [$0.mnemonic ?? "", $0.operands ?? ""].joined(separator: " "))
      } ?? "—"
    )
    .font(.system(.caption, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading)
    .textSelection(.enabled)
  }
}
