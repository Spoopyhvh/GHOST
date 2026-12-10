import Foundation

struct RecoveredBuild {
  struct Diagnostic {
    let line: Int?
    let message: String
  }
  struct Instruction: Decodable {
    let address, mnemonic, operands: String
    var sourceLine: Int? = nil
  }
  let diagnostics: [Diagnostic]
  let instructions: [Instruction]
  let compiled: Bool
}

enum RecoveredCompiler {
  private struct Disassembly: Decodable { let instructions: [RecoveredBuild.Instruction] }
  private struct BuildError: LocalizedError {
    let errorDescription: String?
  }

  static func build(lines: [String], architecture: String, floating: Bool, decoder: URL) throws -> RecoveredBuild {
    guard ["arm64","x86_64"].contains(architecture) else {
      throw BuildError(errorDescription: "Choose an ARM64 or x86-64 function.")
    }
    let fm = FileManager.default
    let dir = fm.temporaryDirectory.appendingPathComponent("ghost-build-"+UUID().uuidString)
    try fm.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: dir) }
    let header = (floating ? "#include <math.h>\n" : "") + "#line 1 \"Recovered.c\"\n"
    try (header + lines.joined(separator:"\n") + "\n").write(to:dir.appendingPathComponent("input.c"),atomically:true,encoding:.utf8)

    func launch(_ binary: URL,_ args: [String]) throws -> (Int32,Data) {
      let proc = Process(), output = Pipe()
      proc.executableURL=binary
      proc.arguments=args
      proc.currentDirectoryURL=dir
      proc.standardOutput=output
      proc.standardError=output
      try proc.run()
      let data=output.fileHandleForReading.readDataToEndOfFile()
      proc.waitUntilExit()
      return (proc.terminationStatus,data)
    }
    let (status,log) = try launch(URL(fileURLWithPath:"/usr/bin/clang"),
      ["-std=c11","-arch",architecture,"-O2","-gline-tables-only","-ffp-contract=off","-fno-color-diagnostics",
       "-fno-caret-diagnostics","-c","input.c","-o","recovered.o"])
    let messages = String(decoding:log,as:UTF8.self).split(separator:"\n").map { raw in
      let parts=raw.split(separator:":",maxSplits:3,omittingEmptySubsequences:false)
      if parts.count==4, parts[0]=="Recovered.c", let line=Int(parts[1]), (1...max(lines.count,1)).contains(line) {
        return RecoveredBuild.Diagnostic(line:line,message:String(parts[3]).trimmingCharacters(in:.whitespaces))
      }
      return RecoveredBuild.Diagnostic(line:nil,message:String(raw))
    }
    guard status==0 else { return RecoveredBuild(diagnostics:messages,instructions:[],compiled:false) }
    let (decoded,data)=try launch(decoder,[dir.appendingPathComponent("recovered.o").path])
    guard decoded==0 else { throw BuildError(errorDescription:"Clang compiled the object, but GHOST could not disassemble it: "+String(decoding:data.prefix(512),as:UTF8.self)) }
    let report=try JSONDecoder().decode(Disassembly.self,from:data)
    let (debugStatus, debugData) = try launch(URL(fileURLWithPath:"/usr/bin/dwarfdump"),["--debug-line","recovered.o"])
    let locations = debugStatus == 0 ? sourceLocations(String(decoding:debugData,as:UTF8.self), count: lines.count) : []
    var cursor=0
    var mapped=report.instructions
    for n in mapped.indices {
      guard let pc=UInt64(mapped[n].address.dropFirst(2),radix:16) else { continue }
      while cursor<locations.count && locations[cursor].0<=pc { cursor+=1 }
      if cursor>0 { mapped[n].sourceLine=locations[cursor-1].1 }
    }
    return RecoveredBuild(diagnostics:messages,instructions:mapped,compiled:true)
  }

  // Treat line zero, other files, and sequence ends as unmapped. Optimized
  // statements may have no instruction or several disjoint instruction ranges.
  private static func sourceLocations(_ dump: String,count: Int) -> [(UInt64,Int?)] {
    var file: Int?, recovered=Set<Int>(), rows=[(UInt64,Int?)]()
    for raw in dump.split(separator:"\n") {
      let text=raw.trimmingCharacters(in:.whitespaces)
      if text.hasPrefix("file_names["), let close=text.firstIndex(of:"]") {
        file=Int(text[text.index(text.startIndex,offsetBy:11)..<close].trimmingCharacters(in:.whitespaces))
      } else if text.hasPrefix("name:"), text.contains("\"Recovered.c\""), let file {
        recovered.insert(file)
      } else if text.hasPrefix("0x") {
        let cells=text.split(whereSeparator: { $0.isWhitespace })
        guard cells.count>=4, let pc=UInt64(cells[0].dropFirst(2),radix:16),
              let line=Int(cells[1]), let file=Int(cells[3]) else { continue }
        let valid=recovered.contains(file) && line>0 && line<=count && !cells.contains("end_sequence")
        rows.append((pc,valid ? line : nil))
      }
    }
    return rows
  }
}
