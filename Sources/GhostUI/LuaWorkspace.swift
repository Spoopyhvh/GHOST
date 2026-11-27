import SwiftUI

struct LuaSnapshot: Decodable {
  struct Info: Decodable {
    let kind: String
    let version, status, parserDialect: String?
  }
  struct Node: Decodable {
    let id, type: String
    let parent: String?
    let line, column: Int?
  }
  struct Edit: Decodable {
    let kind, justification, originalPreview, replacement: String?
    let line: Int?
  }
  struct Op: Decodable {
    let pc: Int
    let offset: Int?
    let opcode: String?
  }
  struct Statement: Decodable {
    let pc: Int?
    let text: String
  }
  struct Reconstruction: Decodable {
    let status: String
    let lines: [Statement]
  }
  struct FlowGraph: Decodable {
    struct Block: Decodable, Identifiable {
      let id: String
      let startPc, line: Int?
      let reachable: Bool?
    }
    struct Edge: Decodable { let from, to, kind: String }
    let nodes: [Block]
    let edges: [Edge]
  }
  struct Function: Decodable, Identifiable {
    let id: String
    let name: String?
    let line: Int?
    let instructions: [Op]?
    let pseudocode: Reconstruction?
    let cfg: FlowGraph?
  }
  struct Diagnostic: Decodable { let message: String? }
  let info: Info
  let functions: [Function]?
  let ast: [Node]?
  let transformations: [Edit]?
  let simplifiedSource: String?
  let diagnostics: [Diagnostic]?
}

struct LuaWorkspace: View {
  @ObservedObject var studio: Studio
  let snapshot: LuaSnapshot
  @FieldState private var selected: String?
  @FieldState private var tab = ""
  @FieldState private var line: Int?
  @FieldState private var pc: Int?
  @FieldState private var query = ""
  private var functions: [LuaSnapshot.Function] { snapshot.functions ?? [] }
  private var current: LuaSnapshot.Function? {
    functions.first(where: { $0.id == selected }) ?? functions.first
  }
  private var tabs: [String] {
    if snapshot.info.kind == "source" {
      var choices = ["Source"]
      if snapshot.ast != nil { choices.append("AST") }
      if snapshot.simplifiedSource != nil { choices.append("Simplified") }
      if !(snapshot.transformations ?? []).isEmpty { choices.append("Transformations") }
      if current?.cfg != nil { choices.append("Control Flow") }
      return choices
    }
    if current?.cfg != nil { return ["Bytecode", "Decompiled", "Control Flow"] }
    if current?.pseudocode != nil { return ["Bytecode", "Decompiled"] }
    return ["Bytecode"]
  }
  private var activeTab: String { tabs.contains(tab) ? tab : tabs[0] }

  var body: some View {
    HSplitView {
      VStack(spacing: 8) {
        TextField("Filter prototypes", text: $query).padding(8)
        List(selection: $selected) {
          ForEach(
            functions.filter {
              query.isEmpty || ($0.name ?? $0.id).localizedCaseInsensitiveContains(query)
            }
          ) { f in
            Text(f.name ?? f.id).tag(f.id)
          }
        }.onChange(of: selected) { _, _ in line = current?.line }
      }.frame(minWidth: 185, idealWidth: 235)
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(studio.documentName).bold()
          Spacer()
          Text(
            ["Lua", snapshot.info.version ?? snapshot.info.parserDialect, snapshot.info.status]
              .compactMap { $0 }.joined(
                separator: " · ")
          )
          .foregroundStyle(.secondary)
        }
        Picker("Lua view", selection: Binding(get: { activeTab }, set: { tab = $0 })) {
          ForEach(tabs, id: \.self) { Text($0) }
        }.pickerStyle(.segmented)
        ScrollViewReader { scroll in
          ScrollView([.vertical, .horizontal]) {
            LazyVStack(alignment: .leading, spacing: 4) {
              if activeTab == "Control Flow", let graph = current?.cfg {
                ForEach(graph.nodes) { node in
                  VStack(alignment: .leading, spacing: 3) {
                    Button(node.id + (node.reachable == false ? "   unreachable" : "")) {
                      line = node.line
                      pc = node.startPc
                      tab = snapshot.info.kind == "source" ? "Source" : "Bytecode"
                    }.buttonStyle(.plain).disabled(node.line == nil && node.startPc == nil)
                    let edges = graph.edges.filter { $0.from == node.id }
                    ForEach(Array(edges.enumerated()), id: \.offset) { _, edge in
                      Text("  " + edge.kind + " → " + edge.to).foregroundStyle(.secondary)
                    }
                  }.padding(.bottom, 6)
                }
              } else if activeTab == "Source" || activeTab == "Simplified" {
                let body =
                  activeTab == "Source"
                  ? String(decoding: studio.data, as: UTF8.self) : snapshot.simplifiedSource ?? ""
                ForEach(
                  Array(
                    body.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(
                      of: "\n\r", with: "\n"
                    ).replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
                      .enumerated()), id: \.offset
                ) {
                  index, row in
                  Text("\(index + 1)   \(row)").id(index + 1).textSelection(.enabled)
                    .foregroundStyle(line == index + 1 ? Color.accentColor : .primary)
                }
              } else if activeTab == "AST" {
                ForEach(snapshot.ast ?? [], id: \.id) { node in
                  Button {
                    line = node.line
                    tab = "Source"
                  } label: {
                    Text(
                      "\(node.id)  \(node.type)   parent \(node.parent ?? "—")   line \(node.line ?? 0)"
                    )
                  }.buttonStyle(.plain).disabled(node.line == nil)
                }
              } else if activeTab == "Transformations" {
                ForEach(Array((snapshot.transformations ?? []).enumerated()), id: \.offset) {
                  _, edit in
                  Text(
                    [edit.kind, edit.justification, edit.originalPreview, edit.replacement]
                      .compactMap { $0 }.joined(
                        separator: "   ")
                  )
                  .textSelection(.enabled)
                }
              } else if activeTab == "Bytecode" {
                ForEach(current?.instructions ?? [], id: \.pc) { op in
                  Text("\(op.pc)   \(op.opcode ?? "?")   file +\(op.offset ?? 0)").textSelection(
                    .enabled)
                }
              } else if activeTab == "Decompiled" {
                ForEach(Array((current?.pseudocode?.lines ?? []).enumerated()), id: \.offset) {
                  _, row in
                  Text(row.text).textSelection(.enabled)
                }
                if current?.pseudocode?.lines.isEmpty != false {
                  Text("No decompiled statements for this prototype").foregroundStyle(.secondary)
                }
              }
            }
            // Each prototype and representation has its own set of virtual rows.
            .id([activeTab, current?.id ?? ""])
            .padding(8).font(.system(.body, design: .monospaced))
          }
          .onChange(of: line) { _, value in
            if let value, activeTab == "Source" { scroll.scrollTo(value, anchor: .center) }
          }
          .onChange(of: tab) { _, value in
            if value == "Source", let line { scroll.scrollTo(line, anchor: .center) }
            if value == "Bytecode", let pc { scroll.scrollTo(pc, anchor: .center) }
          }
        }
        ForEach(Array((snapshot.diagnostics ?? []).prefix(4).enumerated()), id: \.offset) {
          _, diagnostic in
          if let message = diagnostic.message {
            Text(message).font(.caption).foregroundStyle(.secondary)
          }
        }
      }.padding(14).frame(minWidth: 430, maxWidth: .infinity, maxHeight: .infinity)
    }.onAppear { if !tabs.contains(tab) { tab = tabs[0] } }
      .onChange(of: snapshot.info.kind) { _, _ in
        tab = tabs[0]
        selected = nil
        line = nil
      }
  }
}
