import { describe, expect, it } from "vitest";
import { allocateSessionId, pickClosestPath, sharedDirDepth } from "../src/formats";

describe("allocateSessionId", () => {
  it("keeps the base ID when it is free", () => {
    expect(allocateSessionId("2026-12-15_1700_custom", () => false)).toBe("2026-12-15_1700_custom");
  });

  it("skips IDs taken anywhere in the vault, not only in the target folder", () => {
    // Same-minute custom mixes in two different modules used to get the same ID.
    const taken = new Set(["2026-12-15_1700_custom", "2026-12-15_1700_custom-2"]);
    expect(allocateSessionId("2026-12-15_1700_custom", (id) => taken.has(id))).toBe(
      "2026-12-15_1700_custom-3",
    );
  });
});

describe("pickClosestPath", () => {
  const candidates = [
    "Physik/reviews/2026-12-15_1700_custom.md",
    "Chemie/reviews/2026-12-15_1700_custom.md",
  ];

  it("prefers the candidate in the same module as the reference path", () => {
    expect(pickClosestPath(candidates, "Chemie/sessions/2026-12-15_1700_custom.md")).toBe(
      "Chemie/reviews/2026-12-15_1700_custom.md",
    );
  });

  it("falls back to the first candidate without a reference path or shared folder", () => {
    expect(pickClosestPath(candidates, null)).toBe(candidates[0]);
    expect(pickClosestPath(candidates, "Bio/sessions/x.md")).toBe(candidates[0]);
  });

  it("returns null for no candidates", () => {
    expect(pickClosestPath([], "a/b.md")).toBeNull();
  });

  it("counts shared leading folders only", () => {
    expect(sharedDirDepth("a/b/c.md", "a/b/d.md")).toBe(2);
    expect(sharedDirDepth("a/b/c.md", "a/x/c.md")).toBe(1);
    expect(sharedDirDepth("c.md", "c.md")).toBe(0);
  });
});
