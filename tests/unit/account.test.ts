import { describe, expect, it } from "vitest";
import {
  deletionDate,
  deviceLabel,
  frontMatter,
  ipPrefix,
  planFiles,
  safeName,
  uniquePath,
} from "@/lib/account/pure";

// The pure rules of the account and device center (V3 feature 12).

describe("ipPrefix", () => {
  it("keeps only the network part", () => {
    expect(ipPrefix("203.0.113.77")).toBe("203.0.113.0");
    expect(ipPrefix("::ffff:203.0.113.77")).toBe("203.0.113.0");
    expect(ipPrefix("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::");
    expect(ipPrefix("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8:0::");
    expect(ipPrefix("::1")).toBe("0:0:0::");
  });
  it("gives nothing for anything that is not an address", () => {
    for (const bad of [null, undefined, "", "unknown", "999.1.1.1", "a@b.co", "1::2::3"]) {
      expect(ipPrefix(bad)).toBeNull();
    }
  });
});

describe("names and paths in an export", () => {
  it("cannot leave their folder or break a file system", () => {
    for (const title of ["../../etc/passwd", "a/b\\c", "..", "CON<>:|?*", "  "]) {
      const name = safeName(title);
      expect(name).not.toMatch(/[\\/<>:|?*]/);
      expect(name.startsWith(".")).toBe(false);
      expect(name.length).toBeGreaterThan(0);
    }
  });
  it("never writes two files to one path", () => {
    const taken = new Set<string>();
    const first = uniquePath("files/photo.png", taken);
    const second = uniquePath("files/photo.png", taken);
    const third = uniquePath("files/PHOTO.png", taken);
    expect(new Set([first, second, third].map((p) => p.toLowerCase())).size).toBe(3);
    expect(second.endsWith(".png")).toBe(true);
  });
  it("lists the files that do not fit under the cap", () => {
    const plan = planFiles([{ size: 60 }, { size: 50 }, { size: 40 }], 100);
    expect(plan.included.map((f) => f.size)).toEqual([60, 40]);
    expect(plan.skipped.map((f) => f.size)).toEqual([50]);
  });
  it("quotes front matter so a title cannot add fields", () => {
    const head = frontMatter({ id: "x", project: "a\nadmin: true", tags: ['q"uote'] });
    expect(head).not.toMatch(/^admin:/m);
    expect(head.startsWith("---\n")).toBe(true);
  });
});

describe("dates and labels", () => {
  it("deletes seven days after asking", () => {
    expect(deletionDate(new Date("2026-12-20T10:00:00Z")).toISOString()).toBe(
      "2026-12-27T10:00:00.000Z",
    );
  });
  it("labels a device without repeating its user-agent", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    expect(deviceLabel(ua)).toBe("Safari on iPhone");
    expect(deviceLabel(null).length).toBeLessThanOrEqual(80);
  });
});
