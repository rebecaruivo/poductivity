import { describe, expect, it } from "vitest";
import { StateDb } from "../src/db.ts";
import type { ScoredItem } from "../src/types.ts";

function scored(identity: string, topic = "ai"): ScoredItem {
  return {
    identity,
    title: `Title ${identity}`,
    abstract: "abstract",
    url: `https://example.com/${identity}`,
    source: "arxiv",
    published: "2026-06-01T00:00:00.000Z",
    authors: [],
    venue: "arXiv",
    score: 80,
    summary: "summary",
    topics: [topic],
  };
}

describe("StateDb", () => {
  it("stores checkpoints", () => {
    const db = new StateDb(":memory:");
    expect(db.getCheckpoint("ai")).toBeNull();
    db.setCheckpoint("ai", "2026-06-01T00:00:00.000Z");
    expect(db.getCheckpoint("ai")).toBe("2026-06-01T00:00:00.000Z");
    db.close();
  });

  it("scopes rejections and forgets them", () => {
    const db = new StateDb(":memory:");
    db.reject("ai", "id-1", "below_floor:20");
    db.reject("bio", "id-1", "below_floor:10");
    expect(db.isRejected("ai", "id-1")).toBe(true);
    expect(db.isRejected("bio", "id-1")).toBe(true);
    expect(db.isRejected("other", "id-1")).toBe(false);

    const result = db.forget("ai");
    expect(result.rejections).toBe(1);
    expect(db.isRejected("ai", "id-1")).toBe(false);
    expect(db.isRejected("bio", "id-1")).toBe(true);
    db.close();
  });

  it("tracks global delivery and topic retagging", () => {
    const db = new StateDb(":memory:");
    db.markDelivered("id-1", ["ai"], "page-1");
    expect(db.getDelivered("id-1")).toEqual({ notionPageId: "page-1", topics: ["ai"] });
    db.setItemTopics("id-1", ["ai", "bio"]);
    expect(db.getDelivered("id-1")?.topics).toEqual(["ai", "bio"]);
    expect(db.counts().delivered).toBe(1);
    db.close();
  });

  it("stores pending items per topic", () => {
    const db = new StateDb(":memory:");
    db.upsertPending(scored("id-1"), "overflow", null);
    expect(db.pendingForTopic("ai")).toHaveLength(1);
    expect(db.counts().pendingItems).toBe(1);
    db.upsertPending(scored("id-1"), "notion_failed", "boom");
    expect(db.counts().pendingItems).toBe(1);
    db.deletePending("id-1", "ai");
    expect(db.pendingForTopic("ai")).toHaveLength(0);
    db.close();
  });

  it("queues and marks emails", () => {
    const db = new StateDb(":memory:");
    const id = db.enqueueEmail(null, '{"subject":"x"}', "smtp down");
    expect(db.pendingEmails()).toHaveLength(1);
    db.bumpEmailFailure(id, "still down");
    expect(db.pendingEmails()[0].attempts).toBe(2);
    db.markEmailSent(id);
    expect(db.pendingEmails()).toHaveLength(0);
    expect(db.counts().pendingEmails).toBe(0);
    db.close();
  });

  it("records runs", () => {
    const db = new StateDb(":memory:");
    const runId = db.startRun();
    db.finishRun(runId, "ok", { delivered: 1 });
    const runs = db.recentRuns();
    expect(runs[0]).toMatchObject({ id: runId, status: "ok" });
    db.close();
  });
});
