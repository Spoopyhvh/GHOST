// Build with swiftc -O Sources/GhostUI/FunctionAddressIndex.swift tests/titan_function_navigation.swift -o /tmp/ghost-nav
// Supply a GhostCLI JSON report as the first argument to benchmark production function ranges.
import Foundation

private struct Bounds: Decodable {
  let address, end: String
  init(_ start: String, _ end: String) { self.address = start; self.end = end }
}
private struct Site: Decodable { let address: String }
private struct Report: Decodable { let functions: [Bounds]; let instructions: [Site] }

private func original(_ ranges: [Bounds], _ address: UInt64) -> Int? {
  ranges.lastIndex { row in
    guard let start = number(row.address), let end = number(row.end) else { return false }
    return start <= address && address < end
  }
}
private func measured<T>(_ block: () -> T) -> (T, Double) {
  let t0 = DispatchTime.now().uptimeNanoseconds
  let result = block()
  return (result, Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000)
}
@main
struct Check {
  static func main() throws {
    let legacy: [[Bounds]] = [
      [], [Bounds("zz","0x30"), Bounds("0x20","0x20")],
      [Bounds("0x20","0x28"), Bounds("0x10","0x30"), Bounds("0x10","0x18")],
      [Bounds("0x0","0x80"), Bounds("0x10","0x20"), Bounds("bad!","bad!"), Bounds("0x10","0x20")],
      [Bounds("0X0","10"), Bounds("10","12"), Bounds("14","20"),
       Bounds("f000000000000000","ffffffffffffffff")]
    ]
    for ranges in legacy {
      let lookup = FunctionAddressIndex(ranges) { ($0.address, $0.end) }
      for q in Array(UInt64(0)...UInt64(128)) + [UInt64.max-1,UInt64.max] {
        precondition(lookup.containing(q) == original(ranges,q))
      }
    }
    let report = try JSONDecoder().decode(Report.self,
      from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
    precondition(!report.instructions.isEmpty && !report.functions.isEmpty)
    let queries = (0..<4096).map { i in number(report.instructions[(i * 7919) % report.instructions.count].address)! }
    let (index, buildMs) = measured { FunctionAddressIndex(report.functions) { ($0.address, $0.end) } }
    let (before, priorMs) = measured { queries.map { original(report.functions, $0) } }
    let (after, indexedMs) = measured { queries.map { index.containing($0) } }
    precondition(before == after)
    let metrics: [String: Any] = ["functions":report.functions.count,"instructions":report.instructions.count,
      "lookups":queries.count,"hits":after.compactMap{$0}.count,"legacyBoundaryChecks":legacy.count*131,
      "indexConstructionMs":buildMs,"linearLookupMs":priorMs,"indexedLookupMs":indexedMs]
    print(String(decoding:try JSONSerialization.data(withJSONObject:metrics,options:[.sortedKeys]), as:UTF8.self))
  }
}
