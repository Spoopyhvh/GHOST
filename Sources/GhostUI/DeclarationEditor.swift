import SwiftUI

struct DeclarationTarget: Identifiable {
  let project, address, name: String
  let variables: [String]
  let notes: [Note]
  var id: String { project + "/" + address }

  init(project: String, function: Routine, notes: [Note]) {
    self.project = project
    address = function.address
    name = function.name
    variables = Array(Set(function.semantic?.ssa?.map(\.register) ?? [])).sorted()
    self.notes = notes.filter { $0.address == function.address }
  }
}

struct DeclarationEditor: View {
  @ObservedObject var studio: Studio
  let target: DeclarationTarget
  @Environment(\.dismiss) private var dismiss
  @FieldState private var field = "signature"
  @FieldState private var signature = ""
  @FieldState private var type = "uint32_t"
  @FieldState private var saving = false
  @FieldState private var error: String?

  private var value: String {
    field == "signature" ? signature.trimmingCharacters(in: .whitespacesAndNewlines) : type
  }
  private var stored: String? { target.notes.first { $0.kind == field }?.text }
  private var valid: Bool {
    field != "signature" || (!value.isEmpty && value.utf8.count <= 256 &&
      value.range(of: "^[A-Za-z0-9_ (),*]+$", options: .regularExpression) != nil)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("Edit declaration").font(.title2.bold())
      Text(target.name + "  ·  " + target.address).font(.system(.body, design: .monospaced))
      Picker("Declaration", selection: $field) {
        Text("Function signature").tag("signature")
        ForEach(target.variables, id: \.self) { variable in
          Text(variable).tag("type:" + variable)
        }
      }
      if field == "signature" {
        TextField("Function signature", text: $signature,
                  prompt: Text("uint32_t function(uint32_t value)"))
          .textFieldStyle(.roundedBorder)
        if !valid && !signature.isEmpty {
          Text("Use up to 256 ASCII letters, digits, spaces, underscores, parentheses, commas or asterisks.")
            .font(.caption).foregroundStyle(.secondary)
        }
      } else {
        Picker("Assigned scalar type", selection: $type) {
          Text("uint32_t").tag("uint32_t")
          Text("int32_t").tag("int32_t")
        }.pickerStyle(.segmented)
      }
      if let error { Text(error).foregroundStyle(.red).textSelection(.enabled) }
      HStack {
        Spacer()
        Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
        Button("Save declaration") {
          let kind = field, text = value
          saving = true
          Task {
            do {
              try await studio.writeNote(project: target.project, address: target.address,
                                         kind: kind, text: text)
              dismiss()
            } catch {
              self.error = error.localizedDescription
              saving = false
            }
          }
        }.keyboardShortcut(.defaultAction)
          .disabled(!valid || value == stored || target.project != studio.savedID)
      }
    }.padding(22).frame(minWidth: 440)
      .disabled(saving).interactiveDismissDisabled(saving)
      .onAppear { signature = target.notes.first { $0.kind == "signature" }?.text ?? "" }
      .onChange(of: field) { _, kind in
        error = nil
        if kind != "signature" {
          type = target.notes.first { $0.kind == kind }?.text ?? "uint32_t"
        }
      }
  }
}

struct PseudocodeDeclarations: View {
  let address: String
  let notes: [Note]
  var body: some View {
    let assigned = notes.filter {
      $0.address == address && ($0.kind == "signature" || $0.kind.hasPrefix("type:"))
    }.sorted { $0.kind < $1.kind }
    if !assigned.isEmpty {
      VStack(alignment: .leading, spacing: 3) {
        Text("Analyst declarations").font(.caption.bold()).foregroundStyle(.secondary)
        ForEach(assigned, id: \.kind) { item in
          Text(item.kind == "signature" ? item.text : item.text + " " + String(item.kind.dropFirst(5)))
            .font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
        }
      }.padding(.horizontal, 10).padding(.vertical, 6)
    }
  }
}
