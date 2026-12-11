import { XMLParser } from "fast-xml-parser";
import type { SourceItem } from "../types.ts";
import { identityFor } from "../util/identity.ts";
import { stripHtml } from "../util/logger.ts";
import { fetchText } from "./http.ts";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  trimValues: true,
  isArray: (name) => name === "item" || name === "entry" || name === "link" || name === "author",
});

interface FeedLink {
  "@_href"?: string;
  "@_rel"?: string;
  "#text"?: string;
}

interface RssItem {
  title?: unknown;
  link?: unknown;
  description?: unknown;
  content?: unknown;
  encoded?: unknown;
  summary?: unknown;
  pubDate?: string;
  published?: string;
  updated?: string;
  "dc:date"?: string;
  author?: unknown;
  creator?: unknown;
}

interface AtomEntry {
  title?: unknown;
  link?: FeedLink[] | FeedLink;
  summary?: unknown;
  content?: unknown;
  published?: string;
  updated?: string;
  author?: unknown;
}

export async function fetchFeeds(feeds: string[]): Promise<SourceItem[]> {
  const results: SourceItem[] = [];
  for (const feed of feeds) {
    const xml = await fetchText(feed, { timeoutMs: 30_000 });
    results.push(...parseFeed(xml, feed));
  }
  return results;
}

export function parseFeed(xml: string, feedUrl: string): SourceItem[] {
  const parsed = parser.parse(xml) as {
    rss?: { channel?: { item?: RssItem[] } };
    feed?: { entry?: AtomEntry[] };
    RDF?: { item?: RssItem[] };
  };

  const rssItems = parsed.rss?.channel?.item ?? parsed.RDF?.item ?? [];
  const atomItems = parsed.feed?.entry ?? [];

  const items: SourceItem[] = [];

  for (const item of rssItems) {
    const title = clean(item.title);
    if (!title) continue;
    const link = extractRssLink(item.link) ?? feedUrl;
    const abstract = clean(item.description ?? item.encoded ?? item.content ?? item.summary);
    const published = toIso(
      firstString(item.pubDate, item.published, item.updated, item["dc:date"]),
    );
    const author = clean(item.author ?? item.creator);
    items.push(makeItem(title, link, abstract, published, author));
  }

  for (const entry of atomItems) {
    const title = clean(entry.title);
    if (!title) continue;
    const link = extractAtomLink(entry.link) ?? feedUrl;
    const abstract = clean(entry.summary ?? entry.content);
    const published = toIso(firstString(entry.published, entry.updated));
    const author = cleanAuthor(entry.author);
    items.push(makeItem(title, link, abstract, published, author));
  }

  return items;
}

function makeItem(
  title: string,
  url: string,
  abstract: string,
  published: string | null,
  author: string,
): SourceItem {
  return {
    identity: identityFor({ title, url }),
    title,
    abstract,
    url,
    source: "rss",
    published,
    authors: author ? [author] : [],
    venue: null,
  };
}

function extractRssLink(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const link = extractRssLink(entry);
      if (link) return link;
    }
    return null;
  }
  if (typeof value === "string") return value.trim() || null;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record["@_href"] === "string") return record["@_href"].trim() || null;
    if (typeof record["#text"] === "string") return record["#text"].trim() || null;
  }
  return null;
}

function extractAtomLink(value: FeedLink[] | FeedLink | undefined): string | null {
  if (!value) return null;
  const links = Array.isArray(value) ? value : [value];
  const alternate = links.find((link) => !link["@_rel"] || link["@_rel"] === "alternate");
  const chosen = alternate ?? links[0];
  return chosen?.["@_href"]?.trim() ?? chosen?.["#text"]?.trim() ?? null;
}

function cleanAuthor(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((entry) => cleanAuthor(entry)).filter(Boolean).join(", ");
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return clean(record.name ?? record["#text"] ?? "");
  }
  return clean(value);
}

function clean(value: unknown): string {
  if (typeof value === "string") return stripHtml(value).trim();
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record["#text"] === "string") return stripHtml(record["#text"]).trim();
  }
  return "";
}

function firstString(...values: Array<unknown>): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function toIso(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
