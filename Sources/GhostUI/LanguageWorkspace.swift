import SwiftUI

struct LanguageSnapshot: Decodable {
  struct Info: Decodable { let kind, status: String }
  struct Instruction: Decodable, Identifiable {
    let index, offset: Int
    let fileOffset: Int?
    let mnemonic: String
    let operandText: String?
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
    let owner, memberPath, descriptor, classId: String?
    let instructions: [Instruction]?
    let pseudocode: Pseudocode?
    let imported: Bool?

    func matches(_ query: String) -> Bool {
      let qualified = owner.map { $0.replacingOccurrences(of: "/", with: ".") + "." } ?? ""
      return query.isEmpty || (qualified + name + (descriptor ?? "")).localizedCaseInsensitiveContains(query)
        || memberPath?.localizedCaseInsensitiveContains(query) == true
    }
  }
  struct RecordComponent: Decodable {
    let name, type: String
    let genericSignature: String?
    let fileOffset: Int
  }
  struct ArchiveClass: Decodable, Identifiable {
    let id, path, status: String
    let name, version, reason: String?
    let methodCount: Int?
  }
  let classes: [ArchiveClass]?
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
  @FieldState private var query = ""
  @FieldState private var classFilter: String?
  private var tabs: [String] {
    switch snapshot.info.kind {
    case "python": return ["Instructions", "Pseudocode"]
    case "jar": return ["Classes", "Instructions", "Pseudocode"]
    case "jvm": return ["Instructions", "Pseudocode"] + (snapshot.recordComponents == nil ? [] : ["Record components"])
    case "wasm": return ["Sections", "Instructions", "Pseudocode"]
    default: return ["Source", "AST", "Simplified", "Edits"]
    }
  }
  private var activeTab: String { tabs.contains(tab) ? tab : tabs[0] }
  private var visibleFunctions: [LanguageSnapshot.Function] {
    guard snapshot.info.kind == "jar" else { return snapshot.functions }
    return snapshot.functions.filter { fn in
      guard classFilter == nil || fn.classId == classFilter else { return false }
      return fn.matches(query)
    }
  }
  private var selectedFunction: LanguageSnapshot.Function? {
    let functions = visibleFunctions
    return functions.first(where: { $0.id == selected }) ?? functions.first
  }

  var body: some View {
    HSplitView {
      VStack(alignment: .leading) {
        if snapshot.info.kind == "jar" {
          TextField("Search classes and methods", text: $query)
            .textFieldStyle(.roundedBorder).padding(.horizontal, 8)
          if classFilter != nil {
            Button("Show all classes") { classFilter = nil }
              .padding(.horizontal, 8)
          }
        }
        List(selection: $selected) {
          ForEach(visibleFunctions) { fn in
            if let owner = fn.owner, let path = fn.memberPath {
              VStack(alignment: .leading) {
                Text(verbatim: owner.replacingOccurrences(of: "/", with: ".") + "." + fn.name + (fn.descriptor ?? ""))
                Text(verbatim: path).font(.caption).foregroundStyle(.secondary)
              }.tag(fn.id)
            } else {
              Text(fn.name).tag(fn.id)
            }
          }
        }
        .onChange(of: selected) { _, value in
          if snapshot.info.kind == "jar" && activeTab == "Classes" && value != nil { tab = "Instructions" }
        }
      }.frame(minWidth: 185, idealWidth: 260)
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
            case "Classes":
              ForEach((snapshot.classes ?? []).filter { member in
                query.isEmpty || member.path.localizedCaseInsensitiveContains(query)
                  || member.name?.replacingOccurrences(of: "/", with: ".").localizedCaseInsensitiveContains(query) == true
              }) { member in
                VStack(alignment: .leading) {
                  if let count = member.methodCount, count > 0 {
                    Button(member.path) {
                      classFilter = member.id
                      query = ""
                      selected = snapshot.functions.first { $0.classId == member.id }?.id
                      tab = "Instructions"
                    }
                  } else {
                    Text(verbatim: member.path)
                  }
                  Text(member.reason ?? "Java " + (member.version ?? "?") + " · " + String(member.methodCount ?? 0) + " methods")
                    .foregroundStyle(.secondary)
                }
              }
              if snapshot.classes?.isEmpty == true {
                Text("This archive contains no class files.").foregroundStyle(.secondary)
              }
            case "Sections":
              ForEach(Array((snapshot.sections ?? []).enumerated()), id: \.offset) { _, row in
                Text("file +\(row.offset ?? 0)   \(row.name ?? "section")   \(row.status ?? "")")
              }
            case "Instructions":
              if snapshot.info.kind == "jar" && selectedFunction == nil {
                Text("No matching methods.").foregroundStyle(.secondary)
              }
              if let fn = selectedFunction, let path = fn.memberPath {
                Text(verbatim: path + " · " + fn.name + (fn.descriptor ?? "")).bold()
                if fn.instructions?.isEmpty == true { Text("No bytecode body.") }
              }
              ForEach(selectedFunction?.instructions ?? []) { op in
                let prefix = snapshot.info.kind == "jar" ? "class +" : "file +"
                let isJava = snapshot.info.kind == "jvm" || snapshot.info.kind == "jar"
                let methodOffset = isJava ? "code +\(op.offset)   " : ""
                let location = op.fileOffset.map { methodOffset + prefix + String($0) }
                  ?? (snapshot.info.kind == "wasm" ? "file +\(op.offset)" : "code +\(op.offset)")
                Text(verbatim: "\(op.index)   \(location)   \(op.mnemonic)" + (op.operandText.map { " " + $0 } ?? ""))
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
                if let path = fn.memberPath {
                  Text(verbatim: path + " · " + fn.name + (fn.descriptor ?? "")).bold()
                }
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
