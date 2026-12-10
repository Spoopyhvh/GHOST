// Native CUA regression for the ARM64 two-accumulator fixture in
// titan_recovered_build.py. Start with its object open in Assembly.
import assert from "node:assert/strict";

export async function checkRoundtrip(app) {
  const state = () => app.getAXState({disableDiffing:true, emit:false});
  async function select(pattern) {
    const row = (await state()).split("\n").find(s => pattern.test(s));
    assert(row, String(pattern));
    await app.click(Number(row.trim().match(/^\d+/)[0]));
  }
  await select(/radio button Description: Pseudocode/);
  await select(/button Build recovered C/);
  for (let attempt=0; attempt<40; attempt++) {
    if ((await state()).includes("Compiled successfully")) break;
    await new Promise(resolve => setTimeout(resolve,250));
  }
  await select(/ID: recovered-source-11$/);
  const mapped=await state();
  assert.match(mapped,/Original assembly Mapped to 0x14\b/);
  assert.match(mapped,/Rebuilt assembly Mapped to 0x[0-9a-f]+/);
  await select(/ID: recovered-source-2$/);
  assert.match(await state(),/Rebuilt assembly No mapped instruction for line 2/);
}
