import Combine
import Darwin
import Foundation

// How far a best-effort line can be relied on. An unknown label fails to
// decode, so a line is never shown with a label the engine did not give it.
enum LineTrust: String, Decodable, CaseIterable {
  case modeled, inferred, unverified
  var title: String { rawValue.capitalized }
  var symbol: String {
    switch self {
    case .modeled: return "checkmark.circle"
    case .inferred: return "diamond.lefthalf.filled"
    case .unverified: return "exclamationmark.triangle"
    }
  }
  func explanation(typed: Bool) -> String {
    if typed && self == .inferred { return "depends on inferred types, names or calling conventions" }
    return meaning
  }
  var meaning: String {
    switch self {
    case .modeled: return "exact translation"
    case .inferred: return "exact if calls follow the platform convention"
    case .unverified: return "uses something GHOST does not model"
    }
  }
}

struct BestEffortLine: Decodable {
  let address, ir, text: String
  let confidence: LineTrust
  let why: String?
  // Declarations at the top of the body carry a label but describe no code.
  var counts: Bool { ir != "variable" }
}

// The shorter lines that the engine makes from the lines above. Each one names
// the lines it stands for, the main one first.
struct ReadableReply: Decodable {
  struct Line: Decodable {
    let address, text: String
    let confidence: LineTrust
    let why: String?
    let from: [Int]
  }
  struct Name: Decodable { let shown, type, original: String }
  let status: String
  let reason: String?
  let lines: [Line]?
  let names: [Name]?
  let prototype: String?
  let declarations: [String]?

  // Nil if a line has no source, or a stronger label than one of its sources.
  func checked(against original: [BestEffortLine], typed: Bool = false) -> [BestEffortLine]? {
    guard status == "available", let lines else { return nil }
    let order = LineTrust.allCases
    var out: [BestEffortLine] = []
    for line in lines {
      guard !line.from.isEmpty, line.from.allSatisfy(original.indices.contains),
        let weakest = line.from.compactMap({ order.firstIndex(of: original[$0].confidence) }).max(),
        (order[weakest] == line.confidence || (typed && order[weakest] == .modeled && line.confidence == .inferred)), line.address == original[line.from[0]].address
      else { return nil }
      out.append(BestEffortLine(address: line.address, ir: original[line.from[0]].ir, text: line.text,
                                confidence: line.confidence, why: line.why))
    }
    return out
  }
}

struct BestEffortReply: Decodable {
  struct Body: Decodable {
    let status: String
    let reason: String?
    let lines: [BestEffortLine]?
    let readable, typedReadable: ReadableReply?
  }
  let address, end, name, status: String
  let beyondReportBudget: Bool
  let bestEffort: Body
}

struct BestEffortListing {
  let name, address, end: String
  let lines: [BestEffortLine]
  let counts: [LineTrust: Int]
  let beyondReportBudget: Bool
  // Only for readable lines: the original lines behind each one.
  let origins: [[BestEffortLine]]
  let names: [ReadableReply.Name]
  // The readable form of these lines: one listing, or none with the reason.
  let short: [BestEffortListing]
  let shortReason: String
  let typeHeader: String?

  init(_ reply: BestEffortReply, lines: [BestEffortLine], typed: Bool = false) {
    let view = typed ? reply.bestEffort.typedReadable : reply.bestEffort.readable
    var short: [BestEffortListing] = [], shortReason = ""
    if let view, let shown = view.checked(against: lines, typed: typed),
       !typed || (view.prototype?.hasSuffix(";") == true && view.declarations != nil) {
      let header = typed ? view.prototype.map {
        ((view.declarations ?? []) + [String($0.dropLast()) + " {"]).joined(separator: "\n")
      } : nil
      short = [BestEffortListing(reply, lines: shown, origins: view.lines!.map { $0.from.map { lines[$0] } }, names: view.names ?? [], typeHeader: header)]
    } else {
      shortReason = view?.status == "available" ? "The engine returned readable lines that do not match their sources."
        : view?.reason ?? "The engine gave no readable lines."
    }
    self.init(reply, lines: lines, origins: [], names: [], short: short, shortReason: shortReason)
  }

  private init(_ reply: BestEffortReply, lines: [BestEffortLine], origins: [[BestEffortLine]], names: [ReadableReply.Name],
               short: [BestEffortListing] = [], shortReason: String = "", typeHeader: String? = nil) {
    self.typeHeader = typeHeader
    self.origins = origins
    self.names = names
    self.short = short
    self.shortReason = shortReason
    name = reply.name
    address = reply.address
    end = reply.end
    beyondReportBudget = reply.beyondReportBudget
    self.lines = lines
    counts = Dictionary(grouping: lines.filter(\.counts), by: \.confidence).mapValues(\.count)
  }

  // Declarations that the readable view can fold away: exact ones only.
  var foldable: Set<Int> {
    origins.isEmpty ? [] : Set(lines.indices.filter { !lines[$0].counts && lines[$0].confidence == .modeled })
  }

  // The stack slots that a line names.
  func names(in line: BestEffortLine) -> [ReadableReply.Name] {
    let words = Set(line.text.split { !($0.isLetter || $0.isNumber || $0 == "_") }.map(String.init))
    return names.filter { words.contains($0.shown) }
  }

  func count(_ trust: LineTrust) -> Int { counts[trust] ?? 0 }

  // Copied and exported text. Every line starts with its label and address.
  var labeledText: String {
    // The name comes from the binary and must not end the comment.
    let title = String(name.unicodeScalars.map { $0.properties.generalCategory == .control ? " " : Character($0) })
      .replacingOccurrences(of: "*/", with: "* /")
    let header: [String] = ["\(title), \(address) to \(end)",
      "GHOST best-effort output. Status: partial. This is not verified source code.",
    ] + (origins.isEmpty ? [] : [typeHeader == nil
      ? "Readable view. Lines are shortened or joined, and keep the weakest label of the lines they stand for."
      : "Typed view. Types and names are inferred."])
      + names.map { "\($0.shown): \($0.type) at \($0.original)" } + [
      "Lines: " + LineTrust.allCases.map { "\(count($0)) \($0.rawValue)" }.joined(separator: ", ")
        + ". Declarations are not counted."]
      + LineTrust.allCases.map { "\($0.rawValue): \($0.explanation(typed: typeHeader != nil))" }
    let width = lines.map(\.address.count).max() ?? 0
    let opening = typeHeader.map { $0 + "\n" } ?? ""
    return "/* " + header.joined(separator: "\n   ") + " */\n" + opening + lines.map { line in
      "/* " + line.confidence.rawValue.padding(toLength: 10, withPad: " ", startingAt: 0) + "  "
        + line.address.padding(toLength: width, withPad: " ", startingAt: 0) + " */  " + line.text
        + (line.why.map { "  // " + $0 } ?? "")
    }.joined(separator: "\n") + (typeHeader == nil ? "\n" : "\n}\n")
  }
}

struct BestEffortNotice: Equatable {
  enum Kind { case tooLarge, noCode, unavailable, timedOut, failed }
  let kind: Kind
  let text: String
  var title: String {
    switch kind {
    case .tooLarge: return "Too large for best-effort output"
    case .noCode: return "No valid code here"
    case .unavailable: return "Best-effort output is not available"
    case .timedOut: return "This took too long"
    case .failed: return "Best-effort output could not be built"
    }
  }
  var symbol: String {
    switch kind {
    case .tooLarge: return "arrow.up.left.and.arrow.down.right"
    case .noCode: return "nosign"
    case .unavailable: return "minus.circle"
    case .timedOut: return "clock.badge.exclamationmark"
    case .failed: return "xmark.octagon"
    }
  }
  var canRetry: Bool { kind == .timedOut || kind == .failed }
}

enum BestEffortState {
  case loading
  case ready(BestEffortListing)
  case notice(BestEffortNotice)
  var listing: BestEffortListing? {
    if case .ready(let listing) = self { return listing }
    return nil
  }
}

// One function of one opened document. Opening the same file again gives a
// new document, so results of the earlier one cannot match.
struct BestEffortKey: Hashable {
  let document: UUID
  let address: String
  var typed = false
}

struct BestEffortRequest {
  let key: BestEffortKey
  let end: String
  let blocks, instructions: Int
  let input: Data
  let arguments: [String]
}

struct EngineTimeout: Error {}

// Runs a command on bytes that are already in memory. Nothing is written to
// disk, and the command is stopped when the job is cancelled or takes too long.
func runOnInput(_ command: URL, _ arguments: [String], input: Data, seconds: Double, job: AnalysisJob)
  async throws -> (status: Int32, output: Data)
{
  try await withTaskCancellationHandler {
    try await withCheckedThrowingContinuation { done in
      DispatchQueue.global(qos: .userInitiated).async {
        let process = Process()
        let source = Pipe(), result = Pipe()
        process.executableURL = command
        process.arguments = arguments
        process.standardInput = source
        process.standardOutput = result
        process.standardError = FileHandle.nullDevice
        let writer = source.fileHandleForWriting
        // A stopped command closes its input. That must not end this app.
        _ = fcntl(writer.fileDescriptor, F_SETNOSIGPIPE, 1)
        do { try job.launch(process) } catch { return done.resume(throwing: error) }
        let late = DispatchWorkItem { job.expire() }
        DispatchQueue.global().asyncAfter(deadline: .now() + seconds, execute: late)
        DispatchQueue.global(qos: .userInitiated).async {
          try? writer.write(contentsOf: input)
          try? writer.close()
        }
        let output = result.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        late.cancel()
        if job.expired { done.resume(throwing: EngineTimeout()) }
        else if job.isCancelled { done.resume(throwing: CancellationError()) }
        else { done.resume(returning: (process.terminationStatus, output)) }
      }
    }
  } onCancel: { job.cancel() }
}

// Loads one body at a time. The state is stored with the key it was made for
// and is only returned for that key, so a late result cannot appear under
// another function whatever the timing.
@MainActor final class BestEffortLoader: ObservableObject {
  typealias Engine = (BestEffortRequest, Double, AnalysisJob) async throws -> (status: Int32, output: Data)
  @Published private var shown: (key: BestEffortKey, state: BestEffortState)?
  private var ready: [(key: BestEffortKey, listing: BestEffortListing)] = []
  private var task: Task<Void, Never>?
  private(set) var started = 0
  let seconds: Double
  private let settle: Duration
  private let engine: Engine
  static let kept = 24

  init(seconds: Double = 20, settle: Duration = .milliseconds(90), engine: Engine? = nil) {
    self.seconds = seconds
    self.settle = settle
    self.engine = engine ?? { request, seconds, job in
      try await runOnInput(executable("GhostCLI"), request.arguments, input: request.input, seconds: seconds, job: job)
    }
  }

  func state(for key: BestEffortKey) -> BestEffortState {
    guard let shown, shown.key == key else { return .loading }
    return shown.state
  }

  func close() {
    task?.cancel()
    task = nil
    ready = []
    shown = nil
  }

  func open(_ request: BestEffortRequest, again: Bool = false) {
    if !again, let shown, shown.key == request.key { return }
    task?.cancel()
    if let hit = ready.first(where: { $0.key == request.key }) {
      shown = (request.key, .ready(hit.listing))
      return
    }
    shown = (request.key, .loading)
    task = Task { [engine, seconds, settle] in
      let state: BestEffortState
      do {
        // Moving quickly through the list starts nothing.
        try await Task.sleep(for: settle)
        started += 1
        let (status, output) = try await engine(request, seconds, AnalysisJob())
        state = await Task.detached { Self.read(output, status: status, for: request) }.value
      } catch is EngineTimeout {
        state = .notice(.init(kind: .timedOut, text: "GHOST stopped after \(Int(seconds)) seconds. Nothing was changed."))
      } catch is CancellationError {
        return
      } catch {
        state = .notice(.init(kind: .failed, text: error.localizedDescription))
      }
      guard !Task.isCancelled, shown?.key == request.key else { return }
      if case .ready(let listing) = state {
        ready.append((request.key, listing))
        if ready.count > Self.kept { ready.removeFirst() }
      }
      shown = (request.key, state)
    }
  }

  nonisolated static func read(_ output: Data, status: Int32, for request: BestEffortRequest) -> BestEffortState {
    struct Refusal: Decodable { let error, reason: String? }
    func failed(_ text: String) -> BestEffortState { .notice(.init(kind: .failed, text: text)) }
    if let refusal = try? JSONDecoder().decode(Refusal.self, from: output) {
      if let error = refusal.error { return failed(error) }
      if request.key.typed, let reason = refusal.reason { return .notice(.init(kind: .unavailable, text: reason)) }
    }
    guard status == 0, let reply = try? JSONDecoder().decode(BestEffortReply.self, from: output) else {
      return failed("The analysis engine stopped without a readable result.")
    }
    guard reply.address == request.key.address, reply.beyondReportBudget || reply.end == request.end else {
      return failed("The engine finds different bounds for this function than this report does. Analyze the file again.")
    }
    let body = reply.bestEffort
    if body.status == "available", reply.status != "modeled", let lines = body.lines {
      return .ready(BestEffortListing(reply, lines: lines, typed: request.key.typed))
    }
    let reason = body.reason ?? "The engine gave no reason."
    if reply.status == "budget" {
      let size = "\(request.blocks.formatted()) blocks and \(request.instructions.formatted()) instructions"
      return .notice(.init(kind: .tooLarge, text: "This function has \(size). The limits are 256 blocks and 1024 instructions."))
    }
    let listed = "Listed start, no valid code"
    return .notice(.init(kind: reason.hasPrefix(listed) ? .noCode : .unavailable, text: reason))
  }
}
