// Run in the native CUA REPL with a built GHOST window already showing the
// repository's lua-5.4.8-open-tuples.luac. No saved project or sharing needed.
export async function checkLuaWorkspace(app) {
  const state = () => app.getAXState({ emit: false, disableDiffing: true });
  async function select(pattern) {
    const row = (await state()).split("\n").find((line) => pattern.test(line));
    if (!row) throw Error("Desktop element unavailable: " + pattern);
    await app.click(Number(row.trim().match(/^\d+/)[0]));
  }
  async function observe(needles) {
    const deadline = Date.now() + 5000;
    let visible;
    do {
      visible = await state();
      if (needles.every((value) => visible.includes(value))) return;
      await new Promise((done) => setTimeout(done, 100));
    } while (Date.now() < deadline);
    throw Error("Visible Lua workspace is missing " +
      needles.filter((value) => !visible.includes(value)).join(", "));
  }
  await select(/radio button Description: Bytecode,/);
  await select(/row \((selected|selectable)\) prototype f2$/);
  await observe(["LOADK", "file +184"]);
  await select(/radio button Description: Reconstructed,/);
  await observe(["function(arg1, arg2)", "return v0, arg1(arg2)"]);
  await select(/radio button Description: Register IR,/);
  await observe(["L0  R2 = K0", "L4  return R2, R3..top(L3)"]);
  await select(/radio button Description: Control Flow,/);
  await observe(["button b0", "button b5", "unreachable"]);
  await select(/button b5\s+unreachable/);
  await observe(["Description: Bytecode, Value: 1", "RETURN", "file +204"]);
  return { pass: true, prototype: "f2", instructions: true, decompiledStatements: true, cfg: true, graphToBytecode: true };
}
