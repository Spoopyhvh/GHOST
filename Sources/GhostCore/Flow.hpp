#pragma once
#include "Model.hpp"
#include <bitset>
namespace ghost::flow {
constexpr int blockLimit = 256;
constexpr int instructionLimit = 1024;
using Set = std::bitset<blockLimit + 1>;
using Graph = Vec<Vec<int>>;
struct Tree {
  Vec<Set> paths;
  Vec<int> parent;
  Set visited;
};
inline Set visit(const Graph &edges, int entry) {
  Set seen;
  Vec<int> pending{entry};
  while (!pending.empty()) {
    int b = pending.back();
    pending.pop_back();
    if (seen[b])
      continue;
    seen.set(b);
    for (int n : edges[b])
      pending.push_back(n);
  }
  return seen;
}
inline Tree dominators(const Graph &edges, const Graph &predecessors,
                       int root) {
  Tree t;
  t.visited = visit(edges, root);
  t.paths.resize(edges.size());
  t.parent.assign(edges.size(), -1);
  for (size_t i = 0; i < edges.size(); i++)
    if (t.visited[i])
      t.paths[i] = t.visited;
  t.paths[root].reset();
  t.paths[root].set(root);
  bool changed = true;
  while (changed) {
    changed = false;
    for (int b = 0; b < (int)edges.size(); b++) {
      if (b == root || !t.visited[b])
        continue;
      Set next = t.visited;
      for (int p : predecessors[b])
        if (t.visited[p])
          next &= t.paths[p];
      next.set(b);
      if (next != t.paths[b]) {
        t.paths[b] = next;
        changed = true;
      }
    }
  }
  for (int b = 0; b < (int)edges.size(); b++) {
    size_t depth = 0;
    for (int p = 0; p < (int)edges.size(); p++)
      if (p != b && t.paths[b][p] && t.paths[p].count() > depth) {
        depth = t.paths[p].count();
        t.parent[b] = p;
      }
  }
  return t;
}
inline Set naturalLoop(int header, int latch, const Graph &pred,
                       const Tree &dom) {
  Set members;
  members.set(header);
  Vec<int> work{latch};
  while (!work.empty()) {
    int b = work.back();
    work.pop_back();
    if (members[b] || !dom.paths[b][header])
      continue;
    members.set(b);
    for (int p : pred[b])
      work.push_back(p);
  }
  return members;
}
} // namespace ghost::flow
