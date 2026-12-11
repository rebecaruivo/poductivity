import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import type { AppConfig, EnvConfig, SourceName, TopicConfig } from "./types.ts";

export class ConfigError extends Error {}

const VALID_SOURCES: SourceName[] = ["arxiv", "semantic-scholar", "rss"];

const DEFAULTS = {
  everyDays: 3,
  at: "07:00",
  lookbackDays: 7,
  relevanceFloor: 65,
  cap: 25,
  language: "en",
};

export function loadDotEnv(path = resolve(process.cwd(), ".env")): void {
  if (!existsSync(path)) return;
  const content = readFileSync(path, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice(7) : line;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | null {
  const value = env[key];
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function loadEnvConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): EnvConfig {
  const dbPathRaw = envValue(env, "RESEARCH_SCOUT_DB") ?? "state/seen.db";
  const portRaw = envValue(env, "SMTP_PORT");
  const port = portRaw ? Number(portRaw) : 587;
  if (!Number.isFinite(port) || port <= 0) {
    throw new ConfigError(`SMTP_PORT must be a number, got: ${portRaw}`);
  }
  const emailTo = (envValue(env, "EMAIL_TO") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    notionToken: envValue(env, "NOTION_TOKEN"),
    notionDatabaseId: envValue(env, "NOTION_DATABASE_ID"),
    smtpHost: envValue(env, "SMTP_HOST"),
    smtpPort: port,
    smtpSecure: (envValue(env, "SMTP_SECURE") ?? "false") === "true",
    smtpUser: envValue(env, "SMTP_USER"),
    smtpPass: envValue(env, "SMTP_PASS"),
    emailFrom: envValue(env, "EMAIL_FROM"),
    emailTo,
    semanticScholarApiKey: envValue(env, "SEMANTIC_SCHOLAR_API_KEY"),
    dbPath: isAbsolute(dbPathRaw) ? dbPathRaw : resolve(cwd, dbPathRaw),
    opencodeBin: envValue(env, "RESEARCH_SCOUT_OPENCODE_BIN") ?? "opencode",
    scoringModel: envValue(env, "RESEARCH_SCOUT_SCORING_MODEL"),
  };
}

export function loadConfig(
  path = resolve(process.cwd(), "config/topics.yaml"),
  options: { projectRoot?: string } = {},
): AppConfig {
  if (!existsSync(path)) {
    throw new ConfigError(
      `Config not found at ${path}. Copy config/topics.example.yaml to config/topics.yaml first.`,
    );
  }
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ConfigError(`Invalid YAML in ${path}: ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== "object") {
    throw new ConfigError("Config must be a YAML object with a `topics` list");
  }
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.topics)) {
    throw new ConfigError("Config must contain a `topics` list");
  }
  const seen = new Set<string>();
  const topics = record.topics.map((entry, index) => parseTopic(entry, index, seen));
  if (topics.length === 0) throw new ConfigError("Config contains no topics");
  const scoring = record.scoring as Record<string, unknown> | undefined;
  const scoringModel =
    scoring && typeof scoring.model === "string" && scoring.model.trim()
      ? scoring.model.trim()
      : null;
  return {
    topics,
    scoringModel,
    projectRoot: options.projectRoot ?? process.cwd(),
  };
}

function parseTopic(entry: unknown, index: number, seen: Set<string>): TopicConfig {
  const where = `topics[${index}]`;
  if (!entry || typeof entry !== "object") {
    throw new ConfigError(`${where} must be an object`);
  }
  const t = entry as Record<string, unknown>;
  const slug = requireString(t.slug, `${where}.slug`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    throw new ConfigError(`${where}.slug must be lowercase letters, numbers, and dashes`);
  }
  if (seen.has(slug)) throw new ConfigError(`Duplicate topic slug: ${slug}`);
  seen.add(slug);

  const description = requireString(t.description, `${where}.description`);
  const queries = optionalStringArray(t.queries, `${where}.queries`);
  const feeds = optionalStringArray(t.feeds, `${where}.feeds`);
  if (queries.length === 0 && feeds.length === 0) {
    throw new ConfigError(`${where} needs at least one of queries or feeds`);
  }

  let sources = optionalStringArray(t.sources, `${where}.sources`) as SourceName[];
  if (sources.length === 0) {
    sources = feeds.length > 0 ? ["rss"] : ["arxiv", "semantic-scholar"];
  }
  for (const source of sources) {
    if (!VALID_SOURCES.includes(source)) {
      throw new ConfigError(
        `${where}.sources contains "${source}"; valid: ${VALID_SOURCES.join(", ")}`,
      );
    }
  }
  if (sources.includes("rss") && feeds.length === 0) {
    throw new ConfigError(`${where} lists the rss source but has no feeds`);
  }

  const at = optionalString(t.at, `${where}.at`) ?? DEFAULTS.at;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
    throw new ConfigError(`${where}.at must be HH:MM (24h), got: ${at}`);
  }

  return {
    slug,
    description,
    queries,
    sources,
    feeds,
    everyDays: optionalNumber(t.every_days, `${where}.every_days`) ?? DEFAULTS.everyDays,
    at,
    lookbackDays: optionalNumber(t.lookback_days, `${where}.lookback_days`) ?? DEFAULTS.lookbackDays,
    relevanceFloor:
      optionalNumber(t.relevance_floor, `${where}.relevance_floor`) ?? DEFAULTS.relevanceFloor,
    cap: optionalNumber(t.cap, `${where}.cap`) ?? DEFAULTS.cap,
    language: optionalString(t.language, `${where}.language`) ?? DEFAULTS.language,
  };
}

function requireString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`${where} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown, where: string): string | null {
  if (value === undefined || value === null) return null;
  return requireString(value, where);
}

function optionalStringArray(value: unknown, where: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !v.trim())) {
    throw new ConfigError(`${where} must be a list of non-empty strings`);
  }
  return value.map((v) => (v as string).trim());
}

function optionalNumber(value: unknown, where: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ConfigError(`${where} must be a number`);
  }
  if (value <= 0) throw new ConfigError(`${where} must be greater than zero`);
  return value;
}
