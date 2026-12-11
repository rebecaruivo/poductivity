import { createHash } from "node:crypto";
import type { SourceItem } from "../types.ts";

const TRACKING_PARAMS = new Set([
  "ref",
  "ref_src",
  "source",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
]);

export function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw.trim());
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    if (url.protocol === "http:") url.protocol = "https:";
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    if (url.pathname !== "/" && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.toString();
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function hashIdentity(value: string): string {
  return "sha256:" + createHash("sha256").update(value).digest("hex");
}

export function doiIdentity(doi: string): string {
  return "doi:" + doi.trim().toLowerCase().replace(/^https?:\/\/doi\.org\//, "");
}

const ARXIV_ABS = /arxiv\.org\/(?:abs|pdf)\/([a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i;

export function arxivIdentity(url: string): string | null {
  const match = ARXIV_ABS.exec(url);
  if (!match) return null;
  return "arxiv:" + match[1].toLowerCase();
}

export function identityFor(item: {
  title: string;
  url: string;
  doi?: string | null;
  arxivId?: string | null;
}): string {
  if (item.doi && item.doi.trim()) return doiIdentity(item.doi);
  if (item.arxivId && item.arxivId.trim()) {
    return "arxiv:" + item.arxivId.trim().toLowerCase();
  }
  const fromUrl = arxivIdentity(item.url);
  if (fromUrl) return fromUrl;
  if (item.url && item.url.trim()) return hashIdentity(normalizeUrl(item.url));
  return hashIdentity("title:" + normalizeTitle(item.title));
}

export function identityOfSourceItem(item: SourceItem): string {
  return item.identity;
}
