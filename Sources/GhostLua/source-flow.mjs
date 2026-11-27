import { branchTruth } from "./simplify.mjs";

// Syntactic successor graph. An unresolved goto prevents reachability claims.
export function sourceCFG(body, fn, rows) {
  const entry = fn.id + ":entry",
    end = fn.id + ":exit";
  const nodes = [
    { id: entry, kind: "entry", start: fn.start, line: fn.line },
    { id: end, kind: "exit", start: fn.end, line: fn.endLine },
  ];
  const edges = [];
  let closed = true;
  const add = (from, to, kind = "next", feasible = null) => {
    edges.push({ from, to, kind, feasible });
  };
  function addNode(statement, kind = statement.type, suffix = "") {
    const row = rows.get(statement);
    const id = row.id + suffix;
    nodes.push({
      id,
      kind,
      start: row.start,
      end: row.end,
      node: row.id,
      line: row.line,
    });
    return id;
  }
  function chain(statements, after, breakTo = null) {
    let next = after;
    for (let i = statements.length - 1; i >= 0; i--) {
      const current = statements[i];
      const id = addNode(current);
      switch (current.type) {
        case "ReturnStatement":
          add(id, end, "return");
          break;
        case "BreakStatement":
          if (breakTo) add(id, breakTo, "break");
          else closed = false;
          break;
        case "GotoStatement":
          closed = false;
          break;
        case "DoStatement":
          add(id, chain(current.body, next, breakTo), "body");
          break;
        case "IfStatement": {
          let otherwise = next;
          for (let j = current.clauses.length - 1; j >= 0; j--) {
            const clause = current.clauses[j];
            const test = addNode(clause);
            const taken = chain(clause.body, next, breakTo);
            if (clause.condition) {
              const value = branchTruth(clause.condition);
              add(test, taken, "true", value);
              add(test, otherwise, "false", value === null ? null : !value);
            } else {
              add(test, taken, "body");
            }
            otherwise = test;
          }
          add(id, otherwise, "condition");
          break;
        }
        case "RepeatStatement": {
          const test = addNode(current.condition, "until");
          const first = chain(current.body, test, next);
          const value = branchTruth(current.condition);
          add(id, first, "body");
          add(test, next, "true", value);
          add(test, first, "false", value === null ? null : !value);
          break;
        }
        case "WhileStatement":
        case "ForNumericStatement":
        case "ForGenericStatement": {
          const value = branchTruth(current.condition);
          add(id, chain(current.body, id, next), "true", value);
          add(id, next, "false", value === null ? null : !value);
          break;
        }
        default:
          add(id, next);
      }
      next = id;
    }
    return next;
  }

  add(entry, chain(body, end));
  const seen = new Set();
  if (closed) {
    const outgoing = new Map();
    for (const edge of edges) {
      if (edge.feasible === false) continue;
      if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
      outgoing.get(edge.from).push(edge.to);
    }
    const pending = [entry];
    while (pending.length) {
      const node = pending.pop();
      if (seen.has(node)) continue;
      seen.add(node);
      for (const target of outgoing.get(node) ?? []) pending.push(target);
    }
  }
  nodes.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  for (const node of nodes) node.reachable = closed ? seen.has(node.id) : null;
  return {
    entry,
    exit: end,
    nodes,
    edges,
    closed,
    limitations: [
      "Statement-level normal flow. Calls, coroutine effects and short-circuit subexpressions are not expanded.",
      ...(!closed ? ["At least one control transfer is unresolved."] : []),
    ],
  };
}
