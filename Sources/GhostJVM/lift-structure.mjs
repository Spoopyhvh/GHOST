import { LiftFailure, negate, render } from "./lift-expression.mjs";

// Turns a reducible control-flow graph into nested Java statements. Placement
// follows the dominator tree (Ramsey, "Beyond Relooper", ICFP 2022): each join
// goes directly after a labeled block, so every edge is a fall-through, a
// labeled break or a labeled continue and no code is duplicated.

export function reversePostorder(blocks, successors) {
  const order = [], state = new Uint8Array(blocks);
  const stack = [[0, 0]];
  state[0] = 1;
  while (stack.length) {
    const top = stack.at(-1), next = successors(top[0])[top[1]++];
    if (next === undefined) { order.push(top[0]); stack.pop(); }
    else if (!state[next]) { state[next] = 1; stack.push([next, 0]); }
  }
  return order.reverse();
}

export function analyzeGraph(count, successors) {
  const order = reversePostorder(count, successors), position = new Map(order.map((b, i) => [b, i]));
  const predecessors = new Map(order.map(b => [b, []]));
  for (const b of order) for (const s of new Set(successors(b))) predecessors.get(s).push(b);
  const idom = new Map([[order[0], order[0]]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const b of order.slice(1)) {
      let common;
      for (const p of predecessors.get(b)) {
        if (!idom.has(p)) continue;
        if (common === undefined) { common = p; continue; }
        let q = p;
        while (common !== q) {
          while (position.get(common) > position.get(q)) common = idom.get(common);
          while (position.get(q) > position.get(common)) q = idom.get(q);
        }
      }
      if (idom.get(b) !== common) { idom.set(b, common); changed = true; }
    }
  }
  const dominates = (a, b) => {
    while (position.get(b) > position.get(a)) b = idom.get(b);
    return a === b;
  };
  const loops = new Map(); // header -> body
  for (const b of order) for (const h of successors(b)) {
    if (position.get(h) > position.get(b)) continue;
    if (!dominates(h, b)) throw new LiftFailure("Control flow enters a loop at more than one point");
    const body = loops.get(h) ?? new Set([h]), pending = [b];
    while (pending.length) {
      const n = pending.pop();
      if (body.has(n)) continue;
      body.add(n);
      pending.push(...predecessors.get(n));
    }
    loops.set(h, body);
  }
  return { order, position, predecessors, idom, loops };
}

// blocks: Map id -> { lines, last, end } with end one of
// { kind: "exit" } | { kind: "goto", to } | { kind: "if", condition, yes, no }
// | { kind: "switch", value, cases: [{ matches, to }] }
export function structure(entry, blocks, edgeLines) {
  const ids = [...blocks.keys()], index = new Map(ids.map((id, i) => [id, i]));
  if (ids[0] !== entry) throw new LiftFailure("Missing method entry");
  const targets = end => end.kind === "goto" ? [end.to] : end.kind === "if" ? [end.yes, end.no]
    : end.kind === "switch" ? end.cases.map(c => c.to) : [];
  const graph = analyzeGraph(ids.length, i => targets(blocks.get(ids[i]).end).map(t => index.get(t)));
  const { order, position, predecessors, idom, loops } = graph;

  // A block that leaves a loop belongs after that loop, not inside its body.
  const children = new Map(order.map(b => [b, { inside: [], after: [] }])), labeled = new Set();
  for (const b of order.slice(1)) {
    const parent = idom.get(b);
    let outer;
    for (const [header, body] of loops)
      if (body.has(parent) && !body.has(b) && (outer === undefined || position.get(header) < position.get(outer))) outer = header;
    // A short return or throw reads better where the loop decides to leave.
    const { lines, end } = blocks.get(ids[b]);
    if (outer !== undefined && parent !== outer && end.kind === "exit" && lines.length <= 3 && predecessors.get(b).length === 1 &&
        targets(blocks.get(ids[predecessors.get(b)[0]]).end).filter(t => t === ids[b]).length === 1) continue;
    if (outer !== undefined) { children.get(outer).after.push(b); labeled.add(b); }
    else if (predecessors.get(b).filter(p => position.get(p) < position.get(b)).length > 1 ||
      targets(blocks.get(ids[predecessors.get(b)[0]]).end).filter(t => t === ids[b]).length > 1) {
      children.get(parent).inside.push(b);
      labeled.add(b);
    }
  }
  const label = b => "b" + b;
  function branch(from, to, row, depth) {
    const target = index.get(to), assigned = edgeLines(ids[from], to).map(line => ({ kind: "line", ...line }));
    if (position.get(target) <= position.get(from)) return [...assigned, { kind: "jump", how: "continue", label: label(target), row }];
    if (labeled.has(target)) return [...assigned, { kind: "jump", how: "break", label: label(target), row }];
    return [...assigned, ...tree(target, depth)];
  }
  function chain(joins, inner, row, depth) {
    // Later blocks in reverse postorder go outermost, so earlier code can reach them.
    let list = inner;
    for (const join of joins)
      list = [{ kind: "block", label: label(join), body: list, row }, ...tree(join, depth)];
    return list;
  }
  function tree(b, depth) {
    if (depth > 200) throw new LiftFailure("Control flow is nested too deeply");
    const { lines, last, end } = blocks.get(ids[b]), { inside, after } = children.get(b);
    let list = lines.map(line => ({ kind: "line", ...line }));
    if (end.kind === "goto") list.push(...branch(b, end.to, last, depth + 1));
    else if (end.kind === "if")
      list.push({ kind: "if", condition: end.condition, yes: branch(b, end.yes, last, depth + 1), no: branch(b, end.no, last, depth + 1), row: last });
    else if (end.kind === "switch")
      list.push({ kind: "switch", value: end.value, row: last,
        cases: end.cases.map(c => ({ matches: c.matches, body: branch(b, c.to, last, depth + 1) })) });
    list = chain(inside, list, last, depth + 1);
    if (loops.has(b)) list = [{ kind: "loop", label: label(b), body: list, row: last }];
    return chain(after, list, last, depth + 1);
  }
  return tidy(tree(0, 0));
}

const leaves = list => {
  const end = list.at(-1);
  if (!end) return false;
  if (end.kind === "jump" || end.exit) return true;
  if (end.kind === "if") return leaves(end.yes) && leaves(end.no);
  return false;
};
function uses(list, label) {
  return list.some(n => n.kind === "jump" ? n.label === label && !n.plain
    : n.kind === "if" ? uses(n.yes, label) || uses(n.no, label)
    : n.kind === "switch" ? n.cases.some(c => uses(c.body, label)) : n.body ? uses(n.body, label) : false);
}

// next: jumps equal to finishing this list. exits: jumps equal to a plain break.
// again: the innermost loop. A switch captures break but not continue.
function tidyList(list, next, exits, again) {
  const out = [];
  const key = n => n.how + " " + n.label;
  list.forEach((node, i) => {
    const last = i === list.length - 1, after = last ? next : new Set();
    if (node.kind === "jump") {
      if (node.plain) out.push(node);
      else if (last && next.has(key(node))) return;
      else if (exits.has(key(node))) out.push({ ...node, how: "break", plain: true });
      else out.push(node.how === "continue" && node.label === again ? { ...node, plain: true } : node);
    } else if (node.kind === "block") {
      const body = tidyList(node.body, new Set([...after, "break " + node.label]), exits, again);
      if (uses(body, node.label)) out.push({ ...node, body });
      else out.push(...body);
    } else if (node.kind === "loop") {
      let body = tidyList(node.body, new Set(["continue " + node.label]), after, node.label), condition = node.condition ?? null;
      const first = body[0];
      if (!condition && first?.kind === "if" && !first.no.length && first.yes.length === 1 && first.yes[0].plain && first.yes[0].how === "break") {
        condition = negate(first.condition);
        body = body.slice(1);
      }
      out.push({ ...node, body, condition });
    } else if (node.kind === "switch") {
      const cases = node.cases.map((c, n) => {
        const final = n === node.cases.length - 1;
        const body = tidyList(c.body, final ? after : new Set(), after, again);
        return { ...c, body };
      });
      out.push({ ...node, cases });
    } else if (node.kind === "if") {
      let { condition } = node, yes = tidyList(node.yes, after, exits, again), no = tidyList(node.no, after, exits, again);
      if (!yes.length && !no.length) {
        // The comparison itself can still call code or throw.
        out.push({ ...node, condition, yes, no });
        return;
      }
      if (!yes.length || (leaves(no) && (!leaves(yes) || no.length < yes.length))) {
        [yes, no] = [no, yes];
        condition = negate(condition);
      }
      if (leaves(yes)) out.push({ ...node, condition, yes, no: [] }, ...no);
      else out.push({ ...node, condition, yes, no });
    } else out.push(node);
  });
  return out;
}
function tidy(list) {
  // Splicing blocks can expose further fall-through jumps, so repeat to a fixed point.
  let size = -1;
  for (let round = 0; round < 6; round++) {
    list = tidyList(list, new Set(), new Set(), null);
    const now = JSON.stringify(list, (k, v) => k === "row" || k === "reads" ? undefined : v).length;
    if (now === size) break;
    size = now;
  }
  return list;
}

export function print(list) {
  const lines = [], names = new Map();
  const nameOf = label => {
    if (!names.has(label)) names.set(label, "label" + names.size);
    return names.get(label);
  };
  function put(row, depth, text) {
    if (depth > 60) throw new LiftFailure("Control flow is nested too deeply");
    if (lines.length >= 6000) throw new LiftFailure("The method exceeds the pseudocode line budget");
    lines.push({ offset: row.offset, address: row.address, fileOffset: row.fileOffset, operation: row.mnemonic, text: "  ".repeat(depth) + text });
  }
  function walk(nodes, depth) {
    for (const n of nodes) {
      if (n.kind === "line") put(n.row, depth, n.text);
      else if (n.kind === "jump") put(n.row, depth, n.how + (n.plain ? "" : " " + nameOf(n.label)) + ";");
      else if (n.kind === "block") {
        put(n.row, depth, nameOf(n.label) + ": {");
        walk(n.body, depth + 1);
        put(n.row, depth, "}");
      } else if (n.kind === "loop") {
        put(n.row, depth, (uses(n.body, n.label) ? nameOf(n.label) + ": " : "") + "while (" + (n.condition ? render(n.condition).text : "true") + ") {");
        walk(n.body, depth + 1);
        put(n.row, depth, "}");
      } else if (n.kind === "switch") {
        put(n.row, depth, "switch (" + n.value.text + ") {");
        for (const c of n.cases) {
          c.matches.forEach((m, i) => put(n.row, depth + 1, (m === null ? "default:" : "case " + m + ":") + (i === c.matches.length - 1 ? " {" : "")));
          walk(c.body, depth + 2);
          put(n.row, depth + 1, "}");
        }
        put(n.row, depth, "}");
      } else {
        put(n.row, depth, "if (" + render(n.condition).text + ") {");
        walk(n.yes, depth + 1);
        if (n.no.length) { put(n.row, depth, "} else {"); walk(n.no, depth + 1); }
        put(n.row, depth, "}");
      }
    }
  }
  walk(list, 0);
  return lines;
}
