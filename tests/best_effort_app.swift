// Runs the app's own Studio, loader and engine without a window.
// Arguments: a folder with the tools and fixture.dylib, and an old project.
import AppKit
import Foundation

private func check(_ ok: Bool, _ text: @autoclosure () -> String, line: Int = #line) {
  guard !ok else { return }
  FileHandle.standardError.write(Data("FAIL line \(line): \(text())\n".utf8))
  exit(1)
}

private let document = UUID()
private func request(_ address: String, end: String = "0x9", arguments: [String] = [], input: Data = Data([1])) -> BestEffortRequest {
  BestEffortRequest(key: BestEffortKey(document: document, address: address), end: end, blocks: 200, instructions: 1344,
                    input: input, arguments: arguments)
}
private func reply(_ address: String, end: String = "0x9", status: String = "partial", beyond: Bool = false,
                   body: String? = nil) -> Data {
  let lines = body ?? #"{"status":"available","lines":[{"address":"\#(address)","ir":"x","text":"body \#(address)","confidence":"modeled"}]}"#
  return Data(#"{"address":"\#(address)","end":"\#(end)","name":"f","status":"\#(status)","beyondReportBudget":\#(beyond),"bestEffort":\#(lines)}"#.utf8)
}

@MainActor private func settled(_ loader: BestEffortLoader, _ key: BestEffortKey, seconds: Double = 15) async -> BestEffortState {
  let limit = Date().addingTimeInterval(seconds)
  while Date() < limit {
    if case .loading = loader.state(for: key) { try? await Task.sleep(for: .milliseconds(3)) } else { break }
  }
  return loader.state(for: key)
}
private func notice(_ state: BestEffortState) -> BestEffortNotice? {
  if case .notice(let n) = state { return n }
  return nil
}

@main struct Check {
  @MainActor static func main() async throws {
    // 1. Results that arrive late and out of order, from an engine that
    // ignores cancellation. Only the function that is open may show its body.
    let addresses = (0..<40).map { "0x" + String(4096 + $0 * 16, radix: 16) }
    let slow = BestEffortLoader(settle: .zero) { request, _, _ in
      let n = addresses.firstIndex(of: request.key.address)!
      await withCheckedContinuation { done in
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds((40 - n) * 4)) { done.resume() }
      }
      return (0, reply(request.key.address))
    }
    var looks = 0
    func look(_ open: String) {
      for a in addresses {
        let state = slow.state(for: BestEffortKey(document: document, address: a))
        if let listing = state.listing {
          check(a == open && listing.address == a && listing.lines.allSatisfy { $0.address == a }, "\(listing.address) shown under \(a), open \(open)")
        }
        looks += 1
      }
    }
    for (n, a) in addresses.enumerated() {
      slow.open(request(a))
      look(a)
      try await Task.sleep(for: .milliseconds(n % 3 == 0 ? 6 : 1))
      look(a)
    }
    for _ in 0..<60 { try await Task.sleep(for: .milliseconds(5)); look(addresses.last!) }
    check(slow.state(for: BestEffortKey(document: document, address: addresses.last!)).listing != nil, "last function did not load")
    // Another document at the same address is another function.
    check(slow.state(for: BestEffortKey(document: UUID(), address: addresses.last!)).listing == nil, "result crossed documents")

    // 2. Answers that must not be shown as a body.
    let answers: [(String, Int32, Data, BestEffortNotice.Kind)] = [
      ("other address", 0, reply("0x77"), .failed), ("other end", 0, reply("0x10", end: "0x20"), .failed),
      ("garbage", 0, Data("{".utf8), .failed), ("crash", 9, reply("0x10"), .failed),
      ("engine error", 1, Data(#"{"error":"No function starts at this address."}"#.utf8), .failed),
      ("unknown label", 0, reply("0x10", body: #"{"status":"available","lines":[{"address":"0x10","ir":"x","text":"t","confidence":"certain"}]}"#), .failed),
      ("no label", 0, reply("0x10", body: #"{"status":"available","lines":[{"address":"0x10","ir":"x","text":"t"}]}"#), .failed),
      ("claims modeled", 0, reply("0x10", status: "modeled"), .unavailable),
      ("too large", 0, reply("0x10", status: "budget", body: #"{"status":"unavailable","reason":"r"}"#), .tooLarge),
      ("no code", 0, reply("0x10", body: #"{"status":"unavailable","reason":"Listed start, no valid code: only zero bytes."}"#), .noCode),
    ]
    for (name, status, output, kind) in answers {
      let state = BestEffortLoader.read(output, status: status, for: request("0x10"))
      check(notice(state)?.kind == kind, "\(name): \(state)")
    }
    check(notice(BestEffortLoader.read(answers[8].2, status: 0, for: request("0x10")))!.text.contains("200 blocks and 1,344 instructions"), "sizes")
    check(BestEffortLoader.read(reply("0x10", end: "0x20", beyond: true), status: 0, for: request("0x10")).listing != nil, "cut-off function")

    // 3. Real commands: too slow, stopped by a switch, and closing its input.
    let tool = { (path: String, args: [String]) -> BestEffortLoader.Engine in
      { request, seconds, job in try await runOnInput(URL(fileURLWithPath: path), args, input: request.input, seconds: seconds, job: job) }
    }
    let stuck = BestEffortLoader(seconds: 0.3, settle: .zero, engine: tool("/bin/sleep", ["30"]))
    var began = Date()
    stuck.open(request("0x10"))
    check(notice(await settled(stuck, request("0x10").key))?.kind == .timedOut, "no timeout")
    check(Date().timeIntervalSince(began) < 3, "timeout took \(Date().timeIntervalSince(began))")
    let before = stuck.started
    stuck.open(request("0x10"))
    check(stuck.started == before, "a shown failure restarted by itself")
    stuck.open(request("0x10"), again: true)
    if case .loading = stuck.state(for: request("0x10").key) {} else { check(false, "retry did not restart") }
    check(notice(await settled(stuck, request("0x10").key))?.kind == .timedOut, "retry")
    let job = AnalysisJob()
    let work = Task { try await runOnInput(URL(fileURLWithPath: "/bin/sleep"), ["30"], input: Data(), seconds: 30, job: job) }
    try await Task.sleep(for: .milliseconds(150))
    began = Date()
    work.cancel()
    do { _ = try await work.value; check(false, "cancelled work returned") } catch { check(error is CancellationError, "\(error)") }
    check(Date().timeIntervalSince(began) < 2, "a cancelled command kept running")
    let closed = try await runOnInput(URL(fileURLWithPath: "/usr/bin/true"), [], input: Data(count: 20 << 20), seconds: 10, job: AnalysisJob())
    check(closed.status == 0, "a command that ignores its input")
    let missing = BestEffortLoader(settle: .zero, engine: tool("/nonexistent/tool", []))
    missing.open(request("0x10"))
    check(notice(await settled(missing, request("0x10").key))?.kind == .failed, "missing engine")

    // 4. The real engine on a real file, through Studio.
    let folder = URL(fileURLWithPath: CommandLine.arguments[1])
    let studio = Studio()
    func open(_ name: String) async throws {
      studio.open(folder.appendingPathComponent(name))
      let limit = Date().addingTimeInterval(30)
      while studio.busy, Date() < limit { try await Task.sleep(for: .milliseconds(5)) }
      check(studio.report != nil && studio.documentName == name, "could not open \(name): \(studio.logs)")
    }
    try await open("fixture.dylib")
    func routine(_ name: String) -> Routine {
      guard let f = studio.report!.functions.first(where: { $0.name == name }) else { check(false, name); fatalError() }
      return f
    }
    let modeled = routine("_plus")
    check(modeled.semantic?.status == "modeled" && !modeled.isPartial, "fully modeled function offered best effort")
    check(modeled.displayLines.map(\.text) == modeled.semantic!.lines!.map(\.text), "modeled lines changed")
    let loader = studio.bestEffort
    func load(_ name: String) async -> BestEffortState {
      let r = studio.bestEffortRequest(for: routine(name))!
      loader.open(r)
      return await settled(loader, r.key)
    }
    let partial = routine("_calls")
    check(partial.isPartial && partial.semantic?.status == "partial", "partial")
    guard let listing = await load("_calls").listing else { return check(false, "partial body") }
    let code = listing.lines.filter(\.counts)
    check(LineTrust.allCases.map(listing.count).reduce(0, +) == code.count, "counts")
    check(listing.count(.modeled) > 0 && listing.count(.inferred) > 0 && listing.count(.unverified) > 0, "\(listing.counts)")
    check(listing.lines.allSatisfy { ($0.why != nil) == ($0.confidence == .unverified) }, "reasons")
    for line in listing.lines {  // Every line leads to an instruction and its bytes.
      studio.go(line.address)
      check(studio.active == line.address && studio.instruction?.bytes.isEmpty == false && studio.current?.name == "_calls", line.address)
    }
    let copied = listing.labeledText.components(separatedBy: "\n").filter { !$0.isEmpty }
    let body = copied.drop { !$0.hasSuffix(" */") || $0.hasPrefix("/* ") && !$0.contains("*/") }.dropFirst()
    check(copied[1].contains("Status: partial") && body.count == listing.lines.count, "copied \(body.count) of \(listing.lines.count)")
    for (text, line) in zip(body, listing.lines) {
      check(text.hasPrefix("/* " + line.confidence.rawValue) && text.contains(line.address) && text.contains(line.text)
        && (line.why.map { text.hasSuffix("// " + $0) } ?? true), text)
    }
    // Readable lines, with the lines behind each one.
    check(PartialView.allCases.first == .bestEffort && PartialView.bestEffort.lines(listing)?.origins.isEmpty == true, "default view")
    guard let short = PartialView.readable.lines(listing) else { return check(false, listing.shortReason) }
    check(short.lines.count < listing.lines.count && short.origins.count == short.lines.count, "readable lines")
    for (line, origin) in zip(short.lines, short.origins) {
      let order = LineTrust.allCases
      check(origin.first?.address == line.address, line.text)
      check(origin.map { order.firstIndex(of: $0.confidence)! }.max() == order.firstIndex(of: line.confidence), line.text)
    }
    let unknown = listing.lines.filter { $0.confidence == .unverified }.map(\.text)
    check(unknown.allSatisfy { text in short.origins.joined().contains { $0.text == text } }, "an unverified line is lost")
    check(short.labeledText.contains("Readable view.") && !listing.labeledText.contains("Readable view."), "copied title")
    let update = routine("_update")
    let plainRequest = studio.bestEffortRequest(for: update)!
    let typedRequest = studio.bestEffortRequest(for: update, typed: true)!
    check(typedRequest.key != plainRequest.key && update.isPartial, "typed request shares the ordinary cache key")
    loader.open(typedRequest)
    let typedState = await settled(loader, typedRequest.key)
    guard let typed = PartialView.typed.lines(typedState.listing) else {
      return check(false, typedState.listing?.shortReason ?? "missing typed listing")
    }
    check(typed.typeHeader?.contains("*inOutRecord") == true && typed.labeledText.contains("struct ghost_"), "typed header")
    check(typed.labeledText.contains("inOutRecord->field_0") && typed.labeledText.hasSuffix("}\n"), "typed export")
    check(typed.origins.count == typed.lines.count && !typed.origins.contains(where: { $0.isEmpty }), "typed sources")
    let ordinary = await load("_update").listing
    check(PartialView.typed.lines(ordinary) == nil && PartialView.readable.lines(ordinary) != nil, "ordinary view after typed")
    check(PartialView.readable.lines(typedState.listing) == nil, "typed output leaks into readable")
    check(typed.labeledText.contains("Typed view.") && typed.labeledText.contains("inferred types"), "typed explanation")
    let missingTypes = studio.bestEffortRequest(for: partial, typed: true)!
    loader.open(missingTypes)
    let missingState = await settled(loader, missingTypes.key)
    check(PartialView.typed.lines(missingState.listing) == nil && missingState.listing?.shortReason.isEmpty == false,
          "missing signature must explain why typed output is unavailable")
    // Only exact declarations fold, and only in the readable view.
    check(listing.foldable.isEmpty && !short.foldable.isEmpty, "folded declarations")
    check(short.foldable.allSatisfy { !short.lines[$0].counts && short.lines[$0].confidence == .modeled }, "a line of code folds")
    check(typed.foldable.allSatisfy { !typed.lines[$0].counts && typed.lines[$0].confidence == .modeled }, "an inferred declaration folds")
    let slots = #"{"status":"available","lines":[{"address":"0x10","ir":"x","text":"t","confidence":"modeled"}],"readable":{"status":"available","lines":[{"address":"0x10","text":"var_20 = x0;","confidence":"modeled","from":[0]}],"names":[{"shown":"var_2","type":"uint64_t","original":"a"},{"shown":"var_20","type":"uint64_t","original":"b"}]}}"#
    let slot = BestEffortLoader.read(reply("0x10", body: slots), status: 0, for: request("0x10")).listing!.short[0]
    check(slot.names(in: slot.lines[0]).map(\.shown) == ["var_20"], "slot names")
    // Readable lines that do not fit their sources are not shown. The others are.
    for (name, view) in [("no source", #"{"address":"0x10","text":"t","confidence":"unverified","from":[]}"#),
                         ("bad source", #"{"address":"0x10","text":"t","confidence":"unverified","from":[9]}"#),
                         ("stronger label", #"{"address":"0x10","text":"t","confidence":"modeled","from":[0]}"#),
                         ("other address", #"{"address":"0x11","text":"t","confidence":"unverified","from":[0]}"#)] {
      let body = #"{"status":"available","lines":[{"address":"0x10","ir":"x","text":"t","confidence":"unverified","why":"w"}],"readable":{"status":"available","lines":[\#(view)],"names":[]}}"#
      let read = BestEffortLoader.read(reply("0x10", body: body), status: 0, for: request("0x10")).listing
      check(read != nil && read!.short.isEmpty && read!.shortReason.contains("do not match"), name)
    }
    check(notice(await load("_empty"))?.kind == .noCode, "empty start")
    let edge = await load("_edge").listing
    check((edge?.lines.count ?? 0) >= 1024 && edge?.lines.last?.text.contains("return") == true, "instruction boundary")
    let large = notice(await load("_large"))
    check(large?.kind == .tooLarge && large!.text.contains("\(routine("_large").cfg.nodes.count.formatted()) blocks"), "\(String(describing: large))")

    // 5. Fast switching with the real engine, and a main thread that stays free.
    let partials = studio.report!.functions.filter(\.isPartial)
    check(partials.count > 60, "\(partials.count)")
    var worst = 0.0, last = Date()
    let pulse = Task { @MainActor in
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(2))
        worst = max(worst, Date().timeIntervalSince(last))
        last = Date()
      }
    }
    let start = loader.started
    for round in 0..<3 {
      for (n, f) in partials.enumerated() {
        studio.go(f.address)
        let r = studio.bestEffortRequest(for: studio.current!)!
        loader.open(r)
        for g in partials {
          if let shown = loader.state(for: BestEffortKey(document: r.key.document, address: g.address)).listing {
            check(g.address == f.address && shown.address == f.address, "\(shown.address) under \(g.address)")
          }
        }
        // Some pauses are long enough for the engine to answer around the switch.
        try await Task.sleep(for: .milliseconds((n + round) % 9 == 0 ? 95 + (n * 7) % 60 : 1))
      }
    }
    let final = studio.bestEffortRequest(for: studio.current!)!.key
    let end = await settled(loader, final)
    check((end.listing?.address ?? final.address) == final.address, "last function")
    let runs = loader.started - start
    check(runs < partials.count * 3 / 2, "\(runs) engine runs for \(partials.count * 3) switches")
    pulse.cancel()
    _ = await pulse.value
    check(worst < 0.25, "main thread blocked for \(worst) s")

    // 6. Opening a file again gives a new document. Nothing carries over.
    let old = final
    try await open("fixture.dylib")
    check(studio.document != old.document && loader.state(for: old).listing == nil, "result survived reopening")

    // 7. A project saved by an older engine.
    let project = Project(id: CommandLine.arguments[2], name: "fixture.dylib", approved: 1)
    func wait() async throws {
      let limit = Date().addingTimeInterval(30)
      while studio.busy, Date() < limit { try await Task.sleep(for: .milliseconds(5)) }
      check(!studio.busy, "still busy")
    }
    studio.reopen(project)
    try await wait()
    check(studio.savedID == project.id && studio.report?.outdated == true, "old project not detected: \(studio.logs)")
    check(studio.report!.functions.allSatisfy { studio.bestEffortRequest(for: $0) == nil }, "fresh lines offered beside old functions")
    studio.go(routine("_calls").address)
    let place = studio.active
    try await studio.writeNote(project: project.id, address: place, kind: "comment", text: "kept")
    check(studio.report?.outdated == true, "a note hid the old engine")
    studio.reanalyze()
    try await wait()
    check(studio.reanalysisError == nil && studio.report?.outdated != true && studio.active == place, "\(studio.logs)")
    check(studio.report?.notes?.contains { $0.text == "kept" } == true, "annotation lost")
    let again = await load("_calls").listing
    check(again?.lines.map(\.text) == listing.lines.map(\.text), "best effort after reanalysis")
    print("PASS best-effort app: \(looks) looks at late results, \(answers.count) refused answers, "
      + "\(partials.count * 3) switches with \(runs) engine runs, longest main-thread pause \(Int(worst * 1000)) ms")
    exit(0)
  }
}
