import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScoredItem } from "./types.ts";

export type DeliveryStatus = "pending" | "delivered" | "failed";
export type RunStatus = "running" | "ok" | "partial" | "failed";

export interface DeliveredItem {
  notionPageId: string | null;
  topics: string[];
}

export interface PendingEmail {
  id: number;
  runId: number | null;
  payload: string;
  attempts: number;
}

interface ItemRow {
  identity: string;
  topics: string;
  notion_page_id: string | null;
  delivered_at: string;
}

export class StateDb {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS items (
        identity TEXT PRIMARY KEY,
        topics TEXT NOT NULL DEFAULT '[]',
        notion_page_id TEXT,
        delivered_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rejections (
        scope TEXT NOT NULL,
        identity TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (scope, identity)
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        scope TEXT PRIMARY KEY,
        last_successful_run_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        identity TEXT NOT NULL,
        destination TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (identity, destination)
      );
      CREATE TABLE IF NOT EXISTS pending_items (
        identity TEXT NOT NULL,
        topic TEXT NOT NULL,
        payload TEXT NOT NULL,
        reason TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (identity, topic)
      );
      CREATE TABLE IF NOT EXISTS email_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER,
        payload TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        sent_at TEXT
      );
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        stats TEXT,
        error TEXT
      );
    `);
  }

  getCheckpoint(scope: string): string | null {
    const row = this.db
      .prepare("SELECT last_successful_run_at FROM checkpoints WHERE scope = ?")
      .get(scope) as { last_successful_run_at: string } | undefined;
    return row ? row.last_successful_run_at : null;
  }

  setCheckpoint(scope: string, atIso: string): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints (scope, last_successful_run_at, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(scope) DO UPDATE SET
           last_successful_run_at = excluded.last_successful_run_at,
           updated_at = excluded.updated_at`,
      )
      .run(scope, atIso, new Date().toISOString());
  }

  isRejected(scope: string, identity: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS hit FROM rejections WHERE scope = ? AND identity = ?")
      .get(scope, identity) as { hit: number } | undefined;
    return row !== undefined;
  }

  reject(scope: string, identity: string, reason: string): void {
    this.db
      .prepare(
        `INSERT INTO rejections (scope, identity, reason, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(scope, identity) DO NOTHING`,
      )
      .run(scope, identity, reason, new Date().toISOString());
  }

  forget(scope?: string): { rejections: number; checkpoints: number } {
    if (scope) {
      const rejections = this.db.prepare("DELETE FROM rejections WHERE scope = ?").run(scope);
      const checkpoints = this.db.prepare("DELETE FROM checkpoints WHERE scope = ?").run(scope);
      return {
        rejections: Number(rejections.changes),
        checkpoints: Number(checkpoints.changes),
      };
    }
    const rejections = this.db.prepare("DELETE FROM rejections").run();
    const checkpoints = this.db.prepare("DELETE FROM checkpoints").run();
    return {
      rejections: Number(rejections.changes),
      checkpoints: Number(checkpoints.changes),
    };
  }

  getDelivered(identity: string): DeliveredItem | null {
    const row = this.db
      .prepare("SELECT identity, topics, notion_page_id, delivered_at FROM items WHERE identity = ?")
      .get(identity) as ItemRow | undefined;
    if (!row) return null;
    return {
      notionPageId: row.notion_page_id,
      topics: parseTopics(row.topics),
    };
  }

  markDelivered(identity: string, topics: string[], notionPageId: string | null): void {
    this.db
      .prepare(
        `INSERT INTO items (identity, topics, notion_page_id, delivered_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(identity) DO UPDATE SET
           topics = excluded.topics,
           notion_page_id = COALESCE(excluded.notion_page_id, items.notion_page_id),
           delivered_at = excluded.delivered_at`,
      )
      .run(identity, JSON.stringify(topics), notionPageId, new Date().toISOString());
  }

  setItemTopics(identity: string, topics: string[]): void {
    this.db
      .prepare("UPDATE items SET topics = ? WHERE identity = ?")
      .run(JSON.stringify(topics), identity);
  }

  setDelivery(
    identity: string,
    destination: string,
    status: DeliveryStatus,
    error: string | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO deliveries (identity, destination, status, attempts, last_error, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT(identity, destination) DO UPDATE SET
           status = excluded.status,
           attempts = deliveries.attempts + 1,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .run(identity, destination, status, error, new Date().toISOString());
  }

  getDelivery(
    identity: string,
    destination: string,
  ): { status: DeliveryStatus; attempts: number; lastError: string | null } | null {
    const row = this.db
      .prepare(
        "SELECT status, attempts, last_error FROM deliveries WHERE identity = ? AND destination = ?",
      )
      .get(identity, destination) as
      | { status: DeliveryStatus; attempts: number; last_error: string | null }
      | undefined;
    if (!row) return null;
    return { status: row.status, attempts: row.attempts, lastError: row.last_error };
  }

  pendingForTopic(topic: string): ScoredItem[] {
    const rows = this.db
      .prepare(
        "SELECT payload FROM pending_items WHERE topic = ? ORDER BY created_at ASC",
      )
      .all(topic) as Array<{ payload: string }>;
    const items: ScoredItem[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.payload) as ScoredItem;
        if (parsed && typeof parsed.identity === "string") items.push(parsed);
      } catch {}
    }
    return items;
  }

  upsertPending(item: ScoredItem, reason: string, error: string | null): void {
    this.db
      .prepare(
        `INSERT INTO pending_items (identity, topic, payload, reason, attempts, last_error, created_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(identity, topic) DO UPDATE SET
           payload = excluded.payload,
           reason = excluded.reason,
           attempts = pending_items.attempts + 1,
           last_error = excluded.last_error`,
      )
      .run(
        item.identity,
        item.topics[0] ?? "unknown",
        JSON.stringify(item),
        reason,
        error,
        new Date().toISOString(),
      );
  }

  deletePending(identity: string, topic: string): void {
    this.db
      .prepare("DELETE FROM pending_items WHERE identity = ? AND topic = ?")
      .run(identity, topic);
  }

  enqueueEmail(runId: number | null, payload: string, error: string | null): number {
    const result = this.db
      .prepare(
        `INSERT INTO email_queue (run_id, payload, attempts, last_error, created_at)
         VALUES (?, ?, 1, ?, ?)`,
      )
      .run(runId, payload, error, new Date().toISOString());
    return Number(result.lastInsertRowid);
  }

  pendingEmails(): PendingEmail[] {
    const rows = this.db
      .prepare(
        `SELECT id, run_id, payload, attempts FROM email_queue
         WHERE sent_at IS NULL ORDER BY id ASC`,
      )
      .all() as Array<{ id: number; run_id: number | null; payload: string; attempts: number }>;
    return rows.map((row) => ({
      id: row.id,
      runId: row.run_id,
      payload: row.payload,
      attempts: row.attempts,
    }));
  }

  markEmailSent(id: number): void {
    this.db
      .prepare("UPDATE email_queue SET sent_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
  }

  bumpEmailFailure(id: number, error: string): void {
    this.db
      .prepare("UPDATE email_queue SET attempts = attempts + 1, last_error = ? WHERE id = ?")
      .run(error, id);
  }

  startRun(): number {
    const result = this.db
      .prepare("INSERT INTO runs (started_at, status) VALUES (?, 'running')")
      .run(new Date().toISOString());
    return Number(result.lastInsertRowid);
  }

  finishRun(id: number, status: RunStatus, stats: unknown, error: string | null = null): void {
    this.db
      .prepare("UPDATE runs SET finished_at = ?, status = ?, stats = ?, error = ? WHERE id = ?")
      .run(new Date().toISOString(), status, JSON.stringify(stats), error, id);
  }

  recentRuns(limit = 10): Array<Record<string, unknown>> {
    return this.db
      .prepare("SELECT * FROM runs ORDER BY id DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
  }

  counts(): {
    delivered: number;
    rejected: number;
    pendingEmails: number;
    pendingItems: number;
  } {
    const delivered = this.db.prepare("SELECT COUNT(*) AS n FROM items").get() as { n: number };
    const rejected = this.db.prepare("SELECT COUNT(*) AS n FROM rejections").get() as { n: number };
    const pending = this.db
      .prepare("SELECT COUNT(*) AS n FROM email_queue WHERE sent_at IS NULL")
      .get() as { n: number };
    const pendingItems = this.db
      .prepare("SELECT COUNT(*) AS n FROM pending_items")
      .get() as { n: number };
    return {
      delivered: delivered.n,
      rejected: rejected.n,
      pendingEmails: pending.n,
      pendingItems: pendingItems.n,
    };
  }

  close(): void {
    this.db.close();
  }
}

function parseTopics(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
