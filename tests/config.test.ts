import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const dirs: string[] = [];

function writeConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "research-scout-"));
  dirs.push(dir);
  const path = join(dir, "topics.yaml");
  writeFileSync(path, content, "utf8");
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("loadConfig", () => {
  it("applies defaults to a minimal topic", () => {
    const path = writeConfig(`
topics:
  - slug: ai-agents
    description: agents
    queries: ["llm agents"]
    sources: [arxiv]
`);
    const config = loadConfig(path);
    const topic = config.topics[0];
    expect(topic.everyDays).toBe(3);
    expect(topic.at).toBe("07:00");
    expect(topic.lookbackDays).toBe(7);
    expect(topic.relevanceFloor).toBe(65);
    expect(topic.cap).toBe(25);
    expect(topic.language).toBe("en");
    expect(topic.feeds).toEqual([]);
    expect(config.scoringModel).toBeNull();
  });

  it("reads per-topic overrides", () => {
    const path = writeConfig(`
scoring:
  model: opencode/cheap
topics:
  - slug: bio
    description: biology
    queries: ["protein design"]
    sources: [semantic-scholar]
    every_days: 5
    at: "22:30"
    lookback_days: 3
    relevance_floor: 70
    cap: 10
    language: pt-BR
`);
    const config = loadConfig(path);
    expect(config.scoringModel).toBe("opencode/cheap");
    expect(config.topics[0]).toMatchObject({
      everyDays: 5,
      at: "22:30",
      lookbackDays: 3,
      relevanceFloor: 70,
      cap: 10,
      language: "pt-BR",
    });
  });

  it("rejects duplicate slugs", () => {
    const path = writeConfig(`
topics:
  - { slug: a, description: x, queries: [q] }
  - { slug: a, description: y, queries: [q] }
`);
    expect(() => loadConfig(path)).toThrow(/Duplicate topic slug/);
  });

  it("rejects malformed times and missing content", () => {
    expect(() =>
      loadConfig(writeConfig(`
topics:
  - { slug: a, description: x, queries: [q], at: "7am" }
`)),
    ).toThrow(/at must be HH:MM/);

    expect(() =>
      loadConfig(writeConfig(`
topics:
  - { slug: a, description: x }
`)),
    ).toThrow(/at least one of queries or feeds/);
  });

  it("rejects rss sources without feeds and unknown sources", () => {
    expect(() =>
      loadConfig(writeConfig(`
topics:
  - { slug: a, description: x, queries: [q], sources: [rss] }
`)),
    ).toThrow(/no feeds/);

    expect(() =>
      loadConfig(writeConfig(`
topics:
  - { slug: a, description: x, queries: [q], sources: [twitter] }
`)),
    ).toThrow(/valid:/);
  });
});
