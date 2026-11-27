import SwiftUI

private struct RecordPage<Row: Decodable>: Decodable {
  let items: [Row]
  let total: Int
  let next: Int?
}

private struct EvidenceRecord: Decodable, Identifiable {
  struct Observation: Decodable {
    struct Operation: Decodable { let mnemonic, operands, bytes, type: String? }
    let confidence: String
    let decoder: String?
    let operation: Operation
    var label: String {
      if let mnemonic = operation.mnemonic {
        return [mnemonic, operation.operands ?? ""].joined(separator: " ")
      }
      return operation.type ?? "Observation"
    }
  }

  let id, anchor, architecture, sourceSha256, note, author, capturedAt, revisedAt: String
  let revision: Int
  let shared: Bool
  let observation: Observation
}

private struct InvestigationRecord: Decodable, Identifiable {
  let id, title, objective, author: String
  let shared: Bool
}

private struct InvestigationReport: Decodable {
  struct Hypothesis: Decodable, Identifiable {
    let id, claim, status, author, note: String
    let revision: Int
  }
  struct Link: Decodable {
    let hypothesis, evidence, relation, author: String
    let evidenceRevision: Int
  }
  struct Checkpoint: Decodable, Identifiable {
    let id, label, author, createdAt: String
  }

  let investigation: InvestigationRecord
  let hypotheses: RecordPage<Hypothesis>
  let links: RecordPage<Link>
  let checkpoints: RecordPage<Checkpoint>
  let competingEvidence: [String]
  let progress: [String: Int]
}

private func records<Row: Decodable>(_ command: [String], as: Row.Type) async throws -> Row {
  let data = try await run("ghost-project", command)
  try Task.checkCancellation()
  return try JSONDecoder().decode(Row.self, from: data)
}

struct ResearchWindowContext: Codable, Hashable {
  let project: String
  let documentName: String
  let anchor: String
}

struct EvidenceWindow: View {
  let context: ResearchWindowContext
  @Environment(\.dismissWindow) private var dismissWindow

  var body: some View {
    EvidenceView(
      project: context.project, documentName: context.documentName,
      initialAnchor: context.anchor, close: { dismissWindow(id: "research", value: context) })
  }
}

struct EvidenceView: View {
  let project, documentName, initialAnchor: String

  let close: () -> Void
  @FieldState private var section = "Evidence"
  @FieldState private var author = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(alignment: .firstTextBaseline) {
        VStack(alignment: .leading, spacing: 4) {
          Text("Research records").font(.title2.weight(.semibold))
          Text(documentName).font(.caption.monospaced()).foregroundStyle(.secondary)
        }
        Spacer()
        Picker("Research records", selection: $section) {
          Text("Evidence").tag("Evidence")
          Text("Investigations").tag("Investigations")
        }.pickerStyle(.segmented).labelsHidden().fixedSize()
      }
      Divider()
      if section == "Evidence" {
        EvidenceBrowser(project: project, initialAnchor: initialAnchor, author: author)
      } else {
        InvestigationBrowser(project: project, author: author)
      }
      Divider()
      HStack {
        TextField("Author label for new records", text: $author)
          .frame(maxWidth: 320)
          .help("A local attribution label recorded with each edit")
        Spacer()
        Button("Done", action: close).keyboardShortcut(.cancelAction)
      }
    }.padding(18).frame(minWidth: 790, minHeight: 510)
  }
}

private struct EvidenceBrowser: View {
  let project, initialAnchor, author: String

  @FieldState private var page: RecordPage<EvidenceRecord>?
  @FieldState private var search = ""
  @FieldState private var query = ""
  @FieldState private var selected: String?
  @FieldState private var anchor = ""
  @FieldState private var note = ""
  @FieldState private var revisionNote = ""
  @FieldState private var history: RecordPage<Revision>?
  @FieldState private var offset = 0
  @FieldState private var busy = false
  @FieldState private var failure = ""
  @FieldState private var showShare = false

  private struct Revision: Decodable, Identifiable {
    let revision: Int
    let note, author, createdAt: String
    var id: Int { revision }
  }

  private var record: EvidenceRecord? { page?.items.first { $0.id == selected } }
  private var hasAuthor: Bool { !author.trimmingCharacters(in: .whitespaces).isEmpty }
  private var lookup: String { query + "#" + String(offset) }

  var body: some View {
    HStack(alignment: .top, spacing: 14) {
      VStack(spacing: 8) {
        HStack {
          TextField("Search notes or locations", text: $search).onSubmit(searchNotes)
          Button("Search", action: searchNotes)
        }
        if page?.items.isEmpty == true {
          ContentUnavailableView("No evidence records", systemImage: "tray")
        } else {
          List(selection: $selected) {
            ForEach(page?.items ?? []) { row in
              VStack(alignment: .leading, spacing: 4) {
                Text(row.anchor + "   " + row.observation.label).font(.body.monospaced())
                  .lineLimit(1)
                Text(row.note.isEmpty ? row.observation.confidence : row.note)
                  .foregroundStyle(.secondary).font(.caption).lineLimit(1)
              }.tag(row.id)
            }
          }
        }
        HStack {
          Button("Previous") { offset = max(0, offset - 32) }.disabled(offset == 0)
          Spacer()
          Text("\(page?.total ?? 0) records").font(.caption.monospaced()).foregroundStyle(
            .secondary)
          Spacer()
          Button("Next") { if let next = page?.next { offset = next } }.disabled(page?.next == nil)
        }
      }.frame(width: 308)
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if let record { detail(record) }
          Text("Capture observation").font(.headline)
          TextField("Instruction address or Lua syntax node ID", text: $anchor)
            .font(.body.monospaced())
          TextEditor(text: $note).frame(minHeight: 45, maxHeight: 64).accessibilityLabel(
            "Optional annotation")
          Button("Capture", action: capture).disabled(busy || !hasAuthor || anchor.isEmpty)
          if !failure.isEmpty { Text(failure).foregroundStyle(.secondary).textSelection(.enabled) }
        }.padding(.leading, 14).frame(maxWidth: .infinity, alignment: .leading)
      }.frame(minWidth: 380)
    }
    .onAppear { anchor = initialAnchor }
    .task(id: lookup) { await load() }
    .onChange(of: selected) { _, _ in
      revisionNote = record?.note ?? ""
      history = nil
    }
    .alert("Share evidence and its revision history?", isPresented: $showShare, presenting: record)
    { row in
      Button("Share") { setSharing(row, true) }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("Authorized MCP clients with access to this project can read this record and its notes.")
    }
  }

  private func detail(_ row: EvidenceRecord) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(row.anchor).font(.title3.monospaced())
        Spacer()
        Text(row.shared ? "Shared for MCP" : "Private")
          .foregroundStyle(row.shared ? Color.accentColor : .secondary)
      }
      Text(row.observation.label).font(.body.monospaced()).textSelection(.enabled)
      if let bytes = row.observation.operation.bytes {
        Text(bytes).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
      }
      Text(
        [row.architecture, row.observation.decoder, row.observation.confidence]
          .compactMap { $0 }.joined(separator: " · ")
      ).font(.caption).foregroundStyle(.secondary)
      DisclosureGroup("Snapshot reference") {
        Text(row.sourceSha256).font(.caption2.monospaced()).textSelection(.enabled)
        Text(row.capturedAt).font(.caption).foregroundStyle(.secondary)
      }
      Divider()
      Text("Analyst annotation").font(.headline)
      Text("Revision \(row.revision) by \(row.author)").font(.caption).foregroundStyle(.secondary)
      TextEditor(text: $revisionNote).frame(minHeight: 45, maxHeight: 64).accessibilityLabel(
        "Annotation")
      HStack {
        Button("Save revision") { revise(row) }
          .disabled(busy || !hasAuthor || revisionNote == row.note)
        Button("History") { loadHistory(row) }.disabled(busy)
        Spacer()
        Button(row.shared ? "Make private" : "Share for MCP") {
          if row.shared { setSharing(row, false) } else { showShare = true }
        }.disabled(busy)
      }
      if let history {
        Text("Latest \(history.items.count) revisions").font(.caption).foregroundStyle(.secondary)
        ForEach(history.items) { revision in
          VStack(alignment: .leading, spacing: 3) {
            Text("\(revision.revision)   \(revision.author)   \(revision.createdAt)")
              .font(.caption2.monospaced()).foregroundStyle(.secondary)
            Text(revision.note).font(.caption).textSelection(.enabled)
          }
        }
      }
      Divider()
    }
  }

  private func searchNotes() {
    if query == search && offset == 0 { Task { await load() } }
    query = search
    offset = 0
  }

  private func load(select: String? = nil) async {
    do {
      let result = try await records(
        ["evidence-list", project, query, String(offset)], as: RecordPage<EvidenceRecord>.self)
      page = result
      if let select, result.items.contains(where: { $0.id == select }) {
        selected = select
      } else if !result.items.contains(where: { $0.id == selected }) {
        selected = result.items.first?.id
      }
      if select != nil { revisionNote = record?.note ?? "" }
      failure = ""
    } catch {
      if !Task.isCancelled { failure = error.localizedDescription }
    }
  }

  private func capture() {
    perform {
      let row = try await records(
        ["evidence-capture", project, anchor, note, author], as: EvidenceRecord.self)
      query = ""
      search = ""
      offset = 0
      note = ""
      await load(select: row.id)
    }
  }

  private func revise(_ row: EvidenceRecord) {
    perform {
      _ = try await records(
        ["evidence-revise", project, row.id, String(row.revision), revisionNote, author],
        as: EvidenceRecord.self)
      history = nil
      await load(select: row.id)
    }
  }

  private func loadHistory(_ row: EvidenceRecord) {
    perform {
      let result = try await records(
        ["evidence-history", project, row.id], as: RecordPage<Revision>.self)
      if selected == row.id { history = result }
    }
  }

  private func setSharing(_ row: EvidenceRecord, _ shared: Bool) {
    perform {
      _ = try await run(
        "ghost-project", ["evidence-share", project, row.id, shared ? "on" : "off"])
      await load(select: row.id)
    }
  }

  private func perform(_ action: @escaping () async throws -> Void) {
    busy = true
    Task {
      defer { busy = false }
      do { try await action() } catch { failure = error.localizedDescription }
    }
  }
}

private struct InvestigationBrowser: View {
  let project, author: String

  @FieldState private var page: RecordPage<InvestigationRecord>?
  @FieldState private var report: InvestigationReport?
  @FieldState private var selected: String?
  @FieldState private var title = ""
  @FieldState private var objective = ""
  @FieldState private var claim = ""
  @FieldState private var checkpoint = ""
  @FieldState private var busy = false
  @FieldState private var failure = ""
  @FieldState private var showShare = false
  @FieldState private var detailOffset = 0

  private var hasAuthor: Bool { !author.trimmingCharacters(in: .whitespaces).isEmpty }
  private var requestKey: String { (selected ?? "") + "#" + String(detailOffset) }

  var body: some View {
    HStack(alignment: .top, spacing: 14) {
      VStack(alignment: .leading, spacing: 8) {
        if page?.items.isEmpty == true {
          ContentUnavailableView("No investigations", systemImage: "folder")
        } else {
          List(selection: $selected) {
            ForEach(page?.items ?? []) { row in
              VStack(alignment: .leading, spacing: 4) {
                Text(row.title)
                Text(row.shared ? "Shared for MCP" : "Private").font(.caption)
                  .foregroundStyle(.secondary)
              }.tag(row.id)
            }
          }
        }
        TextField("Investigation title", text: $title)
        TextEditor(text: $objective).frame(minHeight: 45, maxHeight: 64).accessibilityLabel(
          "Objective")
        Button("Create investigation", action: create)
          .disabled(busy || title.isEmpty || objective.isEmpty || !hasAuthor)
      }.padding(.trailing, 10).frame(minWidth: 290, idealWidth: 310)
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if let report { reportView(report) }
          if !failure.isEmpty { Text(failure).foregroundStyle(.secondary).textSelection(.enabled) }
        }.padding(.leading, 14).frame(maxWidth: .infinity, alignment: .leading)
      }.frame(minWidth: 390)
    }
    .task { await loadInventory() }
    .onChange(of: selected) { _, _ in detailOffset = 0 }
    .task(id: requestKey) { await loadReport() }
    .alert("Share this investigation?", isPresented: $showShare) {
      Button("Share") { if let selected { setSharing(selected, true) } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "Authorized MCP clients with project access can read the investigation, its hypotheses, and links to shared evidence."
      )
    }
  }

  private func reportView(_ value: InvestigationReport) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text(value.investigation.title).font(.title3.weight(.semibold))
        Spacer()
        Button(value.investigation.shared ? "Make private" : "Share for MCP") {
          if value.investigation.shared {
            setSharing(value.investigation.id, false)
          } else {
            showShare = true
          }
        }.disabled(busy)
      }
      Text(value.investigation.objective).textSelection(.enabled)
      Divider()
      Text("Hypotheses").font(.headline)
      ForEach(value.hypotheses.items) { hypothesis in
        VStack(alignment: .leading, spacing: 3) {
          Text(hypothesis.claim).textSelection(.enabled)
          Text("\(hypothesis.status.capitalized) · \(hypothesis.author) · r\(hypothesis.revision)")
            .font(.caption.monospaced()).foregroundStyle(.secondary)
          if value.competingEvidence.contains(hypothesis.id) {
            Text("Supporting and contradictory evidence").font(.caption).foregroundStyle(.secondary)
          }
        }
      }
      HStack {
        TextField("New hypothesis", text: $claim)
        Button("Add") { addHypothesis(value.investigation.id) }
          .disabled(busy || claim.isEmpty || !hasAuthor)
      }
      if !value.links.items.isEmpty {
        Text("Evidence links").font(.headline)
        ForEach(Array(value.links.items.enumerated()), id: \.offset) { _, link in
          Text("\(link.relation)   \(link.evidence)   r\(link.evidenceRevision)")
            .font(.caption.monospaced()).textSelection(.enabled)
        }
      }
      Text("Checkpoints").font(.headline)
      ForEach(value.checkpoints.items) { item in
        Text(item.label + "   " + item.createdAt).font(.caption.monospaced()).textSelection(
          .enabled)
      }
      HStack {
        TextField("Checkpoint label", text: $checkpoint)
        Button("Save checkpoint") { saveCheckpoint(value.investigation.id) }
          .disabled(busy || checkpoint.isEmpty || !hasAuthor)
      }
      HStack {
        Button("Previous") { detailOffset = max(0, detailOffset - 32) }.disabled(detailOffset == 0)
        Button("Next") {
          if let next = [value.hypotheses.next, value.links.next, value.checkpoints.next]
            .compactMap({ $0 }).min()
          {
            detailOffset = next
          }
        }.disabled(
          value.hypotheses.next == nil && value.links.next == nil && value.checkpoints.next == nil)
      }
    }
  }

  private func loadInventory(select newSelection: String? = nil) async {
    do {
      page = try await records(
        ["investigation-list", project, "0", "128"],
        as: RecordPage<InvestigationRecord>.self)
      selected = newSelection ?? selected ?? page?.items.first?.id
      failure = ""
    } catch { if !Task.isCancelled { failure = error.localizedDescription } }
  }

  private func loadReport() async {
    guard let selected else {
      report = nil
      return
    }
    do {
      let offset = detailOffset
      let result = try await records(
        ["investigation-report", project, selected, String(offset)],
        as: InvestigationReport.self)
      if self.selected == selected && detailOffset == offset {
        report = result
        failure = ""
      }
    } catch { if !Task.isCancelled { failure = error.localizedDescription } }
  }

  private func create() {
    mutate {
      let created = try await records(
        ["investigation-create", project, title, objective, author], as: InvestigationRecord.self)
      title = ""
      objective = ""
      await loadInventory(select: created.id)
    }
  }

  private func addHypothesis(_ id: String) {
    mutate {
      _ = try await run("ghost-project", ["investigation-hypothesis", project, id, claim, author])
      claim = ""
    }
  }

  private func saveCheckpoint(_ id: String) {
    mutate {
      _ = try await run(
        "ghost-project", ["investigation-checkpoint", project, id, checkpoint, author])
      checkpoint = ""
    }
  }

  private func setSharing(_ id: String, _ shared: Bool) {
    mutate {
      _ = try await run(
        "ghost-project", ["investigation-share", project, id, shared ? "on" : "off"])
    }
  }

  private func mutate(_ action: @escaping () async throws -> Void) {
    busy = true
    Task {
      defer { busy = false }
      do {
        try await action()
        await loadInventory()
        await loadReport()
      } catch { failure = error.localizedDescription }
    }
  }
}
