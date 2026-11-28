import AppKit
import Darwin
import SwiftUI
import UniformTypeIdentifiers

struct ComparisonReport: Decodable {
  struct Invalid: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
  }
  struct FunctionAddresses: Decodable {
    let matching, onlyReference, onlyGhost: [UInt64]
  }
  struct Instructions: Decodable {
    let llvmStarts, ghostStarts, intersection: Int
    let onlyLLVM, onlyGhost: [UInt64]
    let matching: [UInt64]?
  }
  struct Observation: Decodable {
    let referenceStarts, reportedStarts, matchingStarts: Int
    let functionStartAddresses: FunctionAddresses?
    let instructionStartAgreement: Instructions?
  }
  struct Row: Decodable {
    let architecture, optimization, module, objectSHA256: String
    let baseline, candidate: Observation
  }
  let archiveSHA256, compiler: String
  let cliSHA256: [String: String]
  let rows: [Row]
  static let maxBytes = 4 * 1024 * 1024

  static func read(_ url: URL) throws -> Self {
    let fd = Darwin.open(url.path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
    guard fd >= 0 else { throw Invalid("Could not open this local report.") }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? file.close() }
    var metadata = stat()
    guard fstat(fd, &metadata) == 0, (metadata.st_mode & S_IFMT) == S_IFREG,
      metadata.st_size <= maxBytes
    else { throw Invalid("Choose a regular JSON file of 4 MiB or less.") }
    var data = Data()
    while data.count <= maxBytes,
      let part = try file.read(upToCount: min(65536, maxBytes + 1 - data.count)), !part.isEmpty {
      data.append(part)
    }
    return try parse(data)
  }

  static func parse(_ data: Data) throws -> Self {
    guard data.count <= maxBytes else { throw Invalid("Comparison report exceeds 4 MiB.") }
    let report = try JSONDecoder().decode(Self.self, from: data)
    func digest(_ value: String?) -> Bool {
      guard let value, value.utf8.count == 64 else { return false }
      return value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    func label(_ value: String) -> Bool {
      !value.isEmpty && value.utf8.count <= 160 &&
        value.utf8.allSatisfy { (32...126).contains($0) }
    }
    guard report.rows.count <= 512, label(report.compiler), digest(report.archiveSHA256),
      digest(report.cliSHA256["baseline"]), digest(report.cliSHA256["candidate"])
    else { throw Invalid("Invalid comparison metadata.") }
    func validate(_ ref: Int, _ ghost: Int, _ match: Int, _ common: [UInt64]?,
                  _ missing: [UInt64]?, _ extra: [UInt64]?) throws {
      guard (0...10_000_000).contains(ref), (0...10_000_000).contains(ghost),
        (0...min(ref, ghost)).contains(match)
      else { throw Invalid("Inconsistent address counts.") }
      var seen = Set<UInt64>()
      for (count, list) in [(match, common), (ref-match, missing), (ghost-match, extra)] {
        guard let list else { continue }
        guard list.count == count, list.allSatisfy({ seen.insert($0).inserted })
        else { throw Invalid("Address lists disagree with counts or contain duplicate addresses.") }
      }
    }
    for row in report.rows {
      guard digest(row.objectSHA256), [row.architecture, row.module, row.optimization].allSatisfy(label)
      else { throw Invalid("Invalid build metadata.") }
      for o in [row.baseline, row.candidate] {
        let f = o.functionStartAddresses
        try validate(o.referenceStarts, o.reportedStarts, o.matchingStarts, f?.matching, f?.onlyReference, f?.onlyGhost)
        if let i = o.instructionStartAgreement {
          try validate(i.llvmStarts, i.ghostStarts, i.intersection, i.matching, i.onlyLLVM, i.onlyGhost)
        }
      }
    }
    return report
  }
}

struct ComparisonInspector: View {
  @FieldState private var report: ComparisonReport?
  @FieldState private var selection: Int? = nil
  @FieldState private var candidate = true
  @FieldState private var instructions = false
  @FieldState private var group = 0
  @FieldState private var message = ""
  @FieldState private var loading = false

  private func choose() {
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.json]
    guard panel.runModal() == .OK, let url = panel.url else { return }
    loading = true
    message = ""
    Task {
      do {
        let loaded = try await Task.detached(priority: .userInitiated) { try ComparisonReport.read(url) }.value
        report = loaded
        selection = loaded.rows.indices.first
      } catch {
        report = nil
        selection = nil
        message = error.localizedDescription
      }
      loading = false
    }
  }

  private func detail(_ row: ComparisonReport.Row, _ report: ComparisonReport) -> some View {
    let o = candidate ? row.candidate : row.baseline
    let f = o.functionStartAddresses
    let i = o.instructionStartAgreement
    let counts = instructions
      ? i.map { [$0.intersection, $0.llvmStarts - $0.intersection, $0.ghostStarts - $0.intersection] }
      : [o.matchingStarts, o.referenceStarts - o.matchingStarts, o.reportedStarts - o.matchingStarts]
    let lists: [[UInt64]?] = instructions ? [i?.matching, i?.onlyLLVM, i?.onlyGhost]
      : [f?.matching, f?.onlyReference, f?.onlyGhost]
    let labels = ["Matched", "Reference only", "GHOST only"]
    return VStack(alignment: .leading, spacing: 10) {
      Text(row.module + " · " + row.architecture + " · " + row.optimization).font(.headline)
      Picker("GHOST build", selection: $candidate) {
        Text("Baseline").tag(false)
        Text("Candidate").tag(true)
      }.pickerStyle(.segmented)
      Picker("Compare", selection: $instructions) {
        Text("Function starts").tag(false)
        Text("Instruction starts").tag(true)
      }.pickerStyle(.segmented)
      Text(instructions ? "GHOST disassembly compared with Apple otool -tv." :
            "GHOST function discovery compared with __TEXT,__text symbols from Apple nm -nm.")
      if let counts {
        Picker("Address set", selection: $group) {
          ForEach(0..<3) { index in Text(labels[index] + " (" + String(counts[index]) + ")").tag(index) }
        }.pickerStyle(.segmented)
        if counts[group] == 0 {
          Text("No addresses in this set.").foregroundStyle(.secondary)
        } else if let addresses = lists[group] {
          List(addresses, id: \.self) { address in
            Text("0x" + String(address, radix: 16)).font(.body.monospaced()).textSelection(.enabled)
          }
        } else {
          Text("The report records the count only.").foregroundStyle(.secondary)
        }
      } else { Text("Instruction-start comparison was unmeasured in this report.").foregroundStyle(.secondary) }
      Spacer(minLength: 0)
      Text("Address agreement covers starts only. Operand decoding, control-flow edges and semantic equivalence require separate evidence.")
        .font(.caption).foregroundStyle(.secondary)
      Grid(alignment: .leading, horizontalSpacing: 8) {
        GridRow { Text("Compiler"); Text(report.compiler) }
        GridRow { Text("Object SHA-256"); Text(row.objectSHA256) }
        GridRow { Text("GHOST SHA-256"); Text(report.cliSHA256[candidate ? "candidate" : "baseline"] ?? "") }
        GridRow { Text("Archive SHA-256"); Text(report.archiveSHA256) }
      }.font(.caption.monospaced()).textSelection(.enabled)
    }.padding()
  }

  var body: some View {
    VStack(alignment: .leading) {
      HStack {
        Text("Disagreement Inspector").font(.title2.bold())
        Spacer()
        if loading { ProgressView().controlSize(.small) }
        Button("Open comparison report…", action: choose).disabled(loading)
      }.padding()
      Divider()
      if !message.isEmpty { Text(message).foregroundStyle(.red).padding() }
      if let report, !report.rows.isEmpty {
        HSplitView {
          List(report.rows.indices, id: \.self, selection: $selection) { index in
            let row = report.rows[index]
            VStack(alignment: .leading) {
              Text(row.module)
              Text(row.architecture + " · " + row.optimization).font(.caption).foregroundStyle(.secondary)
            }.tag(index)
          }.frame(minWidth: 150, idealWidth: 190)
          if let selection, report.rows.indices.contains(selection) {
            detail(report.rows[selection], report).frame(minWidth: 490, maxWidth: .infinity)
          }
        }
      } else {
        Text(report == nil ? "Open a paired zlib benchmark JSON report to inspect engine agreement." :
              "This report contains no compiled builds.").foregroundStyle(.secondary).padding()
      }
      Spacer(minLength: 0)
    }.frame(minWidth: 740, minHeight: 420)
  }
}
