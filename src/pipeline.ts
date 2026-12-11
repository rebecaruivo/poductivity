import type { StateDb } from "./db.ts";
import type {
  AppConfig,
  RunStats,
  ScoreInput,
  ScoredItem,
  SourceFetchResult,
  SourceItem,
  TopicConfig,
} from "./types.ts";
import { fetchTopicItems, type SourcePlan } from "./sources/index.ts";
import { scoreItems } from "./scoring/scorer.ts";
import type { ScoringProvider } from "./scoring/provider.ts";
import type { DigestGroup } from "./delivery/email.ts";
import { buildDigest } from "./delivery/email.ts";
import type { Logger } from "./util/logger.ts";
import {
  MAX_WINDOW_DAYS,
  computeWindow,
  isDue,
  iso,
  withinWindow,
  type FetchWindow,
} from "./util/dates.ts";
import { hashIdentity } from "./util/identity.ts";

export interface NotionSink {
  createItem(item: ScoredItem): Promise<string>;
  appendTopic(pageId: string, topics: string[]): Promise<void>;
}

export interface EmailSink {
  isConfigured(): boolean;
  send(digest: DigestPayload): Promise<void>;
}

export interface DigestPayload {
  subject: string;
  html: string;
  text: string;
}

export interface PipelineDeps {
  db: StateDb;
  provider: ScoringProvider;
  fetchItems?: (plan: SourcePlan) => Promise<SourceFetchResult>;
  notion: NotionSink | null;
  email: EmailSink | null;
  logger: Logger;
  now?: () => Date;
}

export interface RunTopicOptions {
  push: boolean;
  since?: Date | null;
  useCheckpoint?: boolean;
  writeCheckpoint?: boolean;
  now?: Date;
}

export interface TopicRunOutcome {
  topic: TopicConfig;
  window: FetchWindow | null;
  stats: RunStats;
  candidates: ScoredItem[];
  delivered: ScoredItem[];
  errors: string[];
  checkpointAdvanced: boolean;
}

export function emptyStats(): RunStats {
  return {
    fetched: 0,
    prefiltered: 0,
    scored: 0,
    belowFloor: 0,
    scoringFailed: 0,
    delivered: 0,
    retagged: 0,
    duplicateSkipped: 0,
    notionFailed: 0,
    emailSent: false,
  };
}

export async function runTopic(
  topic: TopicConfig,
  deps: PipelineDeps,
  options: RunTopicOptions,
): Promise<TopicRunOutcome> {
  const now = options.now ?? deps.now?.() ?? new Date();
  const fetchItems = deps.fetchItems ?? fetchTopicItems;
  const stats = emptyStats();
  const errors: string[] = [];
  const sourceErrors: string[] = [];

  const window = buildWindow(
    deps.db,
    topic,
    options,
    now,
  );

  const plan: SourcePlan = {
    slug: topic.slug,
    queries: topic.queries,
    feeds: topic.feeds,
    sources: topic.sources,
    semanticScholarApiKey: null,
  };
  const fetched = await fetchItems(plan);
  sourceErrors.push(...fetched.errors.map((error) => `${error.source}: ${error.message}`));
  errors.push(...sourceErrors);

  const inWindow = fetched.items.filter((item) => withinWindow(item.published, window, now));
  stats.fetched = inWindow.length;

  const toScore: SourceItem[] = [];
  if (!options.push) {
    toScore.push(...inWindow);
  } else {
    for (const item of inWindow) {
      const reason = await skipReason(item, topic, deps, stats, errors);
      if (reason) continue;
      toScore.push(item);
    }
  }

  const outcome = await scoreItems({
    topic,
    items: toScore,
    provider: deps.provider,
    prefilterTarget: [topic.description, ...topic.queries].join(" "),
  });

  stats.prefiltered = outcome.prefiltered.length;
  stats.belowFloor = outcome.belowFloor.length;
  stats.scoringFailed = outcome.failed.length;
  stats.scored = outcome.candidates.length + outcome.belowFloor.length;

  if (options.push) {
    for (const item of outcome.prefiltered) {
      deps.db.reject(topic.slug, item.identity, "prefilter");
    }
    for (const item of outcome.belowFloor) {
      deps.db.reject(topic.slug, item.identity, `below_floor:${item.score}`);
    }
  }

  const queue = options.push ? mergePending(topic, outcome.candidates, deps) : outcome.candidates;
  const selected = queue.slice(0, topic.cap);
  const overflow = options.push ? queue.slice(topic.cap) : [];
  const delivered: ScoredItem[] = [];

  if (options.push) {
    for (const item of overflow) {
      deps.db.upsertPending(item, "overflow", null);
    }
    if (deps.notion) {
      for (const item of selected) {
        try {
          const pageId = await deps.notion.createItem(item);
          deps.db.markDelivered(item.identity, item.topics, pageId);
          deps.db.setDelivery(item.identity, "notion", "delivered");
          deps.db.deletePending(item.identity, topic.slug);
          delivered.push(item);
          stats.delivered += 1;
        } catch (error) {
          const message = (error as Error).message;
          deps.db.upsertPending(item, "notion_failed", message);
          deps.db.setDelivery(item.identity, "notion", "failed", message);
          stats.notionFailed += 1;
          errors.push(`notion ${item.identity}: ${message}`);
        }
      }
    } else {
      for (const item of selected) {
        deps.db.upsertPending(item, "notion_not_configured", null);
      }
      stats.notionFailed += selected.length;
      errors.push("notion: no client configured; items were queued, not delivered");
    }
  }

  const checkpointAdvanced =
    Boolean(options.writeCheckpoint) &&
    sourceErrors.length === 0 &&
    outcome.failed.length === 0;

  if (checkpointAdvanced) {
    deps.db.setCheckpoint(topic.slug, iso(now));
  }

  const candidates = options.push ? selected.filter((item) => !delivered.some((d) => d.identity === item.identity)) : selected;

  return {
    topic,
    window,
    stats,
    candidates,
    delivered,
    errors,
    checkpointAdvanced,
  };
}

async function skipReason(
  item: SourceItem,
  topic: TopicConfig,
  deps: PipelineDeps,
  stats: RunStats,
  errors: string[],
): Promise<string | null> {
  const delivered = deps.db.getDelivered(item.identity);
  if (delivered) {
    if (delivered.topics.includes(topic.slug)) {
      stats.duplicateSkipped += 1;
      return "already-delivered";
    }
    if (delivered.notionPageId && deps.notion) {
      const topics = [...delivered.topics, topic.slug];
      try {
        await deps.notion.appendTopic(delivered.notionPageId, topics);
        deps.db.setItemTopics(item.identity, topics);
        stats.retagged += 1;
      } catch (error) {
        errors.push(`notion retag ${item.identity}: ${(error as Error).message}`);
      }
    } else {
      stats.duplicateSkipped += 1;
    }
    return "already-delivered";
  }
  if (deps.db.isRejected(topic.slug, item.identity)) {
    stats.duplicateSkipped += 1;
    return "previously-rejected";
  }
  return null;
}

function mergePending(
  topic: TopicConfig,
  candidates: ScoredItem[],
  deps: PipelineDeps,
): ScoredItem[] {
  const merged = new Map<string, ScoredItem>();
  for (const item of deps.db.pendingForTopic(topic.slug)) {
    const delivered = deps.db.getDelivered(item.identity);
    if (delivered && delivered.topics.includes(topic.slug)) {
      deps.db.deletePending(item.identity, topic.slug);
      continue;
    }
    merged.set(item.identity, item);
  }
  for (const item of candidates) merged.set(item.identity, item);
  return [...merged.values()].sort((a, b) => b.score - a.score);
}

function buildWindow(
  db: StateDb,
  topic: TopicConfig,
  options: RunTopicOptions,
  now: Date,
): FetchWindow {
  const hardFloor = new Date(now.getTime() - MAX_WINDOW_DAYS * 86_400_000);
  if (options.since) {
    let start = options.since;
    let clamped = false;
    if (start.getTime() < hardFloor.getTime()) {
      start = hardFloor;
      clamped = true;
    }
    if (start.getTime() > now.getTime()) start = new Date(now.getTime());
    return { start, end: now, clamped };
  }
  const lastRun = options.useCheckpoint === false ? null : db.getCheckpoint(topic.slug);
  return computeWindow(lastRun, topic.lookbackDays, now);
}

export interface RunConfiguredOptions {
  forceTopic?: string | null;
  all?: boolean;
  dryRun?: boolean;
  email?: boolean;
}

export interface RunSummary {
  runId: number;
  topics: TopicRunOutcome[];
  stats: RunStats;
  emailSent: boolean;
  errors: string[];
}

export async function runConfigured(
  config: AppConfig,
  deps: PipelineDeps,
  options: RunConfiguredOptions = {},
): Promise<RunSummary> {
  const startedAt = deps.now?.() ?? new Date();
  const now = startedAt;
  const runId = deps.db.startRun();
  const errors: string[] = [];
  let emailSent = false;

  if (!options.dryRun) {
    try {
      await flushPendingEmails(deps);
    } catch (error) {
      errors.push(`email flush: ${(error as Error).message}`);
    }
  }

  const selected = selectTopics(config, deps, options, now);
  if (selected.length === 0) {
    deps.logger.info("no topics are due");
  }

  const outcomes: TopicRunOutcome[] = [];
  for (const topic of selected) {
    try {
      const outcome = await runTopic(topic, deps, {
        push: !options.dryRun,
        useCheckpoint: true,
        writeCheckpoint: !options.dryRun,
        now,
      });
      outcomes.push(outcome);
      errors.push(...outcome.errors.map((error) => `${topic.slug}: ${error}`));
    } catch (error) {
      const message = (error as Error).message;
      errors.push(`${topic.slug}: ${message}`);
      outcomes.push(failureOutcome(topic, message));
      deps.logger.error(`topic ${topic.slug} failed`, message);
    }
  }

  const groups: DigestGroup[] = outcomes
    .filter((outcome) => outcome.delivered.length > 0)
    .map((outcome) => ({
      topic: outcome.topic.slug,
      items: outcome.delivered,
      total: outcome.delivered.length,
    }));

  if (!options.dryRun && options.email !== false && groups.length > 0) {
    const digest = buildDigest(groups, { language: "en" });
    if (deps.email && deps.email.isConfigured()) {
      try {
        await deps.email.send(digest);
        emailSent = true;
      } catch (error) {
        const message = (error as Error).message;
        errors.push(`email: ${message}`);
        deps.db.enqueueEmail(runId, JSON.stringify(digest), message);
      }
    } else {
      deps.logger.warn("email is not configured; skipping digest (Notion-only mode)");
    }
  }

  const stats = aggregateStats(outcomes);
  stats.emailSent = emailSent;
  const status = errors.length === 0 ? "ok" : outcomes.some((o) => o.delivered.length > 0) ? "partial" : "failed";
  deps.db.finishRun(runId, status, stats, errors.length > 0 ? errors.join("\n") : null);

  return { runId, topics: outcomes, stats, emailSent, errors };
}

function selectTopics(
  config: AppConfig,
  deps: PipelineDeps,
  options: RunConfiguredOptions,
  now: Date,
): TopicConfig[] {
  if (options.forceTopic) {
    const topic = config.topics.find((candidate) => candidate.slug === options.forceTopic);
    if (!topic) throw new Error(`Unknown topic: ${options.forceTopic}`);
    return [topic];
  }
  if (options.all) return config.topics;
  return config.topics.filter((topic) =>
    isDue(deps.db.getCheckpoint(topic.slug), topic.everyDays, topic.at, now),
  );
}

function failureOutcome(topic: TopicConfig, message: string): TopicRunOutcome {
  const stats = emptyStats();
  return {
    topic,
    window: null,
    stats,
    candidates: [],
    delivered: [],
    errors: [message],
    checkpointAdvanced: false,
  };
}

export function aggregateStats(outcomes: TopicRunOutcome[]): RunStats {
  const total = emptyStats();
  for (const outcome of outcomes) {
    total.fetched += outcome.stats.fetched;
    total.prefiltered += outcome.stats.prefiltered;
    total.scored += outcome.stats.scored;
    total.belowFloor += outcome.stats.belowFloor;
    total.scoringFailed += outcome.stats.scoringFailed;
    total.delivered += outcome.stats.delivered;
    total.retagged += outcome.stats.retagged;
    total.duplicateSkipped += outcome.stats.duplicateSkipped;
    total.notionFailed += outcome.stats.notionFailed;
  }
  return total;
}

async function flushPendingEmails(deps: PipelineDeps): Promise<void> {
  if (!deps.email || !deps.email.isConfigured()) return;
  for (const pending of deps.db.pendingEmails()) {
    try {
      const payload = JSON.parse(pending.payload) as DigestPayload;
      await deps.email.send(payload);
      deps.db.markEmailSent(pending.id);
      deps.logger.info(`flushed queued email ${pending.id}`);
    } catch (error) {
      deps.db.bumpEmailFailure(pending.id, (error as Error).message);
      deps.logger.warn(`queued email ${pending.id} still failing`, (error as Error).message);
    }
  }
}

export interface AdhocOptions {
  query?: string;
  topic?: TopicConfig;
  since?: Date | null;
  backfill?: boolean;
  push: boolean;
  email: boolean;
  floor?: number | null;
  description?: string | null;
  language?: string | null;
}

export interface AdhocSummary {
  topic: TopicConfig;
  outcome: TopicRunOutcome;
  emailSent: boolean;
  errors: string[];
}

export async function runAdhoc(
  deps: PipelineDeps,
  options: AdhocOptions,
): Promise<AdhocSummary> {
  const now = deps.now?.() ?? new Date();
  if (!options.topic && !options.query) {
    throw new Error("Provide a query or a --topic");
  }
  const topic = options.topic
    ? { ...options.topic, relevanceFloor: options.floor ?? options.topic.relevanceFloor }
    : pseudoTopic(options);

  const checkpointScope = options.topic ? topic.slug : null;
  const useCheckpoint = Boolean(options.topic) && !options.backfill;
  const writeCheckpoint = Boolean(options.push && checkpointScope);
  const since =
    options.since ??
    (options.backfill ? new Date(now.getTime() - MAX_WINDOW_DAYS * 86_400_000) : null);

  const outcome = await runTopic(topic, deps, {
    push: options.push,
    since,
    useCheckpoint,
    writeCheckpoint,
    now,
  });

  let emailSent = false;
  const errors = [...outcome.errors];
  if (options.push && options.email && outcome.delivered.length > 0) {
    const digest = buildDigest(
      [{ topic: topic.slug, items: outcome.delivered, total: outcome.delivered.length }],
      { language: options.language ?? topic.language },
    );
    try {
      if (deps.email && deps.email.isConfigured()) {
        await deps.email.send(digest);
        emailSent = true;
      } else {
        errors.push("email: not configured");
      }
    } catch (error) {
      const message = (error as Error).message;
      errors.push(`email: ${message}`);
      deps.db.enqueueEmail(null, JSON.stringify(digest), message);
    }
  }

  return { topic, outcome, emailSent, errors };
}

function pseudoTopic(options: AdhocOptions): TopicConfig {
  const query = (options.query ?? "").trim();
  const slug = "adhoc-" + hashIdentity(query).slice(7, 19);
  return {
    slug,
    description: options.description?.trim() || query,
    queries: [query],
    sources: ["arxiv", "semantic-scholar"],
    feeds: [],
    everyDays: 3,
    at: "07:00",
    lookbackDays: 7,
    relevanceFloor: options.floor ?? 50,
    cap: 25,
    language: options.language ?? "en",
  };
}

export function summarizeCandidates(items: ScoredItem[]): Array<{
  score: number;
  title: string;
  url: string;
  source: string;
  published: string | null;
  summary: string;
}> {
  return items.map((item) => ({
    score: item.score,
    title: item.title,
    url: item.url,
    source: item.source,
    published: item.published,
    summary: item.summary,
  }));
}

export function toScoreInput(item: SourceItem): ScoreInput {
  return {
    identity: item.identity,
    title: item.title,
    abstract: item.abstract,
    titleOnly: item.abstract.trim() === "",
  };
}
