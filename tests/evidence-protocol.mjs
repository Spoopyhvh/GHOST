import assert from "node:assert/strict";

export async function exerciseEvidence(client, admin) {
  const id = admin("save", "fixtures/joins-arm64.o", "auto", "0", "4096");
  const { address: anchor } = JSON.parse(admin("inspect", id)).instructions[0];
  const project = { project: id };
  async function request(name, args, allowed = true) {
    const result = await client.callTool({
      name: "ghost_" + name,
      arguments: { ...project, ...args },
    });
    assert.equal(Boolean(result.isError), !allowed, JSON.stringify(result));
    return result.structuredContent?.data;
  }
  const author = "fixture reviewer";
  const evidence = JSON.parse(
    admin("evidence-capture", id, anchor, "Review arithmetic fixture", author),
  );
  const evidenceArgs = { evidenceId: evidence.id };
  await request("get_evidence", evidenceArgs, false);
  admin("evidence-share", id, evidence.id, "on");
  await request("get_evidence", evidenceArgs, false);
  admin("grant", id);
  const observed = await request("get_evidence", evidenceArgs);
  assert.equal(observed.observation.location.address, anchor);
  assert.equal(observed.noteProvenance.classification, "unverified annotation");
  assert.equal(
    (await request("list_evidence", { query: "ARITHMETIC", limit: 1 })).items[0]
      .id,
    evidence.id,
  );
  assert.equal((await request("get_evidence_history", evidenceArgs)).total, 1);

  const investigation = JSON.parse(
    admin(
      "investigation-create",
      id,
      "Reference arithmetic",
      "Compare the recorded operation",
      author,
    ),
  );
  const investigationArgs = { investigationId: investigation.id };
  const hypothesis = JSON.parse(
    admin(
      "investigation-hypothesis",
      id,
      investigation.id,
      "Two operands determine the output",
      author,
    ),
  );
  admin(
    "investigation-link",
    id,
    investigation.id,
    hypothesis.id,
    evidence.id,
    "1",
    "supports",
    author,
  );
  await request("get_investigation_report", investigationArgs, false);
  admin("investigation-share", id, investigation.id, "on");
  assert.equal(
    (await request("list_investigations")).items[0].id,
    investigation.id,
  );
  const report = await request("get_investigation_report", investigationArgs);
  assert.equal(report.progress.pending, 1);
  assert.equal(report.links.items[0].evidenceRevision, 1);

  admin(
    "evidence-revise",
    id,
    evidence.id,
    "1",
    "Revised evidence text",
    author,
  );
  await request("get_evidence", evidenceArgs, false);
  assert.equal(
    (await request("get_investigation_report", investigationArgs)).links.total,
    0,
  );
  admin("evidence-share", id, evidence.id, "on");
  assert.equal(
    (await request("get_evidence_history", { ...evidenceArgs, limit: 1 })).next,
    1,
  );
  admin("offline");
  await request("get_evidence", evidenceArgs, false);
  admin("online");
  admin("revoke", id);
  await request("get_investigation_report", investigationArgs, false);
  console.log(
    "Passed shared research records, attributed hypotheses, revision paging, private-by-default and live MCP revocation",
  );
}
