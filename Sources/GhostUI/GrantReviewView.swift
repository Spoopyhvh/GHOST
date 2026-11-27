import SwiftUI

struct GrantReviewView: View {
  private struct Grant: Decodable, Identifiable {
    let id, name, state: String
    let approved: Bool
  }
  private struct Page: Decodable {
    let items: [Grant]
    let next: Int?
    let total, unreviewed, held: Int
  }
  @ObservedObject var studio: Studio
  @Environment(\.dismiss) private var dismiss
  @FieldState private var page: Page?
  @FieldState private var offset = 0
  @FieldState private var pending: Grant?
  @FieldState private var showConfirmation = false
  @FieldState private var busy = false
  @FieldState private var error = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 13) {
      Label("Review legacy grants", systemImage: "lock.shield").font(.title2.weight(.semibold))
      Text("Older workspaces recorded approvals without their origin. Access is paused until you confirm a grant.")
        .foregroundStyle(.secondary)
      Text("Keeping a grant allows authorized MCP clients to receive project data and records you previously shared.")
        .font(.caption).foregroundStyle(.secondary)
      if !error.isEmpty { Text(error).foregroundStyle(.orange).textSelection(.enabled) }
      if let page {
        HStack {
          Text("\(page.unreviewed) unreviewed · \(page.held) held").font(.callout.monospaced())
          Spacer()
          Button("Hold all unreviewed") { act(["grant-review-hold-all"]) }
            .disabled(busy || page.unreviewed == 0)
        }
        if page.items.isEmpty {
          ContentUnavailableView("No grants to review", systemImage: "checkmark.shield")
        } else {
          List(page.items) { grant in
            HStack {
              VStack(alignment: .leading, spacing: 4) {
                Text(grant.name).lineLimit(1)
                Text(grant.state == "unreviewed" ? "Unreviewed · access paused" : "Held · access paused")
                  .font(.caption).foregroundStyle(.secondary)
                Text(grant.id).font(.caption2.monospaced()).textSelection(.enabled)
              }
              Spacer()
              if grant.state == "unreviewed" {
                Button("Hold") { decide(grant, "hold") }
              }
              Button("Keep grant…") {
                pending = grant
                showConfirmation = true
              }
              Button("Revoke", role: .destructive) { decide(grant, "revoke") }
            }.padding(.vertical, 4)
          }.disabled(busy)
        }
      } else if error.isEmpty {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      HStack {
        Button("Refresh") { Task { await load(0) } }.disabled(busy)
        Button("Previous") { Task { await load(max(0, offset - 32)) } }.disabled(busy || offset == 0)
        Button("Next") {
          if let next = page?.next { Task { await load(next) } }
        }.disabled(busy || page?.next == nil)
        Spacer()
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
    }.padding(22).frame(minWidth: 740, minHeight: 420)
      .task { await load(0) }
      .confirmationDialog("Keep this project available to MCP?", isPresented: $showConfirmation,
                          titleVisibility: .visible) {
        Button("Keep grant") { if let pending { decide(pending, "keep") } }
        Button("Cancel", role: .cancel) {}
      } message: {
        if let pending { Text(pending.name + " and independently shared records may be sent to authorized clients.") }
      }
  }

  private func load(_ start: Int) async {
    busy = true
    defer { busy = false }
    do {
      let data = try await run("ghost-project", ["grant-review", String(start), "32"])
      page = try JSONDecoder().decode(Page.self, from: data)
      offset = start
      error = ""
    } catch { self.error = error.localizedDescription }
  }

  private func decide(_ grant: Grant, _ decision: String) {
    act(["grant-review-decide", grant.id, grant.state, decision])
  }

  private func act(_ arguments: [String]) {
    guard !busy else { return }
    busy = true
    Task {
      var failure: String?
      do { _ = try await run("ghost-project", arguments) }
      catch { failure = error.localizedDescription }
      await load(0)
      if let failure { error = failure }
      await studio.refresh()
    }
  }
}
