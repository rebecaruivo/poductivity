import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { AppConfig, EnvConfig } from "./types.ts";
import type { StateDb } from "./db.ts";
import { fetchJson, fetchText } from "./sources/http.ts";
import type { NotionClient } from "./delivery/notion.ts";
import type { EmailSender } from "./delivery/email.ts";

export interface DoctorContext {
  config: AppConfig | null;
  configError: string | null;
  env: EnvConfig;
  db: StateDb;
  notion: NotionClient | null;
  email: EmailSender;
  projectRoot: string;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
  optional?: boolean;
}

const REQUIRED_PROPERTIES: Record<string, string> = {
  Name: "title",
  URL: "url",
  Summary: "rich_text",
  Relevance: "number",
  Topics: "multi_select",
  Source: "select",
  Published: "date",
  Status: "select",
};

export async function runDoctor(context: DoctorContext): Promise<CheckResult[]> {
  const checks: CheckResult[] = [];

  checks.push({
    name: "node",
    ok: Number(process.versions.node.split(".")[0]) >= 24,
    detail: `Node ${process.versions.node}`,
  });

  checks.push({
    name: "config",
    ok: context.config !== null,
    detail: context.config
      ? `${context.config.topics.length} topic(s): ${context.config.topics.map((t) => t.slug).join(", ")}`
      : (context.configError ?? "not loaded"),
  });

  checks.push({
    name: ".env",
    ok: existsSync(resolve(context.projectRoot, ".env")),
    detail: existsSync(resolve(context.projectRoot, ".env"))
      ? "present"
      : "missing (copy .env.example to .env)",
  });

  try {
    const counts = context.db.counts();
    checks.push({
      name: "state.db",
      ok: true,
      detail: `${counts.delivered} delivered, ${counts.rejected} rejected, ${counts.pendingItems} pending, ${counts.pendingEmails} queued emails`,
    });
  } catch (error) {
    checks.push({ name: "state.db", ok: false, detail: (error as Error).message });
  }

  checks.push(checkOpencode(context.env.opencodeBin));

  checks.push({
    name: "notion.env",
    ok: Boolean(context.env.notionToken && context.env.notionDatabaseId),
    detail: context.env.notionToken
      ? context.env.notionDatabaseId
        ? "token and database id set"
        : "NOTION_DATABASE_ID missing"
      : "NOTION_TOKEN missing",
  });

  if (context.notion) {
    checks.push(await checkNotion(context.notion));
  } else {
    checks.push({
      name: "notion.api",
      ok: false,
      detail: "skipped: missing credentials",
    });
  }

  checks.push(await checkEmail(context.email));

  checks.push(await checkSource("arxiv", "https://export.arxiv.org/api/query?search_query=all:test&start=0&max_results=1"));
  checks.push(
    await checkSource(
      "semantic-scholar",
      "https://api.semanticscholar.org/graph/v1/paper/search?query=test&limit=1&fields=title",
      true,
    ),
  );

  const feeds = context.config?.topics.flatMap((topic) => topic.feeds) ?? [];
  if (feeds.length > 0) {
    try {
      await fetchText(feeds[0], { timeoutMs: 15_000 });
      checks.push({ name: "rss", ok: true, detail: feeds[0] });
    } catch (error) {
      checks.push({ name: "rss", ok: false, detail: `${feeds[0]}: ${(error as Error).message}` });
    }
  } else {
    checks.push({ name: "rss", ok: true, detail: "no feeds configured", optional: true });
  }

  return checks;
}

function checkOpencode(bin: string): CheckResult {
  try {
    const version = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 15_000 }).trim();
    return { name: "opencode", ok: true, detail: `${bin} ${version}` };
  } catch (error) {
    return { name: "opencode", ok: false, detail: `cannot run ${bin}: ${(error as Error).message}` };
  }
}

async function checkNotion(notion: NotionClient): Promise<CheckResult> {
  try {
    const database = await notion.retrieveDatabase();
    const properties = database.properties ?? {};
    const missing: string[] = [];
    const wrong: string[] = [];
    for (const [name, expected] of Object.entries(REQUIRED_PROPERTIES)) {
      const property = properties[name];
      if (!property) missing.push(name);
      else if (property.type !== expected) wrong.push(`${name} is ${property.type}, expected ${expected}`);
    }
    const ok = missing.length === 0 && wrong.length === 0;
    return {
      name: "notion.api",
      ok,
      detail: ok
        ? `database schema valid (${Object.keys(properties).length} properties)`
        : [missing.length ? `missing: ${missing.join(", ")}` : "", ...wrong]
            .filter(Boolean)
            .join("; "),
    };
  } catch (error) {
    return { name: "notion.api", ok: false, detail: (error as Error).message };
  }
}

async function checkEmail(email: EmailSender): Promise<CheckResult> {
  if (!email.isConfigured()) {
    const missing = email.missing();
    const notionOnly = missing.length >= 3;
    return {
      name: "smtp",
      ok: notionOnly,
      optional: notionOnly,
      detail: notionOnly
        ? "not configured (fine for Notion-only mode)"
        : `missing ${missing.join(", ")}`,
    };
  }
  try {
    await email.verify();
    return { name: "smtp", ok: true, detail: "connection verified" };
  } catch (error) {
    return { name: "smtp", ok: false, detail: (error as Error).message };
  }
}

async function checkSource(name: string, url: string, json = false): Promise<CheckResult> {
  try {
    if (json) await fetchJson<unknown>(url, { timeoutMs: 20_000, retries: 0 });
    else await fetchText(url, { timeoutMs: 20_000, retries: 0 });
    return { name, ok: true, detail: "reachable" };
  } catch (error) {
    return { name, ok: false, detail: (error as Error).message };
  }
}
