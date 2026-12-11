import { describe, expect, it } from "vitest";
import { scoreItems } from "../src/scoring/scorer.ts";
import type { ScoreRequest, ScoringProvider } from "../src/scoring/provider.ts";
import type { ScoreResult, SourceItem } from "../src/types.ts";

function item(identity: string, title: string, abstract = title): SourceItem {
  return {
    identity,
    title,
    abstract,
    url: `https://example.com/${identity}`,
    source: "arxiv",
    published: "2026-06-01T00:00:00.000Z",
    authors: [],
    venue: "arXiv",
  };
}

class MapProvider implements ScoringProvider {
  calls = 0;
  batches: number[] = [];
  private scores: Map<string, number>;
  private failures: number;
  private summaries: Map<string, string>;

  constructor(scores: Map<string, number>, failures = 0, summaries = new Map<string, string>()) {
    this.scores = scores;
    this.failures = failures;
    this.summaries = summaries;
  }

  async score(request: ScoreRequest): Promise<ScoreResult[]> {
    this.calls += 1;
    this.batches.push(request.items.length);
    if (this.calls <= this.failures) throw new Error("provider down");
    return request.items.map((input) => ({
      identity: input.identity,
      score: this.scores.get(input.identity) ?? 0,
      summary: this.summaries.get(input.identity) ?? `summary for ${input.title}`,
    }));
  }
}

const topic = {
  slug: "ai",
  description: "agent systems",
  language: "en",
  relevanceFloor: 65,
};

describe("scoreItems", () => {
  it("batches, applies the floor, and keeps summaries", async () => {
    const items = Array.from({ length: 25 }, (_, index) =>
      item(`id-${index}`, `agent systems paper ${index}`),
    );
    const scores = new Map(items.map((entry, index) => [entry.identity, index === 24 ? 10 : 80]));
    const provider = new MapProvider(scores);

    const outcome = await scoreItems({ topic, items, provider });

    expect(provider.batches).toEqual([20, 5]);
    expect(outcome.candidates).toHaveLength(24);
    expect(outcome.belowFloor).toHaveLength(1);
    expect(outcome.candidates[0].summary).toContain("summary for");
    expect(outcome.candidates[0].topics).toEqual(["ai"]);
  });

  it("prefilters items with no token overlap", async () => {
    const provider = new MapProvider(new Map([["id-1", 90]]));
    const outcome = await scoreItems({
      topic,
      items: [item("id-1", "agent systems"), item("id-2", "protein folding")],
      provider,
    });
    expect(outcome.prefiltered.map((entry) => entry.identity)).toEqual(["id-2"]);
    expect(outcome.candidates.map((entry) => entry.identity)).toEqual(["id-1"]);
  });

  it("retries failed batches and succeeds", async () => {
    const provider = new MapProvider(new Map([["id-1", 90]]), 2);
    const outcome = await scoreItems({
      topic,
      items: [item("id-1", "agent systems")],
      provider,
    });
    expect(provider.calls).toBe(3);
    expect(outcome.candidates).toHaveLength(1);
    expect(outcome.failed).toHaveLength(0);
  });

  it("marks items failed after exhausting retries", async () => {
    const provider = new MapProvider(new Map([["id-1", 90]]), 99);
    const outcome = await scoreItems({
      topic,
      items: [item("id-1", "agent systems")],
      provider,
    });
    expect(provider.calls).toBe(3);
    expect(outcome.failed.map((entry) => entry.identity)).toEqual(["id-1"]);
    expect(outcome.candidates).toHaveLength(0);
  });
});
