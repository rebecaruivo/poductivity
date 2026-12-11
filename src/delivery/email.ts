import nodemailer from "nodemailer";
import type { ScoredItem } from "../types.ts";
import { formatDate } from "../util/dates.ts";

export interface DigestGroup {
  topic: string;
  items: ScoredItem[];
  total: number;
}

export interface DigestOptions {
  language?: string;
  maxPerTopic?: number;
}

const LABELS: Record<string, Record<string, string>> = {
  en: {
    subject: "Research Scout — new items",
    newItems: "new items",
    more: "more in Notion",
    score: "relevance",
    noAbstract: "No abstract available.",
  },
  "pt-BR": {
    subject: "Research Scout — novos itens",
    newItems: "novos itens",
    more: "mais no Notion",
    score: "relevância",
    noAbstract: "Sem resumo disponível.",
  },
};

export function labelsFor(language: string): Record<string, string> {
  return LABELS[language] ?? LABELS.en;
}

export function buildDigest(
  groups: DigestGroup[],
  options: DigestOptions = {},
): { subject: string; html: string; text: string } {
  const maxPerTopic = options.maxPerTopic ?? 10;
  const language = options.language ?? "en";
  const labels = labelsFor(language);
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  const dateLabel = new Date().toISOString().slice(0, 10);
  const subject = `${labels.subject} (${total}) — ${dateLabel}`;

  const htmlParts: string[] = [];
  const textParts: string[] = [];

  for (const group of groups) {
    if (group.items.length === 0) continue;
    const shown = group.items.slice(0, maxPerTopic);
    htmlParts.push(`<h2 style="font-family:sans-serif">${escapeHtml(group.topic)}</h2>`);
    textParts.push(`## ${group.topic}`);

    for (const item of shown) {
      const meta = [item.source, formatDate(item.published), `${labels.score} ${item.score}`]
        .filter(Boolean)
        .join(" · ");
      htmlParts.push(
        `<div style="margin:0 0 18px 0;font-family:sans-serif">` +
          `<a href="${escapeAttribute(item.url)}" style="font-size:16px;font-weight:600">${escapeHtml(item.title)}</a>` +
          `<div style="color:#666;font-size:12px">${escapeHtml(meta)}</div>` +
          `<p style="margin:6px 0">${escapeHtml(item.summary)}</p>` +
          `<a href="${escapeAttribute(item.url)}">${escapeHtml(item.url)}</a>` +
          `</div>`,
      );
      textParts.push(
        `- ${item.title}\n  ${meta}\n  ${item.summary}\n  ${item.url}`,
      );
    }

    const remaining = group.total - shown.length;
    if (remaining > 0) {
      htmlParts.push(
        `<p style="font-family:sans-serif;color:#666">+ ${remaining} ${labels.more}</p>`,
      );
      textParts.push(`+ ${remaining} ${labels.more}`);
    }
    textParts.push("");
  }

  const html = `<!doctype html><html><body style="max-width:720px;margin:0 auto;padding:16px">
${htmlParts.join("\n")}
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0">
<p style="font-family:sans-serif;color:#999;font-size:12px">Research Scout · ${dateLabel}</p>
</body></html>`;

  return { subject, html, text: textParts.join("\n") };
}

export interface EmailConfig {
  host: string | null;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string | null;
  to: string[];
}

export class EmailSender {
  private config: EmailConfig;

  constructor(config: EmailConfig) {
    this.config = config;
  }

  isConfigured(): boolean {
    return Boolean(this.config.host && this.config.from && this.config.to.length > 0);
  }

  missing(): string[] {
    const missing: string[] = [];
    if (!this.config.host) missing.push("SMTP_HOST");
    if (!this.config.from) missing.push("EMAIL_FROM");
    if (this.config.to.length === 0) missing.push("EMAIL_TO");
    return missing;
  }

  private transporter() {
    return nodemailer.createTransport({
      host: this.config.host ?? undefined,
      port: this.config.port,
      secure: this.config.secure,
      auth:
        this.config.user && this.config.pass
          ? { user: this.config.user, pass: this.config.pass }
          : undefined,
    });
  }

  async verify(): Promise<void> {
    if (!this.isConfigured()) {
      throw new Error(`Email not configured; missing ${this.missing().join(", ")}`);
    }
    await this.transporter().verify();
  }

  async send(digest: { subject: string; html: string; text: string }): Promise<void> {
    if (!this.isConfigured()) {
      throw new Error(`Email not configured; missing ${this.missing().join(", ")}`);
    }
    await this.transporter().sendMail({
      from: this.config.from ?? undefined,
      to: this.config.to.join(", "),
      subject: digest.subject,
      text: digest.text,
      html: digest.html,
    });
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value: string): string {
  return escapeHtml(value);
}
