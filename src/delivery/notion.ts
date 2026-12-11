import type { ScoredItem } from "../types.ts";
import { truncate } from "../util/logger.ts";

export interface NotionClientOptions {
  token: string;
  databaseId: string;
  apiVersion?: string;
  minIntervalMs?: number;
  maxRetries?: number;
}

export interface NotionPropertySchema {
  type?: string;
}

export interface NotionDatabase {
  id?: string;
  title?: unknown;
  properties?: Record<string, NotionPropertySchema>;
}

export class NotionError extends Error {
  status: number;
  body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export class NotionClient {
  private token: string;
  private databaseId: string;
  private apiVersion: string;
  private minIntervalMs: number;
  private maxRetries: number;
  private lastCall = 0;

  constructor(options: NotionClientOptions) {
    this.token = options.token;
    this.databaseId = options.databaseId;
    this.apiVersion = options.apiVersion ?? "2022-06-28";
    this.minIntervalMs = options.minIntervalMs ?? 350;
    this.maxRetries = options.maxRetries ?? 3;
  }

  async createItem(item: ScoredItem): Promise<string> {
    const response = await this.request("POST", "/v1/pages", {
      parent: { database_id: this.databaseId },
      properties: buildProperties(item),
      children: buildChildren(item),
    });
    const id = (response as { id?: string }).id;
    if (!id) throw new NotionError("Notion create page returned no id", 0, JSON.stringify(response));
    return id;
  }

  async appendTopic(pageId: string, topics: string[]): Promise<void> {
    await this.request("PATCH", `/v1/pages/${pageId}`, {
      properties: {
        Topics: { multi_select: topics.map((name) => ({ name })) },
      },
    });
  }

  async retrieveDatabase(): Promise<NotionDatabase> {
    return (await this.request("GET", `/v1/databases/${this.databaseId}`)) as NotionDatabase;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      await this.throttle();
      let response: Response;
      try {
        response = await fetch(`https://api.notion.com${path}`, {
          method,
          headers: {
            authorization: `Bearer ${this.token}`,
            "notion-version": this.apiVersion,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        lastError = error as Error;
        await sleep(500 * (attempt + 1));
        continue;
      }

      const text = await response.text();
      if (response.ok) {
        return text ? (JSON.parse(text) as unknown) : {};
      }

      lastError = new NotionError(
        `Notion ${method} ${path} failed: HTTP ${response.status}`,
        response.status,
        text,
      );
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 800 * (attempt + 1);
        await sleep(wait);
        continue;
      }
      throw lastError;
    }
    throw lastError ?? new NotionError(`Notion ${method} ${path} failed`, 0, "");
  }

  private async throttle(): Promise<void> {
    const wait = this.minIntervalMs - (Date.now() - this.lastCall);
    if (wait > 0) await sleep(wait);
    this.lastCall = Date.now();
  }
}

export function buildProperties(item: ScoredItem): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    Name: { title: [{ text: { content: truncate(item.title, 2000) } }] },
    URL: { url: item.url },
    Summary: { rich_text: [{ text: { content: truncate(item.summary, 2000) } }] },
    Relevance: { number: item.score },
    Topics: { multi_select: item.topics.map((name) => ({ name })) },
    Source: { select: { name: item.source } },
    Status: { select: { name: "New" } },
  };
  if (item.published) {
    properties.Published = { date: { start: item.published.slice(0, 10) } };
  }
  if (item.authors.length > 0) {
    properties.Authors = {
      rich_text: [{ text: { content: truncate(item.authors.join(", "), 2000) } }],
    };
  }
  return properties;
}

export function buildChildren(item: ScoredItem): unknown[] {
  const children: unknown[] = [];
  const meta = [
    item.authors.length > 0 ? `Authors: ${item.authors.join(", ")}` : null,
    item.venue ? `Venue: ${item.venue}` : null,
    `Source: ${item.source}`,
    item.published ? `Published: ${item.published.slice(0, 10)}` : null,
  ].filter(Boolean);
  if (meta.length > 0) {
    children.push(paragraph(meta.join(" · ")));
  }
  children.push(heading("Abstract"));
  if (item.abstract.trim()) {
    for (const chunk of chunkText(item.abstract.trim(), 1900)) children.push(paragraph(chunk));
  } else {
    children.push(paragraph("No abstract available. This item was scored from its title."));
  }
  return children;
}

function paragraph(content: string): unknown {
  return {
    object: "block",
    type: "paragraph",
    paragraph: { rich_text: [{ type: "text", text: { content } }] },
  };
}

function heading(content: string): unknown {
  return {
    object: "block",
    type: "heading_3",
    heading_3: { rich_text: [{ type: "text", text: { content } }] },
  };
}

export function chunkText(text: string, size: number): string[] {
  if (text.length <= size) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf(" ", size);
    if (cut < size * 0.5) cut = size;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
