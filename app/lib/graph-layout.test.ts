import { describe, expect, it } from "vitest";
import { radialLayout } from "./graph-layout";

const centre = (p: { x: number; y: number }) => ({ x: p.x + 120, y: p.y + 50 });
const dist = (p: { x: number; y: number }) => Math.hypot(centre(p).x, centre(p).y);

describe("radialLayout", () => {
  const paths = [
    { _id: "a" },
    { _id: "b" },
    { _id: "c" },
    { _id: "a1", parentId: "a" },
    { _id: "a2", parentId: "a" },
    { _id: "x", parentId: "gone" }, // parent not in the set: treated as a root
  ];
  const pos = radialLayout(paths);

  it("places every path and Me", () => {
    for (const id of ["you", "a", "b", "c", "a1", "a2", "x"]) expect(pos[id]).toBeDefined();
  });

  it("puts top-level paths on one ring and sub-paths further out", () => {
    const ring1 = ["a", "b", "c", "x"].map((id) => dist(pos[id]));
    ring1.forEach((r) => expect(r).toBeCloseTo(ring1[0], 0));
    expect(dist(pos.a1)).toBeGreaterThan(ring1[0] + 100);
  });

  it("keeps cards on the same ring apart", () => {
    const ring1 = ["a", "b", "c", "x"].map((id) => centre(pos[id]));
    for (let i = 0; i < ring1.length; i++)
      for (let j = i + 1; j < ring1.length; j++)
        expect(Math.hypot(ring1[i].x - ring1[j].x, ring1[i].y - ring1[j].y)).toBeGreaterThan(200);
  });
});
