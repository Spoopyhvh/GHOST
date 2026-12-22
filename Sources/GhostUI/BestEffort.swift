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

struct BestEffortReply: Decodable {
  struct Body: Decodable {
    let status: String
    let reason: String?
    let lines: [BestEffortLine]?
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

  init(_ reply: BestEffortReply, lines: [BestEffortLine]) {
    name = reply.name
    address = reply.address
    end = reply.end
    beyondReportBudget = reply.beyondReportBudget
    self.lines = lines
    counts = Dictionary(grouping: lines.filter(\.counts), by: \.confidence).mapValues(\.count)
  }

  func count(_ trust: LineTrust) -> Int { counts[trust] ?? 0 }

  // Copied and exported text. Every line starts with its label and address.
  var labeledText: String {
    // The name comes from the binary and must not end the comment.
    let title = String(name.unicodeScalars.map { $0.properties.generalCategory == .control ? " " : Character($0) })
      .replacingOccurrences(of: "*/", with: "* /")
    let header = ["\(title), \(address) to \(end)",
      "GHOST best-effort output. Status: partial. This is not verified source code.",
      "Lines: " + LineTrust.allCases.map { "\(count($0)) \($0.rawValue)" }.joined(separator: ", ")
        + ". Declarations are not counted."]
      + LineTrust.allCases.map { "\($0.rawValue): \($0.meaning)" }
    let width = lines.map(\.address.count).max() ?? 0
    return "/* " + header.joined(separator: "\n   ") + " */\n" + lines.map { line in
      "/* " + line.confidence.rawValue.padding(toLength: 10, withPad: " ", startingAt: 0) + "  "
        + line.address.padding(toLength: width, withPad: " ", startingAt: 0) + " */  " + line.text
        + (line.why.map { "  // " + $0 } ?? "")
    }.joined(separator: "\n") + "\n"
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
    struct Refusal: Decodable { let error: String }
    func failed(_ text: String) -> BestEffortState { .notice(.init(kind: .failed, text: text)) }
    if let refusal = try? JSONDecoder().decode(Refusal.self, from: output) { return failed(refusal.error) }
    guard status == 0, let reply = try? JSONDecoder().decode(BestEffortReply.self, from: output) else {
      return failed("The analysis engine stopped without a readable result.")
    }
    guard reply.address == request.key.address, reply.beyondReportBudget || reply.end == request.end else {
      return failed("The engine finds different bounds for this function than this report does. Analyze the file again.")
    }
    let body = reply.bestEffort
    if body.status == "available", reply.status != "modeled", let lines = body.lines {
      return .ready(BestEffortListing(reply, lines: lines))
    }
    let reason = body.reason ?? "The engine gave no reason."
    if reply.status == "budget" {
      let size = "\(request.blocks.formatted()) blocks and \(request.instructions.formatted()) instructions"
      return .notice(.init(kind: .tooLarge, text: "This function has \(size). The limits are 128 blocks and 512 instructions."))
    }
    let listed = "Listed start, no valid code"
    return .notice(.init(kind: reason.hasPrefix(listed) ? .noCode : .unavailable, text: reason))
  }
}
