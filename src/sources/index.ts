import type { SourceFetchResult, SourceItem, SourceName } from "../types.ts";
import { fetchArxiv } from "./arxiv.ts";
import { fetchFeeds } from "./rss.ts";
import { fetchSemanticScholar } from "./semanticScholar.ts";

export interface SourcePlan {
  slug: string;
  queries: string[];
  feeds: string[];
  sources: SourceName[];
  semanticScholarApiKey?: string | null;
}

export async function fetchTopicItems(plan: SourcePlan): Promise<SourceFetchResult> {
  const errors: Array<{ source: string; message: string }> = [];
  const collected: SourceItem[] = [];

  if (plan.sources.includes("arxiv") && plan.queries.length > 0) {
    try {
      collected.push(...(await fetchArxiv(plan.queries)));
    } catch (error) {
      errors.push({ source: "arxiv", message: (error as Error).message });
    }
  }

  if (plan.sources.includes("semantic-scholar") && plan.queries.length > 0) {
    try {
      collected.push(
        ...(await fetchSemanticScholar(plan.queries, plan.semanticScholarApiKey ?? null)),
      );
    } catch (error) {
      errors.push({ source: "semantic-scholar", message: (error as Error).message });
    }
  }

  if (plan.sources.includes("rss") && plan.feeds.length > 0) {
    try {
      collected.push(...(await fetchFeeds(plan.feeds)));
    } catch (error) {
      errors.push({ source: "rss", message: (error as Error).message });
    }
  }

  return { items: dedupe(collected), errors };
}

export function dedupe(items: SourceItem[]): SourceItem[] {
  const byIdentity = new Map<string, SourceItem>();
  for (const item of items) {
    const existing = byIdentity.get(item.identity);
    if (!existing) {
      byIdentity.set(item.identity, item);
      continue;
    }
    if (!existing.abstract && item.abstract) {
      byIdentity.set(item.identity, { ...existing, abstract: item.abstract });
    }
  }
  return [...byIdentity.values()];
}
