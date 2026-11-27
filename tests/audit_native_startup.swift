// Compile on macOS with swiftc -O. Use the separate, ad hoc signed audit copies.
// Only the process returned by Process.run() is observed or terminated.
import AppKit
import ApplicationServices
import Foundation

struct ProbeError: Error, CustomStringConvertible {
  let description: String
  init(_ value: String) { description = value }
}

func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000 }
func pump() { _ = RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.005)) }

struct Trial: Encodable {
  let build: String
  let pid: Int32
  let finishedLaunchingMs: Double
  let firstWindowMs: Double?
  let exitStatus: Int32
}

func execute(_ path: String, _ build: String, _ identity: String, _ root: URL,
             _ windowPermission: Bool) throws -> Trial {
  let bundleURL = URL(fileURLWithPath: path).standardizedFileURL
  guard let bundle = Bundle(url: bundleURL), bundle.bundleIdentifier == identity,
        let executable = bundle.executableURL else {
    throw ProbeError("Expected a dedicated benchmark bundle with ID " + identity)
  }
  let folder = root.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
  let process = Process()
  process.executableURL = executable
  process.currentDirectoryURL = folder
  process.environment = ["HOME": folder.path, "PATH": "/usr/bin:/bin",
                         "GHOST_STORE": folder.appendingPathComponent("registry").path,
                         "TMPDIR": folder.path, "LANG": "C"]
  process.standardInput = FileHandle.nullDevice
  process.standardOutput = FileHandle.nullDevice
  process.standardError = FileHandle.nullDevice
  let start = now()
  try process.run()
  let pid = process.processIdentifier
  guard pid > 1 else { throw ProbeError("Child PID unavailable") }
  func stopChild() {
    if process.isRunning { process.terminate() }
    let deadline = now() + 3000
    while process.isRunning && now() < deadline { pump() }
    if process.isRunning { _ = kill(pid, SIGKILL) }
    process.waitUntilExit()
  }
  defer { if process.isRunning { stopChild() } }
  var finished: Double?
  var window: Double?
  var ax = windowPermission ? AXUIElementCreateApplication(pid) : nil
  if let ax { AXUIElementSetMessagingTimeout(ax, 0.05) }
  let deadline = start + 8000
  while process.isRunning && now() < deadline {
    if let child = NSRunningApplication(processIdentifier: pid),
       child.processIdentifier == pid, child.bundleIdentifier == identity,
       child.executableURL?.resolvingSymlinksInPath() == executable.resolvingSymlinksInPath() {
      if child.isFinishedLaunching && finished == nil { finished = now() - start }
      if let target = ax, window == nil {
        var value: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(target, kAXWindowsAttribute as CFString, &value)
        if result == .apiDisabled { ax = nil }
        else if result == .success, let windows = value as? [AXUIElement], !windows.isEmpty {
          window = now() - start
        }
      }
      if finished != nil && (ax == nil || window != nil) { break }
    }
    pump()
  }
  guard let finished else { throw ProbeError("AppKit did not confirm launch completion for child " + String(pid)) }
  stopChild()
  return Trial(build: build, pid: pid, finishedLaunchingMs: finished, firstWindowMs: window,
               exitStatus: process.terminationStatus)
}

struct Results: Encodable {
  let metric = "Fresh process to AppKit isFinishedLaunching and optionally first own AX window"
  let samplesPerBuild = 5
  let diskCache = "system-managed, no cache flushing"
  let axProcessTrusted: Bool
  let trials: [Trial]
}

if ![3, 5].contains(CommandLine.arguments.count) {
  FileHandle.standardError.write(Data("Pass two dedicated GHOST benchmark .app paths and optional before/after version labels\n".utf8))
  exit(2)
}
let labels = CommandLine.arguments.count == 5 ? Array(CommandLine.arguments.suffix(2)) : ["8.0", "8.1"]
let inputs = [(labels[0], "studio.ghost.integrity81.graphbefore", CommandLine.arguments[1]),
              (labels[1], "studio.ghost.integrity81.graphafter", CommandLine.arguments[2])]
let root = FileManager.default.temporaryDirectory.appendingPathComponent("ghost-launch-" + UUID().uuidString)
do {
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
  defer { try? FileManager.default.removeItem(at: root) }
  let permission = AXIsProcessTrusted()
  var trials = [Trial]()
  for pair in 0..<5 {
    for index in (pair.isMultiple(of: 2) ? [0, 1] : [1, 0]) {
      let (build, identity, path) = inputs[index]
      trials.append(try execute(path, build, identity, root, permission))
    }
  }
  guard Set(trials.map(\.pid)).count == trials.count else { throw ProbeError("PID reuse in sample") }
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
  FileHandle.standardOutput.write(try encoder.encode(Results(axProcessTrusted: permission, trials: trials)))
  FileHandle.standardOutput.write(Data("\n".utf8))
} catch {
  FileHandle.standardError.write(Data((String(describing: error) + "\n").utf8))
  exit(1)
}
