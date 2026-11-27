// Run in a native CUA session with the isolated GHOST copy open on the held-out
// ARM64 object compiled from fixtures/holdout/native_flags_and_bytes.S.
import assert from "node:assert/strict";

export async function checkNativeCoverage(app) {
  const state = () => app.getAXState({ emit: false, disableDiffing: true });
  async function select(pattern) {
    const line = (await state()).split("\n").find((line) => pattern.test(line));
    assert(line, "Missing desktop element " + pattern);
    await app.click(Number(line.trim().match(/^\d+/)[0]));
    return state();
  }
  await select(/row \((selectable|selected)\) _held_stack_phi$/);
  const modeled = await select(/radio button Description: Coverage,/);
  for (const expected of [
    "7 recognized of 7 reachable",
    "Local stack, byte-level SSA",
    "Modeled whole function",
  ])
    assert(modeled.includes(expected), expected);
  const partial = await select(
    /row \((selectable|selected)\) _held_uninitialized$/,
  );
  for (const expected of [
    "Partial or unresolved",
    "Incomplete effects",
    "Stack storage may be read before initialization",
  ])
    assert(partial.includes(expected), expected);
  const diagnostic = partial.match(
    /link (0x[\da-f]+), Stack storage may be read before initialization/i,
  );
  assert(diagnostic);
  assert.equal(
    diagnostic[1],
    "0x90",
    "Expected the actual eight-byte load in the held-out input",
  );
  const alternate = "0x88";
  await select(/text field \(settable\) Go to address/);
  await app.pressKey("super+a");
  await app.typeText(alternate);
  await app.pressKey("Return");
  assert((await state()).includes("Instruction " + alternate + " "));
  const after = await select(
    /link 0x[\da-f]+, Stack storage may be read before initialization/i,
  );
  assert(after.includes("Description: Assembly, Value: 1"));
  assert(after.includes("Instruction " + diagnostic[1] + " "));
  return {
    pass: true,
    observedFunction: "_held_uninitialized",
    diagnosticDestination: diagnostic[1],
    loadInstruction: "0x90",
    diagnosticAtLoad: diagnostic[1] === "0x90",
  };
}

// For an already open local Settings sheet with precisely two inherited test
// decisions. Check the privacy language and reachable inventory without writes.
export async function checkPausedReview(app) {
  const tree = await app.getAXState({ emit: false, disableDiffing: true });
  assert(
    tree.includes("Review legacy grants") &&
      tree.includes("2 unreviewed · 0 held"),
  );
  assert(
    tree.includes("Coverage-heldout.o") && tree.includes("Lua-tuples.luac"),
  );
  assert(tree.includes("Unreviewed · access paused"));
  assert(!tree.includes("Unreviewed · sharing enabled"));
  return { pass: true, unreviewed: 2, access: "paused" };
}
