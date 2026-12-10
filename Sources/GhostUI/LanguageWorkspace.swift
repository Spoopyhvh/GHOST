import SwiftUI

struct LanguageSnapshot: Decodable {
  struct Info: Decodable { let kind, status: String }
  struct Instruction: Decodable, Identifiable {
    let index, offset: Int
    let fileOffset: Int?
    let mnemonic: String
    var id: Int { index }
  }
  struct Pseudocode: Decodable {
    struct Line: Decodable {
      let text: String
    }
    let lines: [Line]
    let reason: String?
  }
  struct Function: Decodable, Identifiable {
    let id, name: String
    let instructions: [Instruction]?
    let pseudocode: Pseudocode?
    let imported: Bool?
  }
  struct RecordComponent: Decodable {
    let name, type: String
    let genericSignature: String?
    let fileOffset: Int
  }
  let recordComponents: [RecordComponent]?
  struct Node: Decodable, Identifiable {
    let id, type: String
    let parent: String?
    let line: Int
  }
  struct Section: Decodable {
    let name: String?
    let offset: Int?
    let status: String?
  }
  struct Transformation: Decodable {
    let line: Int
    let original, replacement, explanation: String
  }
  let info: Info
  let functions: [Function]
  let sections: [Section]?
  let ast: [Node]?
  let transformations: [Transformation]?
  let simplifiedSource: String?
}

struct LanguageWorkspace: View {
  @ObservedObject var studio: Studio
  let snapshot: LanguageSnapshot
  @FieldState private var selected: String?
  @FieldState private var tab = ""
  private var tabs: [String] {
    switch snapshot.info.kind {
    case "python": return ["Instructions", "Pseudocode"]
    case "jvm": return snapshot.recordComponents == nil ? ["Instructions"] : ["Instructions", "Record components"]
    case "wasm": return ["Sections", "Instructions", "Pseudocode"]
    default: return ["Source", "AST", "Simplified", "Edits"]
    }
  }
  private var activeTab: String { tabs.contains(tab) ? tab : tabs[0] }
  private var selectedFunction: LanguageSnapshot.Function? {
    snapshot.functions.first(where: { $0.id == selected }) ?? snapshot.functions.first
  }

  var body: some View {
    HSplitView {
      List(selection: $selected) {
        ForEach(snapshot.functions) { fn in
          Text(fn.name).tag(fn.id)
        }
      }.frame(minWidth: 185, idealWidth: 235)
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(studio.documentName).bold()
          Spacer()
          Text(snapshot.info.kind + " · " + snapshot.info.status).foregroundStyle(.secondary)
        }
        Picker("Language view", selection: Binding(get: { activeTab }, set: { tab = $0 })) {
          ForEach(tabs, id: \.self) { Text($0) }
        }.pickerStyle(.segmented)
        ScrollView([.vertical, .horizontal]) {
          LazyVStack(alignment: .leading, spacing: 6) {
            switch activeTab {
            case "Sections":
              ForEach(Array((snapshot.sections ?? []).enumerated()), id: \.offset) { _, row in
                Text("file +\(row.offset ?? 0)   \(row.name ?? "section")   \(row.status ?? "")")
              }
            case "Instructions":
              ForEach(selectedFunction?.instructions ?? []) { op in
                let location = op.fileOffset.map { "file +\($0)" }
                  ?? (snapshot.info.kind == "wasm" ? "file +\(op.offset)" : "code +\(op.offset)")
                Text("\(op.index)   \(location)   \(op.mnemonic)")
              }
            case "Record components":
              if let components = snapshot.recordComponents, !components.isEmpty {
                ForEach(components, id: \.fileOffset) { component in
                  VStack(alignment: .leading) {
                    Text(verbatim: "\(component.type) \(component.name)")
                    if let signature = component.genericSignature {
                      Text(verbatim: signature).foregroundStyle(.secondary)
                    }
                  }
                }
              } else {
                Text("This record has no components.").foregroundStyle(.secondary)
              }
            case "Pseudocode":
              if let fn = selectedFunction {
                if let code = fn.pseudocode, !code.lines.isEmpty {
                  Text(verbatim: code.lines.map(\.text).joined(separator: "\n"))
                } else {
                  Text(fn.pseudocode?.reason ?? (fn.imported == true
                    ? "This function is imported." : "Pseudocode is unavailable for this function."))
                    .foregroundStyle(.secondary)
                }
              } else {
                Text("No function selected.").foregroundStyle(.secondary)
              }
            case "AST":
              ForEach(snapshot.ast ?? []) { node in
                Text("\(node.id)   line \(node.line)   \(node.type)   \(node.parent ?? "")")
              }
            case "Edits":
              ForEach(Array((snapshot.transformations ?? []).enumerated()), id: \.offset) {
                _, edit in
                Text("Line \(edit.line)   \(edit.original) → \(edit.replacement)")
                Text(edit.explanation).foregroundStyle(.secondary)
              }
            case "Simplified":
              Text(snapshot.simplifiedSource ?? "")
            default:
              Text(String(decoding: studio.data, as: UTF8.self))
            }
          }.font(.system(.body, design: .monospaced)).textSelection(.enabled).padding(8)
        }
      }.padding(12).frame(minWidth: 420, maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}
