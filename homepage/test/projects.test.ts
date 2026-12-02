import { describe, expect, it } from "vitest";
import { PROJECTS } from "../src/data/projects";

const SPANS_PER_ROW = 12;

describe("public project data", () => {
  it("has unique ids and non-empty copy", () => {
    expect(new Set(PROJECTS.map((p) => p.id)).size).toBe(PROJECTS.length);
    for (const p of PROJECTS) {
      expect(p.title.length).toBeGreaterThan(2);
      expect(p.summary.length).toBeGreaterThan(40);
    }
  });
  it("keeps card blurbs short and plain", () => {
    for (const p of PROJECTS) { expect(p.blurb.length).toBeGreaterThan(20); expect(p.blurb.length).toBeLessThanOrEqual(100); }
  });
  it("never leaks private topology (urls, hosts, ports, paths, ips)", () => {
    const blob = JSON.stringify(PROJECTS);
    expect(blob).not.toMatch(/https?:\/\//i);
    expect(blob).not.toMatch(/localhost|127\.0\.0\.1|100\.\d+\.\d+\.\d+|\.ts\.net|tailscale|:\d{4}\b/i);
    expect(blob).not.toMatch(/\/Volumes|\/Users|\.env|password|token|secret/i);
  });
  it("lays out into whole 12-column rows", () => {
    let acc = 0;
    for (const p of PROJECTS) {
      acc += p.span;
      expect(acc).toBeLessThanOrEqual(SPANS_PER_ROW);
      if (acc === SPANS_PER_ROW) acc = 0;
    }
    expect(acc).toBe(0);
  });
  it("only claims public demos that exist", () => {
    for (const p of PROJECTS) expect(p.publicDemoUrl).toBeUndefined();
  });
});
