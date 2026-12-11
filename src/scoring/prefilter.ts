const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "based",
  "by",
  "can",
  "for",
  "from",
  "has",
  "have",
  "how",
  "in",
  "into",
  "is",
  "it",
  "its",
  "method",
  "methods",
  "new",
  "of",
  "on",
  "or",
  "our",
  "paper",
  "research",
  "results",
  "study",
  "that",
  "the",
  "their",
  "this",
  "to",
  "toward",
  "towards",
  "under",
  "using",
  "via",
  "we",
  "what",
  "when",
  "where",
  "which",
  "why",
  "with",
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !STOPWORDS.has(token));
}

export interface PrefilterResult {
  pass: boolean;
  overlap: number;
  matched: string[];
}

export function prefilter(
  item: { title: string; abstract: string },
  targetText: string,
  minimumOverlap = 1,
): PrefilterResult {
  const target = new Set(tokenize(targetText));
  const itemTokens = new Set(tokenize(`${item.title} ${item.abstract}`));
  const matched: string[] = [];
  for (const token of target) {
    if (itemTokens.has(token)) matched.push(token);
  }
  return {
    pass: matched.length >= minimumOverlap,
    overlap: matched.length,
    matched,
  };
}
