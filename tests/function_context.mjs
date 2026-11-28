// Runs the production transports on an isolated registry with fixture-only approvals.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const folder = mkdtempSync(join(tmpdir(), "ghost-context-"));
const executables = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const env = {
  ...process.env,
  GHOST_STORE: folder,
  GHOST_TOKEN: randomBytes(32).toString("hex"),
  GHOST_PORT: String(randomInt(43000, 49000)),
};
const admin = (...args) =>
  execFileSync(join(executables, "ghost-project"), args, {
    env,
    encoding: "utf8",
  }).trim();
const json = (...args) => JSON.parse(admin(...args));
const http = process.argv.includes("--http");
const client = new Client({ name: "ghost-context-check", version: "1" });
let child, db;
try {
  const fixture = "fixtures/joins-arm64.o",
    bytes = readFileSync(fixture);
  const legacyReport = JSON.parse(readFileSync("tests/data/legacy-arm64.json"));
  const legacyBytes = readFileSync("fixtures/branches-arm64");
  const legacyId = createHash("sha256")
    .update("auto|0|")
    .update(legacyBytes)
    .digest("hex");
  db = new DatabaseSync(join(folder, "projects.sqlite3"));
  db.exec(
    "CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,info TEXT NOT NULL," +
      "report TEXT NOT NULL, source BLOB NOT NULL,approved INTEGER NOT NULL DEFAULT 0)",
  );
  db.prepare("INSERT INTO projects VALUES(?,?,?,?,?,1)").run(
    legacyId,
    "v1",
    JSON.stringify(legacyReport.info),
    JSON.stringify(legacyReport),
    legacyBytes,
  );
  const project = admin("approve", fixture),
    privateId = admin("save", "fixtures/joins-x64.o");
  const report = json("inspect", project),
    fn = report.functions[0],
    address = fn.address;
  const instructions = report.instructions.filter(
    (i) =>
      BigInt(i.address) >= BigInt(address) &&
      BigInt(i.address) < BigInt(fn.end),
  );
  const privateNote = "PRIVATE-CURRENT-FUNCTION",
    otherNote = "SHARED-OTHER-FUNCTION",
    sharedNote = "SHARED-CURRENT";
  const capture = (anchor, note, shared) => {
    const { id } = json(
      "evidence-capture",
      project,
      anchor,
      note,
      "test-operator",
    );
    if (shared) admin("evidence-share", project, id, "on");
    return id;
  };
  const hidden = capture(address, privateNote, false);
  const shared = capture(instructions[1].address, sharedNote, true);
  const neighbor = capture(report.functions[1].address, otherNote, true);
  if (http) {
    const url = new URL("http://127.0.0.1:" + env.GHOST_PORT + "/mcp");
    child = spawn(
      join(executables, "GhostMCP"),
      ["--function-context", "--http"],
      { env, stdio: ["ignore", "ignore", "inherit"] },
    );
    for (let i = 0; i < 50; i++) {
      try {
        assert.equal((await fetch(url)).status, 401);
        break;
      } catch (error) {
        if (child.exitCode !== null || i === 49) throw error;
        await delay(80);
      }
    }
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: {
          headers: { Authorization: "Bearer " + env.GHOST_TOKEN },
        },
      }),
    );
  } else {
    await client.connect(
      new StdioClientTransport({
        command: join(executables, "GhostMCP"),
        args: ["--function-context"],
        env,
      }),
    );
  }
  const { tools } = await client.listTools();
  const definition = tools.find((t) => t.name === "ghost_get_function_context");
  assert(definition, "context opt-in did not advertise the operation");
  // 9.2 Full profile: 9.1 read catalog + get_function_context + 8 compound tools.
  const catalog = JSON.parse(readFileSync("tests/efficiency/tool-catalog.json", "utf8"));
  assert.deepEqual(tools.map((t) => t.name).sort(),
    [...catalog.read, "ghost_get_function_context", ...catalog.compound].sort());
  assert.equal(tools.length, 97);
  assert.equal(definition.annotations.readOnlyHint, true);
  assert.equal(definition.inputSchema.additionalProperties, false);
  assert(definition.outputSchema.properties.data);
  const request = (args = {}) =>
    client.callTool({
      name: definition.name,
      arguments: { project, address, ...args },
    });
  const data = async (args = {}) => {
    const reply = await request(args);
    assert(!reply.isError, JSON.stringify(reply));
    return reply.structuredContent.data;
  };
  assert.equal((await request({ project: legacyId, address: legacyReport.functions[0].address })).isError, true);
  assert.equal(json("grant-review-decide", legacyId, "unreviewed", "keep").approved, true);
  const historical = await data({
    project: legacyId,
    address: legacyReport.functions[0].address,
  });
  assert.equal(historical.decompilation.status, "legacy");
  assert.equal(historical.snapshot.recordedSourceSha256, null);
  assert.equal(historical.snapshot.engineRevision, null);
  assert.equal(
    historical.snapshot.sourceSha256,
    createHash("sha256").update(legacyBytes).digest("hex"),
  );
  assert.deepEqual(
    historical.pseudocode.items,
    legacyReport.functions[0].pseudocode.slice(0, 8),
  );
  const first = await data({ limit: 1 });
  assert.equal(
    first.snapshot.recordedSourceSha256,
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.equal(first.snapshot.engineRevision, report.info.engineRevision);
  assert.equal(first.function.address, address);
  assert.equal(first.decompilation.status, fn.semantic.status);
  assert.deepEqual(
    first.instructions.items.map((x) => x.bytes),
    [instructions[0].bytes],
  );
  assert.equal(first.instructions.total, instructions.length);
  assert.equal(first.instructions.next, 1);
  assert.equal(first.pseudocode.items[0].text, fn.semantic.lines[0].text);
  assert.equal(first.edges.total, fn.cfg.edges.length);
  assert.deepEqual(first.edges.items[0], fn.cfg.edges[0]);
  assert.equal(first.evidence.total, 1);
  assert.equal(first.evidence.items[0].id, shared);
  assert.equal(first.evidence.items[0].note, sharedNote);
  assert.equal(
    first.evidence.items[0].noteClassification,
    "unverified annotation",
  );
  for (const secret of [hidden, privateNote, neighbor, otherNote])
    assert(!JSON.stringify(first).includes(secret));
  const second = await data({
    limit: 1,
    offsets: { instructions: 1, pseudocode: 1, edges: 1, evidence: 1 },
    reportRevision: first.snapshot.reportRevision,
  });
  assert.equal(second.instructions.items[0].bytes, instructions[1].bytes);
  assert.equal(second.pseudocode.items[0].text, fn.semantic.lines[1].text);
  assert.equal(second.evidence.items.length, 0);
  const stale = await request({
    reportRevision: first.snapshot.reportRevision + 1,
  });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /revision/i);
  assert.equal((await request({ project: privateId })).isError, true);
  assert.equal(
    (await request({ address: "0x7fffffffffffffff" })).isError,
    true,
  );
  await assert.rejects(async () => {
    const bad = await request({ limit: 17 });
    if (bad.isError) throw Error("invalid");
  });
  for (const [fixture, slice] of [
    ["fixtures/branches-arm64", "0"],
    ["fixtures/branches-x64", "0"],
    ["fixtures/branches-fat", "0"],
    ["fixtures/branches-fat", "1"],
  ]) {
    const candidate = admin("approve", fixture, "auto", slice);
    const saved = json("inspect", candidate);
    const current = saved.functions.find((f) => f.name === "_tally");
    assert(current);
    const context = await data({
      project: candidate,
      address: current.address,
    });
    const input = readFileSync(fixture);
    assert.equal(
      context.snapshot.sourceSha256,
      createHash("sha256").update(input).digest("hex"),
    );
    assert.equal(context.snapshot.architecture, saved.info.architecture);
    assert.equal(context.function.intervalSha256, current.sha256);
    for (const item of context.instructions.items) {
      const offset = Number(BigInt(item.offset));
      assert.equal(
        item.bytes,
        input.toString("hex", offset, offset + item.bytes.length / 2),
      );
    }
    assert.deepEqual(
      context.pseudocode.items,
      (current.semantic.status === "modeled"
        ? current.semantic.lines
        : current.pseudocode
      ).slice(0, 8),
    );
    assert.equal(
      context.diagnostics.total,
      current.semantic.diagnostics.length,
    );
    assert.equal(
      context.limitations.total,
      current.semantic.limitations.length,
    );
  }
  db.exec("PRAGMA busy_timeout=5000");
  // Reserve the writer lock so a successful MCP delivery cannot commit until
  // the local revocation transaction commits. The warmed worker can read WAL.
  async function raceRevoke(update) {
    db.exec("BEGIN IMMEDIATE");
    let settled = false;
    const pending = request().finally(() => {
      settled = true;
    });
    try {
      await delay(100);
      assert.equal(
        settled,
        false,
        "request crossed the required audit-write barrier",
      );
      update();
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      await pending.catch(() => {});
      throw error;
    }
    return pending;
  }
  const withdrawn = await raceRevoke(() =>
    db
      .prepare("UPDATE evidence_records SET shared=0 WHERE project=? AND id=?")
      .run(project, shared),
  );
  assert(!JSON.stringify(withdrawn).includes(sharedNote));
  assert(!JSON.stringify(withdrawn).includes(shared));
  if (!withdrawn.isError)
    assert.equal(withdrawn.structuredContent.data.evidence.total, 0);
  assert.equal((await data()).evidence.total, 0);
  const emergency = await raceRevoke(() =>
    db.prepare("UPDATE settings SET value=0 WHERE key='enabled'").run(),
  );
  assert.equal(emergency.isError, true);
  admin("enable");
  const interrupted = await raceRevoke(() =>
    db.prepare("UPDATE settings SET value=1 WHERE key='offline'").run(),
  );
  assert.equal(interrupted.isError, true);
  assert.equal((await request()).isError, true);
  admin("online");
  admin("revoke", project);
  assert.equal((await request()).isError, true);
  admin("grant", project);
  assert.equal((await data()).evidence.total, 0);
  const pruned = await raceRevoke(() =>
    db.prepare("UPDATE projects SET approved=0 WHERE id=?").run(project),
  );
  assert.equal(pruned.isError, true);
  admin("grant", project);
  const damaged = Buffer.from(bytes);
  damaged[Number(instructions[0].offset)] ^= 1;
  db.prepare("UPDATE projects SET source=? WHERE id=?").run(damaged, project);
  assert.equal((await request()).isError, true);
  assert.deepEqual(bytes, readFileSync(fixture));
  console.log(
    JSON.stringify(
      {
        transport: http ? "authenticated-loopback-http" : "stdio",
        discovered: tools.length,
        checked: [
          "strict_schema",
          "historical_v1_snapshot_with_null_source_hash_and_no_semantic_model",
          "sha_and_provenance",
          "instruction_and_pseudocode_ground_truth",
          "cfg_edges",
          "arm64_x86_64_executable_and_both_fat_slices",
          "evidence_separate_grants",
          "sibling_function_exclusion",
          "independent_section_offsets",
          "revision_guard",
          "private_project_denial",
          "invalid_input_and_budget",
          "writer_barrier_record_revocation",
          "writer_barrier_emergency_disconnect",
          "writer_barrier_offline_denial",
          "writer_barrier_project_revocation",
          "source_byte_disagreement",
          "original_input_integrity",
        ],
        pass: true,
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
  if (child && child.exitCode === null) child.kill();
  db?.close();
  rmSync(folder, { recursive: true, force: true });
}
