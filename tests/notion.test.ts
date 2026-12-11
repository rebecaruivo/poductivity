import { describe, expect, it } from "vitest";
import {
  buildChildren,
  buildProperties,
  chunkText,
} from "../src/delivery/notion.ts";
import type { ScoredItem } from "../src/types.ts";

const item: ScoredItem = {
  identity: "id-1",
  title: "A paper",
  abstract: "A".repeat(4000),
  url: "https://example.com/paper",
  source: "semantic-scholar",
  published: "2026-06-01T00:00:00.000Z",
  authors: ["Ada Lovelace", "Alan Turing"],
  venue: "NeurIPS",
  score: 88,
  summary: "Short summary.",
  topics: ["ai-agents", "bio"],
};

describe("notion payloads", () => {
  it("maps the database properties", () => {
    const properties = buildProperties(item) as Record<string, Record<string, unknown>>;
    expect(properties.Name.title).toEqual([{ text: { content: "A paper" } }]);
    expect(properties.URL.url).toBe("https://example.com/paper");
    expect(properties.Relevance.number).toBe(88);
    expect(properties.Topics.multi_select).toEqual([
      { name: "ai-agents" },
      { name: "bio" },
    ]);
    expect(properties.Source.select).toEqual({ name: "semantic-scholar" });
    expect(properties.Published.date).toEqual({ start: "2026-06-01" });
    expect(properties.Status.select).toEqual({ name: "New" });
    expect(properties.Added).toBeUndefined();
  });

  it("chunks long abstracts under the rich text limit", () => {
    const chunks = chunkText(item.abstract, 1900);
    expect(chunks.length).toBe(3);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(1900);
    expect(chunks.join("").replace(/\s/g, "")).toBe(item.abstract);
  });

  it("puts author metadata and the abstract in the page body", () => {
    const children = buildChildren(item) as Array<Record<string, any>>;
    expect(children[0].paragraph.rich_text[0].text.content).toContain("Authors:");
    expect(children.some((child) => child.type === "heading_3")).toBe(true);
    const paragraphs = children.filter((child) => child.type === "paragraph");
    expect(paragraphs.length).toBeGreaterThanOrEqual(3);
  });

  it("notes when no abstract is available", () => {
    const children = buildChildren({ ...item, abstract: "" }) as Array<Record<string, any>>;
    expect(JSON.stringify(children)).toContain("No abstract available");
  });
});
