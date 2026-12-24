import SwiftUI
import UniformTypeIdentifiers

typealias FieldState<Value> = SwiftUI.State<Value>
let violet = Color(red: 0.66, green: 0.55, blue: 0.98)
private let mono = Font.system(size: 12, design: .monospaced)

struct Navigator: View {
  @ObservedObject var studio: Studio
  @FieldState private var group = "Functions"
  @FieldState private var filter = ""
  let categories = [
    "Functions", "Sections", "Symbols", "Imports", "Exports", "Strings", "Bookmarks",
  ]
  var entries: [(String, String?)] {
    guard let r = studio.report else { return [] }
    switch group {
    case "Functions": return r.functions.map { ($0.name, $0.address) }
    case "Sections": return r.sections.map { ($0.segment + " " + $0.name, $0.address) }
    case "Bookmarks":
      return (r.notes ?? []).filter { $0.kind == "bookmark" }.map { ($0.text, $0.address) }
    case "Strings": return r.strings.map { ($0.text, $0.address) }
    default:
      return r.symbols.filter {
        group == "Symbols" || $0.kind == (group == "Imports" ? "import" : "export")
      }.map { ($0.name, $0.address) }
    }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Picker("Browse", selection: $group) { ForEach(categories, id: \.self) { Text($0) } }
        .labelsHidden()
      TextField("Filter " + group.lowercased(), text: $filter).textFieldStyle(.roundedBorder)
      let items = entries.filter { filter.isEmpty || $0.0.localizedCaseInsensitiveContains(filter) }
      List(Array(items.enumerated()), id: \.offset) { _, item in
        VStack(alignment: .leading, spacing: 3) {
          Text(item.0).font(mono).lineLimit(1)
          if let va = item.1 { Text(va).font(.caption.monospaced()).foregroundStyle(.secondary) }
        }.padding(.vertical, 2).foregroundStyle(item.1 == studio.active ? violet : .primary)
          .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
          .onTapGesture {
            if let va = item.1 {
              studio.go(va)
            } else {
              studio.log("Undefined external symbol " + item.0)
            }
          }
      }.listStyle(.sidebar)
    }.padding(10).frame(minWidth: 165, idealWidth: 215, maxWidth: 310)
  }
}
struct FlowView: View {
  let f: Routine, selected: String, visit: (String) -> Void
  var body: some View {
    let visible = Array(f.cfg.nodes.prefix(256))
    let indices = Dictionary(
      uniqueKeysWithValues: visible.enumerated().map { ($0.element.address, $0.offset) })
    let caseLabels = Dictionary(grouping: f.cfg.edges.filter { $0.kind == "case" || $0.kind == "default" }, by: \.to)
    ScrollView {
      ZStack(alignment: .topLeading) {
        Canvas { ctx, size in
          for e in f.cfg.edges {
            guard let a = indices[e.from], let b = indices[e.to] else { continue }
            let y = CGFloat(a * 44 + 19)
            let end = CGFloat(b * 44 + 19)
            let lane: CGFloat = e.kind == "branch" ? 10 : 22
            var path = Path()
            path.move(to: CGPoint(x: 42, y: y))
            path.addLine(to: CGPoint(x: lane, y: y))
            if a == b {
              path.addLine(to: CGPoint(x: lane, y: y + 12))
              path.addLine(to: CGPoint(x: 36, y: y + 12))
            }
            path.addLine(to: CGPoint(x: lane, y: end + 4))
            path.addLine(to: CGPoint(x: 40, y: end + 4))
            path.addLine(to: CGPoint(x: 35, y: end + 1))
            ctx.stroke(path, with: .color(e.kind == "branch" ? violet : .secondary), lineWidth: 1.3)
          }
        }
        VStack(alignment: .leading, spacing: 8) {
          ForEach(visible) { n in
            Button {
              visit(n.address)
            } label: {
              Text(([n.address] + (caseLabels[n.address] ?? []).map { edge in
                edge.kind == "default" ? "default" : "case " + (edge.values ?? []).map(String.init).joined(separator: ", ")
              }).joined(separator: "  ·  ")).font(mono).padding(.horizontal, 10).frame(height: 36)
                .background(
                  selected == n.address ? violet.opacity(0.25) : Color.secondary.opacity(0.12),
                  in: RoundedRectangle(cornerRadius: 5))
            }.buttonStyle(.plain)
          }
        }.padding(.leading, 42)
      }.frame(height: CGFloat(visible.count * 44), alignment: .top)
      ForEach(f.switches ?? [], id: \.dispatch) { item in
        let missing = item.cases.filter { $0.target == nil }.map { String($0.value) }
        if !missing.isEmpty {
          Text(item.dispatch + " · unresolved cases " + missing.joined(separator: ", ")).font(.caption)
        }
      }
      if f.cfg.nodes.count > 256 { Text("Showing first 256 blocks").font(.caption) }
    }
  }
}
private struct StackEffectView: View {
  let semantic: SemanticView
  let instruction: String
  let visit: (String) -> Void

  var body: some View {
    if let row = semantic.ir?.first(where: { $0.address == instruction }),
      let bits = row.valueBits
    {
      let slots = Set((row.operands + row.writes).filter { $0.hasPrefix("stack_") })
      if !slots.isEmpty {
        let writesSlot = row.writes.contains { slots.contains($0) }
        let title = writesSlot ? "Write" : "Read"
        Label("Local stack", systemImage: "square.stack").font(.caption.weight(.semibold))
        if let memory = row.memoryAccess {
          Text("\(title) \(memory.bytes) bytes at entry SP \(memory.entryRelativeOffset) · \(memory.endian) endian")
            .font(.caption.monospaced()).textSelection(.enabled)
        } else if let slot = slots.sorted().first {
          Text("\(title) \(bits / 8) bytes · \(slot)")
            .font(.caption.monospaced()).textSelection(.enabled)
        }
        if semantic.status == "modeled" && !writesSlot {
          let users = Set(semantic.ssa?.filter { $0.address == instruction && $0.op != "phi" && $0.op != "input" }.map(\.id) ?? [])
          let sources = Set((semantic.references ?? [])
            .filter { users.contains($0.user) }.map(\.definition))
          let definitions = (semantic.ssa ?? []).filter {
            slots.contains($0.register) && sources.contains($0.id)
          }
          ForEach(Array(Set(definitions.map(\.address))).sorted(), id: \.self) { address in
            let join = definitions.contains { $0.address == address && $0.op == "phi" }
            Button("\(join ? "Stack join" : "Stack definition") at \(address)") {
              visit(address)
            }.buttonStyle(.link).font(.caption.monospaced())
          }
        }
      }
    }
  }
}
struct Inspector: View {
  @FieldState private var note = ""
  @ObservedObject var studio: Studio
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Label("Instruction", systemImage: "scope").font(.headline)
      if let i = studio.instruction {
        Text(i.address).font(mono).foregroundStyle(violet)
        Text(i.mnemonic + " " + i.operands).font(mono).textSelection(.enabled)
        Text("File " + i.offset + "  ·  " + i.flow).font(.caption.monospaced()).foregroundStyle(
          .secondary)
        if let reason = studio.current?.blocker(at: i.address) {
          Label(reason, systemImage: "questionmark.circle").font(.caption).textSelection(.enabled)
        }
        if let reads = i.reads, !reads.isEmpty {
          Text("Reads  " + reads.joined(separator: ", ")).font(.caption.monospaced())
        }
        if let writes = i.writes, !writes.isEmpty {
          Text("Writes  " + writes.joined(separator: ", ")).font(.caption.monospaced())
        }
        if let target = i.target { Button("Go to " + target) { studio.go(target) } }
        if let semantic = studio.current?.semantic {
          if semantic.status == "modeled" {
            let accesses = (semantic.ir ?? []).filter { $0.reachable == true && $0.memoryAccess != nil }
            if !accesses.isEmpty {
              Menu("Stack layout") {
                ForEach(accesses.sorted {
                  ($0.memoryAccess?.entryRelativeOffset ?? 0) < ($1.memoryAccess?.entryRelativeOffset ?? 0)
                }, id: \.address) { entry in
                  if let m = entry.memoryAccess {
                    Button("SP \(m.entryRelativeOffset), \(m.bytes) B · \(m.access) at \(entry.address)") {
                      studio.go(entry.address)
                    }
                  }
                }
              }
            }
          }
          if let ir = semantic.ir?.first(where: { $0.address == i.address }),
             let bytes = ir.bytes, let offset = ir.fileOffset {
            Text("Lifted " + ir.op + " from " + bytes + " at file " + offset)
              .font(.caption.monospaced()).textSelection(.enabled)
          }
          StackEffectView(semantic: semantic, instruction: i.address, visit: studio.go)
        }
      }
      Divider()
      if let f = studio.current {
        if let signature = studio.report?.notes?.first(where: {
          $0.address == f.address && $0.kind == "signature"
        }) {
          Text("User signature  " + signature.text).font(.caption.monospaced()).textSelection(.enabled)
        }
        if let defs = f.semantic?.ssa {
          let vars = defs.filter { $0.address == studio.active }
          if !vars.isEmpty {
            Menu("Variable uses") {
              ForEach(vars, id: \.id) { v in
                let sites = (f.semantic?.references ?? []).filter { $0.definition == v.id }
                Menu(v.id) {
                  if sites.isEmpty { Text("No uses in this model") }
                  ForEach(Array(sites.enumerated()), id: \.offset) { _, u in
                    Button(u.user + " at " + u.address) { studio.go(u.address) }
                  }
                }
              }
            }
          }
        }
        if let issues = f.semantic?.diagnostics, !issues.isEmpty {
          Menu("Unresolved operations (\(issues.count))") {
            ForEach(Array(issues.enumerated()), id: \.offset) { _, issue in
              Button(issue.address + "   " + issue.reason) { studio.go(issue.address) }
            }
          }
        }
        Label("Control flow", systemImage: "point.3.connected.trianglepath.dotted").font(.headline)
        Text("\(f.cfg.nodes.count) blocks  ·  \(f.cfg.edges.count) edges").font(.caption)
          .foregroundStyle(.secondary)
        FlowView(f: f, selected: studio.active, visit: studio.go)
      }
      Divider()
      Label("References", systemImage: "arrow.triangle.branch").font(.headline)
      let refs = (studio.report?.xrefs ?? []).filter {
        $0.from == studio.active || $0.to == studio.active
      }
      if refs.isEmpty { Text("No direct references").foregroundStyle(.secondary).font(.caption) }
      ForEach(Array(refs.prefix(25).enumerated()), id: \.offset) { _, r in
        Button(r.kind + "  " + r.from + " → " + r.to) {
          studio.go(r.from == studio.active ? r.to : r.from)
        }.buttonStyle(.link).font(.caption.monospaced())
      }
      if studio.savedID != nil {
        Divider()
        TextField("Annotation", text: $note)
        HStack {
          Menu("Save annotation") {
            Button("Comment") { studio.note("comment", note) }
            Button("Bookmark") { studio.note("bookmark", note) }
            Button("Rename function") { studio.note("name", note) }
          }.disabled(note.isEmpty)
        }
        ForEach((studio.report?.notes ?? []).filter { $0.address == studio.active }, id: \.kind) {
          n in Text(n.text).font(.caption)
        }
      }
      Spacer()
    }.padding(14).frame(minWidth: 190, idealWidth: 240, maxWidth: 350, alignment: .topLeading)
  }
}
struct Workbench: View {
  @ObservedObject var studio: Studio
  @FieldState private var buildTarget: BuildTarget?
  @FieldState private var declarationTarget: DeclarationTarget?
  @FieldState private var showDiff = false
  @FieldState private var showActivity = false
  @FieldState private var showEfficiency = false
  @FieldState private var showMemoryProof = false
  @Environment(\.openWindow) private var openWindow
  @FieldState private var showDependencies = false
  @FieldState private var address = ""
  @AppStorage("appearance") var appearance = GutsTheme.name
  @ObservedObject private var theme = ThemeLibrary.shared
  @Environment(\.accessibilityReduceMotion) private var reducedMotion
  @FieldState private var visible = false
  @FieldState private var intro = false
  @FieldState private var consideredIntro = false
  private var themed: Bool { isGuts || appearance == "Custom" }
  private var moving: Bool {
    theme.media.animates(visible: visible, reducedMotion: reducedMotion, analyzing: studio.busy)
  }
  private var isGuts: Bool { appearance == GutsTheme.name }
  @AppStorage("partialView") private var partialView = PartialView.bestEffort
  // Nil for a function whose body is already complete.
  private var partialRequest: BestEffortRequest? {
    studio.current.flatMap { $0.isPartial ? studio.bestEffortRequest(for: $0, typed: partialView == .typed) : nil }
  }
  var body: some View {
    VStack(spacing: 0) {
      if isGuts { GutsMasthead() }
      if studio.report?.outdated == true { OutdatedBar(studio: studio) }
      if let language = studio.report?.language {
        LanguageWorkspace(studio: studio, snapshot: language).id(studio.documentName)
      } else if let lua = studio.report?.lua {
        LuaWorkspace(studio: studio, snapshot: lua).id(studio.documentName)
      } else if let r = studio.report {
        HSplitView {
          Navigator(studio: studio)
            .scrollContentBackground(themed ? .hidden : .automatic)
            .background {
              if themed {
                GutsTheme.plum
                ThemeArtwork(paths: theme.media.sidebar.isEmpty && theme.media.panelWallpaper
                  ? theme.media.backgrounds : theme.media.sidebar, options: theme.media, moving: moving)
              }
            }
          VStack(alignment: .leading, spacing: 0) {
            HStack {
              Image(systemName: "cpu")
              Text(studio.documentName).bold()
              Spacer()
              Text(r.info.architecture).font(.caption.monospaced()).foregroundStyle(themed ? theme.media.tint : violet)
            }.padding(12)
            Picker("View", selection: $studio.tab) {
              ForEach(["Assembly", "Hex", "Pseudocode", "IR", "SSA", "Coverage"] + (r.antiCheatTriage == nil ? [] : ["Triage"]), id: \.self) { Text($0) }
            }.pickerStyle(.segmented).padding(.horizontal, 10)
            if let f = studio.current {
              HStack {
                Text(f.summary)
                  .font(mono).foregroundStyle(themed ? theme.media.tint : violet)
                Spacer()
                if studio.tab == "Pseudocode", f.integerLeafLines != nil || f.stackFunctionLines != nil || f.bufferFunctionLines != nil || f.floatingPointLines != nil {
                  Button("Build recovered C") {
                    buildTarget = BuildTarget(name:f.name,architecture:r.info.architecture,
                      floating:f.floatingPointLines != nil,lines:f.displayLines,
                      original:r.instructions.filter { ins in
                        guard let pc=UInt64(ins.address.dropFirst(2),radix:16),
                              let start=UInt64(f.address.dropFirst(2),radix:16),
                              let end=UInt64(f.end.dropFirst(2),radix:16) else { return false }
                        return pc>=start && pc<end
                      }.map { .init(address:$0.address,mnemonic:$0.mnemonic,operands:$0.operands) })
                  }
                  Button("Copy C") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(f.displayLines.map(\.text).joined(separator: "\n") + "\n", forType: .string)
                  }
                }
                if let project = studio.savedID {
                  Button("Edit declaration…") {
                    declarationTarget = DeclarationTarget(project: project, function: f, notes: r.notes ?? [])
                  }
                }
              }.padding(10)
                .sheet(item: $buildTarget) { target in RecoveredBuildView(target:target) }
                .sheet(item: $declarationTarget) { target in
                  DeclarationEditor(studio: studio, target: target)
                }
            }
            if studio.tab == "Triage", let triage = r.antiCheatTriage {
              PEComparisonWorkspace(snapshot: r, triage: triage) { address, isFunction in
                studio.tab = isFunction ? "Assembly" : "Hex"
                studio.go(address)
              }.id(triage.sha256)
            } else if studio.tab == "Hex" {
              HexView(studio: studio)
            } else if studio.tab == "Coverage" {
              CoverageView(function: studio.current, architecture: r.info.architecture) { address in
                studio.tab = "Assembly"
                studio.go(address)
              }
            } else if studio.tab == "Pseudocode", partialView != .blocks, let request = partialRequest {
              PartialHeader(loader: studio.bestEffort, key: request.key, view: $partialView)
              BestEffortPane(studio: studio, loader: studio.bestEffort, request: request, view: $partialView)
            } else {
              if studio.tab == "Pseudocode", partialRequest != nil {
                PartialBanner(listing: nil, view: $partialView)
              } else if studio.tab == "Pseudocode", studio.current?.isPartial == true {
                Text("Partial analysis · block-local expressions")
                  .font(.caption).foregroundStyle(.orange).padding(.horizontal, 12)
              }
              ScrollViewReader { proxy in
                ScrollView([.vertical, .horizontal]) {
                  LazyVStack(alignment: .leading, spacing: 1) {
                    if studio.tab == "SSA" {
                      if let definitions = studio.current?.semantic?.ssa, !definitions.isEmpty {
                        ForEach(definitions, id: \.id) { d in
                          Button(d.address + "   " + d.expression) { studio.go(d.address) }
                            .fixedSize(horizontal: true, vertical: false)
                            .font(mono).foregroundStyle(
                              d.address == studio.active ? violet : .primary
                            )
                            .buttonStyle(.plain).id(d.id)
                        }
                      } else {
                        Text("SSA unavailable for this function or snapshot").font(.caption)
                          .padding()
                      }
                    } else if studio.tab == "IR" {
                      if let rows = studio.current?.semantic?.ir, !rows.isEmpty {
                        ForEach(rows, id: \.address) { row in
                          Button {
                            studio.go(row.address)
                          } label: {
                            Text(
                              row.address + "   " + row.op + "   "
                                + row.writes.joined(separator: ", ") + "   "
                                + row.operands.joined(separator: ", ")
                            ).font(mono).fixedSize(horizontal: true, vertical: false)
                              .foregroundStyle(row.address == studio.active ? violet : .primary)
                          }.buttonStyle(.plain).id(row.address)
                        }
                      } else {
                        Text("IR unavailable for this function or snapshot").font(.caption)
                          .padding()
                      }
                    } else if studio.tab == "Pseudocode" {
                      if let selected = studio.current {
                        ForEach(selected.switches ?? [], id: \.dispatch) { item in
                          DisclosureGroup("switch (" + item.selector + ")  ·  " + String(item.cases.count) + " cases") {
                            ForEach(item.cases, id: \.value) { entry in
                              if let target = entry.target {
                                Button("case " + String(entry.value) + ":  " + target) {
                                  studio.tab = "Assembly"
                                  studio.go(target)
                                }
                              } else {
                                Text("case " + String(entry.value) + ":  unresolved")
                                  .foregroundStyle(.secondary)
                              }
                            }
                            Button("default:  " + item.defaultTarget) {
                              studio.tab = "Assembly"
                              studio.go(item.defaultTarget)
                            }
                          }.font(mono).padding(.horizontal, 10)
                        }
                        PseudocodeDeclarations(address: selected.address, notes: r.notes ?? [])
                      }
                      ForEach(
                        Array((studio.current?.displayLines ?? []).enumerated()), id: \.offset
                      ) { row, line in
                        let reason = studio.current?.blocker(at: line.address)
                        HStack {
                          Text(line.address + "   " + (studio.current?.declarationLines?[line.address] ?? line.text)).font(mono)
                          if let reason {
                            Image(systemName: "questionmark.circle").foregroundStyle(.orange)
                              .help(reason).accessibilityLabel(reason)
                          }
                        }
                          .fixedSize(horizontal: true, vertical: false)
                          .padding(3).background(
                            line.address == studio.active ? violet.opacity(0.17) : Color.clear
                          )
                          .contentShape(Rectangle()).onTapGesture {
                            if reason != nil { studio.tab = "Assembly" }
                            studio.go(line.address)
                          }
                          .contextMenu {
                            Button("Show assembly") {
                              studio.go(line.address)
                              studio.tab = "Assembly"
                            }
                          }
                          .id(row)
                      }
                    } else {
                      ForEach(r.instructions) { i in
                        HStack(spacing: 14) {
                          Text(i.address).foregroundStyle(.secondary)
                          Text(i.bytes).frame(minWidth: 88, alignment: .leading).foregroundStyle(
                            .secondary)
                          if studio.tab == "Assembly" {
                            Text(i.mnemonic).foregroundStyle(themed ? theme.media.tint : violet)
                            Text(i.operands)
                          } else {
                            Text("file " + i.offset)
                          }
                        }
                        // Rows sit in a two-axis ScrollView. Without a fixed
                        // single-line width, the lazy stack proposed the first
                        // row's width and later addresses and operands wrapped.
                        .fixedSize(horizontal: true, vertical: false)
                        .font(mono).padding(.horizontal, 10).padding(.vertical, 3).frame(
                          maxWidth: .infinity, alignment: .leading
                        )
                        .background(i.address == studio.active ? violet.opacity(0.17) : Color.clear)
                        .contentShape(Rectangle()).onTapGesture { studio.go(i.address) }.id(
                          i.address)
                      }
                    }
                  }
                }.onChange(of: studio.active, initial: true) { _, v in
                  if studio.tab == "Pseudocode",
                    let i = studio.current?.displayLines.firstIndex(where: { $0.address == v })
                  {
                    proxy.scrollTo(i, anchor: .center)
                  } else if studio.tab == "SSA",
                    let def = studio.current?.semantic?.ssa?.first(where: { $0.address == v })
                  {
                    proxy.scrollTo(def.id, anchor: .center)
                  } else {
                    proxy.scrollTo(v, anchor: .center)
                  }
                }
              }
            }
          }.frame(minWidth: 370, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          Inspector(studio: studio)
            .background(isGuts ? GutsTheme.plum : Color.clear)
        }
      } else if themed {
        SleeveWelcome(options: theme.media, moving: moving && !intro, guts: isGuts, pick: studio.pick)
      } else {
        VStack(spacing: 16) {
          Image(systemName: isGuts ? "star" : "waveform.path.ecg.rectangle").font(.system(size: 54, weight: .thin))
            .foregroundStyle(themed ? theme.media.tint : violet)
          Text("GHOST").font(.system(size: 32, weight: .semibold, design: .monospaced)).tracking(6)
          Text("Drop an executable to inspect its machine code.").foregroundStyle(.secondary)
          Button("Open binary…", action: studio.pick).controlSize(.large)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      Divider()
      DisclosureGroup(
        "Diagnostics  ·  " + (studio.busy ? "Analyzing" : "\(studio.logs.count) events")
      ) {
        ScrollView {
          Text(studio.logs.suffix(40).joined(separator: "\n")).font(.caption.monospaced()).frame(
            maxWidth: .infinity, alignment: .leading
          ).textSelection(.enabled)
        }.frame(height: 88)
      }.padding(9)
      if let latest = studio.logs.last {
        Text(latest).font(.caption.monospaced()).lineLimit(1).frame(
          maxWidth: .infinity, alignment: .leading
        ).padding(.horizontal, 10).padding(.bottom, 6)
      }
    }.frame(minWidth: 850, minHeight: 530)
      .background(ThemeWindowVisibility(visible: $visible))
      .overlay {
        if intro && themed && studio.report == nil && !studio.busy && !reducedMotion {
          SleeveIntro(options: theme.media, moving: moving, guts: isGuts) {
            withAnimation(.easeOut(duration: 0.16)) { intro = false }
          }.transition(.opacity)
        }
      }
      .task(id: visible) {
        guard visible, !consideredIntro else { return }
        consideredIntro = true
        guard themed, theme.media.showIntro, moving, studio.report == nil, !studio.busy else { return }
        withAnimation(.easeIn(duration: 0.22)) { intro = true }
        do { try await Task.sleep(for: .seconds(2.8)) } catch { intro = false; return }
        withAnimation(.easeOut(duration: 0.3)) { intro = false }
      }
      .onChange(of: studio.busy) { _, busy in if busy { intro = false } }
      .sheet(isPresented: $showMemoryProof) { MemoryProofView() }
      .sheet(isPresented: $showDependencies) { DependencyView(studio: studio) }
      .sheet(isPresented: $showActivity) { ActivityView() }
      .sheet(isPresented: $showEfficiency) { EfficiencyView() }
      .onAppear {
        // Verification hook: open a workspace at launch for screenshot tests.
        if ProcessInfo.processInfo.environment["GHOST_UI_OPEN"] == "efficiency" { showEfficiency = true }
      }
      .toolbar {
        Button {
          showMemoryProof = true
        } label: {
          Label("Memory Proof", systemImage: "checkmark.seal")
        }
        Button {
          showActivity = true
        } label: {
          Label("MCP Activity", systemImage: "list.bullet.rectangle")
        }
        Button {
          showEfficiency = true
        } label: {
          Label("Efficiency", systemImage: "gauge.with.dots.needle.67percent")
        }

        Button { openWindow(id: "comparison-inspector") } label: {
          Label("Disagreement Inspector", systemImage: "square.split.2x1")
        }
        Button(action: studio.pick) { Label("Open", systemImage: "folder") }
        Button {
          if let project = studio.savedID {
            openWindow(
              id: "research",
              value:
                ResearchWindowContext(
                  project: project, documentName: studio.documentName, anchor: studio.active))
          }
        } label: {
          Label("Evidence", systemImage: "tray.full")
        }
        .disabled(studio.savedID == nil || studio.report?.language != nil)
        if studio.report?.lua == nil && studio.report?.language == nil {
          Button {
            showDependencies = true
          } label: {
            Label("Dependencies", systemImage: "point.3.connected.trianglepath.dotted")
          }.disabled(studio.current?.semantic?.ssa?.isEmpty != false)

          Button {
            showDiff = true
          } label: {
            Label("Compare saved functions", systemImage: "arrow.left.arrow.right")
          }.disabled(studio.savedID == nil || studio.current == nil)
          Button(action: studio.back) { Label("Back", systemImage: "chevron.left") }
          Button(action: studio.forward) { Label("Forward", systemImage: "chevron.right") }
          TextField("Go to address", text: $address).frame(width: 145).onSubmit {
            studio.go(address)
          }
        }
        if studio.busy {
          if themed {
            if theme.media.loading.isEmpty {
              VioletDisc(moving: moving, intensity: theme.media.intensity).frame(width: 21, height: 21)
            } else {
              ThemeArtwork(paths: theme.media.loading, options: theme.media, moving: moving,
                           decorativeOverlay: false).frame(width: 22, height: 22)
            }
          } else { ProgressView().controlSize(.small) }
          Button("Cancel", action: studio.cancel)
        }
        Button(action: studio.approve) { Label("Approve for MCP", systemImage: "lock.open") }
          .disabled(studio.file == nil)
        SettingsLink { Label("Settings", systemImage: "slider.horizontal.3") }
      }
      .sheet(isPresented: $showDiff) { DiffView(studio: studio) }
      .dropDestination(for: URL.self) { urls, _ in
        guard let url = urls.first else { return false }
        studio.open(url)
        return true
      }
      .modifier(WorkspaceAppearance())
  }
}

struct HexView: View {
  @ObservedObject var studio: Studio
  @FieldState private var page = 0
  private let pageSize = 512
  var body: some View {
    let start = page * pageSize
    let count = studio.data.count
    VStack(alignment: .leading) {
      HStack {
        Button("Previous") { page -= 1 }.disabled(page == 0)
        Text(String(format: "File offset  0x%x", start)).font(.caption.monospaced())
        Button("Next") { page += 1 }.disabled(start + pageSize >= count)
      }.padding(8)
      ScrollView([.horizontal, .vertical]) {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(Array(stride(from: start, to: min(start + pageSize, count), by: 16)), id: \.self)
          { off in
            let bytes = studio.data[off..<min(off + 16, count)]
            let hex = bytes.map { String(format: "%02x", $0) }.joined(separator: " ")
            let ascii = String(
              bytes.map { Character(UnicodeScalar($0 >= 32 && $0 < 127 ? $0 : 46)) })
            Text(String(format: "%08x   ", off) + hex + "   " + ascii).font(mono).textSelection(
              .enabled
            )
            .foregroundStyle(
              off / 16 == (studio.fileOffset(studio.active) ?? -16) / 16 ? violet : .primary)
          }
        }.padding(8)
      }.frame(maxHeight: .infinity, alignment: .top)
    }.onChange(of: studio.active, initial: true) { _, v in
      page = (studio.fileOffset(v) ?? 0) / pageSize
    }
  }
}
