export type SourceName = "arxiv" | "semantic-scholar" | "rss";

export interface SourceItem {
  identity: string;
  title: string;
  abstract: string;
  url: string;
  source: SourceName;
  published: string | null;
  authors: string[];
  venue: string | null;
}

export interface ScoredItem extends SourceItem {
  score: number;
  summary: string;
  topics: string[];
}

export interface TopicConfig {
  slug: string;
  description: string;
  queries: string[];
  sources: SourceName[];
  feeds: string[];
  everyDays: number;
  at: string;
  lookbackDays: number;
  relevanceFloor: number;
  cap: number;
  language: string;
}

export interface AppConfig {
  topics: TopicConfig[];
  scoringModel: string | null;
  projectRoot: string;
}

export interface EnvConfig {
  notionToken: string | null;
  notionDatabaseId: string | null;
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPass: string | null;
  emailFrom: string | null;
  emailTo: string[];
  semanticScholarApiKey: string | null;
  dbPath: string;
  opencodeBin: string;
  scoringModel: string | null;
}

export interface SourceFetchResult {
  items: SourceItem[];
  errors: Array<{ source: string; message: string }>;
}

export interface ScoreInput {
  identity: string;
  title: string;
  abstract: string;
  titleOnly: boolean;
}

export interface ScoreResult {
  identity: string;
  score: number;
  summary: string;
}

export interface RunStats {
  fetched: number;
  prefiltered: number;
  scored: number;
  belowFloor: number;
  scoringFailed: number;
  delivered: number;
  retagged: number;
  duplicateSkipped: number;
  notionFailed: number;
  emailSent: boolean;
}
