import Foundation
import SwiftUI

// The app defines this availability-compatible property wrapper in Workspace.swift.
typealias FieldState<Value> = SwiftUI.State<Value>

@main struct InspectorVerification {
  static func main() throws {
    let hash = String(repeating: "a", count: 64)
    let head: [String: Any] = [
      "archiveSHA256": hash, "compiler": "Apple clang",
      "cliSHA256": ["baseline": hash, "candidate": hash],
    ]
    func parse(_ rows: [[String: Any]]) throws -> ComparisonReport {
      var record = head
      record["rows"] = rows
      return try ComparisonReport.parse(JSONSerialization.data(withJSONObject: record))
    }
    func row(_ observation: [String: Any]) -> [String: Any] {
      ["architecture": "arm64", "optimization": "-O2", "module": "compress.c", "objectSHA256": hash,
       "baseline": observation, "candidate": observation]
    }
    var observation: [String: Any] = [
      "referenceStarts": 2, "reportedStarts": 2, "matchingStarts": 1,
      "functionStartAddresses": ["matching": [0], "onlyReference": [12], "onlyGhost": [16]],
      "instructionStartAgreement": ["llvmStarts": 2, "ghostStarts": 2, "intersection": 1,
                                    "onlyLLVM": [4], "onlyGhost": [8], "matching": [0]]
    ]
    let empty = try parse([])
    precondition(empty.rows.isEmpty)
    let comparison = try parse([row(observation)]).rows[0].candidate
    precondition(comparison.functionStartAddresses?.onlyReference == [12])
    precondition(comparison.instructionStartAgreement?.onlyGhost == [8])
    observation.removeValue(forKey: "instructionStartAgreement")
    observation.removeValue(forKey: "functionStartAddresses")
    let legacy = try parse([row(observation)]).rows[0].baseline
    precondition(legacy.instructionStartAgreement == nil && legacy.functionStartAddresses == nil)
    observation["functionStartAddresses"] = ["matching": [12], "onlyReference": [12], "onlyGhost": [16]]
    do {
      _ = try parse([row(observation)])
      fatalError("Accepted an address present in incompatible sets")
    } catch is ComparisonReport.Invalid {}
    observation.removeValue(forKey: "functionStartAddresses")
    observation["matchingStarts"] = -1
    do {
      _ = try parse([row(observation)])
      fatalError("Accepted a negative count")
    } catch is ComparisonReport.Invalid {}
    do {
      _ = try ComparisonReport.parse(Data(count: ComparisonReport.maxBytes + 1))
      fatalError("Accepted oversized JSON")
    } catch is ComparisonReport.Invalid {}
    for path in CommandLine.arguments.dropFirst() {
      let report = try ComparisonReport.read(URL(fileURLWithPath: path))
      precondition(report.rows.count == 18)
      print("Opened 18 comparison rows from", path)
    }
    print("Passed empty, disagreement, legacy, malformed and oversized comparison reports")
  }
}
