import { describe, expect, it } from "vitest";
import { buildDigest } from "../src/delivery/email.ts";
import type { ScoredItem } from "../src/types.ts";

function item(index: number, title = `Paper ${index}`): ScoredItem {
  return {
    identity: `id-${index}`,
    title,
    abstract: "abstract",
    url: `https://example.com/${index}`,
    source: "arxiv",
    published: "2026-06-01T00:00:00.000Z",
    authors: ["A. Author"],
    venue: "arXiv",
    score: 90 - index,
    summary: `Summary ${index}`,
    topics: ["ai"],
  };
}

describe("buildDigest", () => {
  it("shows the newest items with direct links and a remainder count", () => {
    const items = Array.from({ length: 12 }, (_, index) => item(index));
    const digest = buildDigest([{ topic: "ai-agents", items, total: 12 }]);
    expect(digest.subject).toContain("12");
    expect(digest.html).toContain("https://example.com/0");
    expect(digest.html).toContain("Paper 9");
    expect(digest.html).not.toContain("Paper 10");
    expect(digest.html).toContain("+ 2 more in Notion");
    expect(digest.text).toContain("https://example.com/0");
  });

  it("escapes html in titles and summaries", () => {
    const digest = buildDigest([
      { topic: "x", items: [item(0, '<script>alert("x")</script>')], total: 1 },
    ]);
    expect(digest.html).not.toContain("<script>");
    expect(digest.html).toContain("&lt;script&gt;");
  });

  it("supports portuguese chrome", () => {
    const digest = buildDigest([{ topic: "x", items: [item(0)], total: 1 }], {
      language: "pt-BR",
    });
    expect(digest.subject).toContain("novos itens");
  });
});
