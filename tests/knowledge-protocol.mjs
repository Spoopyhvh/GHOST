import assert from "node:assert/strict";

export async function exerciseKnowledge(client, admin) {
  async function call(name, args, allowed = true) {
    const result = await client.callTool({
      name: "ghost_" + name,
      arguments: args,
    });
    assert.equal(Boolean(result.isError), !allowed, JSON.stringify(result));
    return result.structuredContent?.data;
  }
  // The distinct analysis budget provides a fixture ID independent of the
  // projects used by baseline tests.
  const project = admin(
    "save",
    "fixtures/branches-arm64",
    "auto",
    "0",
    "32769",
  );
  assert.throws(() => admin("knowledge-index", project));
  await call("knowledge_query", { project }, false);
  admin("grant", project);
  assert(JSON.parse(admin("knowledge-index", project)).nodes > 0);

  const main = (
    await call("knowledge_query", {
      project,
      kind: "function",
      prefix: "_main",
    })
  ).items[0];
  assert.equal(main.label, "_main");
  const page = await call("knowledge_get_relationships", {
    project,
    node: main.id,
    direction: "outgoing",
    relation: "calls",
    limit: 1,
  });
  assert.equal(page.items.length, 1);
  assert(page.items[0].evidenceAddress);
  assert.equal(page.next, 1);
  const trace = await call("knowledge_trace_dependencies", {
    project,
    node: main.id,
  });
  assert(
    trace.items.some(
      (entry) => entry.node.label === "_tally" && entry.depth === 1,
    ),
  );
  const literals = await call("atlas_search_literals", {
    kind: "string",
    prefix: "ghost compiler",
  });
  assert(
    literals.items.some(
      (row) =>
        row.project === project && row.label === "GHOST compiler fixture",
    ),
  );

  admin("revoke", project);
  await call("knowledge_get_relationships", { project, node: main.id }, false);
  const after = await call("atlas_search_literals", {
    kind: "string",
    prefix: "ghost compiler",
  });
  assert(!after.items.some((row) => row.project === project));
  console.log(
    "Passed four knowledge/literal tools, call evidence, private indexing rejection and live revocation",
  );
}
