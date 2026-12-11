import { XMLParser } from "fast-xml-parser";
import type { SourceItem } from "../types.ts";
import { identityFor } from "../util/identity.ts";
import { stripHtml } from "../util/logger.ts";
import { fetchText, sleep } from "./http.ts";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  trimValues: true,
  isArray: (name) => name === "entry" || name === "author" || name === "link",
});

interface AtomLink {
  "@_href"?: string;
  "@_rel"?: string;
}

interface AtomAuthor {
  name?: string;
}

interface AtomEntry {
  id?: string;
  title?: unknown;
  summary?: unknown;
  published?: string;
  updated?: string;
  author?: AtomAuthor[];
  link?: AtomLink[];
  doi?: string;
}

interface AtomFeed {
  entry?: AtomEntry[];
}

export async function fetchArxiv(queries: string[]): Promise<SourceItem[]> {
  if (queries.length === 0) return [];
  const search = queries.map((query) => `all:"${query.replace(/"/g, "")}"`).join(" OR ");
  const maxResults = Math.min(100, Math.max(25, queries.length * 25));
  const url =
    "https://export.arxiv.org/api/query?search_query=" +
    encodeURIComponent(search) +
    `&start=0&max_results=${maxResults}&sortBy=submittedDate&sortOrder=descending`;

  const xml = await fetchText(url, { timeoutMs: 45_000 });
  await sleep(3000);
  return parseArxivFeed(xml);
}

export function parseArxivFeed(xml: string): SourceItem[] {
  const parsed = parser.parse(xml) as { feed?: AtomFeed };
  const entries = parsed.feed?.entry ?? [];

  return entries.map((entry) => {
    const id = text(entry.id);
    const alternate = entry.link?.find((link) => link["@_rel"] === "alternate")?.["@_href"];
    const url = alternate ?? id;
    const doi = entry.doi ? text(entry.doi) : null;
    const title = cleanText(entry.title);
    const abstract = cleanText(entry.summary);
    const published = entry.published ?? entry.updated ?? null;
    const authors = (entry.author ?? [])
      .map((author) => text(author.name))
      .filter(Boolean);
    return {
      identity: identityFor({ title, url, doi }),
      title,
      abstract,
      url,
      source: "arxiv" as const,
      published: toIso(published),
      authors,
      venue: "arXiv",
    };
  });
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object" && "#text" in value) {
    return String((value as { "#text": unknown })["#text"]).trim();
  }
  return "";
}

function cleanText(value: unknown): string {
  return stripHtml(text(value)).replace(/\s+/g, " ").trim();
}

function toIso(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
