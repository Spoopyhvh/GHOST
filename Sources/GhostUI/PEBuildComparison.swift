import Foundation

struct PEFunctionFingerprint: Codable {
  let address, name: String
  let sha256: String?
}

struct PEComparisonInput {
  let artifact, architecture, format: String
  let functions: [PEFunctionFingerprint]
  let imports: Set<String>
  let instructionLimitReached: Bool
  let instructionBudget: Int?
  let fileBytes, virtualBytes: Int?

  static func importKey(_ value: String) -> String {
    guard let sep = value.lastIndex(of: "!") else { return value }
    return value[..<sep].lowercased() + String(value[sep...])
  }
}

struct PEBuildComparison: Encodable {
  struct Pair: Codable {
    let reference, candidate: PEFunctionFingerprint
  }
  struct Ambiguous: Codable {
    let digest: String
    let reference, candidate: [PEFunctionFingerprint]
  }
  struct Coverage: Codable {
    let artifact: String
    let discovered: Int
    let instructionLimitReached: Bool
    let instructionBudget, executableFileBytes, executableVirtualBytes: Int?
    init(_ input: PEComparisonInput) {
      artifact = input.artifact
      discovered = input.functions.count
      instructionLimitReached = input.instructionLimitReached
      instructionBudget = input.instructionBudget
      executableFileBytes = input.fileBytes
      executableVirtualBytes = input.virtualBytes
    }
  }
  enum Problem: LocalizedError {
    case incompatible
    var errorDescription: String? { "Choose a Windows PE reference with the same architecture and PE format." }
  }

  let schema = 1
  let method = "Unique SHA-256 matches over discovered function bytes. Relocations or compiler changes can change a digest. Identical bytes do not establish equivalent runtime behavior."
  let architecture, format: String
  let reference, candidate: Coverage
  let matches: [Pair]
  let ambiguous: [Ambiguous]
  let unmatchedReference, unmatchedCandidate: [PEFunctionFingerprint]
  let addedImports, removedImports: [String]

  init(reference ref: PEComparisonInput, candidate cur: PEComparisonInput) throws {
    guard ref.architecture == cur.architecture, ref.format == cur.format, ref.architecture != "unknown" else {
      throw Problem.incompatible
    }
    architecture = cur.architecture
    format = cur.format
    reference = Coverage(ref)
    candidate = Coverage(cur)
    func index(_ input: PEComparisonInput) -> [String:[PEFunctionFingerprint]] {
      Dictionary(grouping: input.functions.filter { $0.sha256?.isEmpty == false }, by: { $0.sha256! })
    }
    let before = index(ref), after = index(cur)
    let shared = Set(before.keys).intersection(after.keys)
    var pairs = [Pair](), duplicates = [Ambiguous]()
    for digest in shared.sorted() {
      guard let lhs = before[digest], let rhs = after[digest] else { continue }
      if lhs.count == 1 && rhs.count == 1 { pairs.append(Pair(reference: lhs[0], candidate: rhs[0])) }
      else { duplicates.append(Ambiguous(digest: digest, reference: lhs, candidate: rhs)) }
    }
    matches = pairs
    ambiguous = duplicates
    unmatchedReference = ref.functions.filter { !shared.contains($0.sha256 ?? "") }
    unmatchedCandidate = cur.functions.filter { !shared.contains($0.sha256 ?? "") }
    addedImports = cur.imports.subtracting(ref.imports).sorted()
    removedImports = ref.imports.subtracting(cur.imports).sorted()
  }
}
