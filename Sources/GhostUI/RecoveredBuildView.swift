import SwiftUI

struct BuildTarget: Identifiable {
  let id = UUID()
  let name, architecture: String
  let floating: Bool
  let lines: [Statement]
  let original: [RecoveredBuild.Instruction]
}

struct RecoveredBuildView: View {
  let target: BuildTarget
  @Environment(\.dismiss) private var dismiss
  @FieldState private var result: RecoveredBuild?
  @FieldState private var failure: String?
  @FieldState private var selected = 0

  var body: some View {
    VStack(alignment:.leading,spacing:12) {
      HStack {
        Text("Build recovered C").font(.title2.bold())
        Spacer()
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
      Text(target.name+" · "+target.architecture+" · Clang -O2").font(.caption.monospaced())
      if let result {
        HStack {
          Text(result.compiled ? "Compiled successfully" : "Compilation failed")
        }
        ForEach(Array(result.diagnostics.filter { $0.line==nil }.enumerated()),id:\.offset) { _, d in
          Text(d.message).font(.caption.monospaced()).textSelection(.enabled)
        }
        ScrollView([.vertical,.horizontal]) {
          VStack(alignment:.leading,spacing:4) {
            ForEach(Array(target.lines.enumerated()),id:\.offset) { n,line in
              Button("\(n+1)   "+line.text) { selected=n }
                .buttonStyle(.plain).accessibilityIdentifier("recovered-source-"+String(n+1))
                .background(selected==n ? Color.accentColor.opacity(0.25) : Color.clear)
              ForEach(Array(result.diagnostics.filter { $0.line==n+1 }.enumerated()),id:\.offset) { _, d in
                Text(d.message+" · "+line.address).foregroundStyle(.orange)
              }
            }
          }.font(.system(.body,design:.monospaced))
        }.frame(maxWidth:.infinity,maxHeight:190,alignment:.topLeading)
        if result.compiled {
          HSplitView {
            assembly("Original",target.original) { $0.address==target.lines[selected].address }
            assembly("Rebuilt",result.instructions) { $0.sourceLine==selected+1 }
          }
        }
      } else if let failure { Text(failure).textSelection(.enabled) }
      else { ProgressView("Compiling…") }
    }.padding(20).frame(minWidth:780,minHeight:480)
      .task {
        do {
          let lines=target.lines.map(\.text), arch=target.architecture, fp=target.floating
          let cli=executable("GhostCLI")
          let output=try await Task.detached {
            try RecoveredCompiler.build(lines:lines,architecture:arch,floating:fp,decoder:cli)
          }.value
          result=output
          selected=0
        } catch { failure=error.localizedDescription }
      }
  }

  private func assembly(_ title:String,_ rows:[RecoveredBuild.Instruction],
                        matches:@escaping (RecoveredBuild.Instruction)->Bool) -> some View {
    let first=rows.first(where:matches)?.address
    return VStack(alignment:.leading) {
      Text(title+" assembly").font(.headline)
      Text(first.map { "Mapped to "+$0 } ?? "No mapped instruction for line "+String(selected+1))
        .font(.caption).foregroundStyle(.secondary)
        .accessibilityIdentifier("mapping-"+title)
      ScrollViewReader { proxy in
        ScrollView([.horizontal,.vertical]) {
          LazyVStack(alignment:.leading) {
            ForEach(rows,id:\.address) { i in
              Text(i.address+"   "+i.mnemonic+" "+i.operands)
                .font(.system(.caption,design:.monospaced))
                .background(matches(i) ? Color.accentColor.opacity(0.25) : Color.clear)
                .id(i.address)
            }
          }
        }.onChange(of:selected) { _,_ in if let first { proxy.scrollTo(first,anchor:.center) } }
      }
    }.frame(minWidth:260,maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
  }
}
