#!/usr/bin/env node
import { resolve } from "node:path";
import type { AppConfig, EnvConfig, ScoredItem, TopicConfig } from "./types.ts";
import { ConfigError, loadConfig, loadDotEnv, loadEnvConfig } from "./config.ts";
import { StateDb } from "./db.ts";
import { NotionClient } from "./delivery/notion.ts";
import { EmailSender } from "./delivery/email.ts";
import { OpencodeScoringProvider } from "./scoring/provider.ts";
import { fetchTopicItems } from "./sources/index.ts";
import {
  runAdhoc,
  runConfigured,
  type DigestPayload,
  type PipelineDeps,
  type RunSummary,
  type TopicRunOutcome,
} from "./pipeline.ts";
import { createLogger } from "./util/logger.ts";
import { formatDate, parseSince } from "./util/dates.ts";
import { runDoctor } from "./doctor.ts";

const COMMANDS = new Set(["run", "doctor", "forget", "help"]);

const BOOLEAN_FLAGS = new Set([
  "push",
  "email",
  "no-email",
  "json",
  "all",
  "dry-run",
  "backfill",
  "scheduled",
  "verbose",
  "help",
]);

const VALUE_FLAGS = new Set(["topic", "since", "floor", "description", "language", "limit"]);

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string | true>;
}

interface Context {
  env: EnvConfig;
  config: AppConfig | null;
  configError: string | null;
  db: StateDb;
  notion: NotionClient | null;
  email: EmailSender;
  deps: PipelineDeps;
  logger: ReturnType<typeof createLogger>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const command = COMMANDS.has(argv[0] ?? "") ? argv[0] : "search";
  const rest = command === "search" ? argv : argv.slice(1);
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === "--") {
      positionals.push(...rest.slice(index + 1));
      break;
    }
    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) {
        flags.set(body.slice(0, eq), body.slice(eq + 1));
        continue;
      }
      if (VALUE_FLAGS.has(body)) {
        const value = rest[index + 1];
        if (value === undefined || value.startsWith("--")) {
          throw new Error(`Flag --${body} needs a value`);
        }
        flags.set(body, value);
        index += 1;
        continue;
      }
      flags.set(body, true);
      continue;
    }
    if (token.startsWith("-") && token.length > 1) {
      throw new Error(`Unknown short flag ${token}; use --long flags`);
    }
    positionals.push(token);
  }

  return { command, positionals, flags };
}

function flagValue(parsed: ParsedArgs, name: string): string | null {
  const value = parsed.flags.get(name);
  return typeof value === "string" ? value : null;
}

function flagBool(parsed: ParsedArgs, name: string): boolean {
  return parsed.flags.get(name) === true;
}

function buildContext(verbose: boolean): Context {
  loadDotEnv();
  const env = loadEnvConfig();
  const configPath = resolve(process.cwd(), process.env.RESEARCH_SCOUT_CONFIG ?? "config/topics.yaml");
  let config: AppConfig | null = null;
  let configError: string | null = null;
  try {
    config = loadConfig(configPath, { projectRoot: process.cwd() });
  } catch (error) {
    configError = (error as Error).message;
  }
  const db = new StateDb(env.dbPath);
  const provider = new OpencodeScoringProvider({
    bin: env.opencodeBin,
    model: config?.scoringModel ?? env.scoringModel,
    cwd: process.cwd(),
  });
  const notion =
    env.notionToken && env.notionDatabaseId
      ? new NotionClient({ token: env.notionToken, databaseId: env.notionDatabaseId })
      : null;
  const email = new EmailSender({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    user: env.smtpUser,
    pass: env.smtpPass,
    from: env.emailFrom,
    to: env.emailTo,
  });
  const logger = createLogger(verbose);
  const deps: PipelineDeps = {
    db,
    provider,
    notion,
    email,
    logger,
    fetchItems: (plan) =>
      fetchTopicItems({ ...plan, semanticScholarApiKey: env.semanticScholarApiKey }),
  };
  return { env, config, configError, db, notion, email, deps, logger };
}

function requireConfig(context: Context): AppConfig {
  if (!context.config) throw new Error(context.configError ?? "Config not loaded");
  return context.config;
}

function findTopic(config: AppConfig, slug: string): TopicConfig {
  const topic = config.topics.find((candidate) => candidate.slug === slug);
  if (!topic) {
    throw new Error(`Unknown topic "${slug}". Known: ${config.topics.map((t) => t.slug).join(", ")}`);
  }
  return topic;
}

function printItem(item: ScoredItem): void {
  console.log(`[${String(item.score).padStart(3)}] ${formatDate(item.published) || "     "} ${item.source}  ${item.title}`);
  console.log(`      ${item.url}`);
  if (item.summary) console.log(`      ${item.summary}`);
}

function printOutcome(outcome: TopicRunOutcome, showCandidates: boolean, limit = Infinity): void {
  const s = outcome.stats;
  const window = outcome.window
    ? `${outcome.window.start.toISOString().slice(0, 10)} → ${outcome.window.end.toISOString().slice(0, 10)}${outcome.window.clamped ? " (clamped)" : ""}`
    : "n/a";
  console.log(
    `\n${outcome.topic.slug}  window ${window}\n` +
      `  fetched ${s.fetched} · prefiltered ${s.prefiltered} · below floor ${s.belowFloor} · ` +
      `scoring failed ${s.scoringFailed} · delivered ${s.delivered} · retagged ${s.retagged} · ` +
      `skipped ${s.duplicateSkipped} · notion failed ${s.notionFailed}` +
      (outcome.checkpointAdvanced ? " · checkpoint advanced" : ""),
  );
  for (const error of outcome.errors) console.log(`  ! ${error}`);
  if (showCandidates) {
    if (outcome.delivered.length > 0) {
      console.log("  delivered:");
      for (const item of outcome.delivered.slice(0, limit)) printItem(item);
    }
    if (outcome.delivered.length === 0 && outcome.candidates.length > 0) {
      for (const item of outcome.candidates.slice(0, limit)) printItem(item);
    }
    const total = outcome.delivered.length > 0 ? outcome.delivered.length : outcome.candidates.length;
    if (Number.isFinite(limit) && total > limit) {
      console.log(`  … ${total - limit} more (raise --limit to see them)`);
    }
  }
}

function printRunSummary(summary: RunSummary): void {
  console.log(
    `\nrun #${summary.runId}: ${summary.topics.length} topic(s), ${summary.stats.delivered} delivered, ` +
      `${summary.stats.scoringFailed} scoring failure(s), email ${summary.emailSent ? "sent" : "not sent"}`,
  );
  for (const error of summary.errors) console.log(`  ! ${error}`);
}

async function commandRun(parsed: ParsedArgs, context: Context): Promise<number> {
  const config = requireConfig(context);
  const forceTopic = flagValue(parsed, "topic");
  if (forceTopic) findTopic(config, forceTopic);
  const dryRun = flagBool(parsed, "dry-run");
  const summary = await runConfigured(config, context.deps, {
    forceTopic,
    all: flagBool(parsed, "all"),
    dryRun,
    email: !flagBool(parsed, "no-email"),
  });
  for (const outcome of summary.topics) printOutcome(outcome, dryRun);
  printRunSummary(summary);
  return summary.errors.length > 0 ? 1 : 0;
}

async function commandSearch(parsed: ParsedArgs, context: Context): Promise<number> {
  const topicSlug = flagValue(parsed, "topic");
  const query = parsed.positionals.join(" ").trim();
  const json = flagBool(parsed, "json");
  const push = flagBool(parsed, "push");
  const email = flagBool(parsed, "email");
  const sinceRaw = flagValue(parsed, "since");
  const floorRaw = flagValue(parsed, "floor");
  const limitRaw = flagValue(parsed, "limit");

  if (topicSlug && query) {
    throw new Error("Use either a free-text query or --topic, not both");
  }
  let topic: TopicConfig | undefined;
  if (topicSlug) {
    const config = requireConfig(context);
    topic = findTopic(config, topicSlug);
  } else if (!query) {
    throw new Error('Provide a query, e.g. research-scout "diffusion models" --since 14d, or --topic <slug>');
  }

  const floor = floorRaw === null ? null : Number(floorRaw);
  if (floor !== null && (!Number.isFinite(floor) || floor < 0 || floor > 100)) {
    throw new Error("--floor must be a number between 0 and 100");
  }
  const limit = limitRaw === null ? 25 : Number(limitRaw);
  if (!Number.isFinite(limit) || limit <= 0) throw new Error("--limit must be a positive number");

  const result = await runAdhoc(context.deps, {
    query: topic ? undefined : query,
    topic,
    since: sinceRaw ? parseSince(sinceRaw) : null,
    backfill: flagBool(parsed, "backfill"),
    push,
    email,
    floor,
    description: flagValue(parsed, "description"),
    language: flagValue(parsed, "language"),
  });

  if (json) {
    console.log(
      JSON.stringify(
        {
          mode: push ? "push" : "ephemeral",
          topic: result.topic.slug,
          window: result.outcome.window,
          stats: result.outcome.stats,
          candidates: result.outcome.candidates,
          delivered: result.outcome.delivered,
          emailSent: result.emailSent,
          errors: result.errors,
        },
        null,
        2,
      ),
    );
  } else {
    printOutcome(result.outcome, true, limit);
    const shown = result.outcome.delivered.length > 0 ? result.outcome.delivered : result.outcome.candidates;
    if (!push) {
      console.log(`\n${shown.length} candidate(s) — not saved. Pass --push to deliver to Notion.`);
    } else {
      console.log(
        `\n${result.outcome.delivered.length} delivered to Notion; email ${result.emailSent ? "sent" : "not sent"}.`,
      );
    }
  }
  return result.errors.length > 0 ? 1 : 0;
}

function commandForget(parsed: ParsedArgs, context: Context): number {
  const topic = flagValue(parsed, "topic");
  const all = flagBool(parsed, "all");
  if (!topic && !all) throw new Error("Use --topic <slug> or --all");
  if (topic) {
    if (context.config) findTopic(context.config, topic);
    const result = context.db.forget(topic);
    console.log(`forgot ${topic}: ${result.rejections} rejection(s), ${result.checkpoints} checkpoint(s)`);
    return 0;
  }
  const result = context.db.forget();
  console.log(`forgot all scopes: ${result.rejections} rejection(s), ${result.checkpoints} checkpoint(s)`);
  console.log("delivered-item ledger was left intact");
  return 0;
}

async function commandDoctor(context: Context): Promise<number> {
  const checks = await runDoctor({
    config: context.config,
    configError: context.configError,
    env: context.env,
    db: context.db,
    notion: context.notion,
    email: context.email,
    projectRoot: process.cwd(),
  });
  let failures = 0;
  for (const check of checks) {
    const label = check.ok ? "PASS" : check.optional ? "SKIP" : "FAIL";
    if (!check.ok && !check.optional) failures += 1;
    console.log(`${label}  ${check.name.padEnd(18)} ${check.detail}`);
  }
  console.log(`\n${failures === 0 ? "All checks passed." : `${failures} check(s) failed.`}`);
  return failures === 0 ? 0 : 1;
}

function printHelp(): void {
  console.log(`research-scout — papers and articles on configured topics

Usage:
  research-scout "keywords" [--since 14d] [--push] [--email] [--floor 50]
  research-scout --topic <slug> [--since 14d] [--push] [--email] [--backfill]
  research-scout run [--scheduled] [--all] [--topic <slug>] [--dry-run] [--no-email]
  research-scout doctor
  research-scout forget --topic <slug> | --all

Search flags:
  --since <14d|2w|ISO>   Window start (read-only with respect to checkpoints)
  --topic <slug>         Use a configured topic instead of free text
  --description <text>   Rubric target for a free-text query
  --floor <0-100>        Relevance floor (default 50 for free text)
  --push                 Deliver to Notion and record delivery state
  --email                Send a digest when used with --push
  --backfill             Ignore the checkpoint and reopen the last 30 days
  --language <en|pt-BR>  Summary/email language for free-text searches
  --limit <n>            Maximum items to print (default 25)
  --json                 Machine-readable output

Run flags:
  --all                  Ignore cadence and run every topic
  --topic <slug>         Force one topic
  --dry-run              Fetch and score without writing or delivering
  --no-email             Do not send the digest email

Environment:
  .env holds NOTION_TOKEN, NOTION_DATABASE_ID, SMTP_*, EMAIL_*, and optional keys.
  Run \`research-scout doctor\` to validate everything.`);
}

async function main(): Promise<void> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    printHelp();
    process.exitCode = 2;
    return;
  }

  if (flagBool(parsed, "help") || parsed.command === "help") {
    printHelp();
    return;
  }

  const context = buildContext(flagBool(parsed, "verbose"));
  let code = 0;
  try {
    switch (parsed.command) {
      case "run":
        code = await commandRun(parsed, context);
        break;
      case "search":
        code = await commandSearch(parsed, context);
        break;
      case "forget":
        code = commandForget(parsed, context);
        break;
      case "doctor":
        code = await commandDoctor(context);
        break;
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`config: ${error.message}`);
      code = 2;
    } else {
      console.error((error as Error).message);
      code = 1;
    }
  } finally {
    context.db.close();
  }
  process.exitCode = code;
}

await main();
