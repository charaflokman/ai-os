/**
 * Phase 3.2 — Agent Graph.
 *
 * A small graph structure that captures which agent works on which node and
 * how nodes depend on each other. Statuses reflect real execution state
 * (idle / working / completed / error). Pure data + deterministic layout;
 * no stores, no IPC — safe to compose anywhere.
 */

export type GraphNodeStatus = "idle" | "working" | "completed" | "error";

export interface GraphNode {
  id: string;
  label: string;
  status: GraphNodeStatus;
  agentId: string;
}

export interface GraphEdge {
  from: string;
  to: string;
}

export interface GraphPoint {
  x: number;
  y: number;
}

export interface AgentGraphFileV1 {
  version: 1;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const NODE_STATUSES: readonly GraphNodeStatus[] = ["idle", "working", "completed", "error"];

/** Column width, row height and node size used by autoLayout (abstract units). */
export const GRAPH_LAYOUT = {
  nodeW: 170,
  nodeH: 52,
  hGap: 42,
  vGap: 78,
} as const;

function copyNode(node: GraphNode): GraphNode {
  return { ...node };
}

function copyEdge(edge: GraphEdge): GraphEdge {
  return { ...edge };
}

export class AgentGraph {
  private readonly nodes = new Map<string, GraphNode>();
  private readonly edges: GraphEdge[] = [];

  addNode(input: { id: string; label?: string; status?: GraphNodeStatus; agentId?: string }): GraphNode {
    const id = typeof input.id === "string" && input.id.trim().length > 0 ? input.id.trim() : null;
    if (!id) throw new Error("AgentGraph: node id must be a non-empty string");
    if (this.nodes.has(id)) throw new Error(`AgentGraph: node "${id}" already exists`);
    const status = input.status && NODE_STATUSES.includes(input.status) ? input.status : "idle";
    const node: GraphNode = {
      id,
      label: typeof input.label === "string" && input.label.length > 0 ? input.label : id,
      status,
      agentId: typeof input.agentId === "string" ? input.agentId : "",
    };
    this.nodes.set(id, copyNode(node));
    return copyNode(node);
  }

  addEdge(from: string, to: string): GraphEdge {
    if (from === to) throw new Error(`AgentGraph: self-loop edge "${from}" is not allowed`);
    if (!this.nodes.has(from)) throw new Error(`AgentGraph: edge from unknown node "${from}"`);
    if (!this.nodes.has(to)) throw new Error(`AgentGraph: edge to unknown node "${to}"`);
    if (this.edges.some((edge) => edge.from === from && edge.to === to)) {
      throw new Error(`AgentGraph: duplicate edge "${from}" -> "${to}"`);
    }
    const edge: GraphEdge = { from, to };
    this.edges.push(copyEdge(edge));
    return copyEdge(edge);
  }

  removeNode(id: string): boolean {
    const existed = this.nodes.delete(id);
    for (let i = this.edges.length - 1; i >= 0; i--) {
      if (this.edges[i].from === id || this.edges[i].to === id) this.edges.splice(i, 1);
    }
    return existed;
  }

  removeEdge(from: string, to: string): boolean {
    const index = this.edges.findIndex((edge) => edge.from === from && edge.to === to);
    if (index === -1) return false;
    this.edges.splice(index, 1);
    return true;
  }

  setStatus(id: string, status: GraphNodeStatus): GraphNode | undefined {
    const node = this.nodes.get(id);
    if (!node || !NODE_STATUSES.includes(status)) return undefined;
    node.status = status;
    return copyNode(node);
  }

  getNode(id: string): GraphNode | undefined {
    const node = this.nodes.get(id);
    return node ? copyNode(node) : undefined;
  }

  listNodes(): GraphNode[] {
    return Array.from(this.nodes.values()).map(copyNode);
  }

  listEdges(): GraphEdge[] {
    return this.edges.map(copyEdge);
  }

  get size(): number {
    return this.nodes.size;
  }

  toJSON(): AgentGraphFileV1 {
    return { version: 1, nodes: this.listNodes(), edges: this.listEdges() };
  }

  fromJSON(data: unknown): void {
    if (typeof data !== "object" || data === null || (data as { version?: unknown }).version !== 1) {
      throw new Error("AgentGraph: invalid graph json");
    }
    const file = data as AgentGraphFileV1;
    if (!Array.isArray(file.nodes) || !Array.isArray(file.edges)) throw new Error("AgentGraph: invalid graph json");
    const next = new AgentGraph();
    for (const raw of file.nodes) {
      if (typeof raw !== "object" || raw === null) throw new Error("AgentGraph: invalid node");
      next.addNode({ id: String(raw.id), label: String(raw.label ?? ""), status: (raw.status as GraphNodeStatus) ?? "idle", agentId: String(raw.agentId ?? "") });
    }
    for (const raw of file.edges) {
      if (typeof raw !== "object" || raw === null) throw new Error("AgentGraph: invalid edge");
      next.addEdge(String(raw.from), String(raw.to));
    }
    this.nodes.clear();
    for (const node of next.listNodes()) this.nodes.set(node.id, copyNode(node));
    this.edges.splice(0, this.edges.length, ...next.listEdges().map(copyEdge));
  }

  /**
   * Deterministic layered layout: rows are computed by the longest dependency
   * path from a root; within a row nodes are stacked left-to-right.
   */
  autoLayout(): Record<string, GraphPoint> {
    const positions: Record<string, GraphPoint> = {};
    const inDegree = new Map<string, number>();
    const layer = new Map<string, number>();
    for (const node of this.listNodes()) {
      inDegree.set(node.id, this.edges.filter((edge) => edge.to === node.id).length);
      layer.set(node.id, 0);
    }
    const roots = this.listNodes().filter((node) => (inDegree.get(node.id) ?? 0) === 0).map((node) => node.id);
    const queue = [...roots];
    while (queue.length > 0) {
      const id = queue.shift()!;
      for (const edge of this.edges.filter((e) => e.from === id)) {
        layer.set(edge.to, Math.max(layer.get(edge.to) ?? 0, (layer.get(id) ?? 0) + 1));
        inDegree.set(edge.to, (inDegree.get(edge.to) ?? 1) - 1);
        if (inDegree.get(edge.to) === 0) queue.push(edge.to);
      }
    }
    const columns = new Map<number, number>();
    for (const node of this.listNodes()) {
      const row = layer.get(node.id) ?? 0;
      const column = columns.get(row) ?? 0;
      positions[node.id] = {
        x: column * (GRAPH_LAYOUT.nodeW + GRAPH_LAYOUT.hGap),
        y: row * (GRAPH_LAYOUT.nodeH + GRAPH_LAYOUT.vGap),
      };
      columns.set(row, column + 1);
    }
    return positions;
  }
}

/** Build a graph from a workflow's step structure (dependencies become edges). */
export function graphFromSteps(
  steps: Array<{ stepId: string; title: string; agentId: string; status?: string; dependsOn?: string[] }>,
  statusMap: Record<string, GraphNodeStatus> = {}
): AgentGraph {
  const graph = new AgentGraph();
  for (const step of steps) {
    graph.addNode({
      id: step.stepId,
      label: step.title,
      status: statusMap[step.stepId] ?? (step.status as GraphNodeStatus) ?? "idle",
      agentId: step.agentId,
    });
  }
  for (const step of steps) {
    for (const dep of step.dependsOn ?? []) {
      try {
        graph.addEdge(dep, step.stepId);
      } catch {
        /* orphaned dependencies are dropped silently */
      }
    }
  }
  return graph;
}
