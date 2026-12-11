import type { ScoreInput, ScoreResult, ScoredItem, SourceItem } from "../types.ts";
import { prefilter } from "./prefilter.ts";
import type { ScoringProvider } from "./provider.ts";

export interface ScoreTopic {
  slug: string;
  description: string;
  language: string;
  relevanceFloor: number;
}

export interface ScoringOutcome {
  candidates: ScoredItem[];
  belowFloor: ScoredItem[];
  prefiltered: SourceItem[];
  failed: SourceItem[];
}

export interface ScoreItemsOptions {
  topic: ScoreTopic;
  items: SourceItem[];
  provider: ScoringProvider;
  prefilterTarget?: string;
  batchSize?: number;
  retries?: number;
}

export async function scoreItems(options: ScoreItemsOptions): Promise<ScoringOutcome> {
  const batchSize = options.batchSize ?? 20;
  const retries = options.retries ?? 2;
  const target = options.prefilterTarget ?? options.topic.description;

  const prefiltered: SourceItem[] = [];
  const toScore: SourceItem[] = [];
  for (const item of options.items) {
    if (prefilter(item, target, 1).pass) toScore.push(item);
    else prefiltered.push(item);
  }

  const candidates: ScoredItem[] = [];
  const belowFloor: ScoredItem[] = [];
  const failed: SourceItem[] = [];

  for (let offset = 0; offset < toScore.length; offset += batchSize) {
    const batch = toScore.slice(offset, offset + batchSize);
    const results = await scoreBatchWithRetry(
      batch,
      options.topic,
      options.provider,
      retries,
    );
    if (!results) {
      failed.push(...batch);
      continue;
    }
    const byIdentity = new Map<string, ScoreResult>();
    for (const result of results) byIdentity.set(result.identity, result);

    for (const item of batch) {
      const result = byIdentity.get(item.identity);
      if (!result) {
        failed.push(item);
        continue;
      }
      const scored: ScoredItem = {
        ...item,
        score: result.score,
        summary: result.summary,
        topics: [options.topic.slug],
      };
      if (result.score >= options.topic.relevanceFloor) candidates.push(scored);
      else belowFloor.push(scored);
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  belowFloor.sort((a, b) => b.score - a.score);

  return { candidates, belowFloor, prefiltered, failed };
}

async function scoreBatchWithRetry(
  batch: SourceItem[],
  topic: ScoreTopic,
  provider: ScoringProvider,
  retries: number,
): Promise<ScoreResult[] | null> {
  const inputs: ScoreInput[] = batch.map((item) => ({
    identity: item.identity,
    title: item.title,
    abstract: item.abstract,
    titleOnly: item.abstract.trim() === "",
  }));

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const results = await provider.score({
        description: topic.description,
        language: topic.language,
        items: inputs,
      });
      if (results.length > 0) return results;
    } catch {
      if (attempt === retries) return null;
    }
  }
  return null;
}
