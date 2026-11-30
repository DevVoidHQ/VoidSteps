/** Fired by the Paths dock to tidy the graph back into the circle. */
export const ARRANGE_GRAPH_EVENT = "voidsteps:arrange-graph";

// Radial layout: "Me" in the centre, top-level paths on a ring around it,
// sub-paths on further rings inside their parent's slice. Each path gets a
// slice of the circle in proportion to how many leaf paths sit under it, so
// a path with many sub-paths gets room for them. Rings grow until neighbours
// on the same ring are at least a card apart.
const NODE_HALF = { x: 120, y: 50 };
const ME_HALF = { x: 70, y: 40 };
const RING_STEP = 300;
const FIRST_RING = 340;

export const radialLayout = (paths: { _id: string; parentId?: string | null }[]) => {
  const ids = new Set(paths.map((p) => p._id));
  const children = new Map<string | null, string[]>();
  paths.forEach((p) => {
    // A parent outside this set (archived, deleted) makes the path a root.
    const parent = p.parentId && ids.has(p.parentId) ? p.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(p._id);
  });

  const leaves = new Map<string, number>();
  const countLeaves = (id: string): number => {
    const kids = children.get(id) ?? [];
    const n = kids.length ? kids.reduce((sum, k) => sum + countLeaves(k), 0) : 1;
    leaves.set(id, n);
    return n;
  };
  const roots = children.get(null) ?? [];
  roots.forEach(countLeaves);
  const total = roots.reduce((sum, r) => sum + (leaves.get(r) ?? 1), 0) || 1;

  // First pass: an angle and a depth for every path.
  const placed: { id: string; angle: number; depth: number }[] = [];
  const assign = (id: string, from: number, to: number, depth: number) => {
    placed.push({ id, angle: (from + to) / 2, depth });
    let start = from;
    for (const k of children.get(id) ?? []) {
      const span = ((to - from) * (leaves.get(k) ?? 1)) / (leaves.get(id) ?? 1);
      assign(k, start, start + span, depth + 1);
      start += span;
    }
  };
  let start = -Math.PI / 2; // first path at the top
  for (const r of roots) {
    const span = (2 * Math.PI * (leaves.get(r) ?? 1)) / total;
    assign(r, start, start + span, 1);
    start += span;
  }

  // Ring radius per depth: far enough out that the closest two neighbours on
  // that ring do not overlap, and always beyond the ring inside it.
  const maxDepth = placed.reduce((m, p) => Math.max(m, p.depth), 0);
  const radius: number[] = [0];
  for (let d = 1; d <= maxDepth; d++) {
    const angles = placed
      .filter((p) => p.depth === d)
      .map((p) => p.angle)
      .sort((a, b) => a - b);
    let minGap = 2 * Math.PI;
    for (let i = 0; i < angles.length; i++) {
      const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
      if (angles.length > 1) minGap = Math.min(minGap, next - angles[i]);
    }
    const needed = angles.length > 1 ? (NODE_HALF.x * 2 + 30) / minGap : 0;
    radius[d] = Math.max(d === 1 ? FIRST_RING : radius[d - 1] + RING_STEP, needed);
  }

  const positions: Record<string, { x: number; y: number }> = {
    you: { x: -ME_HALF.x, y: -ME_HALF.y },
  };
  for (const p of placed) {
    const r = radius[p.depth];
    positions[p.id] = {
      x: Math.round(Math.cos(p.angle) * r - NODE_HALF.x),
      y: Math.round(Math.sin(p.angle) * r - NODE_HALF.y),
    };
  }
  return positions;
};
