import { test } from "node:test";
import assert from "node:assert/strict";

Object.assign(globalThis, { location: { search: "" }, localStorage: { getItem: () => null } });
const { graphIndex, developerChains, chainKind, radiusOf, SUGGESTED } = await import("./graph.ts");
import type { GraphData, GraphNode, GraphEdge } from "./graph.ts";

const node = (id: string, type: string, extra: Partial<GraphNode> = {}) => ({ id, type, label: id, ...extra }) as unknown as GraphNode;
const edge = (source: string, target: string, kind = "founder") => ({ source, target, kind }) as unknown as GraphEdge;

const data: GraphData = {
  nodes: [node("d1", "developer"), node("p", "person"), node("d2", "developer"), node("c", "company"), node("lone", "developer")],
  edges: [edge("d1", "p"), edge("p", "d2"), edge("d2", "c", "address"), edge("x", "d1")],
};

test("graphIndex ignores edges with unknown endpoints", () => {
  const { byId, adj } = graphIndex(data);
  assert.equal(byId.size, 5);
  assert.deepEqual(adj.get("d1")!.map(([id]) => id), ["p"]);
  assert.deepEqual(adj.get("lone"), []);
});

test("developerChains finds shortest path to other developers only", () => {
  const idx = graphIndex(data);
  const chains = developerChains(idx.byId.get("d1")!, idx);
  assert.equal(chains.length, 1);
  assert.equal(chains[0]!.target.id, "d2");
  assert.deepEqual(chains[0]!.steps.map((s) => s.node.id), ["p", "d2"]);
  assert.equal(chainKind(chains[0]!.steps), "owner");
});

test("chainKind prefers owner, then address, developer, company", () => {
  assert.equal(chainKind([{ node: node("c", "company"), edge: edge("a", "c") }, { node: node("t", "developer"), edge: edge("c", "t") }]), "company");
  assert.equal(chainKind([{ node: node("c", "company"), edge: edge("a", "c") }, { node: node("t", "developer"), edge: edge("c", "t", "address") }]), "address");
  assert.equal(chainKind([{ node: node("m", "developer"), edge: edge("a", "m") }, { node: node("t", "developer"), edge: edge("m", "t") }]), "developer");
});

test("radiusOf scales developers by project count, capped", () => {
  assert.equal(radiusOf(node("c", "company")), 7);
  assert.equal(radiusOf(node("p", "person")), 5.5);
  assert.equal(radiusOf(node("d", "developer", { projects: 1000 })), 17);
  assert.ok(radiusOf(node("d", "developer", { projects: 4 })) < 17);
});

test("SUGGESTED lists lead-only edge kinds", () => {
  assert.ok(SUGGESTED.has("family_lead") && !SUGGESTED.has("founder"));
});
