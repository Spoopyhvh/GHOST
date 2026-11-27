import SwiftUI

private struct DependencyNode: Identifiable {
  let id, label, operation, address: String
  let isUseSite: Bool
}

private struct DependencyLink: Hashable {
  let from, to: String
}

private enum DependencyDirection: String, CaseIterable {
  case inputs = "Inputs"
  case uses = "Uses"
}

private struct DependencySlice {
  let layers: [[DependencyNode]]
  let links: [DependencyLink]
  let truncated: Bool
}

private struct DependencySnapshot {
  let nodes: [DependencyNode]
  let links: [DependencyLink]

  init(_ semantic: SemanticView?) {
    var values = (semantic?.ssa ?? []).map {
      DependencyNode(
        id: $0.id, label: $0.id, operation: $0.op, address: $0.address, isUseSite: false)
    }
    var known = Set(values.map(\.id))
    var discovered = Set<DependencyLink>()
    var connections: [DependencyLink] = []
    for use in semantic?.references ?? [] where known.contains(use.definition) {
      let site = ["branch", "return"].contains(use.user)
      let id = site ? "\(use.address):\(use.user)" : use.user
      if site && known.insert(id).inserted {
        values.append(
          DependencyNode(
            id: id, label: use.user, operation: "use site", address: use.address, isUseSite: true))
      }
      let link = DependencyLink(from: use.definition, to: id)
      if known.contains(id) && discovered.insert(link).inserted { connections.append(link) }
    }
    nodes = values
    links = connections
  }

  func slice(from anchor: DependencyNode, direction: DependencyDirection) -> DependencySlice {
    let upstream = direction == .inputs
    let neighbor = Dictionary(grouping: links, by: { upstream ? $0.to : $0.from })
    let byID = Dictionary(nodes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var layers = [[anchor]]
    var visited: Set<String> = [anchor.id]
    var truncated = false
    while let current = layers.last {
      let nextKeys = current.flatMap { node in
        (neighbor[node.id] ?? []).map { edge in upstream ? edge.from : edge.to }
      }.filter { !visited.contains($0) }
      if nextKeys.isEmpty { break }
      if layers.count == 5 {
        truncated = true
        break
      }
      var next: [DependencyNode] = []
      for id in nextKeys {
        guard !visited.contains(id), let item = byID[id] else { continue }
        if visited.count == 64 {
          truncated = true
          break
        }
        visited.insert(id)
        next.append(item)
      }
      if next.isEmpty { break }
      layers.append(next)
      if truncated { break }
    }
    let visible = links.filter { visited.contains($0.from) && visited.contains($0.to) }
    return DependencySlice(
      layers: upstream ? Array(layers.reversed()) : layers,
      links: visible, truncated: truncated)
  }
}

struct DependencyView: View {
  @ObservedObject var studio: Studio
  @Environment(\.dismiss) private var dismiss
  @FieldState private var selection: String?
  @FieldState private var filter = ""
  @FieldState private var direction: DependencyDirection = .inputs
  @FieldState private var zoom = 1.0

  var body: some View {
    let routine = studio.current
    let snapshot = DependencySnapshot(routine?.semantic)
    let chosen =
      snapshot.nodes.first { $0.id == selection }
      ?? snapshot.nodes.first { $0.address == studio.active && !$0.isUseSite }
      ?? snapshot.nodes.first

    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .firstTextBaseline) {
        Text("Data dependencies").font(.title2.bold())
        if let routine {
          Text(routine.name).font(.body.monospaced()).foregroundStyle(.secondary)
        }
        Spacer()
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
      if let chosen {
        let slice = snapshot.slice(from: chosen, direction: direction)
        HSplitView {
          VStack(alignment: .leading, spacing: 6) {
            TextField("Filter values or addresses", text: $filter)
              .textFieldStyle(.roundedBorder)
            List(selection: Binding(get: { chosen.id }, set: { selection = $0 })) {
              ForEach(snapshot.nodes.filter(matches)) { node in
                VStack(alignment: .leading, spacing: 2) {
                  Text(node.label).lineLimit(1)
                  Text(node.address + "  " + node.operation)
                    .font(.caption2.monospaced()).foregroundStyle(.secondary)
                }.tag(node.id)
              }
            }.listStyle(.inset)
          }
          .frame(minWidth: 180, idealWidth: 200, maxWidth: 250)
          VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 12) {
              Picker("Direction", selection: $direction) {
                ForEach(DependencyDirection.allCases, id: \.self) { Text($0.rawValue) }
              }.pickerStyle(.segmented).labelsHidden().frame(width: 143)
              Spacer()
              Slider(value: $zoom, in: 0.75...1.65) { Text("Zoom") }
                .frame(maxWidth: 130)
            }
            graph(slice, selected: chosen.id)
            if slice.truncated {
              Text("Showing up to 64 nodes and four steps from the selection.")
                .font(.caption).foregroundStyle(.secondary)
            } else if slice.layers.count == 1 {
              Text(direction == .inputs ? "No observed input definitions." : "No observed uses.")
                .font(.caption).foregroundStyle(.secondary)
            }
            HStack {
              Text("Observed scalar SSA links").font(.caption).foregroundStyle(.secondary)
              Spacer()
              Button("Go to \(chosen.address)") {
                studio.tab = "Assembly"
                studio.go(chosen.address)
                dismiss()
              }
            }
          }.padding(.leading, 6)
        }
      } else {
        ContentUnavailableView(
          "No SSA definitions", systemImage: "point.3.connected.trianglepath.dotted",
          description: Text("Select a function with a modeled scalar snapshot."))
      }
    }.padding(18).frame(minWidth: 820, minHeight: 490)
  }

  private func matches(_ node: DependencyNode) -> Bool {
    filter.isEmpty
      || [node.label, node.operation, node.address].contains {
        $0.localizedCaseInsensitiveContains(filter)
      }
  }

  private func graph(_ slice: DependencySlice, selected: String) -> some View {
    let scale = CGFloat(zoom)
    let width = 150 * scale
    let height = 40 * scale
    let pitchX = 195 * scale
    let pitchY = 54 * scale
    let maxRows = slice.layers.map(\.count).max() ?? 1
    let canvasWidth = max(480, CGFloat(slice.layers.count) * pitchX)
    let canvasHeight = max(255, CGFloat(maxRows) * pitchY + 28)
    let entries = positioned(
      slice.layers, pitchX: pitchX, pitchY: pitchY,
      width: canvasWidth, height: canvasHeight)
    let positions = Dictionary(
      entries.map { ($0.0.id, $0.1) }, uniquingKeysWith: { first, _ in first })
    return ScrollView([.horizontal, .vertical]) {
      ZStack(alignment: .topLeading) {
        Canvas { context, _ in
          var path = Path()
          for edge in slice.links {
            guard let source = positions[edge.from], let target = positions[edge.to] else {
              continue
            }
            let begin = CGPoint(x: source.x + width / 2, y: source.y)
            let end = CGPoint(x: target.x - width / 2, y: target.y)
            // The offset arc separates cycles and edges within the same layer.
            let lead = max(20, abs(end.x - begin.x) * 0.4)
            path.move(to: begin)
            path.addCurve(
              to: end, control1: CGPoint(x: begin.x + lead, y: begin.y),
              control2: CGPoint(x: end.x - lead, y: end.y))
            path.move(to: CGPoint(x: end.x - 6, y: end.y - 3))
            path.addLine(to: end)
            path.addLine(to: CGPoint(x: end.x - 6, y: end.y + 3))
          }
          context.stroke(path, with: .color(.secondary.opacity(0.6)), lineWidth: 1)
        }
        .accessibilityHidden(true)
        ForEach(entries, id: \.0.id) { node, position in
          Button {
            selection = node.id
            if node.isUseSite { direction = .inputs }
          } label: {
            VStack(alignment: .leading, spacing: 3) {
              Text(node.label).font(
                .system(size: 11 * scale, weight: .semibold, design: .monospaced))
              Text(node.address + "  " + node.operation)
                .font(.system(size: 9 * scale, design: .monospaced))
                .foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .padding(.horizontal, 8)
            .frame(width: width, height: height, alignment: .leading)
            .background(
              Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 5)
            )
            .overlay {
              RoundedRectangle(cornerRadius: 5)
                .stroke(node.id == selected ? violet : Color.secondary.opacity(0.3), lineWidth: 1)
            }
          }
          .buttonStyle(.plain)
          .position(position)
          .accessibilityLabel(node.label + " " + node.operation + " at " + node.address)
        }
      }.frame(width: canvasWidth, height: canvasHeight)
    }
    .defaultScrollAnchor(direction == .inputs ? .trailing : .leading)
    .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 6))
    .accessibilityIdentifier("dependency-graph")
  }

  private func positioned(
    _ layers: [[DependencyNode]], pitchX: CGFloat, pitchY: CGFloat,
    width: CGFloat, height: CGFloat
  ) -> [(DependencyNode, CGPoint)] {
    layers.enumerated().flatMap { column, nodes in
      nodes.enumerated().map { row, node in
        let x = width / 2 + (CGFloat(column) - CGFloat(layers.count - 1) / 2) * pitchX
        let y = height / 2 + (CGFloat(row) - CGFloat(nodes.count - 1) / 2) * pitchY
        return (node, CGPoint(x: x, y: y))
      }
    }
  }
}
