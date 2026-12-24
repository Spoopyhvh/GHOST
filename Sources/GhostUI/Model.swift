import AppKit
import CryptoKit
import Darwin
import SwiftUI

struct Instruction: Decodable, Identifiable {
  let address, bytes, mnemonic, operands, offset, flow: String
  let reads, writes: [String]?
  let target: String?
  var id: String { address }
}
struct Block: Decodable, Identifiable {
  let address, end: String
  var id: String { address }
}
struct Edge: Decodable {
  let from, to, kind: String
  let values: [Int]?
}
struct Graph: Decodable {
  let nodes: [Block]
  let edges: [Edge]
}
struct Statement: Decodable { let address, ir, text: String }
struct Definition: Decodable {
  let register, id, address, op: String
  let operands, predecessors: [String]
  var expression: String {
    let values = operands.enumerated().map { index, value in
      index < predecessors.count ? predecessors[index] + " → " + value : value
    }
    return id + " = " + op + "(" + values.joined(separator: ", ") + ")"
  }
}
struct AnalysisDiagnostic: Decodable { let address, reason: String }
struct LocalMemoryAccess: Decodable {
  let object, access, endian, representation: String
  let entryRelativeOffset, bytes: Int
}
struct IRLine: Decodable {
  let fileOffset, bytes: String?
  let address, op: String
  let operands, writes: [String]
  let valueBits: Int?
  let reachable: Bool?
  let memoryAccess: LocalMemoryAccess?
}
struct UseSite: Decodable { let definition, user, address: String }
struct SemanticView: Decodable {
  let status: String
  let style, scope, memoryModel, controlModel: String?
  let valueBits: Int?
  let inputs, limitations: [String]?
  let lines: [Statement]?
  let ir: [IRLine]?
  let diagnostics: [AnalysisDiagnostic]?
  let references: [UseSite]?
  let ssa: [Definition]?
}
struct DeclarationOption: Decodable {
  let address, kind, label: String
}
struct RecoveredSwitch: Decodable {
  struct Case: Decodable { let value: Int; let target: String? }
  let address, dispatch, selector, table, defaultTarget: String
  let cases: [Case]
}
struct RecoveryBlocker: Decodable { let address, reason, kind, instruction: String }
struct Routine: Decodable, Identifiable {
  let sha256: String?
  var summary: String {
    let status: String
    if let projection = integerLeafProjection { status = projection }
    else if stackFunctionLines != nil { status = "recovered stack value" }
    else if bufferFunctionLines != nil { status = "recovered buffer function" }
    else { status = semantic?.status ?? "legacy" }
    return name + "    " + provenance + "    ·    " + status
  }
  let address, end, name, provenance: String
  let confidence: String?
  let cfg: Graph
  let firstBlocker: RecoveryBlocker?
  let switches: [RecoveredSwitch]?
  let declarationOptions: [DeclarationOption]?
  let declarationLines, blockers: [String: String]?
  func blocker(at address: String) -> String? {
    if let blockers { return blockers[address] }
    guard integerLeafLines == nil && stackFunctionLines == nil && bufferFunctionLines == nil && floatingPointLines == nil && semantic?.status != "modeled" else { return nil }
    return semantic?.diagnostics?.first { $0.address == address }?.reason
  }
  let integerLeafProjection: String?
  let integerLeafLines, stackFunctionLines, localLines, floatingPointLines, bufferFunctionLines: [Statement]?
  let pseudocode: [Statement]
  let semantic: SemanticView?
  var displayLines: [Statement] {
    if let lines = integerLeafLines { return lines }
    if let lines = stackFunctionLines ?? localLines ?? floatingPointLines ?? bufferFunctionLines { return lines }
    return semantic?.status == "modeled" ? semantic?.lines ?? pseudocode : pseudocode
  }
  // Partly modeled, with no separately recovered body.
  var isPartial: Bool {
    semantic?.status != "modeled" && integerLeafLines == nil && stackFunctionLines == nil
      && floatingPointLines == nil && bufferFunctionLines == nil
  }
  var id: String { address }
}
struct Section: Decodable { let address, name, segment, size, offset, fileSize: String }
struct Symbol: Decodable {
  let name, kind: String
  let address: String?
}
struct Literal: Decodable { let address, text: String }
struct Ref: Decodable { let from, to, kind: String }
struct Note: Decodable { let address, kind, text: String }
struct Header: Decodable {
  let instructionBudget: Int?
  let sliceIndex: Int?
  let analysisMode: String?
  let format, architecture, decoder: String
  let entry: String?
  let instructionLimitReached: Bool
}
struct Report: Decodable {
  let antiCheatTriage: AntiCheatTriage?
  let info: Header
  let functions: [Routine]
  let instructions: [Instruction]
  let sections: [Section]
  let symbols: [Symbol]
  let strings: [Literal]
  let notes: [Note]?
  let xrefs: [Ref]
  let lua: LuaSnapshot?
  let language: LanguageSnapshot?
  let outdated: Bool?  // saved by an engine with other function boundaries
}
struct Project: Codable, Identifiable {
  let id, name: String
  let approved: Int
}
func executable(_ name: String) -> URL {
  Bundle.main.resourceURL!.appendingPathComponent(name)
}
struct Failure: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}
final class AnalysisJob: @unchecked Sendable {
  private let lock = NSLock()
  private var process: Process?
  private var cancelled = false, timedOut = false
  var isCancelled: Bool { lock.withLock { cancelled } }
  var expired: Bool { lock.withLock { timedOut } }
  func launch(_ p: Process) throws {
    lock.lock()
    defer { lock.unlock() }
    if cancelled { throw CancellationError() }
    try p.run()
    process = p
  }
  func cancel() {
    lock.lock()
    defer { lock.unlock() }
    cancelled = true
    if process?.isRunning == true { process?.terminate() }
  }
  func expire() {
    lock.lock()
    defer { lock.unlock() }
    guard process?.isRunning == true, !cancelled else { return }
    timedOut = true
    process?.terminate()
  }
}
func run(_ command: String, _ args: [String], env: [String: String] = [:], job: AnalysisJob? = nil)
  async throws -> Data
{
  try await Task.detached {
    let p = Process()
    let pipe = Pipe()
    p.executableURL = executable(command)
    p.arguments = args
    p.environment = ProcessInfo.processInfo.environment.merging(env) { _, new in new }
    p.standardOutput = pipe
    p.standardError = pipe
    if let job { try job.launch(p) } else { try p.run() }
    let result = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    guard p.terminationStatus == 0 else {
      throw Failure(message: String(decoding: result.prefix(2048), as: UTF8.self))
    }
    return result
  }.value
}

private struct PrivacyState: Decodable { let offline: Bool }

@MainActor final class Studio: ObservableObject {
  @Published var data = Data()
  @Published var documentName = ""
  @Published var savedID: String?
  @Published var reanalysisError: String?
  let bestEffort = BestEffortLoader()
  // Changes whenever other bytes or another analysis of them are opened.
  private(set) var document = UUID()
  private var functionAddresses = FunctionAddressIndex()
  @Published var report: Report? {
    didSet {
      functionAddresses = FunctionAddressIndex(report?.functions ?? []) { ($0.address, $0.end) }
    }
  }
  @Published var file: URL?
  @Published var active = ""
  @Published var logs: [String] = []
  @Published var busy = false
  @Published var projects: [Project] = []
  @Published var serverRunning = false
  @Published var permission = true
  @Published var offline = false
  @Published var tab = "Assembly"
  @Published var rawMode = "auto"
  @Published var slice = 0
  @Published var instructionBudget = 32768
  private var openedBudget = 32768
  private var parser: AnalysisJob?
  var server: Process?
  private var previous: [String] = [], future: [String] = []
  private var generation = UUID(), analyzedID = "", openedMode = "auto", openedSlice = 0
  var current: Routine? {
    guard let n = number(active), let i = functionAddresses.containing(n) else { return nil }
    return report?.functions[i]
  }
  var instruction: Instruction? { decodedInstruction(at: active) }
  var offersBestEffort: Bool { ["arm64", "x86_64"].contains(report?.info.architecture) }
  func bestEffortRequest(for function: Routine, typed: Bool = false) -> BestEffortRequest? {
    // Fresh lines do not belong beside the functions of an older engine.
    guard let report, offersBestEffort, report.outdated != true else { return nil }
    let bounds = (firstInstruction(at: function.address), firstInstruction(at: function.end))
    return BestEffortRequest(
      key: BestEffortKey(document: document, address: function.address, typed: typed), end: function.end,
      blocks: function.cfg.nodes.count, instructions: max(0, (bounds.1 ?? 0) - (bounds.0 ?? 0)), input: data,
      arguments: ["-", report.info.analysisMode ?? openedMode, String(report.info.sliceIndex ?? openedSlice),
                  String(report.info.instructionBudget ?? openedBudget), typed ? "--types" : "--readable", function.address])
  }
  private func opened(_ new: Report) {
    bestEffort.close()
    reanalysisError = nil
    document = UUID()
    report = new
  }
  private func decodedInstruction(at address: String) -> Instruction? {
    guard let lower = firstInstruction(at: address), let instructions = report?.instructions else { return nil }
    return lower < instructions.count && instructions[lower].address == address
      ? instructions[lower] : nil
  }
  private func firstInstruction(at address: String) -> Int? {
    guard let addressValue = number(address), let instructions = report?.instructions else { return nil }
    var lower = 0, upper = instructions.count
    while lower < upper {
      let midpoint = lower + (upper - lower) / 2
      if (number(instructions[midpoint].address) ?? UInt64.max) < addressValue {
        lower = midpoint + 1
      } else {
        upper = midpoint
      }
    }
    return lower
  }
  func log(_ text: String) {
    logs.append(text)
    if logs.count > 100 { logs.removeFirst() }
  }
  func pick() {
    let panel = NSOpenPanel()
    if panel.runModal() == .OK, let url = panel.url { open(url) }
  }
  func cancel() {
    parser?.cancel()
    generation = UUID()
    busy = false
    log("Analysis cancelled")
  }
  func open(_ url: URL) {
    parser?.cancel()
    let job = AnalysisJob()
    parser = job
    let token = UUID()
    let languageExtensions = [
      "lua": "lua", "luau": "luau", "luac": "lua", "ljbc": "lua", "js": "javascript",
      "mjs": "javascript", "cjs": "javascript", "wasm": "wasm", "pyc": "python", "class": "jvm", "jar": "jar",
    ]
    let mode =
      rawMode == "auto" ? languageExtensions[url.pathExtension.lowercased()] ?? "auto" : rawMode
    let index = slice
    let budget = instructionBudget
    generation = token
    busy = true
    Task {
      do {
        // Parse an immutable copy. Approval must match this exact content hash.
        let (r, digest, bytes) = try await Task.detached {
          let fd = url.withUnsafeFileSystemRepresentation { path in
            path.map { Darwin.open($0, O_RDONLY | O_NONBLOCK | O_CLOEXEC) } ?? -1
          }
          guard fd >= 0 else { throw Failure(message: "Unable to open the selected file") }
          let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
          defer { try? handle.close() }
          var status = stat()
          let maximum = 128 * 1024 * 1024
          guard fstat(fd, &status) == 0, status.st_mode & S_IFMT == S_IFREG,
            status.st_size <= Int64(maximum) else {
            throw Failure(message: "Choose a regular file up to 128 MiB")
          }
          var bytes = Data(capacity: Int(status.st_size))
          while let chunk = try handle.read(upToCount: min(65536, maximum + 1 - bytes.count)),
            !chunk.isEmpty {
            bytes.append(chunk)
            guard bytes.count <= maximum else { throw Failure(message: "Input exceeds size limit") }
          }
          let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
          try FileManager.default.createDirectory(
            at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
          defer { try? FileManager.default.removeItem(at: dir) }
          let copy = dir.appendingPathComponent("input")
          try bytes.write(to: copy)
          let result = try await run(
            "GhostCLI", [copy.path, mode, String(index), String(budget)], job: job)
          var hash = SHA256()
          hash.update(data: Data("\(mode)|\(index)|".utf8))
          if budget != 32768 { hash.update(data: Data(("budget=" + String(budget) + "|").utf8)) }
          hash.update(data: bytes)
          return (
            try JSONDecoder().decode(Report.self, from: result),
            hash.finalize().map { String(format: "%02x", $0) }.joined(), bytes
          )
        }.value
        guard generation == token else { return }
        opened(r)
        if tab == "Triage" && r.antiCheatTriage == nil { tab = "Assembly" }
        file = url
        data = bytes
        documentName = url.lastPathComponent
        savedID = nil
        analyzedID = digest
        openedMode = mode
        openedSlice = index
        openedBudget = budget
        active = r.info.entry ?? r.functions.first?.address ?? r.instructions.first?.address ?? ""
        previous = []
        future = []
        if let lua = r.lua {
          log(
            "\(url.lastPathComponent) · \(lua.functions?.count ?? 0) Lua prototypes · \(lua.info.status ?? "unknown")"
          )
        } else if let language = r.language {
          log(
            "\(url.lastPathComponent) · \(language.functions.count) functions · \(language.info.status)"
          )
        } else {
          log(
            "\(url.lastPathComponent) · \(r.instructions.count) instructions · \(r.functions.count) functions"
          )
        }
        if r.info.instructionLimitReached {
          log("Instruction ceiling reached. Results cover a prefix of executable code.")
        }
      } catch { if generation == token { log(error.localizedDescription) } }
      if generation == token { busy = false }
    }
  }
  func go(_ value: String) {
    guard let n = number(value), let r = report else {
      log("Enter a hexadecimal virtual address")
      return
    }
    let va = "0x" + String(n, radix: 16)
    let decoded = decodedInstruction(at: va) != nil
    let mapped = decoded ? false : fileOffset(va) != nil
    if mapped { tab = "Hex" }
    guard
      mapped || decoded
        || r.sections.contains(where: { $0.address == va })
        || r.strings.contains(where: { $0.address == va })
    else {
      log("Address outside indexed locations")
      return
    }
    if active != va {
      previous.append(active)
      future.removeAll()
      active = va
    }
  }
  func back() {
    if let a = previous.popLast() {
      future.append(active)
      active = a
    }
  }
  func forward() {
    if let a = future.popLast() {
      previous.append(active)
      active = a
    }
  }
  func refresh() async {
    do {
      projects = try JSONDecoder().decode(
        [Project].self, from: await run("ghost-project", ["library"]))
      offline = try JSONDecoder().decode(
        PrivacyState.self, from: await run("ghost-project", ["privacy"])
      ).offline
      let enabled = try await run("ghost-project", ["enabled"])
      permission =
        !offline
        && String(decoding: enabled, as: UTF8.self)
          .trimmingCharacters(in: .whitespacesAndNewlines) == "1"
    } catch { log(error.localizedDescription) }
  }
  func fileOffset(_ address: String) -> Int? {
    guard let v = number(address), let r = report else { return nil }
    var match: Section?
    for section in r.sections {
      guard let base = number(section.address), let size = number(section.size),
        v >= base, v - base < size else { continue }
      if match != nil { return nil }
      match = section
    }
    guard let section = match, let base = number(section.address),
      let length = number(section.fileSize), v - base < length,
      let offset = number(section.offset) else { return nil }
    let (result, overflow) = offset.addingReportingOverflow(v - base)
    return overflow ? nil : Int(exactly: result)
  }
  // The project keeps its identity, annotations and sharing.
  func reanalyze() {
    guard let id = savedID, report?.outdated == true, !busy else { return }
    let project = Project(id: id, name: documentName, approved: 0), place = active
    let token = UUID()
    generation = token
    busy = true
    reanalysisError = nil
    Task {
      do {
        _ = try await run("ghost-project", ["reanalyze", id])
        if generation == token { reopen(project, at: place) }
      } catch {
        guard generation == token else { return }
        busy = false
        reanalysisError = error.localizedDescription
        log(error.localizedDescription)
      }
    }
  }
  func reopen(_ project: Project, at place: String? = nil) {
    parser?.cancel()
    let token = UUID()
    generation = token
    busy = true
    Task {
      do {
        let payload = try await run("ghost-project", ["inspect", project.id])
        let r = try JSONDecoder().decode(Report.self, from: payload)
        let bytes = try await run("ghost-project", ["source", project.id])
        guard generation == token else { return }
        opened(r)
        if tab == "Triage" && r.antiCheatTriage == nil { tab = "Assembly" }
        data = bytes
        file = nil
        savedID = project.id
        documentName = project.name
        analyzedID = project.id
        active = place.flatMap { decodedInstruction(at: $0)?.address }
          ?? r.info.entry ?? r.instructions.first?.address ?? ""
        previous = []
        future = []
        log("Opened saved project " + project.name)
      } catch { log(error.localizedDescription) }
      if generation == token { busy = false }
    }
  }
  func note(_ kind: String, _ text: String) {
    guard let id = savedID else {
      log("Save the project to add annotations")
      return
    }
    let functionScoped = kind == "name" || kind == "signature" || kind.hasPrefix("type:")
    guard let va = functionScoped ? current?.address : active else {
      log("Select a function to edit its declaration")
      return
    }
    Task {
      do { try await writeNote(project: id, address: va, kind: kind, text: text) }
      catch { log(error.localizedDescription) }
    }
  }

  func writeNote(project: String, address: String, kind: String, text: String) async throws {
    guard savedID == project else {
      throw NSError(domain: "GHOST", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "The selected project changed. Reopen the editor."])
    }
    _ = try await run("ghost-project", ["note", project, address, kind, text])
    let payload = try await run("ghost-project", ["inspect", project])
    if savedID == project {
      report = try JSONDecoder().decode(Report.self, from: payload)
      log("Saved " + kind)
    }
  }
  func replay(_ action: String) {
    guard let id = savedID else { return }
    Task {
      do {
        _ = try await run("ghost-project", [action, id])
        let payload = try await run("ghost-project", ["inspect", id])
        if savedID == id {
          report = try JSONDecoder().decode(Report.self, from: payload)
          log(action == "undo" ? "Undid project annotation" : "Redid project annotation")
        }
      } catch { log(error.localizedDescription) }
    }
  }
  func approve() { save(share: true) }
  func save(share: Bool) {
    guard let file else { return }
    let args = [
      share ? "approve" : "save", file.path, openedMode, String(openedSlice), String(openedBudget),
    ]
    let expected = analyzedID
    Task {
      do {
        _ = try await run("ghost-project", args, env: ["GHOST_EXPECT_ID": expected])
        if analyzedID == expected {
          let payload = try await run("ghost-project", ["inspect", expected])
          if analyzedID == expected {
            report = try JSONDecoder().decode(Report.self, from: payload)
            savedID = expected
          }
        }
        log(share ? "Approved snapshot for MCP" : "Saved private project")
        await refresh()
      } catch { log(error.localizedDescription) }
    }
  }
  func admin(_ args: [String]) {
    Task {
      do {
        _ = try await run("ghost-project", args)
        await refresh()
      } catch { log(error.localizedDescription) }
    }
  }
  func stop() { if server?.isRunning == true { server?.terminate() } }
  func disconnect() {
    stop()
    admin(["disable"])
    log("Disabling MCP access across local transports")
  }
  func setOffline(_ active: Bool) {
    if active { stop() }
    admin([active ? "offline" : "online"])
  }
  func startHTTP(token: String, writes: Bool, port: Int, requests: Int) {
    guard !offline, server?.isRunning != true, token.count >= 32 else {
      log("HTTP needs a bearer credential of at least 32 characters")
      return
    }
    let p = Process()
    let pipe = Pipe()
    p.executableURL = executable("GhostMCP")
    p.arguments = ["--http"]
    p.environment = ProcessInfo.processInfo.environment.merging([
      "GHOST_TOKEN": token, "GHOST_WRITES": writes ? "1" : "0", "GHOST_PORT": String(port),
      "GHOST_REQUESTS_PER_MINUTE": String(requests),
    ]) { _, v in v }
    p.standardError = pipe
    p.standardOutput = pipe
    pipe.fileHandleForReading.readabilityHandler = { [weak self] h in
      let d = h.availableData
      if d.isEmpty {
        h.readabilityHandler = nil
        return
      }
      let message = String(decoding: d.prefix(4096), as: UTF8.self)
      Task { @MainActor in self?.log(message.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }
    p.terminationHandler = { [weak self] _ in Task { @MainActor in self?.serverRunning = false } }
    do {
      try p.run()
      server = p
      serverRunning = true
    } catch { log(error.localizedDescription) }
  }
}
