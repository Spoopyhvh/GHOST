import SwiftUI

struct Preferences: View {
  @ObservedObject var studio: Studio
  @AppStorage("appearance") var appearance = "Graphite"
  @FieldState private var token = ""
  @FieldState private var writes = false
  @FieldState private var transport = "HTTP"
  @FieldState private var port = 47831
  @FieldState private var requests = 600
  var body: some View {
    Form {
      SwiftUI.Section("Workspace") {
        Picker("Appearance", selection: $appearance) {
          Text("Graphite").tag("Graphite")
          Text("System").tag("System")
        }
        Picker("Next file", selection: $studio.rawMode) {
          ForEach(
            [
              "auto", "arm64", "x86_64", "x86", "arm", "thumb", "riscv32", "riscv64", "lua", "luau",
              "javascript", "wasm", "python", "jvm",
            ], id: \.self
          ) { Text($0) }
        }
        Picker("Instruction budget per traversal", selection: $studio.instructionBudget) {
          ForEach([8192, 32768, 65536], id: \.self) { Text(String($0)).tag($0) }
        }
        Stepper("Universal slice \(studio.slice)", value: $studio.slice, in: 0...127)
      }
      SwiftUI.Section("MCP access") {
        Toggle(
          "Private offline mode",
          isOn: Binding(
            get: { studio.offline }, set: studio.setOffline))

        Toggle(
          "Allow access to approved projects",
          isOn: Binding(
            get: { studio.permission }, set: { studio.admin([$0 ? "enable" : "disable"]) })
        ).disabled(studio.offline)
        Picker("Connection", selection: $transport) {
          Text("Local stdio").tag("stdio")
          Text("Streamable HTTP").tag("HTTP")
        }.pickerStyle(.segmented)
        if transport == "stdio" {
          Text("The MCP client launches GhostMCP on demand.").font(.caption)
          Text(Bundle.main.resourceURL!.appendingPathComponent("GhostMCP").path).font(
            .caption.monospaced()
          ).textSelection(.enabled)
        } else {
          Stepper("Endpoint  127.0.0.1:\(String(port))/mcp", value: $port, in: 1024...65535)
            .disabled(studio.serverRunning)
          SecureField("Bearer credential · 32 or more characters", text: $token).disabled(
            studio.serverRunning)
          HStack {
            Button("Save bearer to Keychain") {
              do {
                try Credential.save(token)
                studio.log("Credential saved to Keychain")
              } catch { studio.log(error.localizedDescription) }
            }.disabled(token.count < 32)
            Button("Load bearer") {
              do { token = try Credential.read() } catch { studio.log(error.localizedDescription) }
            }
          }.disabled(studio.serverRunning)
          Stepper(
            "Requests per minute  " + String(requests), value: $requests, in: 60...6000, step: 60
          ).disabled(studio.serverRunning)
          Toggle("Allow project annotations", isOn: $writes).disabled(studio.serverRunning)
          Button(studio.serverRunning ? "Stop HTTP server" : "Start HTTP server") {
            if studio.serverRunning {
              studio.stop()
            } else {
              studio.startHTTP(token: token, writes: writes, port: port, requests: requests)
            }
          }.disabled(!studio.serverRunning && (!studio.permission || token.count < 32))
        }
        Button("Emergency disconnect", role: .destructive, action: studio.disconnect)
      }
      SwiftUI.Section("Saved projects") {
        if studio.projects.isEmpty { Text("No saved projects").foregroundStyle(.secondary) }
        ForEach(studio.projects) { p in
          HStack {
            Button(p.name) { studio.reopen(p) }
            Spacer()
            Button(p.approved == 1 ? "Revoke" : "Approve") {
              studio.admin([p.approved == 1 ? "revoke" : "grant", p.id])
            }
          }
        }
      }
    }.formStyle(.grouped).frame(width: 540, height: 550).task { await studio.refresh() }
  }
}

@main struct GhostApp: App {
  @StateObject var studio = Studio()
  var body: some Scene {
    WindowGroup("GHOST") { Workbench(studio: studio).onOpenURL { studio.open($0) } }.defaultSize(
      width: 1280, height: 780
    )
    .commands {
      CommandMenu("Project") {
        Button("Undo Project Annotation") { studio.replay("undo") }
          .keyboardShortcut("z", modifiers: [.command, .option]).disabled(studio.savedID == nil)
        Button("Redo Project Annotation") { studio.replay("redo") }
          .keyboardShortcut("z", modifiers: [.command, .option, .shift]).disabled(
            studio.savedID == nil)
      }
      CommandGroup(replacing: .newItem) {
        Button("Open Binary…", action: studio.pick).keyboardShortcut("o")
        Button("Save Project") { studio.save(share: false) }.keyboardShortcut("s").disabled(
          studio.file == nil)
      }
    }
    WindowGroup("Research Records", id: "research", for: ResearchWindowContext.self) { $context in
      if let context { EvidenceWindow(context: context) }
    }.defaultSize(width: 940, height: 620)
    Settings { Preferences(studio: studio) }
  }
}
