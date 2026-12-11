import { describe, expect, it } from "vitest";
import { StateDb } from "../src/db.ts";
import {
  runAdhoc,
  runConfigured,
  runTopic,
  type DigestPayload,
  type EmailSink,
  type NotionSink,
  type PipelineDeps,
} from "../src/pipeline.ts";
import type { ScoreRequest, ScoringProvider } from "../src/scoring/provider.ts";
import type {
  AppConfig,
  ScoreResult,
  SourceFetchResult,
  SourceItem,
  TopicConfig,
} from "../src/types.ts";
import type { Logger } from "../src/util/logger.ts";

const now = new Date("2026-06-15T12:00:00.000Z");
const published = "2026-06-14T12:00:00.000Z";

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function sourceItem(identity: string, title = `agent systems ${identity}`): SourceItem {
  return {
    identity,
    title,
    abstract: `Study of ${title}`,
    url: `https://example.com/${identity}`,
    source: "arxiv",
    published,
    authors: [],
    venue: "arXiv",
  };
}

class FakeFetcher {
  items: SourceItem[] = [];
  errors: Array<{ source: string; message: string }> = [];
  calls = 0;
  async fetch(): Promise<SourceFetchResult> {
    this.calls += 1;
    return { items: this.items, errors: this.errors };
  }
}

class MapProvider implements ScoringProvider {
  calls = 0;
  private scores: Map<string, number>;
  constructor(scores: Map<string, number>) {
    this.scores = scores;
  }
  async score(request: ScoreRequest): Promise<ScoreResult[]> {
    this.calls += 1;
    return request.items.map((input) => ({
      identity: input.identity,
      score: this.scores.get(input.identity) ?? 0,
      summary: `Summary for ${input.title}`,
    }));
  }
}

class FakeNotion implements NotionSink {
  created: string[] = [];
  appended: Array<{ pageId: string; topics: string[] }> = [];
  fail = false;
  async createItem(item: SourceItem & { score: number; summary: string; topics: string[] }): Promise<string> {
    if (this.fail) throw new Error("notion down");
    this.created.push(item.identity);
    return `page-${item.identity}`;
  }
  async appendTopic(pageId: string, topics: string[]): Promise<void> {
    this.appended.push({ pageId, topics });
  }
}

class FakeEmail implements EmailSink {
  sent: DigestPayload[] = [];
  fail = false;
  isConfigured(): boolean {
    return true;
  }
  async send(digest: DigestPayload): Promise<void> {
    if (this.fail) throw new Error("smtp down");
    this.sent.push(digest);
  }
}

function topic(overrides: Partial<TopicConfig> = {}): TopicConfig {
  return {
    slug: "ai",
    description: "agent systems",
    queries: ["agent systems"],
    sources: ["arxiv"],
    feeds: [],
    everyDays: 3,
    at: "07:00",
    lookbackDays: 7,
    relevanceFloor: 65,
    cap: 2,
    language: "en",
    ...overrides,
  };
}

function deps(provider: ScoringProvider, fetcher: FakeFetcher, notion: NotionSink | null, email: FakeEmail, db: StateDb): PipelineDeps {
  return {
    db,
    provider,
    notion,
    email,
    logger: silentLogger,
    now: () => now,
    fetchItems: () => fetcher.fetch(),
  };
}

describe("pipeline", () => {
  it("delivers up to the cap, queues overflow, then drains the queue next run", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a"), sourceItem("b"), sourceItem("c")];
    const provider = new MapProvider(new Map([["a", 90], ["b", 85], ["c", 80]]));
    const notion = new FakeNotion();
    const email = new FakeEmail();
    const context = deps(provider, fetcher, notion, email, db);
    const config = topic();

    const first = await runTopic(config, context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(first.stats.delivered).toBe(2);
    expect(first.stats.notionFailed).toBe(0);
    expect(first.checkpointAdvanced).toBe(true);
    expect(notion.created).toEqual(["a", "b"]);
    expect(db.pendingForTopic("ai").map((entry) => entry.identity)).toEqual(["c"]);
    expect(db.getCheckpoint("ai")).toBe(now.toISOString());

    const second = await runTopic(config, context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(second.stats.delivered).toBe(1);
    expect(notion.created).toEqual(["a", "b", "c"]);
    expect(db.pendingForTopic("ai")).toHaveLength(0);
    db.close();
  });

  it("does not advance the checkpoint when a source fails", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.errors = [{ source: "arxiv", message: "boom" }];
    const provider = new MapProvider(new Map());
    const context = deps(provider, fetcher, new FakeNotion(), new FakeEmail(), db);

    const outcome = await runTopic(topic(), context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(outcome.checkpointAdvanced).toBe(false);
    expect(outcome.errors[0]).toContain("arxiv");
    expect(db.getCheckpoint("ai")).toBeNull();
    db.close();
  });

  it("does not advance the checkpoint when scoring fails", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a")];
    const brokenProvider: ScoringProvider = {
      async score() {
        throw new Error("model down");
      },
    };
    const context = deps(brokenProvider, fetcher, new FakeNotion(), new FakeEmail(), db);
    const outcome = await runTopic(topic(), context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(outcome.stats.scoringFailed).toBe(1);
    expect(outcome.checkpointAdvanced).toBe(false);
    expect(db.getCheckpoint("ai")).toBeNull();
    db.close();
  });

  it("records below-floor rejections and skips them next run", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a"), sourceItem("b")];
    const provider = new MapProvider(new Map([["a", 40], ["b", 30]]));
    const notion = new FakeNotion();
    const context = deps(provider, fetcher, notion, new FakeEmail(), db);
    const config = topic();

    const first = await runTopic(config, context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(first.stats.belowFloor).toBe(2);
    expect(first.stats.delivered).toBe(0);
    expect(notion.created).toHaveLength(0);
    expect(db.isRejected("ai", "a")).toBe(true);
    expect(db.isRejected("ai", "b")).toBe(true);

    const callsAfterFirst = provider.calls;
    await runTopic(config, context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: false,
      now,
    });
    expect(provider.calls).toBe(callsAfterFirst);
    db.close();
  });

  it("does not write state during ephemeral runs", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a"), sourceItem("b"), sourceItem("c")];
    const provider = new MapProvider(new Map([["a", 90], ["b", 80], ["c", 70]]));
    const notion = new FakeNotion();
    const context = deps(provider, fetcher, notion, new FakeEmail(), db);

    const outcome = await runTopic(topic(), context, {
      push: false,
      useCheckpoint: true,
      writeCheckpoint: false,
      now,
    });
    expect(outcome.candidates).toHaveLength(2);
    expect(outcome.delivered).toHaveLength(0);
    expect(notion.created).toHaveLength(0);
    expect(db.pendingForTopic("ai")).toHaveLength(0);
    expect(db.getCheckpoint("ai")).toBeNull();
    expect(db.isRejected("ai", "c")).toBe(false);
    db.close();
  });

  it("retags an already delivered paper instead of duplicating it", async () => {
    const db = new StateDb(":memory:");
    db.markDelivered("a", ["other"], "page-a");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a")];
    const provider = new MapProvider(new Map([["a", 90]]));
    const notion = new FakeNotion();
    const context = deps(provider, fetcher, notion, new FakeEmail(), db);

    const outcome = await runTopic(topic(), context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(outcome.stats.retagged).toBe(1);
    expect(outcome.stats.delivered).toBe(0);
    expect(notion.created).toHaveLength(0);
    expect(notion.appended).toEqual([{ pageId: "page-a", topics: ["other", "ai"] }]);
    expect(db.getDelivered("a")?.topics).toEqual(["other", "ai"]);
    db.close();
  });

  it("keeps free-text searches ephemeral unless pushed", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a"), sourceItem("b")];
    const provider = new MapProvider(new Map([["a", 90], ["b", 80]]));
    const context = deps(provider, fetcher, new FakeNotion(), new FakeEmail(), db);

    const result = await runAdhoc(context, {
      query: "agent systems",
      push: false,
      email: false,
    });
    expect(result.topic.slug).toMatch(/^adhoc-/);
    expect(result.topic.relevanceFloor).toBe(50);
    expect(result.outcome.candidates).toHaveLength(2);
    expect(result.outcome.delivered).toHaveLength(0);
    expect(db.getCheckpoint(result.topic.slug)).toBeNull();
    expect(db.counts().rejected).toBe(0);
    db.close();
  });

  it("walks a topic window on demand, applies a floor override, and advances the checkpoint", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a"), sourceItem("b"), sourceItem("c")];
    const provider = new MapProvider(new Map([["a", 98], ["b", 85], ["c", 80]]));
    const notion = new FakeNotion();
    const context = deps(provider, fetcher, notion, new FakeEmail(), db);

    const result = await runAdhoc(context, {
      topic: topic(),
      since: new Date("2026-06-01T00:00:00.000Z"),
      push: true,
      email: false,
      floor: 95,
    });
    expect(result.outcome.delivered.map((entry) => entry.identity)).toEqual(["a"]);
    expect(notion.created).toEqual(["a"]);
    expect(db.isRejected("ai", "b")).toBe(true);
    expect(db.isRejected("ai", "c")).toBe(true);
    expect(db.getCheckpoint("ai")).toBe(now.toISOString());
    db.close();
  });

  it("sends one digest after a configured run and queues failed emails", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a")];
    const provider = new MapProvider(new Map([["a", 90]]));
    const notion = new FakeNotion();
    const email = new FakeEmail();
    const context = deps(provider, fetcher, notion, email, db);
    const config: AppConfig = {
      topics: [topic()],
      scoringModel: null,
      projectRoot: process.cwd(),
    };

    const summary = await runConfigured(config, context, {});
    expect(summary.emailSent).toBe(true);
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0].html).toContain("https://example.com/a");
    expect(summary.errors).toHaveLength(0);
    db.close();

    const failingDb = new StateDb(":memory:");
    const failingEmail = new FakeEmail();
    failingEmail.fail = true;
    const failingContext = deps(
      new MapProvider(new Map([["a", 90]])),
      fetcher,
      new FakeNotion(),
      failingEmail,
      failingDb,
    );
    const failingSummary = await runConfigured(config, failingContext, {});
    expect(failingSummary.emailSent).toBe(false);
    expect(failingDb.pendingEmails()).toHaveLength(1);
    failingDb.close();
  });

  it("queues items instead of losing them when notion is not configured", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a")];
    const context = deps(new MapProvider(new Map([["a", 90]])), fetcher, null, new FakeEmail(), db);

    const outcome = await runTopic(topic(), context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(outcome.stats.delivered).toBe(0);
    expect(outcome.stats.notionFailed).toBe(1);
    expect(outcome.errors.join(" ")).toContain("no client configured");
    expect(db.pendingForTopic("ai").map((entry) => entry.identity)).toEqual(["a"]);
    db.close();
  });

  it("keeps failed notion writes pending for the next run", async () => {
    const db = new StateDb(":memory:");
    const fetcher = new FakeFetcher();
    fetcher.items = [sourceItem("a")];
    const notion = new FakeNotion();
    notion.fail = true;
    const context = deps(new MapProvider(new Map([["a", 90]])), fetcher, notion, new FakeEmail(), db);

    const first = await runTopic(topic(), context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(first.stats.notionFailed).toBe(1);
    expect(db.pendingForTopic("ai").map((entry) => entry.identity)).toEqual(["a"]);

    notion.fail = false;
    const second = await runTopic(topic(), context, {
      push: true,
      useCheckpoint: true,
      writeCheckpoint: true,
      now,
    });
    expect(second.stats.delivered).toBe(1);
    expect(db.pendingForTopic("ai")).toHaveLength(0);
    db.close();
  });
});
