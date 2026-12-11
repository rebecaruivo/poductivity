import { spawn } from "node:child_process";
import type { ScoreInput, ScoreResult } from "../types.ts";
import { extractJsonArray } from "../util/json.ts";
import { truncate } from "../util/logger.ts";

export interface ScoreRequest {
  description: string;
  language: string;
  items: ScoreInput[];
}

export interface ScoringProvider {
  score(request: ScoreRequest): Promise<ScoreResult[]>;
}

export interface OpencodeProviderOptions {
  bin?: string;
  model?: string | null;
  cwd?: string;
  timeoutMs?: number;
}

export class OpencodeScoringProvider implements ScoringProvider {
  private bin: string;
  private model: string | null;
  private cwd: string;
  private timeoutMs: number;

  constructor(options: OpencodeProviderOptions = {}) {
    this.bin = options.bin ?? "opencode";
    this.model = options.model ?? null;
    this.cwd = options.cwd ?? process.cwd();
    this.timeoutMs = options.timeoutMs ?? 180_000;
  }

  async score(request: ScoreRequest): Promise<ScoreResult[]> {
    const prompt = buildPrompt(request);
    const stdout = await this.run(prompt);
    return parseScores(stdout);
  }

  private run(prompt: string): Promise<string> {
    const args = ["run", "--agent", "research-scout-scorer"];
    if (this.model) args.push("--model", this.model);
    args.push(prompt);

    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, args, {
        cwd: this.cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Scoring provider timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`Failed to launch ${this.bin}: ${error.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(`Scoring agent exited ${code}: ${truncate(stderr.trim(), 500)}`));
          return;
        }
        resolve(stdout);
      });
    });
  }
}

export function buildPrompt(request: ScoreRequest): string {
  const items = request.items.map((item) => ({
    identity: item.identity,
    title: truncate(item.title, 300),
    abstract: item.titleOnly ? "" : truncate(item.abstract, 1800),
    titleOnly: item.titleOnly,
  }));

  return [
    "You are a strict research relevance scorer.",
    "",
    `Topic description: ${request.description}`,
    "",
    "Score each item 0-100 for topical relevance using these anchored bands:",
    "- 90-100: core work that directly advances the topic's direction.",
    "- 65-89: clearly relevant; a specialist would want to read it.",
    "- 40-64: adjacent; useful context but not central.",
    "- 0-39: off-topic or too generic.",
    "",
    "Rules:",
    "- Score only topical relevance. Do not add freshness, venue, or novelty modifiers.",
    "- If an item is title-only, score from the title and say so in the summary.",
    `- Write each summary as one or two factual sentences in ${request.language}, at most 400 characters, no hype, no invented facts.`,
    "- Return exactly one result per input item, preserving every identity string verbatim.",
    "- Output ONLY a JSON array. No prose, no markdown fences.",
    "",
    'Schema: [{"identity": "string", "score": 0, "summary": "string"}]',
    "",
    "Items:",
    JSON.stringify(items),
  ].join("\n");
}

export function parseScores(text: string): ScoreResult[] {
  const raw = extractJsonArray(text);
  const results: ScoreResult[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const identity = record.identity;
    const score = record.score;
    const summary = record.summary;
    if (typeof identity !== "string" || identity.trim() === "") continue;
    if (typeof score !== "number" || !Number.isFinite(score)) continue;
    if (typeof summary !== "string" || summary.trim() === "") continue;
    results.push({
      identity,
      score: Math.max(0, Math.min(100, Math.round(score))),
      summary: summary.trim(),
    });
  }
  return results;
}
