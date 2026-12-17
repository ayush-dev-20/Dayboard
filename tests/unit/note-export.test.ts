import { describe, expect, it } from "vitest";
import { exportFileName, markdownFile, printPathFor } from "@/lib/notes/export";
import type { TiptapDoc } from "@/lib/editor/types";

// Notes export: the Markdown file's name and text. The PDF is a print page and is covered by e2e/note-export.spec.ts.

const text = (t: string, marks: { type: string }[] = []) => ({ type: "text", text: t, marks });
const para = (...c: ReturnType<typeof text>[]) => ({ type: "paragraph", content: c });

describe("the file name", () => {
  it("is the title plus the extension", () => {
    expect(exportFileName("Weekly plan")).toBe("Weekly plan.md");
    expect(exportFileName("Weekly plan", "pdf")).toBe("Weekly plan.pdf");
  });

  it("drops characters an operating system refuses, and tidies the rest", () => {
    expect(exportFileName('Q3: "plan" / draft <v2>?')).toBe("Q3 plan draft v2.md");
    expect(exportFileName("  many   spaces  ")).toBe("many spaces.md");
    expect(exportFileName("..hidden.")).toBe("hidden.md");
    expect(exportFileName("trailing dots...")).toBe("trailing dots.md");
    expect(exportFileName("a\u0000b\nc")).toBe("a b c.md");
  });

  it("falls back for an empty title and caps a long one", () => {
    expect(exportFileName("")).toBe("Untitled note.md");
    expect(exportFileName(' / : * ? " ')).toBe("Untitled note.md");
    expect(exportFileName("x".repeat(300))).toBe(`${"x".repeat(80)}.md`);
  });

  it("keeps non-latin titles", () => {
    expect(exportFileName("計画 🌱 plan")).toBe("計画 🌱 plan.md");
  });
});

describe("the Markdown file", () => {
  const doc: TiptapDoc = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [text("Goals")] },
      para(text("Ship "), text("it", [{ type: "bold" }]), text(" today.")),
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [para(text("one"))] },
          { type: "listItem", content: [para(text("two"))] },
        ],
      },
      { type: "codeBlock", attrs: { language: "ts" }, content: [text("const a = 1;")] },
    ],
  };

  it("starts with the title as a heading and keeps the structure", () => {
    const file = markdownFile("Plan", doc);
    expect(file.filename).toBe("Plan.md");
    expect(file.mime).toContain("text/markdown");
    expect(file.content.startsWith("# Plan\n\n")).toBe(true);
    expect(file.content).toContain("## Goals");
    expect(file.content).toContain("Ship **it** today.");
    expect(file.content).toMatch(/^[-*] one$/m);
    expect(file.content).toMatch(/^[-*] two$/m);
    expect(file.content).toContain("```ts\nconst a = 1;\n```");
  });

  it("ends with exactly one newline", () => {
    const file = markdownFile("Plan", doc);
    expect(file.content.endsWith("\n")).toBe(true);
    expect(file.content.endsWith("\n\n")).toBe(false);
  });

  it("is just the body when the note has no title, and still a valid file when empty", () => {
    const untitled = markdownFile("", doc);
    expect(untitled.content.startsWith("## Goals")).toBe(true);
    expect(untitled.filename).toBe("Untitled note.md");
    expect(markdownFile("", { type: "doc", content: [] }).content).toBe("\n");
  });
});

describe("the print page address", () => {
  it("is under /print, which the proxy protects", () => {
    expect(printPathFor("abc")).toBe("/print/notes/abc");
  });
});
