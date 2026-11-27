// Compare two isolated, already running GHOST builds displaying the ARM64
// native_stack.c O2 fixture at _stack_wide. The helper drives both native apps
// through the CUA API. The durations include the client's observation latency.
const read = (app) => app.getAXState({ emit: false, disableDiffing: true });

function element(tree, pattern) {
  const line = tree.split("\n").find((line) => pattern.test(line));
  if (!line) throw Error("Missing desktop graph control: " + pattern);
  return Number(line.trim().match(/^\d+/)[0]);
}

async function observe(app, expected) {
  const deadline = performance.now() + 10000;
  do {
    const tree = await read(app);
    if (expected.every((text) => tree.includes(text))) return tree;
  } while (performance.now() < deadline);
  throw Error("Timed out waiting for " + expected.join(", "));
}

async function visit(app) {
  const workbench = await observe(app, ["_stack_wide", "Description: Dependencies,"]);
  const button = element(workbench, /button Description: Dependencies,/);
  const opened = performance.now();
  await app.click(button);
  const inputs = await observe(app, ["Data dependencies _stack_wide", "input at 0x0"]);
  const openMs = performance.now() - opened;
  const load = element(inputs, /row \(selectable\) x8_12/);
  const selected = performance.now();
  await app.click(load);
  const graph = await observe(app, ["in_x0 input at 0x0", "stack_8_u64_4 store64 at 0x4", "x8_12 load64 at 0xc"]);
  const selectMs = performance.now() - selected;
  const control = performance.now();
  await read(app);
  const observationMs = performance.now() - control;
  await app.click(element(graph, /button Done$/));
  await observe(app, ["_stack_wide", "Description: Dependencies,"]);
  return Object.fromEntries(Object.entries({openMs,selectMs,observationMs})
    .map(([key,value])=>[key,Math.round(value*100)/100]));
}

function stats(rows, key) {
  const sorted = rows.map((row)=>row[key]).sort((a,b)=>a-b);
  const at = (percentile) => sorted[Math.ceil(percentile * sorted.length)-1];
  return { min: sorted[0], median: at(.5), p90NearestRank: at(.9), max: sorted.at(-1) };
}

export async function measureGraph(before, after) {
  await visit(before);
  await visit(after);
  const trials = {before:[],after:[]};
  for (let round = 0; round < 7; round++) {
    const order = round % 2 ? [["after",after],["before",before]] : [["before",before],["after",after]];
    for (const [version,app] of order) trials[version].push(await visit(app));
  }
  const summary = Object.fromEntries(Object.entries(trials).map(([version,rows])=>[
    version,Object.fromEntries(["openMs","selectMs","observationMs"].map((key)=>[key,stats(rows,key)]))
  ]));
  return {suite:"native-graph-accessibility-latency",unit:"ms",fixture:"native_stack.c ARM64 -O2",
    before:"8.0.0",after:"8.1.0",warmupsPerApp:1,samplesPerApp:7,summary,trials};
}
