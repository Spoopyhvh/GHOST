// Use real GhostCLI snapshots plus a duplicate-digest case to check accounting.
import Foundation

@main struct ComparisonTest {
  struct Snapshot: Decodable {
    struct Identity: Decodable { let sha256, architecture, format: String }
    let antiCheatTriage: Identity
    let functions: [PEFunctionFingerprint]
    func input(_ imports: [String], functions replacement: [PEFunctionFingerprint]? = nil) -> PEComparisonInput {
      PEComparisonInput(artifact: antiCheatTriage.sha256, architecture: antiCheatTriage.architecture,
                        format: antiCheatTriage.format, functions: replacement ?? functions,
                        imports: Set(imports.map(PEComparisonInput.importKey)), instructionLimitReached: false,
                        instructionBudget: 32768,fileBytes: nil,virtualBytes: nil)
    }
  }
  static func main() throws {
    let snapshots = try CommandLine.arguments.dropFirst().map {
      try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: URL(fileURLWithPath: $0)))
    }
    let ref = snapshots[0], cur = snapshots[1]
    let old = ref.input(["A.DLL!Shared","a.dll!Old"])
    let new = cur.input(["a.dll!Shared","a.dll!New"])
    let diff = try PEBuildComparison(reference: old, candidate: new)
    precondition(diff.matches.count == 1 && diff.matches[0].reference.address != diff.matches[0].candidate.address)
    precondition(diff.unmatchedReference.count == 1 && diff.unmatchedCandidate.count == 1)
    precondition(diff.addedImports == ["a.dll!New"] && diff.removedImports == ["a.dll!Old"])
    precondition(diff.reference.artifact != diff.candidate.artifact)
    let shared = diff.matches[0].reference
    let duplicate = PEFunctionFingerprint(address: "0x9999",name: "duplicate",sha256: shared.sha256)
    let ambiguous = try PEBuildComparison(reference: ref.input([],functions: ref.functions + [duplicate]), candidate: new)
    precondition(ambiguous.matches.isEmpty && ambiguous.ambiguous.count == 1)
    precondition(ambiguous.ambiguous[0].reference.count == 2)
    do {
      _ = try PEBuildComparison(reference: old,candidate: snapshots[2].input([]))
      preconditionFailure("Accepted cross-architecture reference")
    } catch PEBuildComparison.Problem.incompatible {}
    let encoded = try JSONEncoder().encode(diff)
    let json = try JSONSerialization.jsonObject(with: encoded) as! [String: Any]
    precondition((json["matches"] as? [Any])?.count == 1)
    print("PASS moved identical function, changed function, ambiguous copies, import differences, architecture check and JSON export")
  }
}
