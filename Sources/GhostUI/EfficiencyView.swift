import SwiftUI

// GHOST 9.2 Efficiency workspace. Every value is read from GhostMCP's local
// measurements (`ghost-project efficiency-stats`). Token figures are labeled
// estimates derived from bytes. Model token usage is not visible to GHOST
// and is never shown as if it were.
struct EfficiencyView: View {
  struct Summary: Decodable {
    let requests, compound, legacy, rejected, bytes, cacheHits, cacheMisses, deduplicated: Int
    let localMs, peakRss, peakWorkers, peakQueue, estimatedTokens: Int
    let budgetUse: Double?
  }
  struct SessionSummary: Decodable {
    let id: String
    let requests, compound, legacy, rejected, bytes, cacheHits, cacheMisses, deduplicated: Int
    let localMs, peakRss, peakWorkers, peakQueue, estimatedTokens: Int
    let budgetUse: Double?
  }
  struct Settings: Decodable {
    let profile, detail: String
    let cacheLimitMiB: Int
    let cacheEnabled: Bool
  }
  struct Client: Decodable {
    let session: String
    let client: String?
    let profile, transport, started, lastSeen: String
  }
  struct ToolRow: Decodable {
    let tool, kind: String
    let n, bytes, estimatedTokens: Int
    let avgMs: Double?
  }
  struct Revision: Decodable { let project, name, revision: String }
  struct CacheTotals: Decodable { let hits, misses, stores, evictions, corrupt: Int }
  struct Cache: Decodable {
    let entries, valueBytes, fileBytes: Int
    let cumulative: CacheTotals
  }
  struct Report: Decodable {
    let settings: Settings
    let clients: [Client]
    let session: SessionSummary?
    let cumulative: Summary
    let byTool: [ToolRow]
    let revisions: [Revision]
    let cache: Cache
    let modelTokens: String
  }

  @Environment(\.dismiss) private var dismiss
  @FieldState private var report: Report?
  @FieldState private var failure = ""
  @FieldState private var scope = "Session"
  @FieldState private var profile = "full"
  @FieldState private var detail = "brief"
  @FieldState private var cacheLimit = 256
  @FieldState private var cacheEnabled = true
  @FieldState private var confirmClear = false
  @FieldState private var confirmReset = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("Efficiency").font(.title2)
        Spacer()
        Picker("View", selection: $scope) {
          Text("Session").tag("Session")
          Text("Cumulative").tag("Cumulative")
        }.pickerStyle(.segmented).frame(width: 220)
      }
      if !failure.isEmpty { Text(failure).foregroundStyle(.secondary) }
      if let report {
        controls(report)
        Divider()
        ScrollView {
          VStack(alignment: .leading, spacing: 14) {
            metrics(report)
            clients(report)
            tools(report)
            revisions(report)
            Label(report.modelTokens, systemImage: "info.circle")
              .font(.caption).foregroundStyle(.secondary)
          }.frame(maxWidth: .infinity, alignment: .leading)
        }
      } else {
        ProgressView()
      }
      HStack {
        Button("Refresh") { Task { await load() } }
        Button("Reset statistics…") { confirmReset = true }
        Spacer()
        Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
    }
    .padding(20).frame(minWidth: 820, minHeight: 600)
    .task {
      while !Task.isCancelled {
        await load()
        try? await Task.sleep(for: .seconds(5))
      }
    }
    .confirmationDialog("Clear the analysis cache?", isPresented: $confirmClear) {
      Button("Clear Cache", role: .destructive) { Task { await set(["cache-clear"]) } }
    } message: {
      Text("Cached analysis is derived data and is recomputed on demand. Projects, notes and evidence are not affected.")
    }
    .confirmationDialog("Reset efficiency statistics?", isPresented: $confirmReset) {
      Button("Reset", role: .destructive) { Task { await set(["efficiency-reset"]) } }
    }
  }

  @ViewBuilder private func controls(_ r: Report) -> some View {
    Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
      GridRow {
        Text("Default MCP profile")
        Picker("Default MCP profile", selection: $profile) {
          Text("Compact (8 tools)").tag("compact")
          Text("Standard").tag("standard")
          Text("Full (all tools)").tag("full")
        }.labelsHidden().frame(width: 200)
          .onChange(of: profile) { _, value in
            if value != r.settings.profile { Task { await set(["efficiency-set", "mcp-profile", value]) } }
          }
        Text("Applies to MCP servers started later without --profile. Running clients keep their catalog.")
          .font(.caption).foregroundStyle(.secondary)
      }
      GridRow {
        Text("Default response detail")
        Picker("Default response detail", selection: $detail) {
          Text("Brief").tag("brief")
          Text("Standard").tag("standard")
          Text("Detailed").tag("detailed")
        }.labelsHidden().frame(width: 200)
          .onChange(of: detail) { _, value in
            if value != r.settings.detail { Task { await set(["efficiency-set", "response-detail", value]) } }
          }
        Text("Compound tools use this when a request does not name a detail level.")
          .font(.caption).foregroundStyle(.secondary)
      }
      GridRow {
        Toggle("Analysis cache", isOn: $cacheEnabled)
          .onChange(of: cacheEnabled) { _, value in
            if value != r.settings.cacheEnabled {
              Task { await set(["efficiency-set", "cache-enabled", value ? "on" : "off"]) }
            }
          }
        Stepper("Limit \(cacheLimit) MiB", value: $cacheLimit, in: 16...8192, step: 64)
          .frame(width: 200)
          .onChange(of: cacheLimit) { _, value in
            Task { await set(["efficiency-set", "cache-limit-mib", String(value)]) }
          }
        HStack {
          Text("\(bytes(r.cache.valueBytes)) in \(r.cache.entries) entries · file \(bytes(r.cache.fileBytes))")
            .font(.caption.monospaced())
          Button("Clear Cache…") { confirmClear = true }
        }
      }
    }
  }

  private func numbers(_ r: Report) -> Summary? {
    if scope == "Cumulative" { return r.cumulative }
    guard let s = r.session else { return nil }
    return Summary(
      requests: s.requests, compound: s.compound, legacy: s.legacy, rejected: s.rejected, bytes: s.bytes,
      cacheHits: s.cacheHits, cacheMisses: s.cacheMisses, deduplicated: s.deduplicated, localMs: s.localMs,
      peakRss: s.peakRss, peakWorkers: s.peakWorkers, peakQueue: s.peakQueue,
      estimatedTokens: s.estimatedTokens, budgetUse: s.budgetUse)
  }

  @ViewBuilder private func metrics(_ r: Report) -> some View {
    if let s = numbers(r) {
      let lookups = s.cacheHits + s.cacheMisses
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), alignment: .leading), count: 4), spacing: 10) {
        tile("MCP requests", "\(s.requests)", "\(s.rejected) rejected")
        tile("Compound", "\(s.compound)", "legacy \(s.legacy)")
        tile("Cache hits", "\(s.cacheHits)", lookups > 0 ? "\(s.cacheHits * 100 / lookups)% of \(lookups)" : "no lookups")
        tile("Cache misses", "\(s.cacheMisses)", "all-time \(r.cache.cumulative.misses)")
        tile("Response bytes", bytes(s.bytes), "measured")
        tile("Response tokens", "≈\(s.estimatedTokens)", "estimate: bytes ÷ 4", estimate: true)
        tile("Duplicates avoided", "\(s.deduplicated)", "reused within a request")
        tile("Local analysis", "\(s.localMs) ms", "measured")
        tile("Budget utilization", s.budgetUse.map { String(format: "%.1f%%", $0) } ?? "–", "compound responses")
        tile("Peak memory", bytes(s.peakRss), "server resident set")
        tile("Worker concurrency", "\(s.peakWorkers) of 4", "peak queue \(s.peakQueue)")
        tile("Analysis revisions", "\(r.revisions.count)", "approved projects")
      }
    } else {
      Text("No MCP session has recorded requests yet.").foregroundStyle(.secondary)
    }
  }

  private func tile(_ title: String, _ value: String, _ note: String, estimate: Bool = false) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 4) {
        Text(title).font(.caption).foregroundStyle(.secondary)
        if estimate {
          Text("EST").font(.caption2.bold()).padding(.horizontal, 4)
            .background(.orange.opacity(0.18), in: Capsule())
        }
      }
      Text(value).font(.title3.monospacedDigit())
      Text(note).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
    }.padding(8).frame(maxWidth: .infinity, alignment: .leading)
      .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
  }

  @ViewBuilder private func clients(_ r: Report) -> some View {
    Text("Active profile and connected clients").font(.headline)
    if r.clients.isEmpty {
      Text("No running GhostMCP server. Default profile for new servers: \(r.settings.profile).")
        .foregroundStyle(.secondary)
    }
    ForEach(r.clients, id: \.session) { c in
      Text("\(c.client ?? "client not yet identified")   \(c.profile)   \(c.transport)   since \(c.started)")
        .font(.caption.monospaced()).textSelection(.enabled)
    }
  }

  @ViewBuilder private func tools(_ r: Report) -> some View {
    Text("Requests by tool (all sessions)").font(.headline)
    Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 3) {
      GridRow {
        Text("Tool"); Text("Kind"); Text("Requests"); Text("Bytes"); Text("≈Tokens"); Text("Avg ms")
      }.font(.caption.bold())
      ForEach(r.byTool, id: \.tool) { t in
        GridRow {
          Text(t.tool); Text(t.kind); Text("\(t.n)"); Text(bytes(t.bytes)); Text("\(t.estimatedTokens)")
          Text(t.avgMs.map { String(format: "%.1f", $0) } ?? "–")
        }.font(.caption.monospaced())
      }
    }
  }

  @ViewBuilder private func revisions(_ r: Report) -> some View {
    if !r.revisions.isEmpty {
      DisclosureGroup("Active analysis revisions (\(r.revisions.count))") {
        ForEach(r.revisions, id: \.project) { v in
          Text("\(v.revision)   \(v.name)").font(.caption.monospaced()).textSelection(.enabled)
        }
      }
    }
  }

  private func bytes(_ n: Int) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(n), countStyle: .binary)
  }

  private func load() async {
    do {
      let data = try await run("ghost-project", ["efficiency-stats"])
      let decoded = try JSONDecoder().decode(Report.self, from: data)
      report = decoded
      profile = decoded.settings.profile
      detail = decoded.settings.detail
      cacheEnabled = decoded.settings.cacheEnabled
      if cacheLimit != decoded.settings.cacheLimitMiB { cacheLimit = decoded.settings.cacheLimitMiB }
      failure = ""
    } catch { failure = error.localizedDescription }
  }

  private func set(_ args: [String]) async {
    do {
      _ = try await run("ghost-project", args)
      await load()
    } catch { failure = error.localizedDescription }
  }
}
