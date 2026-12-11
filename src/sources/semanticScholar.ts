import type { SourceItem } from "../types.ts";
import { identityFor } from "../util/identity.ts";
import { fetchJson, sleep } from "./http.ts";

interface S2Paper {
  paperId?: string;
  title?: string;
  abstract?: string | null;
  url?: string | null;
  publicationDate?: string | null;
  year?: number | null;
  venue?: string | null;
  authors?: Array<{ name?: string }>;
  externalIds?: { DOI?: string; ArXiv?: string } | null;
}

interface S2Response {
  data?: S2Paper[];
}

const FIELDS = "title,abstract,url,externalIds,publicationDate,authors,venue,year";

export async function fetchSemanticScholar(
  queries: string[],
  apiKey: string | null,
): Promise<SourceItem[]> {
  const results: SourceItem[] = [];
  const headers: Record<string, string> = apiKey ? { "x-api-key": apiKey } : {};

  for (let index = 0; index < queries.length; index += 1) {
    const query = queries[index];
    const url =
      "https://api.semanticscholar.org/graph/v1/paper/search?query=" +
      encodeURIComponent(query) +
      `&limit=50&fields=${encodeURIComponent(FIELDS)}`;
    const response = await fetchJson<S2Response>(url, { headers, timeoutMs: 45_000 });
    for (const paper of response.data ?? []) {
      const title = (paper.title ?? "").trim();
      if (!title) continue;
      const fallbackUrl = paper.paperId
        ? `https://www.semanticscholar.org/paper/${paper.paperId}`
        : "";
      const link = (paper.url ?? fallbackUrl).trim();
      if (!link) continue;
      const published = paper.publicationDate
        ? toIso(paper.publicationDate)
        : paper.year
          ? `${paper.year}-01-01T00:00:00.000Z`
          : null;
      results.push({
        identity: identityFor({
          title,
          url: link,
          doi: paper.externalIds?.DOI ?? null,
          arxivId: paper.externalIds?.ArXiv ?? null,
        }),
        title,
        abstract: (paper.abstract ?? "").trim(),
        url: link,
        source: "semantic-scholar",
        published,
        authors: (paper.authors ?? []).map((author) => (author.name ?? "").trim()).filter(Boolean),
        venue: paper.venue ? paper.venue.trim() : null,
      });
    }
    if (index < queries.length - 1) await sleep(apiKey ? 1000 : 1200);
  }
  return results;
}

function toIso(value: string): string | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
