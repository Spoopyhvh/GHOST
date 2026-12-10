import SwiftUI

struct DeclarationTarget: Identifiable {
  let project, address, name: String
  let options: [DeclarationOption]
  let variables: [String]
  let notes: [Note]
  var id: String { project + "/" + address }

  init(project: String, function: Routine, notes: [Note]) {
    self.project = project
    address = function.address
    name = function.name
    variables = Array(Set(function.semantic?.ssa?.map(\.register) ?? [])).sorted()
    options = function.declarationOptions ?? []
    self.notes = notes
  }
}

struct DeclarationEditor: View {
  @ObservedObject var studio: Studio
  let target: DeclarationTarget
  @Environment(\.dismiss) private var dismiss
  @FieldState private var field = "signature"
  @FieldState private var signature = ""
  @FieldState private var type = "uint32_t"
  @FieldState private var identifier = ""
  @FieldState private var saving = false
  @FieldState private var error: String?

  private var option: DeclarationOption? { target.options.first { $0.kind == field } }
  private var address: String { option?.address ?? target.address }
  private var value: String {
    if option != nil { return identifier }
    return field == "signature" ? signature.trimmingCharacters(in: .whitespacesAndNewlines) : type
  }
  private var stored: String? { target.notes.first { $0.address == address && $0.kind == field }?.text }
  private var valid: Bool {
    if option != nil {
      let width = (Int(field.split(separator: ":").last ?? "") ?? 0) * 8
      let prefix = field.hasPrefix("member:") ? "(?:u?int" + String(width) + "_t )?" : ""
      return identifier.range(of: "^" + prefix + "[A-Za-z_][A-Za-z0-9_]{0,47}$", options: .regularExpression) != nil
    }
    return field != "signature" || (!value.isEmpty && value.utf8.count <= 256 &&
      value.range(of: "^[A-Za-z0-9_ (),*]+$", options: .regularExpression) != nil)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("Edit declaration").font(.title2.bold())
      Text(target.name + "  ·  " + target.address).font(.system(.body, design: .monospaced))
      Picker("Declaration", selection: $field) {
        Text("Function signature").tag("signature")
        ForEach(target.options, id: \.kind) { item in
          Text(item.label).tag(item.kind)
        }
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
      } else if field.hasPrefix("local:") {
        TextField("Local variable name", text: $identifier).textFieldStyle(.roundedBorder)
      } else if option != nil {
        TextField(field.hasPrefix("layout:") ? "Structure type name" : "Field name or typed field, e.g. uint32_t length", text: $identifier)
          .textFieldStyle(.roundedBorder)
        Text(field.hasPrefix("layout:") ? "Save a structure name, then reopen this editor to name its fields." :
          "This name applies to matching fields on every binding of this structure in the project.")
          .font(.caption).foregroundStyle(.secondary)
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
          let kind = field, text = value, destination = address
          saving = true
          Task {
            do {
              try await studio.writeNote(project: target.project, address: destination,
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
      .onAppear { signature = target.notes.first { $0.address == target.address && $0.kind == "signature" }?.text ?? "" }
      .onChange(of: field) { _, kind in
        error = nil
        if option != nil { identifier = stored ?? "" }
        else if kind != "signature" {
          type = stored ?? "uint32_t"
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
