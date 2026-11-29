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
    let reason: String?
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
  struct Relation: Decodable {
    let node, function: String
    let line: Int
    let module, field, name, access, binding, type: String?
  }
  struct Relations: Decodable { let modules, fields, types: [Relation] }
  struct Constant: Decodable, Identifiable {
    let id, type: String
    let offset: Int?
    let bytesHex: String?
    let valueText: String?
    enum CodingKeys: String, CodingKey { case id, type, offset, bytesHex, value }
    init(from decoder: Decoder) throws {
      let fields = try decoder.container(keyedBy: CodingKeys.self)
      id = try fields.decode(String.self, forKey: .id)
      type = try fields.decode(String.self, forKey: .type)
      offset = try fields.decodeIfPresent(Int.self, forKey: .offset)
      bytesHex = try fields.decodeIfPresent(String.self, forKey: .bytesHex)
      if let text = try? fields.decode(String.self, forKey: .value) { valueText = String(text.prefix(128)) }
      else if let number = try? fields.decode(Double.self, forKey: .value) { valueText = String(number) }
      else if let flag = try? fields.decode(Bool.self, forKey: .value) { valueText = String(flag) }
      else { valueText = nil }
    }
  }
  struct Capture: Decodable { let name, mode: String?; let slot: Int? }
  struct Effects: Decodable {
    struct Site: Decodable { let kind: String; let pc, offset: Int }
    let classification: String
    let events: [Site]
    let totalEvents: Int
  }
  struct Function: Decodable, Identifiable {
    let effects: Effects?
    let id: String
    let name: String?
    let line: Int?
    let constants: [Constant]?
    let upvalues: [Capture]?
    let instructions: [Op]?
    let reconstruction: Reconstruction?
    let pseudocode: Reconstruction?
    let cfg: FlowGraph?
  }
  struct Call: Decodable { let from: String; let to, target, name, confidence: String?; let line, pc: Int? }
  let callGraph: [Call]?
  struct Diagnostic: Decodable { let message: String? }
  let info: Info
  let functions: [Function]?
  let ast: [Node]?
  let relations: Relations?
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
  @FieldState private var draft: String?
  @FieldState private var editMessage = ""
  private var functions: [LuaSnapshot.Function] { snapshot.functions ?? [] }
  private var current: LuaSnapshot.Function? {
    functions.first(where: { $0.id == selected }) ?? functions.first
  }
  private var tabs: [String] {
    if snapshot.info.kind == "source" {
      var choices = ["Source", "Edit copy"]
      if snapshot.relations != nil { choices.append("Relationships") }
      if snapshot.callGraph != nil { choices.append("Calls") }
      if snapshot.ast != nil { choices.append("AST") }
      if snapshot.simplifiedSource != nil { choices.append("Simplified") }
      if !(snapshot.transformations ?? []).isEmpty { choices.append("Transformations") }
      if current?.cfg != nil { choices.append("Control Flow") }
      return choices
    }
    if current?.cfg != nil { return ["Bytecode", "Reconstructed", "Register IR", "Control Flow", "Constants", "Upvalues", "Calls", "Effects"] }
    if current?.pseudocode != nil { return ["Bytecode", "Register IR"] }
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
        }.pickerStyle(.segmented).controlSize(.small)
        if activeTab == "Edit copy" {
          TextEditor(text: Binding(get: { draft ?? String(decoding: studio.data, as: UTF8.self) },
                                   set: { draft = $0 })).font(.body.monospaced())
          Button("Save and analyze new copy…") {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "Edited-" + studio.documentName
            guard panel.runModal() == .OK, let url = panel.url else { return }
            do {
              let bytes = draft.map { Data($0.utf8) } ?? studio.data
              guard bytes.count <= 2097152 else { throw Failure(message: "Lua input exceeds 2 MiB") }
              try bytes.write(to: url, options: .withoutOverwriting)
              draft = nil
              studio.open(url)
            } catch { editMessage = error.localizedDescription }
          }
          if !editMessage.isEmpty { Text(editMessage).font(.caption) }
        } else {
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
              } else if activeTab == "Effects", let effects = current?.effects {
                Text(effects.classification)
                ForEach(effects.events, id: \.pc) { event in
                  Button("\(event.kind)  ·  PC \(event.pc)  ·  file +\(event.offset)") {
                    pc = event.pc; tab = "Bytecode"
                  }.buttonStyle(.plain)
                }
                if effects.totalEvents > effects.events.count {
                  Text("Showing \(effects.events.count) of \(effects.totalEvents) effect sites")
                }
              } else if activeTab == "Calls" {
                let calls = (snapshot.callGraph ?? []).filter { $0.from == current?.id || ($0.target ?? $0.to) == current?.id }
                ForEach(Array(calls.enumerated()), id: \.offset) { _, call in
                  let destination = call.target ?? call.to
                  Button([call.from, "→", destination ?? call.name ?? "dynamic target", call.confidence ?? ""].joined(separator: " ")) {
                    if let destination { selected = call.from == current?.id ? destination : call.from }
                  }.buttonStyle(.plain).disabled(destination == nil)
                }
              } else if activeTab == "Relationships", let graph = snapshot.relations {
                let relations = (graph.modules + graph.fields + graph.types).filter { $0.function == current?.id }
                ForEach(Array(relations.enumerated()), id: \.offset) { _, r in
                  Button {
                    line = r.line; tab = "Source"
                  } label: {
                    if let type = r.type { Text("\(r.binding ?? "?") initialized as \(type)") }
                    else if let access = r.access { Text("\(access)  \(r.name ?? "?")[\(r.field ?? "dynamic key")]") }
                    else { Text("Possible module  " + (r.module ?? "dynamic name")) }
                  }.buttonStyle(.plain)
                }
              } else if activeTab == "Constants" {
                ForEach(current?.constants ?? []) { k in
                  Text([k.id, k.type, k.valueText, k.bytesHex.map { String($0.prefix(128)) }, k.offset.map { "file +\($0)" }]
                    .compactMap { $0 }.joined(separator: "   ")).textSelection(.enabled)
                }
              } else if activeTab == "Upvalues" {
                ForEach(Array((current?.upvalues ?? []).enumerated()), id: \.offset) { index, u in
                  Text([u.name ?? "upvalue \(index)", u.mode, u.slot.map { "slot \($0)" }]
                    .compactMap { $0 }.joined(separator: "   "))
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
                  VStack(alignment: .leading) {
                    Text(edit.justification ?? edit.kind ?? "Transformation").font(.caption)
                    HStack(alignment: .top) {
                      Text(edit.originalPreview ?? "").frame(minWidth: 170, alignment: .leading)
                      Image(systemName: "arrow.right")
                      Text(edit.replacement ?? "")
                    }
                  }.textSelection(.enabled)
                }
              } else if activeTab == "Bytecode" {
                ForEach(current?.instructions ?? [], id: \.pc) { op in
                  Text("\(op.pc)   \(op.opcode ?? "?")   file +\(op.offset ?? 0)").textSelection(
                    .enabled)
                }
              } else if activeTab == "Reconstructed" {
                if let source = current?.reconstruction, source.status == "reconstructed" {
                  Text("Synthetic identifiers · same-dialect execution").font(.caption)
                  ForEach(Array(source.lines.enumerated()), id: \.offset) { _, row in
                    Button(row.text) {
                      if let target = row.pc { pc = target; tab = "Bytecode" }
                    }.buttonStyle(.plain)
                  }
                } else {
                  Text(current?.reconstruction?.reason ?? "Reanalyze this capture to recover source.")
                  Button("Inspect register IR") { tab = "Register IR" }
                }
              } else if activeTab == "Register IR" {
                ForEach(Array((current?.pseudocode?.lines ?? []).enumerated()), id: \.offset) {
                  _, row in
                  Text(row.text).textSelection(.enabled)
                }
                if current?.pseudocode?.lines.isEmpty != false {
                  Text("No register statements for this prototype").foregroundStyle(.secondary)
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
